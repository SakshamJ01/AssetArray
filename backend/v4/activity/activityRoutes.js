/**
 * AssetArray 4.0 — Backend Activity API Routes
 * Endpoint:
 * GET /api/v4/activity
 */

const express = require("express");
const { enforceTenantScope, requirePermission } = require("../../auth/middleware");
const { PERMISSIONS, hasPermission } = require("../../auth/rbac");
const { auditLogger } = require("../../audit/auditLogger");

const EVENT_PERMISSIONS = new Map([
  ["TASK", PERMISSIONS.TASKS_READ],
  ["MEETING", PERMISSIONS.CLIENT_READ],
  ["DECISION", PERMISSIONS.DECISIONS_READ],
  ["REPORT", PERMISSIONS.REPORTS_READ],
  ["INGESTION_JOB", PERMISSIONS.PORTFOLIO_READ],
  ["DISCREPANCY", PERMISSIONS.PORTFOLIO_READ],
]);

function createActivityRouter(audit = auditLogger, access) {
  const router = express.Router();

  // GET /api/v4/activity
  router.get("/", requirePermission(PERMISSIONS.TASKS_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const { clientId, entityType, limit = 50 } = req.query;

      const queryLimit = Number(limit);
      if ((clientId !== undefined && (typeof clientId !== "string" || !clientId.trim())) ||
          (entityType !== undefined && typeof entityType !== "string") ||
          (typeof limit !== "string" && typeof limit !== "number") ||
          !Number.isSafeInteger(queryLimit) || queryLimit < 1 || queryLimit > 200) {
        return res.status(400).json({ error: "Invalid activity filter." });
      }
      const entityTypes = [...EVENT_PERMISSIONS].filter(([, permission]) => hasPermission(req.user?.role, permission))
        .map(([type]) => type);
      const selectedType = entityType?.toUpperCase();
      if (selectedType !== undefined && !entityTypes.includes(selectedType)) {
        return res.status(403).json({ error: "This activity type is unavailable." });
      }
      const scoped = access ? await access.scopeFilters(req, clientId === undefined ? {} : { clientId }) : { clientId };
      const clientFilter = typeof scoped.clientId === "object"
        ? { clientIds: scoped.clientId.$in }
        : { clientId: scoped.clientId };
      const logs = await audit.getEvents(firmId, {
        entityType: selectedType, entityTypes, ...clientFilter, limit: queryLimit, requireStorage: true,
      });

      const results = logs.map((l) => ({
        eventId: l.id,
        tenantId: l.firmId,
        eventType: l.action,
        entityType: l.entityType,
        entityId: l.entityId,
        actorId: l.actorId,
        timestamp: l.timestamp,
        clientId: typeof l.metadata?.clientId === "string" ? l.metadata.clientId : undefined,
        summary: typeof l.metadata?.title === "string" ? l.metadata.title : `${l.action} on ${l.entityType} (${l.entityId})`,
      }));

      return res.status(200).json(results);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createActivityRouter };
