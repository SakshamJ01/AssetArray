/**
 * AssetArray 4.0 — Client Management Routes
 * Enforces strict tenant isolation on all client reads and mutations.
 */

const express = require("express");
const crypto = require("crypto");
const { ClientModel } = require("./clientModel");
const { requirePermission, enforceTenantScope } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");
const { auditLogger } = require("../audit/auditLogger");
const { clientAccessFilter, validResourceId } = require("../auth/clientAccess");

function createClientRouter(dbManager, commit, access) {
  const router = express.Router();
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
        const household = await dbManager.getCollection("households").findOne(
          enforceTenantScope(req, { id: clientData.householdId }),
        );
        if (!household || !(await access.filterHouseholds(req, [household])).length) {
          return res.status(404).json({ error: "Household not found." });
        }
      }

      const newClient = ClientModel.sanitize(
        {
          ...clientData,
          id: clientData.id || `client_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
        },
        req.tenant.firmId
      );
      newClient.assignedUserIds = [req.user.id];

      await clientsCol.insertOne(newClient);

      await auditLogger.log({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "CLIENT_CREATED",
        entityType: "CLIENT",
        entityId: newClient.id,
        afterSnapshot: newClient,
        ipAddress: req.ip,
      });

      res.status(201).json({ ok: true, client: ClientModel.toPublic(newClient) });
    } catch (err) {
      res.status(500).json({ error: "Failed to create client." });
    }
  });

  // PATCH /api/v4/clients/:id — Update client details
  router.patch("/:id", requirePermission(PERMISSIONS.CLIENT_WRITE), async (req, res) => {
    try {
      const clientsCol = dbManager.getCollection("clients");
      const targetId = req.params.id;
      const query = enforceTenantScope(req, { id: targetId, ...clientAccessFilter(req) });

      const current = await clientsCol.findOne(query);
      if (!current) {
        res.status(404).json({ error: "Client not found." });
        return;
      }

      const body = req.body || {};
      const currentVersion = Number.isInteger(current.version) ? current.version : 0;
      if (!Number.isInteger(body.expectedVersion)) {
        res.status(428).json({ error: "expectedVersion is required for client updates." });
        return;
      }
      if (body.expectedVersion !== currentVersion) {
        res.status(409).json({ error: "Client record changed. Reload and retry with the current version." });
        return;
      }
      const validation = validateClientUpdates(body);
      if (validation.error) {
        res.status(400).json({ error: validation.error });
        return;
      }
      const updates = {
        ...validation.updates,
        updatedAt: new Date().toISOString(),
        version: currentVersion + 1,
      };
      const versionFilter = current.version === undefined
        ? { version: { $exists: false } }
        : { version: current.version };
      const writeResult = await clientsCol.updateOne({ ...query, ...versionFilter }, { $set: updates });
      if (writeResult.matchedCount === 0) {
        res.status(409).json({ error: "Client record changed. Reload and retry with the current version." });
        return;
      }
      const updated = await clientsCol.findOne(query);

      await auditLogger.log({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "CLIENT_UPDATED",
        entityType: "CLIENT",
        entityId: targetId,
        beforeSnapshot: current,
        afterSnapshot: updated,
        ipAddress: req.ip,
      });

      res.json({ ok: true, client: ClientModel.toPublic(updated) });
    } catch (err) {
      res.status(500).json({ error: "Failed to update client." });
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
