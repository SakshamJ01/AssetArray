/**
 * AssetArray 4.0 — Compliance Audit Log Routes
 * Exposes immutable audit event records strictly scoped by firm tenant.
 */

const express = require("express");
const { requirePermission } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");
const { auditLogger } = require("./auditLogger");
const { publicAuditEvent, verifyAuditLedger } = require("./ledger");

function createAuditRouter(dbManager) {
  const router = express.Router();

  // GET /api/v4/audit/events — Retrieve firm audit ledger
  router.get("/events", requirePermission(PERMISSIONS.AUDIT_READ), async (req, res) => {
    try {
      const firmId = req.tenant.firmId;
      const { limit, entityType, entityId } = req.query;
      if ([limit, entityType, entityId].some(value => value !== undefined &&
          (typeof value !== "string" || !value.trim() || value.length > 200))) {
        return res.status(400).json({ error: "Invalid audit filter." });
      }

      const events = await auditLogger.getEvents(firmId, {
        limit: Number(limit) || 100,
        entityType,
        entityId,
        requireStorage: true,
      });

      res.json({
        ok: true,
        firmId,
        total: events.length,
        events: events.map(publicAuditEvent),
      });
    } catch (err) {
      res.status(503).json({ error: "Failed to load audit events." });
    }
  });

  router.get("/verify", requirePermission(PERMISSIONS.AUDIT_READ), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!dbManager?.supportsTransactions || !dbManager.client) {
      return res.status(503).json({ error: "Audit verification needs transaction-capable storage." });
    }
    const firmId = req.tenant.firmId;
    try {
      const result = await dbManager.client.withSession(session => session.withTransaction(() =>
        verifyAuditLedger(dbManager.getCollection("auditEvents"), dbManager.getCollection("auditHeads"), firmId, session),
      { readConcern: { level: "snapshot" }, timeoutMS: 5000 }));
      return res.status(result.status === "BROKEN" ? 409 : 200).json({ firmId, ...result });
    } catch {
      return res.status(503).json({ error: "Audit verification could not complete." });
    }
  });

  return router;
}

module.exports = { createAuditRouter };
