/**
 * AssetArray 4.0 — Household Management Routes
 * Supports family office multi-member aggregation within firm tenant.
 */

const express = require("express");
const crypto = require("crypto");
const { HouseholdModel } = require("./householdModel");
const { requirePermission, enforceTenantScope } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");
const { validResourceId } = require("../auth/clientAccess");

const mutableFields = ["name", "primaryClientId", "memberClientIds", "consolidatedAum", "currency", "notes"];

function validFields(data) {
  return (data.name === undefined || (typeof data.name === "string" && data.name.trim() && data.name.length <= 250)) &&
    (data.primaryClientId == null || validResourceId(data.primaryClientId)) &&
    (data.memberClientIds === undefined || (Array.isArray(data.memberClientIds) &&
      data.memberClientIds.length <= 100 && data.memberClientIds.every(validResourceId) &&
      new Set(data.memberClientIds).size === data.memberClientIds.length)) &&
    (data.consolidatedAum === undefined || (Number.isFinite(data.consolidatedAum) && data.consolidatedAum >= 0)) &&
    (data.currency === undefined || (typeof data.currency === "string" && /^[A-Z]{3}$/.test(data.currency))) &&
    (data.notes === undefined || (typeof data.notes === "string" && data.notes.length <= 5000));
}

function createHouseholdRouter(dbManager, access, commit) {
  const router = express.Router();
  const missing = () => Object.assign(new Error("Household not found."), { status: 404 });

  // GET /api/v4/households — List households in firm
  router.get("/", requirePermission(PERMISSIONS.HOUSEHOLD_READ), async (req, res) => {
    try {
      const householdsCol = dbManager.getCollection("households");
      const query = enforceTenantScope(req, {});
      const households = await access.filterHouseholds(req, await householdsCol.find(query).toArray());
      res.json({
        ok: true,
        total: households.length,
        households: households.map((h) => HouseholdModel.toPublic(h)),
      });
    } catch (err) {
      res.status(500).json({ error: "Failed to list households." });
    }
  });

  // GET /api/v4/households/:id — Read single household
  router.get("/:id", requirePermission(PERMISSIONS.HOUSEHOLD_READ), async (req, res) => {
    try {
      const householdsCol = dbManager.getCollection("households");
      const query = enforceTenantScope(req, { id: req.params.id });
      const household = await householdsCol.findOne(query);
      if (!household || !(await access.filterHouseholds(req, [household])).length) {
        res.status(404).json({ error: "Household not found." });
        return;
      }
      res.json({ ok: true, household: HouseholdModel.toPublic(household) });
    } catch (err) {
      res.status(500).json({ error: "Failed to load household." });
    }
  });

  // POST /api/v4/households — Create household
  router.post("/", requirePermission(PERMISSIONS.HOUSEHOLD_WRITE), async (req, res) => {
    try {
      const householdsCol = dbManager.getCollection("households");
      const data = req.body || {};
      if (!data.name || !validFields(data) || (data.id !== undefined && !validResourceId(data.id))) {
        res.status(400).json({ error: "Invalid household details." });
        return;
      }

      const newHousehold = HouseholdModel.sanitize(
        {
          ...Object.fromEntries(mutableFields.map(field => [field, data[field]])),
          id: data.id || `hh_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
        },
        req.tenant.firmId
      );

      await commit(async session => {
        await access.validateHouseholdMembers(req, newHousehold, session);
        await householdsCol.insertOne({ ...newHousehold, revision: 0 }, { session });
        return true;
      }, () => ({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "HOUSEHOLD_CREATED",
        entityType: "HOUSEHOLD",
        entityId: newHousehold.id,
        afterSnapshot: newHousehold,
        ipAddress: req.ip,
      }));

      res.status(201).json({ ok: true, household: HouseholdModel.toPublic(newHousehold) });
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: "Household already exists." });
      return res.status(err.status || 503).json({ error: err.status ? err.message : "Failed to create household." });
    }
  });

  // PATCH /api/v4/households/:id — Update household
  router.patch("/:id", requirePermission(PERMISSIONS.HOUSEHOLD_WRITE), async (req, res) => {
    try {
      const householdsCol = dbManager.getCollection("households");
      const targetId = req.params.id;
      const query = enforceTenantScope(req, { id: targetId });

      const body = req.body || {};
      if (!validFields(body) || Object.keys(body).some(field => !mutableFields.includes(field))) {
        return res.status(400).json({ error: "Invalid household updates." });
      }
      const result = await commit(async session => {
        const current = await householdsCol.findOne(query, { session });
        if (!current || !(await access.filterHouseholds(req, [current], session)).length) throw missing();
        const revision = current.revision === undefined ? { $exists: false } : current.revision;
        const updates = { ...body, updatedAt: new Date().toISOString() };
        const updated = { ...current, ...updates };
        if (body.memberClientIds !== undefined || body.primaryClientId !== undefined) {
          await access.validateHouseholdMembers(req, updated, session);
        }
        const write = await householdsCol.updateOne({ ...query, revision }, {
          $set: updates, $inc: { revision: 1 },
        }, { session });
        return write.matchedCount === 1 ? { current, updated } : false;
      }, ({ current, updated }) => ({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "HOUSEHOLD_UPDATED",
        entityType: "HOUSEHOLD",
        entityId: targetId,
        beforeSnapshot: current,
        afterSnapshot: updated,
        ipAddress: req.ip,
      }));

      if (!result) return res.status(409).json({ error: "Household changed. Reload and retry." });
      res.json({ ok: true, household: HouseholdModel.toPublic(result.updated) });
    } catch (err) {
      return res.status(err.status || 503).json({ error: err.status ? err.message : "Failed to update household." });
    }
  });

  return router;
}

module.exports = { createHouseholdRouter };
