/**
 * AssetArray 4.0 — Client Management Routes
 * Enforces strict tenant isolation on all client reads and mutations.
 */

const express = require("express");
const crypto = require("crypto");
const { ClientModel } = require("./clientModel");
const { requirePermission, enforceTenantScope } = require("../auth/middleware");
const { hasPermission, PERMISSIONS } = require("../auth/rbac");
const { clientAccessFilter, validResourceId } = require("../auth/clientAccess");
const { createEventProjectionRouter } = require("../portfolios/eventProjectionRoutes");
const { cancelLinkedReminders } = require("../portfolios/portfolioReminders");
const { summarizePortfolioReview } = require("../portfolios/portfolioReview");

function createClientRouter(dbManager, commit, access) {
  const router = express.Router();
  router.use("/review/links/:linkId/events", createEventProjectionRouter(dbManager, commit, access));
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  const mutableClientFields = new Set([
    "name", "email", "phone", "category", "riskProfile", "riskProfileScore",
    "taxStatus", "status", "relationshipRole", "preferredChannel", "notes",
  ]);

  function validateClientUpdates(body) {
    const updates = {};
    for (const [field, value] of Object.entries(body)) {
      if (field === "expectedVersion") continue;
      if (!mutableClientFields.has(field)) return { error: `Field '${field}' cannot be updated here.` };
      if (["name", "category", "riskProfile", "relationshipRole", "preferredChannel", "notes"].includes(field)) {
        if (typeof value !== "string" || value.length > (field === "notes" ? 5000 : 200)) return { error: `Invalid ${field}.` };
        updates[field] = value.trim();
      } else if (["email", "phone"].includes(field)) {
        if (value !== null && (typeof value !== "string" || value.length > (field === "email" ? 320 : 40))) return { error: `Invalid ${field}.` };
        updates[field] = typeof value === "string" ? value.trim() : null;
      } else if (field === "riskProfileScore") {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return { error: "Invalid riskProfileScore." };
        updates[field] = value;
      } else if (field === "taxStatus") {
        if (!["Resident", "NRI", "HUF", "Corporate"].includes(value)) return { error: "Invalid taxStatus." };
        updates[field] = value;
      } else if (field === "status") {
        if (!["Active", "Lead", "Inactive"].includes(value)) return { error: "Invalid status." };
        updates[field] = value;
      }
    }
    return { updates };
  }

  router.get("/review/identities", requirePermission(PERMISSIONS.CLIENT_READ), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const [clients, links] = await Promise.all([
        dbManager.getCollection("clients").find(
          enforceTenantScope(req, clientAccessFilter(req)),
          { projection: { _id: 0, id: 1, name: 1, email: 1, phone: 1, version: 1 } },
        ).toArray(),
        dbManager.getCollection("clientIdentityLinks").find(
          enforceTenantScope(req, { userId: req.user.id }),
          { projection: { _id: 0, id: 1, deviceClientId: 1, clientId: 1 } },
        ).toArray(),
      ]);
      const accessibleIds = new Set(clients.map(client => client.id));
      res.json({
        clients: clients.map(client => ({ ...client, version: identityVersion(client) })),
        links: links.map(link => ({ ...link, clientId: accessibleIds.has(link.clientId) ? link.clientId : null })),
        canManageLinks: hasPermission(req.user.role, PERMISSIONS.CLIENT_WRITE),
      });
    } catch {
      res.status(503).json({ error: "Server client identities are unavailable." });
    }
  });

  function identityVersion(client) {
    return Number.isSafeInteger(client.version) && client.version >= 0 ? client.version : 0;
  }

  router.get("/review/links/:linkId/portfolio-comparison", requirePermission(PERMISSIONS.PORTFOLIO_READ), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { linkId } = req.params;
      const owner = enforceTenantScope(req, { userId: req.user.id });
      const link = validResourceId(linkId) && await dbManager.getCollection("clientIdentityLinks").findOne(
        { ...owner, id: linkId }, { projection: { _id: 0, clientId: 1 } },
      );
      if (!link) fail(404, "Reviewed client link is unavailable.");
      await access.check(req, link.clientId);
      const records = await dbManager.getCollection("portfolios").find(
        { firmId: owner.firmId, clientId: link.clientId },
        { projection: { _id: 0, currency: 1, cashBalance: 1,
          "holdings.currency": 1, "holdings.currentValue": 1, "holdings.investedValue": 1 } },
      ).toArray();
      res.json({ portfolioCount: records.length, ...summarizePortfolioReview(records) });
    } catch (error) {
      return res.status(error.status === 404 ? 404 : 503).json({
        error: error.status === 404 ? "Reviewed client link is unavailable." : "Server portfolio comparison is unavailable.",
      });
    }
  });

  router.post("/review/links", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    const { deviceClientId, clientId, expectedVersion, reviewConfirmed } = req.body || {};
    if (!validResourceId(deviceClientId) || !validResourceId(clientId) || !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 || reviewConfirmed !== true) {
      return res.status(400).json({ error: "Confirm a reviewed device ID, server ID, and current server version." });
    }
    const owner = enforceTenantScope(req, { userId: req.user.id });
    const id = crypto.randomUUID();
    const links = dbManager.getCollection("clientIdentityLinks");
    let replay;
    try {
      const created = await commit(async session => {
        const client = await dbManager.getCollection("clients").findOne(
          enforceTenantScope(req, { id: clientId, ...clientAccessFilter(req) }), { session, projection: { version: 1 } },
        );
        if (!client) fail(404, "Server client is unavailable.");
        replay = await links.findOne({ ...owner, deviceClientId, clientId }, { session });
        if (replay) return false;
        if (identityVersion(client) !== expectedVersion) fail(409, "Server identity changed. Compare client identities again.");
        await links.insertOne({
          ...owner, id, deviceClientId, clientId, reviewedClientVersion: expectedVersion,
          schemaVersion: 1, createdAt: new Date().toISOString(),
        }, { session });
        return true;
      }, () => ({
        firmId: owner.firmId, actorId: owner.userId, action: "CLIENT_IDENTITY_LINK_RECORDED",
        entityType: "CLIENT_IDENTITY_LINK", entityId: id, metadata: { clientId },
      }));
      return res.status(created ? 201 : 200).json({ link: { id: created ? id : replay.id, deviceClientId, clientId } });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ error: "One of these IDs is already linked. Compare client identities again." });
      return res.status(error.status || 503).json({
        error: error.status && error.status < 500 ? error.message : "Client identity link storage is unavailable.",
      });
    }
  });

  router.post("/review/backfill", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const body = req.body || {};
    const { deviceClientId, name, email, phone, reviewConfirmed } = body;
    if (!validResourceId(deviceClientId) || reviewConfirmed !== true ||
        typeof name !== "string" || !name.trim() || name.length > 200 ||
        (email !== null && (typeof email !== "string" || email.length > 320)) ||
        (phone !== null && (typeof phone !== "string" || phone.length > 40)) ||
        Object.keys(body).some(field => !["deviceClientId", "name", "email", "phone", "reviewConfirmed"].includes(field))) {
      return res.status(400).json({ error: "Confirm the device client ID and review the name, email, and phone before importing." });
    }
    const owner = enforceTenantScope(req, { userId: req.user.id });
    const sourceFields = { name: name.trim(), email: email?.trim() || null, phone: phone?.trim() || null };
    const checksum = crypto.createHash("sha256").update(JSON.stringify(sourceFields)).digest("hex");
    const linkId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const client = {
      ...sourceFields, id: "client_" + crypto.randomUUID(), firmId: owner.firmId, assignedUserIds: [owner.userId],
      status: "Lead", kycStatus: "PENDING", version: 1, createdAt, updatedAt: createdAt,
      identityImport: { userId: owner.userId, deviceClientId, checksum, migrationId: linkId, schemaVersion: 1 },
    };
    const clients = dbManager.getCollection("clients");
    const links = dbManager.getCollection("clientIdentityLinks");
    const link = { id: linkId, deviceClientId, clientId: client.id };
    let replay;
    const migrate = () => commit(async session => {
      const existingLink = await links.findOne({ ...owner, deviceClientId }, { session });
      if (existingLink) {
        const canonical = await clients.findOne(enforceTenantScope(req, {
          id: existingLink.clientId, ...clientAccessFilter(req),
        }), { session, projection: { identityImport: 1 } });
        if (canonical?.identityImport?.migrationId === existingLink.id && canonical.identityImport.checksum === checksum) {
          replay = { id: existingLink.id, deviceClientId, clientId: existingLink.clientId };
          return false;
        }
        fail(409, "This device ID is already linked. Compare client identities to review it.");
      }
      const existingIdentity = await clients.findOne({
        firmId: owner.firmId,
        $or: [
          { id: deviceClientId },
          { "identityImport.userId": owner.userId, "identityImport.deviceClientId": deviceClientId },
        ],
      }, { session, projection: { _id: 1 } });
      if (existingIdentity) fail(409, "A server record already exists for this device ID. Review the existing identity before linking.");
      await clients.insertOne({ ...client }, { session });
      await links.insertOne({
        ...owner, ...link, reviewedClientVersion: client.version, schemaVersion: 1, createdAt: client.createdAt,
      }, { session });
      return true;
    }, () => [
      {
        firmId: owner.firmId, actorId: owner.userId, action: "CLIENT_CREATED",
        entityType: "CLIENT", entityId: client.id, metadata: { source: "DEVICE_IDENTITY_BACKFILL", migrationId: linkId },
      },
      {
        firmId: owner.firmId, actorId: owner.userId, action: "CLIENT_IDENTITY_LINK_RECORDED",
        entityType: "CLIENT_IDENTITY_LINK", entityId: linkId, metadata: { clientId: client.id },
      },
    ]);
    try {
      const created = await migrate().catch(error => {
        if (error.code === 11000) return migrate();
        throw error;
      });
      return res.status(created ? 201 : 200).json({ link: created ? link : replay });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ error: "An identity was recorded concurrently. Compare client identities again." });
      return res.status(error.status || 503).json({
        error: error.status && error.status < 500 ? error.message : "Client identity backfill storage is unavailable.",
      });
    }
  });

  router.delete("/review/links/:id", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    const { id } = req.params;
    if (!validResourceId(id)) return res.status(400).json({ error: "Invalid identity link ID." });
    const query = enforceTenantScope(req, { userId: req.user.id, id });
    try {
      await commit(async session => {
        const result = await dbManager.getCollection("clientIdentityLinks").deleteOne(query, { session });
        if (result.deletedCount !== 1) return false;
        const now = new Date().toISOString();
        const cancelled = await dbManager.getCollection("portfolioEventProjections").updateMany(
          { firmId: query.firmId, userId: query.userId, linkId: id, status: "CONFIRMED" },
          { $set: { status: "CANCELLED", occurredAt: now }, $inc: { sourceRevision: 1 } },
          { session },
        );
        const reminders = await cancelLinkedReminders(dbManager.getCollection("workflowTasks"), query.firmId, id, now, session);
        return { cancelled: cancelled.modifiedCount, reminders: reminders.modifiedCount };
      }, ({ cancelled, reminders }) => ({
        firmId: query.firmId, actorId: query.userId, action: "CLIENT_IDENTITY_LINK_REMOVED",
        entityType: "CLIENT_IDENTITY_LINK", entityId: id,
        metadata: { cancelledPortfolioEvents: cancelled, cancelledPortfolioReminders: reminders },
      }));
      return res.status(204).end();
    } catch {
      return res.status(503).json({ error: "Client identity link storage is unavailable." });
    }
  });

  // GET /api/v4/clients — List clients in current firm
  router.get("/", requirePermission(PERMISSIONS.CLIENT_READ), async (req, res) => {
    try {
      const clientsCol = dbManager.getCollection("clients");
      const query = enforceTenantScope(req, clientAccessFilter(req));
      const clients = await clientsCol.find(query).toArray();
      res.json({
        ok: true,
        total: clients.length,
        clients: clients.map((c) => ClientModel.toPublic(c)),
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to load clients." });
    }
  });

  // GET /api/v4/clients/:id — Read single client
  router.get("/:id", requirePermission(PERMISSIONS.CLIENT_READ), async (req, res) => {
    try {
      const clientsCol = dbManager.getCollection("clients");
      const query = enforceTenantScope(req, { id: req.params.id, ...clientAccessFilter(req) });
      const client = await clientsCol.findOne(query);
      if (!client) {
        res.status(404).json({ error: "Client not found." });
        return;
      }
      res.json({ ok: true, client: ClientModel.toPublic(client) });
    } catch (err) {
      res.status(500).json({ error: "Failed to load client." });
    }
  });

  // POST /api/v4/clients — Create new client in current firm
  router.post("/", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    try {
      const clientsCol = dbManager.getCollection("clients");
      const clientData = req.body || {};
      if (!clientData.name) {
        res.status(400).json({ error: "Client name is required." });
        return;
      }
      if (clientData.id !== undefined && !validResourceId(clientData.id)) {
        return res.status(400).json({ error: "Invalid client ID." });
      }
      if (clientData.householdId != null && access) {
        if (!validResourceId(clientData.householdId)) return res.status(400).json({ error: "Invalid household ID." });
      }

      const newClient = ClientModel.sanitize(
        {
          ...clientData,
          id: clientData.id || `client_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
        },
        req.tenant.firmId
      );
      newClient.assignedUserIds = [req.user.id];

      await commit(async session => {
        if (newClient.householdId && access) {
          const household = await dbManager.getCollection("households").findOne(
            enforceTenantScope(req, { id: newClient.householdId }), { session },
          );
          if (!household || !(await access.filterHouseholds(req, [household], session)).length) fail(404, "Household not found.");
        }
        await clientsCol.insertOne({ ...newClient }, { session });
        return true;
      }, () => ({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "CLIENT_CREATED",
        entityType: "CLIENT",
        entityId: newClient.id,
        metadata: { clientId: newClient.id },
      }));

      res.status(201).json({ ok: true, client: ClientModel.toPublic(newClient) });
    } catch (err) {
      if (err.code === 11000 && err.keyPattern?.id) return res.status(409).json({ error: "Client already exists." });
      res.status(err.status || 503).json({ error: err.status === 404 ? err.message : "Failed to create client with its audit record." });
    }
  });

  // PATCH /api/v4/clients/:id — Update client details
  router.patch("/:id", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    try {
      const clientsCol = dbManager.getCollection("clients");
      const targetId = req.params.id;
      const query = enforceTenantScope(req, { id: targetId, ...clientAccessFilter(req) });

      const body = req.body || {};
      const updated = await commit(async session => {
        const current = await clientsCol.findOne(query, { session });
        if (!current) fail(404, "Client not found.");
        const currentVersion = Number.isInteger(current.version) ? current.version : 0;
        if (!Number.isInteger(body.expectedVersion)) fail(428, "expectedVersion is required for client updates.");
        if (body.expectedVersion !== currentVersion) return false;
        const validation = validateClientUpdates(body);
        if (validation.error) fail(400, validation.error);
        const updates = { ...validation.updates, updatedAt: new Date().toISOString(), version: currentVersion + 1 };
        const version = current.version === undefined ? { $exists: false } : current.version;
        const result = await clientsCol.updateOne({ ...query, version }, { $set: updates }, { session });
        return result.matchedCount === 1 ? { ...current, ...updates } : false;
      }, () => ({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "CLIENT_UPDATED",
        entityType: "CLIENT",
        entityId: targetId,
        metadata: { clientId: targetId, editedFields: Object.keys(body).filter(field => field !== "expectedVersion") },
      }));

      if (!updated) return res.status(409).json({ error: "Client record changed. Reload and retry with the current version." });
      res.json({ ok: true, client: ClientModel.toPublic(updated) });
    } catch (err) {
      return res.status(err.status || 503).json({
        error: err.status && err.status < 500 ? err.message : "Failed to update client with its audit record.",
      });
    }
  });

  router.put("/:id/assignments", requirePermission(PERMISSIONS.USERS_MANAGE), async (req, res) => {
    const { userIds, expectedVersion } = req.body || {};
    if (!Array.isArray(userIds) || userIds.length > 100 || !userIds.every(validResourceId) ||
        new Set(userIds).size !== userIds.length || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      return res.status(400).json({ error: "Provide unique firm user IDs and the current client version." });
    }
    if (!commit) return res.status(503).json({ error: "Assignment storage is unavailable." });
    const query = enforceTenantScope(req, { id: req.params.id });
    const clients = dbManager.getCollection("clients");
    const users = dbManager.getCollection("users");
    try {
      const updated = await commit(async session => {
        const current = await clients.findOne(query, { session });
        if (!current) throw Object.assign(new Error("Client not found."), { status: 404 });
        const currentVersion = Number.isInteger(current.version) ? current.version : 0;
        if (currentVersion !== expectedVersion) return false;
        const eligible = await users.countDocuments({
          firmId: query.firmId, id: { $in: userIds }, active: true,
          $or: [{ status: "ACTIVE" }, { status: { $exists: false } }],
        }, { session });
        if (eligible !== userIds.length) {
          throw Object.assign(new Error("All assigned users must be active in the current firm."), { status: 400 });
        }
        const result = await clients.updateOne(
          { ...query, version: current.version === undefined ? { $exists: false } : current.version },
          { $set: { assignedUserIds: userIds, version: currentVersion + 1, updatedAt: new Date().toISOString() } },
          { session },
        );
        return result.matchedCount === 1;
      }, () => ({
        firmId: query.firmId, actorId: req.user.id, action: "CLIENT_ASSIGNMENTS_UPDATED",
        entityType: "CLIENT", entityId: query.id, details: { clientId: query.id, assignedUserIds: userIds },
      }));
      if (!updated) return res.status(409).json({ error: "Client record changed. Reload and retry." });
      return res.json({ ok: true, userIds, version: expectedVersion + 1 });
    } catch (error) {
      return res.status(error.status || 503).json({ error: error.status ? error.message : "Assignment storage is unavailable." });
    }
  });

  router.get("/:id/assignments", requirePermission(PERMISSIONS.USERS_MANAGE), async (req, res) => {
    try {
      const client = await dbManager.getCollection("clients").findOne(enforceTenantScope(req, { id: req.params.id }));
      if (!client) return res.status(404).json({ error: "Client not found." });
      return res.json({ ok: true, userIds: client.assignedUserIds ?? [], version: ClientModel.toPublic(client).version });
    } catch {
      return res.status(503).json({ error: "Assignment storage is unavailable." });
    }
  });

  return router;
}

module.exports = { createClientRouter };
