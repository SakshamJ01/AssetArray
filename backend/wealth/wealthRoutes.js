const express = require("express");
const { getRequestId, sendCrmError, requireCsrf, createRequireCrmSession } = require("../auth/cookieSession");
const { resolveTenant, requirePermission } = require("../auth/middleware");
const { PERMISSIONS } = require("../auth/rbac");
const { createWealthProjectionService } = require("./wealthProjectionService");

function createWealthRouter({
  dbManager,
  auditedCommit,
  auditLogger,
  clientAccess,
  wealthProjectionService = null,
  tokenSecret,
  authRequired = true,
  isDbConnected = () => dbManager?.isConnected === true,
} = {}) {
  const router = express.Router();
  const service =
    wealthProjectionService ||
    createWealthProjectionService({
      dbManager,
      auditedCommit,
      auditLogger,
      clientAccess,
    });

  const requireCrmSession = createRequireCrmSession({
    dbManager,
    tokenSecret,
    authRequired,
    isDbReady: isDbConnected,
  });

  function authenticate(req, res, next) {
    getRequestId(req);
    if (req.user?.id && req.tenant?.firmId) {
      return next();
    }
    return requireCrmSession(req, res, next);
  }

  function handleAsync(fn) {
    return async (req, res) => {
      getRequestId(req);
      res.setHeader("Cache-Control", "no-store");
      try {
        await fn(req, res);
      } catch (err) {
        const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
        const code =
          err?.code ||
          (status === 404
            ? "NOT_FOUND"
            : status === 409
            ? "CONFLICT"
            : status === 422
            ? "UNPROCESSABLE_ENTITY"
            : status === 403
            ? "FORBIDDEN"
            : status === 401
            ? "UNAUTHORIZED"
            : status === 503
            ? "WEALTH_STORE_UNAVAILABLE"
            : status === 400
            ? "VALIDATION_ERROR"
            : "INTERNAL_ERROR");
        const message = status >= 500 && status !== 503 ? "Internal server error." : err?.message || "Request failed.";
        return sendCrmError(req, res, status, code, message, err?.fieldErrors);
      }
    };
  }

  router.use(authenticate, requireCsrf, resolveTenant);

  router.get(
    "/portfolio-candidates",
    requirePermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const result = await service.listPortfolioCandidates(req, req.query);
      res.json(result);
    }),
  );

  router.get(
    "/portfolios/:id/event-projection",
    requirePermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const result = await service.getPortfolioEventProjection(req, req.params.id, req.query);
      res.json(result);
    }),
  );

  router.get(
    "/portfolios/:id/summary-projection",
    requirePermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const result = await service.getPortfolioSummaryProjection(req, req.params.id);
      res.json(result);
    }),
  );

  router.post(
    "/event-projections",
    requirePermission(PERMISSIONS.PORTFOLIO_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.publishEventProjection(req, req.body);
      res.status(result.created ? 201 : 200).json({ event: result.event });
    }),
  );

  return router;
}

module.exports = { createWealthRouter };
