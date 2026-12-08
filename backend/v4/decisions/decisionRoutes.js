/**
 * AssetArray 4.0 — Backend Decisions API Routes
 * Endpoints:
 * GET /api/v4/decisions
 * POST /api/v4/decisions
 * GET /api/v4/decisions/:id
 * POST /api/v4/decisions/:id/approve
 * POST /api/v4/decisions/:id/reject
 */

const express = require("express");
const { randomUUID } = require("node:crypto");
const { enforceTenantScope, requirePermission } = require("../../auth/middleware");
const { PERMISSIONS } = require("../../auth/rbac");
const { auditLogger } = require("../../audit/auditLogger");

const decisionsStore = new Map();

function getStore() {
  return decisionsStore;
}

function resetStore() {
  decisionsStore.clear();
}

const decisionKey = (tenantId, decisionId) => JSON.stringify([tenantId, decisionId]);
const memoryDecisions = {
  async list(tenantId, filters) {
    return [...decisionsStore.values()]
      .filter(record => record.tenantId === tenantId && Object.entries(filters).every(([key, value]) => record[key] === value))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  async get(tenantId, id) {
    return structuredClone(decisionsStore.get(decisionKey(tenantId, id)));
  },
  async create(record, event) {
    const key = decisionKey(record.tenantId, record.decisionId);
    if (decisionsStore.has(key)) return false;
    decisionsStore.set(key, structuredClone(record));
    await auditLogger.log(event);
    return true;
  },
  async replace(record, version, event) {
    const key = decisionKey(record.tenantId, record.decisionId);
    if (decisionsStore.get(key)?.version !== version) return false;
    decisionsStore.set(key, structuredClone({ ...record, version: version + 1 }));
    await auditLogger.log(event);
    return true;
  },
};

function createDecisionRouter(decisions = memoryDecisions, access) {
  const router = express.Router();

  // GET /api/v4/decisions
  router.get("/", requirePermission(PERMISSIONS.DECISIONS_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const filters = {};
      for (const field of ["clientId", "householdId", "portfolioId", "decisionStatus", "decisionType"]) {
        const value = req.query[field];
        if (value !== undefined && typeof value !== "string") {
          return res.status(400).json({ error: "Invalid decision filter" });
        }
        if (value) filters[field] = value;
      }
      return res.status(200).json(await decisions.list(firmId, access ? await access.scopeFilters(req, filters) : filters));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/decisions
  router.post("/", requirePermission(PERMISSIONS.DECISIONS_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.createdBy || "system";

      const {
        clientId,
        householdId,
        portfolioId,
        decisionType,
        subject,
        context,
        evidence = {},
        beforeState = {},
        proposedAction = {},
        decisionStatus = "PENDING_APPROVAL",
        notes
      } = req.body;

      if (typeof clientId !== "string" || !clientId.trim()) return res.status(400).json({ error: "clientId is required" });
      await access?.check(req, clientId, { householdId, portfolioId });
      if (typeof subject !== "string" || !subject.trim() || subject.length > 250) return res.status(400).json({ error: "Invalid decision subject" });
      if (typeof decisionType !== "string" || !decisionType.trim() || decisionType.length > 100) return res.status(400).json({ error: "Invalid decision type" });
      if (decisionStatus !== "PENDING_APPROVAL" && decisionStatus !== "DRAFT") {
        return res.status(400).json({ error: "A new decision must be draft or pending approval." });
      }
      const decisionId = req.body.decisionId ?? `dec_${randomUUID()}`;
      if (typeof decisionId !== "string" || !decisionId.trim() || decisionId.length > 200) {
        return res.status(400).json({ error: "Invalid decision ID" });
      }
      const now = new Date().toISOString();

      const decisionRecord = {
        decisionId,
        tenantId: firmId,
        clientId,
        householdId,
        portfolioId,
        decisionType,
        subject: subject.trim(),
        context: context || "",
        evidence,
        beforeState,
        proposedAction,
        decision: "DEFER",
        decisionStatus,
        notes: notes || "",
        createdAt: now,
        updatedAt: now,
        version: 1
      };

      if (!await decisions.create(decisionRecord, {
        firmId,
        actorId,
        action: "DECISION_CREATED",
        entityType: "DECISION",
        entityId: decisionId,
        details: { clientId, subject: decisionRecord.subject, decisionType }
      })) return res.status(409).json({ error: "Decision already exists." });

      return res.status(201).json(decisionRecord);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // GET /api/v4/decisions/:id
  router.get("/:id", requirePermission(PERMISSIONS.DECISIONS_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const decisionId = req.params.id;

      const dec = await decisions.get(firmId, decisionId);
      if (!dec || dec.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, dec);

      return res.status(200).json(dec);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/decisions/:id/approve
  router.post("/:id/approve", requirePermission(PERMISSIONS.DECISIONS_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.actorId || "system";
      const actorRole = req.user?.role || req.body.actorRole || "ADVISOR";
      const decisionId = req.params.id;

      const dec = await decisions.get(firmId, decisionId);
      if (!dec || dec.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, dec);

      if (!["PENDING_APPROVAL", "DRAFT"].includes(dec.decisionStatus)) {
        return res.status(409).json({ error: "Decision is already finalized." });
      }

      if (!["ADVISOR", "ADMIN", "COMPLIANCE"].includes(actorRole)) {
        return res.status(403).json({ error: `Role ${actorRole} is not authorized to approve fiduciary decisions` });
      }

      const now = new Date().toISOString();
      dec.decision = "APPROVE";
      dec.decisionStatus = "APPROVED";
      dec.decidedBy = actorId;
      dec.decidedAt = now;
      if (req.body.notes !== undefined) {
        if (typeof req.body.notes !== "string" || req.body.notes.length > 5000) {
          return res.status(400).json({ error: "Invalid approval notes." });
        }
        dec.notes = req.body.notes;
      }
      dec.updatedAt = now;

      if (!await decisions.replace(dec, dec.version, {
        firmId,
        actorId,
        action: "DECISION_APPROVED",
        entityType: "DECISION",
        entityId: decisionId,
        details: { clientId: dec.clientId, subject: dec.subject, decidedBy: actorId }
      })) {
        return res.status(409).json({ error: "Decision changed. Reload and review it." });
      }
      dec.version++;

      return res.status(200).json(dec);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/decisions/:id/reject
  router.post("/:id/reject", requirePermission(PERMISSIONS.DECISIONS_WRITE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.actorId || "system";
      const actorRole = req.user?.role || req.body.actorRole || "ADVISOR";
      const decisionId = req.params.id;
      const { reason } = req.body;

      const dec = await decisions.get(firmId, decisionId);
      if (!dec || dec.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, dec);

      if (!["PENDING_APPROVAL", "DRAFT"].includes(dec.decisionStatus)) {
        return res.status(409).json({ error: "Decision is already finalized." });
      }

      if (typeof reason !== "string" || !reason.trim() || reason.length > 5000) {
        return res.status(400).json({ error: "Rejection reason is required" });
      }

      if (!["ADVISOR", "ADMIN", "COMPLIANCE", "OPERATIONS"].includes(actorRole)) {
        return res.status(403).json({ error: `Role ${actorRole} is not authorized to reject fiduciary decisions` });
      }

      const now = new Date().toISOString();
      dec.decision = "REJECT";
      dec.decisionStatus = "REJECTED";
      dec.decidedBy = actorId;
      dec.decidedAt = now;
      dec.reason = reason.trim();
      dec.updatedAt = now;

      if (!await decisions.replace(dec, dec.version, {
        firmId,
        actorId,
        action: "DECISION_REJECTED",
        entityType: "DECISION",
        entityId: decisionId,
        details: { clientId: dec.clientId, subject: dec.subject, reason: dec.reason }
      })) {
        return res.status(409).json({ error: "Decision changed. Reload and review it." });
      }
      dec.version++;

      return res.status(200).json(dec);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createDecisionRouter, getStore, resetStore };
