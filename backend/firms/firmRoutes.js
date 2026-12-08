/**
 * AssetArray 4.0 — Firm / Tenant Management Routes
 */

const express = require("express");
const { FirmModel } = require("./firmModel");
const { requirePermission } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");

function createFirmRouter(dbManager, commit) {
  const router = express.Router();

  // GET /api/v4/firms/current — Retrieve current authenticated firm profile
  router.get("/current", async (req, res) => {
    try {
      const firmsCol = dbManager.getCollection("firms");
      const firmId = req.tenant.firmId;
      const firm = await firmsCol.findOne({ id: firmId });
      if (!firm) {
        res.status(404).json({ error: "Firm tenant not found." });
        return;
      }
      res.json({ ok: true, firm: FirmModel.toPublic(firm) });
    } catch (err) {
      res.status(500).json({ error: "Failed to load firm profile." });
    }
  });

  // PATCH /api/v4/firms/current — Update firm branding and settings (Admin only)
  router.patch("/current", requirePermission(PERMISSIONS.FIRM_CONFIGURE), async (req, res) => {
    try {
      const firmsCol = dbManager.getCollection("firms");
      const firmId = req.tenant.firmId;
      const { name, branding, settings, sebiRegistrationNo, riaLicense } = req.body || {};
      const result = await commit(async session => {
        const current = await firmsCol.findOne({ id: firmId }, { session });
        if (!current) return false;
        const changes = {};
        if (name) changes.name = String(name).trim();
        if (sebiRegistrationNo) changes.sebiRegistrationNo = String(sebiRegistrationNo).trim();
        if (riaLicense) changes.riaLicense = String(riaLicense).trim();
        if (branding) changes.branding = { ...current.branding, ...branding };
        if (settings) changes.settings = { ...current.settings, ...settings };
        const update = { ...changes, updatedAt: new Date().toISOString() };
        await firmsCol.updateOne({ id: firmId }, { $set: update }, { session });
        return { updated: { ...current, ...update }, editedFields: Object.keys(changes) };
      }, ({ editedFields }) => ({
        firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "FIRM_CONFIGURED",
        entityType: "FIRM",
        entityId: firmId,
        metadata: { editedFields },
      }));

      if (!result) return res.status(404).json({ error: "Firm tenant not found." });
      res.json({ ok: true, firm: FirmModel.toPublic(result.updated) });
    } catch (err) {
      res.status(err.status || 503).json({ error: "Failed to update firm settings with their audit record." });
    }
  });

  return router;
}

module.exports = { createFirmRouter };
