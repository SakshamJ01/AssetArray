/**
 * AssetArray 4.0 — Portfolio & Holdings Management Routes
 * Enforces strict tenant isolation on all portfolio and holding mutations.
 */

const express = require("express");
const crypto = require("crypto");
const { PortfolioModel } = require("./portfolioModel");
const { normalizeFixedIncomeTerms } = require("./fixedIncomeTerms");
const { requirePermission, enforceTenantScope } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");
const { auditLogger } = require("../audit/auditLogger");

function holdingsForWrite(holdings, previous = []) {
  const byId = new Map(previous.filter(Boolean).map(holding => [holding.id, holding]));
  return holdings.map(holding => {
    if (!holding || typeof holding !== "object" || Array.isArray(holding)) {
      throw Object.assign(new Error("Each holding must be an object."), { code: "INVALID_FIXED_INCOME_TERMS" });
    }
    if (holding.assetClass !== "Bonds") {
      if (holding.fixedIncomeTerms != null) {
        throw Object.assign(new Error("Fixed-income terms can only be supplied for Bonds."), { code: "INVALID_FIXED_INCOME_TERMS" });
      }
      return holding;
    }
    if (Object.hasOwn(holding, "fixedIncomeTerms")) {
      return { ...holding, fixedIncomeTerms: normalizeFixedIncomeTerms(holding.fixedIncomeTerms) };
    }
    return { ...holding, fixedIncomeTerms: byId.get(holding.id)?.fixedIncomeTerms };
  });
}

function createPortfolioRouter(dbManager, access) {
  const router = express.Router();

  // GET /api/v4/portfolios — List portfolios in current firm
  router.get("/", requirePermission(PERMISSIONS.PORTFOLIO_READ), async (req, res) => {
    try {
      const portfoliosCol = dbManager.getCollection("portfolios");
      const { clientId, householdId } = req.query;
      if ([clientId, householdId].some(id => id !== undefined && (typeof id !== "string" || !id.trim()))) {
        return res.status(400).json({ error: "Invalid portfolio filter." });
      }
      const filters = {};
      if (clientId) filters.clientId = clientId;
      if (householdId) filters.householdId = householdId;
      const query = enforceTenantScope(req, access ? await access.scopeFilters(req, filters) : filters);

      const portfolios = await portfoliosCol.find(query).toArray();
      res.json({
        ok: true,
        total: portfolios.length,
        portfolios: portfolios.map((p) => PortfolioModel.toPublic(p)),
      });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      res.status(500).json({ error: "Failed to list portfolios." });
    }
  });

  // GET /api/v4/portfolios/:id — Read single portfolio
  router.get("/:id", requirePermission(PERMISSIONS.PORTFOLIO_READ), async (req, res) => {
    try {
      const portfoliosCol = dbManager.getCollection("portfolios");
      const query = enforceTenantScope(req, { id: req.params.id });
      const portfolio = await portfoliosCol.findOne(query);
      if (!portfolio) {
        res.status(404).json({ error: "Record not found." });
        return;
      }
      await access?.checkExisting(req, portfolio);
      res.json({ ok: true, portfolio: PortfolioModel.toPublic(portfolio) });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      res.status(500).json({ error: "Failed to load portfolio." });
    }
  });

  // POST /api/v4/portfolios — Create or register new portfolio
  router.post("/", requirePermission(PERMISSIONS.PORTFOLIO_WRITE), async (req, res) => {
    try {
      const portfoliosCol = dbManager.getCollection("portfolios");
      const data = req.body || {};
      if (typeof data.clientId !== "string" || !data.clientId.trim()) {
        res.status(400).json({ error: "A linked clientId is required." });
        return;
      }
      const clientId = data.clientId.trim();
      const client = access
        ? await access.check(req, clientId, { householdId: data.householdId })
        : await dbManager.getCollection("clients").findOne(enforceTenantScope(req, { id: clientId }));
      if (!client) {
        res.status(400).json({ error: "The linked client does not exist in the current firm." });
        return;
      }

      const newPortfolio = PortfolioModel.sanitize(
        {
          ...data,
          clientId,
          id: data.id || `port_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
          holdings: Array.isArray(data.holdings) ? holdingsForWrite(data.holdings) : [],
        },
        req.tenant.firmId
      );

      await portfoliosCol.insertOne(newPortfolio);

      await auditLogger.log({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "PORTFOLIO_CREATED",
        entityType: "PORTFOLIO",
        entityId: newPortfolio.id,
        afterSnapshot: newPortfolio,
        ipAddress: req.ip,
      });

      res.status(201).json({ ok: true, portfolio: PortfolioModel.toPublic(newPortfolio) });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      if (err.code === "INVALID_FIXED_INCOME_TERMS") return res.status(400).json({ error: err.message });
      res.status(500).json({ error: "Failed to create portfolio." });
    }
  });

  // PUT /api/v4/portfolios/:id/holdings — Update all holdings in portfolio (reconciliation or manual edit)
  router.put("/:id/holdings", requirePermission(PERMISSIONS.PORTFOLIO_WRITE), async (req, res) => {
    try {
      const portfoliosCol = dbManager.getCollection("portfolios");
      const targetId = req.params.id;
      const query = enforceTenantScope(req, { id: targetId });

      const current = await portfoliosCol.findOne(query);
      if (!current) {
        res.status(404).json({ error: "Record not found." });
        return;
      }
      await access?.checkExisting(req, current);

      const body = req.body || {};
      if (!Object.prototype.hasOwnProperty.call(body, "holdings") || !Array.isArray(body.holdings)) {
        res.status(400).json({ error: "holdings must be supplied as an array; omit no-op updates explicitly." });
        return;
      }
      const currentVersion = Number.isInteger(current.version) ? current.version : 0;
      if (!Number.isInteger(body.expectedVersion)) {
        res.status(428).json({ error: "expectedVersion is required for holdings updates." });
        return;
      }
      if (body.expectedVersion !== currentVersion) {
        res.status(409).json({ error: "Portfolio changed. Reload and retry with the current version." });
        return;
      }
      const holdings = holdingsForWrite(body.holdings, Array.isArray(current.holdings) ? current.holdings : []);
      const updated = PortfolioModel.sanitize(
        {
          ...current,
          holdings,
          updatedAt: new Date().toISOString(),
          version: currentVersion + 1,
        },
        req.tenant.firmId
      );

      const versionFilter = current.version === undefined
        ? { version: { $exists: false } }
        : { version: current.version };
      const { _id, ...safeUpdate } = updated;
      const writeResult = await portfoliosCol.updateOne({ ...query, ...versionFilter }, { $set: safeUpdate });
      if (writeResult.matchedCount === 0) {
        res.status(409).json({ error: "Portfolio changed. Reload and retry with the current version." });
        return;
      }

      await auditLogger.log({
        firmId: req.tenant.firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: "HOLDINGS_MUTATED",
        entityType: "PORTFOLIO",
        entityId: targetId,
        beforeSnapshot: { holdingsCount: current.holdings?.length, totalValue: current.totalValue },
        afterSnapshot: { holdingsCount: updated.holdings?.length, totalValue: updated.totalValue },
        reason: req.body.reason || "Holdings updated by advisor/ops",
        ipAddress: req.ip,
      });

      res.json({ ok: true, portfolio: PortfolioModel.toPublic(updated) });
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      if (err.code === "INVALID_FIXED_INCOME_TERMS") return res.status(400).json({ error: err.message });
      res.status(500).json({ error: "Failed to update portfolio holdings." });
    }
  });

  return router;
}

module.exports = { createPortfolioRouter };
