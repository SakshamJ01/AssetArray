/**
 * AssetArray 4.0 — Backend Reporting API Routes
 * Endpoints:
 * GET /api/v4/reports
 * POST /api/v4/reports
 * GET /api/v4/reports/:id
 * POST /api/v4/reports/:id/review
 * POST /api/v4/reports/:id/approve
 * POST /api/v4/reports/:id/publish
 * POST /api/v4/reports/:id/share
 * GET /api/v4/reports/share/:token
 */

const express = require("express");
const { randomUUID } = require("node:crypto");
const { enforceTenantScope, requirePermission } = require("../../auth/middleware");
const { PERMISSIONS } = require("../../auth/rbac");
const { auditLogger } = require("../../audit/auditLogger");

const reportsStore = new Map();

function getStore() {
  return reportsStore;
}

function resetStore() {
  reportsStore.clear();
}

const reportKey = (tenantId, reportId) => JSON.stringify([tenantId, reportId]);
const memoryReports = {
  async list(tenantId, filters) {
    return [...reportsStore.values()]
      .filter(record => record.tenantId === tenantId && Object.entries(filters).every(([key, value]) => record[key] === value))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  async get(tenantId, id) {
    return structuredClone(reportsStore.get(reportKey(tenantId, id)));
  },
  async create(record, event) {
    const key = reportKey(record.tenantId, record.reportId);
    if (reportsStore.has(key)) return false;
    reportsStore.set(key, structuredClone({ ...record, revision: 0 }));
    await auditLogger.log(event);
    return true;
  },
  async replace(record, revision, event) {
    const key = reportKey(record.tenantId, record.reportId);
    if (reportsStore.get(key)?.revision !== revision) return false;
    reportsStore.set(key, structuredClone({ ...record, revision: revision + 1 }));
    await auditLogger.log(event);
    return true;
  },
};

function publicReport({ revision, ...report }) {
  return report;
}

function createReportingRouter(reports = memoryReports, access) {
  const router = express.Router();

  // GET /api/v4/reports
  router.get("/", requirePermission(PERMISSIONS.REPORTS_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const filters = {};
      for (const field of ["clientId", "reportType", "status"]) {
        const value = req.query[field];
        if (value !== undefined && typeof value !== "string") return res.status(400).json({ error: "Invalid report filter" });
        if (value) filters[field] = value;
      }
      return res.status(200).json((await reports.list(firmId, access ? await access.scopeFilters(req, filters) : filters)).map(publicReport));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/reports
  router.post("/", requirePermission(PERMISSIONS.REPORTS_GENERATE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.createdBy || "system";

      const {
        clientId,
        householdId,
        portfolioId,
        reportType,
        title,
        currency = "INR",
        sections = [],
        fiduciaryDisclosures = []
      } = req.body;

      if (typeof clientId !== "string" || !clientId.trim()) return res.status(400).json({ error: "clientId is required" });
      await access?.check(req, clientId, { householdId, portfolioId });
      if (!["INTERNAL_ADVISOR_REPORT", "CLIENT_REVIEW_REPORT", "INVESTMENT_COMMITTEE_REPORT", "MEETING_FOLLOW_UP_PACK"].includes(reportType)) {
        return res.status(400).json({ error: "Invalid report type" });
      }
      if ((title !== undefined && (typeof title !== "string" || title.length > 250)) ||
          typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
          !Array.isArray(sections) || sections.length > 100 ||
          !Array.isArray(fiduciaryDisclosures) || fiduciaryDisclosures.length > 100 ||
          fiduciaryDisclosures.some(disclosure => typeof disclosure !== "string" || disclosure.length > 2000)) {
        return res.status(400).json({ error: "Invalid report content" });
      }
      const reportId = req.body.reportId ?? `rep_${randomUUID()}`;
      if (typeof reportId !== "string" || !reportId.trim() || reportId.length > 200) {
        return res.status(400).json({ error: "Invalid report ID" });
      }
      const now = new Date().toISOString();

      const report = {
        reportId,
        tenantId: firmId,
        clientId,
        householdId,
        portfolioId,
        reportType,
        title: title || `${reportType.replace(/_/g, " ")} — Client ${clientId}`,
        status: "GENERATED",
        currency,
        dataSnapshotVersion: `snapshot_${randomUUID()}`,
        methodologyVersion: "advisor-supplied-v1",
        templateVersion: "reportTemplate.v4.1",
        asOf: now,
        createdBy: actorId,
        createdAt: now,
        updatedAt: now,
        sections,
        fiduciaryDisclosures: [
          "Report content was supplied by the advisor. AssetArray has not independently verified its calculations.",
          ...fiduciaryDisclosures,
        ],
        aiNarrativeIncluded: !!req.body.aiNarrativeIncluded,
        isImmutable: false
      };

      if (!await reports.create(report, {
        firmId,
        actorId,
        action: "REPORT_CREATED",
        entityType: "REPORT",
        entityId: reportId,
        details: { clientId, reportType: report.reportType, title: report.title }
      })) return res.status(409).json({ error: "Report already exists." });

      return res.status(201).json(report);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // GET /api/v4/reports/:id
  router.get("/:id", requirePermission(PERMISSIONS.REPORTS_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const reportId = req.params.id;

      const report = await reports.get(firmId, reportId);
      if (!report || report.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, report);

      return res.status(200).json(publicReport(report));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/reports/:id/approve
  router.post("/:id/approve", requirePermission(PERMISSIONS.REPORTS_GENERATE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.actorId || "system";
      const actorRole = req.user?.role || req.body.actorRole || "ADVISOR";
      const reportId = req.params.id;

      const report = await reports.get(firmId, reportId);
      if (!report || report.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, report);

      if (!["ADVISOR", "ADMIN", "COMPLIANCE"].includes(actorRole)) {
        return res.status(403).json({ error: `Role ${actorRole} is not authorized to approve reports` });
      }

      if (!["GENERATED", "REVIEWED"].includes(report.status)) {
        return res.status(409).json({ error: "Only generated or reviewed reports can be approved." });
      }
      const now = new Date().toISOString();
      report.status = "APPROVED";
      report.approvedBy = actorId;
      report.approvedAt = now;
      report.updatedAt = now;
      report.isImmutable = true;

      if (!await reports.replace(report, report.revision, {
        firmId,
        actorId,
        action: "REPORT_APPROVED",
        entityType: "REPORT",
        entityId: reportId,
        details: { clientId: report.clientId, approvedBy: actorId }
      })) {
        return res.status(409).json({ error: "Report changed. Reload and review it." });
      }

      return res.status(200).json(publicReport(report));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/reports/:id/publish
  router.post("/:id/publish", requirePermission(PERMISSIONS.REPORTS_GENERATE), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || req.body.actorId || "system";
      const reportId = req.params.id;

      const report = await reports.get(firmId, reportId);
      if (!report || report.tenantId !== firmId) {
        return res.status(404).json({ error: "Record not found." });
      }
      await access?.checkExisting(req, report);

      if (report.status !== "APPROVED") {
        return res.status(400).json({ error: "Report must be in APPROVED status before publishing" });
      }

      const now = new Date().toISOString();
      report.status = "PUBLISHED";
      report.publishedAt = now;
      report.updatedAt = now;

      if (!await reports.replace(report, report.revision, {
        firmId,
        actorId,
        action: "REPORT_PUBLISHED",
        entityType: "REPORT",
        entityId: reportId,
        details: { clientId: report.clientId, publishedAt: now }
      })) {
        return res.status(409).json({ error: "Report changed. Reload and review it." });
      }

      return res.status(200).json(publicReport(report));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // POST /api/v4/reports/:id/share
  // Quarantined until published-only, client-safe projections and hashed
  // high-entropy share tokens are backed by durable storage.
  router.post("/:id/share", requirePermission(PERMISSIONS.REPORTS_GENERATE), (_req, res) =>
    res.status(503).json({ error: "REPORT_SHARING_UNAVAILABLE" })
  );

  // Quarantined with link creation: no raw report snapshot is exposed by token.
  router.get("/share/:token", (_req, res) =>
    res.status(503).json({ error: "REPORT_SHARING_UNAVAILABLE" })
  );

  return router;
}

module.exports = { createReportingRouter, getStore, resetStore };
