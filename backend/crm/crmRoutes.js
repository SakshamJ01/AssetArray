const express = require("express");
const {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  CSRF_COOKIE,
  getRequestId,
  sendCrmError,
  parseCookies,
  readBearer,
  generateCsrfToken,
  setSessionCookies,
  clearSessionCookies,
  activeSessionUser,
  requireCsrf,
  createRequireCrmSession,
} = require("../auth/cookieSession");
const { verifyPasswordHash, verifyToken } = require("../auth/crypto");
const {
  sessionScope,
  createSessionFamily,
  signFamilyTokens,
  revokeSessionFamily,
  rotateSessionFamily,
} = require("../auth/sessionFamilies");
const { normalizeRole, hasPermission, getRolePermissions, PERMISSIONS } = require("../auth/rbac");
const { verifyGoogleIdToken, registeredGoogleEmail, isGoogleCredential } = require("../auth/googleIdentity");
const { createCrmAccess } = require("./crmAccess");
const { createCrmService } = require("./crmService");
const { createWealthProjectionService } = require("../wealth/wealthProjectionService");
const { createCrmIntegrationService } = require("./crmIntegrationService");
const { createCrmIntegrationRouter } = require("./crmIntegrationRoutes");
const { createCrmPhase3Service } = require("./crmPhase3Service");
const { createCrmPhase3Router } = require("./crmPhase3Routes");

function createCrmRouter({
  dbManager,
  auditedCommit,
  auditLogger,
  tokenSecret,
  refreshSecret,
  accessTtlSeconds = 900,
  refreshTtlSeconds = 30 * 24 * 60 * 60,
  authRequired = true,
  googleClientId = "",
  consumeSharedRate,
  authMaxFailures = 5,
  authLockWindowMs = 15 * 60_000,
  isDbConnected = () => dbManager?.isConnected === true,
  getClientIp = (req) => req.ip || req.socket?.remoteAddress || "unknown",
  serviceOverride = null,
  wealthProjectionService = null,
  integrationServiceOverride = null,
  phase3ServiceOverride = null,
  aiDraftingEnabled,
}) {
  const router = express.Router();
  const crmAccess = createCrmAccess(dbManager);
  const service =
    serviceOverride ||
    createCrmService({
      dbManager,
      auditedCommit,
      auditLogger,
      crmAccess,
    });
  const wealthService =
    wealthProjectionService ||
    createWealthProjectionService({
      dbManager,
      auditedCommit,
      auditLogger,
    });
  const integrationService =
    integrationServiceOverride ||
    createCrmIntegrationService({
      dbManager,
      auditedCommit,
      auditLogger,
      crmAccess,
      wealthProjectionService: wealthService,
    });
  const isAiDraftingEnabled =
    typeof aiDraftingEnabled === "function"
      ? () => Boolean(aiDraftingEnabled())
      : typeof aiDraftingEnabled === "boolean"
      ? () => aiDraftingEnabled
      : () => process.env.AI_DRAFTING_ENABLED === "true";
  const phase3Service =
    phase3ServiceOverride ||
    createCrmPhase3Service({
      dbManager,
      auditedCommit,
      auditLogger,
      crmAccess,
      service,
      isAiDraftingEnabled,
    });

  const requireCrmSession = createRequireCrmSession({
    dbManager,
    tokenSecret,
    authRequired,
    isDbReady: isDbConnected,
  });

  function requireCrmPermission(permission) {
    return (req, res, next) => {
      if (!req.user || !req.user.role) {
        return sendCrmError(req, res, 401, "AUTH_REQUIRED", "Authentication required.");
      }
      if (!hasPermission(req.user.role, permission)) {
        return sendCrmError(
          req,
          res,
          403,
          "FORBIDDEN",
          `Role '${req.user.role}' lacks required permission '${permission}'.`,
        );
      }
      return next();
    };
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
            : status === 403
            ? "FORBIDDEN"
            : status === 401
            ? "UNAUTHORIZED"
            : status === 503
            ? "DB_UNAVAILABLE"
            : status === 400
            ? "VALIDATION_ERROR"
            : "INTERNAL_ERROR");
        const message = status >= 500 && status !== 503 ? "Internal server error." : err?.message || "Request failed.";
        return sendCrmError(req, res, status, code, message, err?.fieldErrors);
      }
    };
  }

  function requireReadyDb(req, res) {
    if (!isDbConnected() || !dbManager.getCollection("users") || !dbManager.getCollection("sessions")) {
      sendCrmError(req, res, 503, "DB_UNAVAILABLE", "Database initializing or reconnecting.");
      return false;
    }
    return true;
  }

  async function issueSessionForUser(req, res, user, firm) {
    const sessionsCol = dbManager.getCollection("sessions");
    const firmId = user.firmId;
    const family = createSessionFamily({ ...user, firmId }, refreshTtlSeconds, accessTtlSeconds);
    await sessionsCol.insertOne(family);
    const tokens = signFamilyTokens(family, tokenSecret, refreshSecret);
    const csrfToken = setSessionCookies(req, res, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessTtlSeconds,
      refreshTtlSeconds,
    });
    const settings = await service.readWorkspaceSettings(firmId, firm);
    return {
      authenticated: true,
      user: {
        id: user.id,
        username: user.username,
        role: normalizeRole(user.role),
        firmId,
        displayName: user.displayName || user.username,
      },
      firm: {
        id: firm.id,
        name: firm.name,
        timezone: settings.timezone || "Asia/Kolkata",
        status: firm.status,
      },
      csrfToken,
      expiresIn: tokens.expiresIn,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  // Health routes
  router.get("/health/live", (req, res) => {
    getRequestId(req);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: "ok",
      service: "assetarray-client-desk",
      date: new Date().toISOString(),
    });
  });

  router.get("/health/ready", async (req, res) => {
    getRequestId(req);
    res.setHeader("Cache-Control", "no-store");
    let dbReady = false;
    if (isDbConnected() && dbManager.db) {
      try {
        await dbManager.db.command({ ping: 1 }, { timeoutMS: 2000 });
        dbReady = true;
      } catch {
        dbReady = false;
      }
    }
    const ready = dbReady && Boolean(dbManager.supportsTransactions) && Boolean(dbManager.crmIndexesReady);
    return res.status(ready ? 200 : 503).json({
      ready,
      db: dbReady ? "connected" : "unavailable",
      transactionalWrites: Boolean(dbReady && dbManager.supportsTransactions),
      crmIndexesReady: Boolean(dbManager.crmIndexesReady),
    });
  });

  // Auth routes
  router.post(
    "/auth/session",
    handleAsync(async (req, res) => {
      if (!requireReadyDb(req, res)) return;
      const usersCol = dbManager.getCollection("users");
      const firmsCol = dbManager.getCollection("firms");
      const body = req.body || {};

      let user = null;
      if (isGoogleCredential(body.idToken)) {
        let identity;
        try {
          identity = await verifyGoogleIdToken(body.idToken, googleClientId);
        } catch {
          return sendCrmError(req, res, 401, "GOOGLE_AUTH_FAILED", "Google credentials could not be verified.");
        }
        user = await usersCol.findOne({ googleId: identity.googleId, active: true });
        if (!activeSessionUser(user) || registeredGoogleEmail(user) !== identity.email) {
          return sendCrmError(
            req,
            res,
            403,
            "GOOGLE_IDENTITY_NOT_LINKED",
            "This Google identity is not linked to an active account.",
          );
        }
      } else {
        const { username, password } = body;
        if (
          typeof username !== "string" ||
          !username.trim() ||
          username.length > 254 ||
          typeof password !== "string" ||
          !password ||
          password.length > 1024
        ) {
          return sendCrmError(req, res, 400, "VALIDATION_ERROR", "username and password are required.");
        }

        if (consumeSharedRate) {
          const attempt = await consumeSharedRate({
            namespace: "password-login",
            key: [getClientIp(req), username.trim().toLowerCase()],
            windowMs: authLockWindowMs,
            limit: authMaxFailures,
          });
          if (!attempt.allowed) {
            res.setHeader("Retry-After", String(attempt.retryAfter));
            return sendCrmError(req, res, 429, "RATE_LIMITED", "Too many login attempts. Try again shortly.");
          }
        }

        user = await usersCol.findOne({ username: username.trim(), active: true });
        if (!activeSessionUser(user) || !verifyPasswordHash(password, user)) {
          if (auditLogger && user?.firmId) {
            await auditLogger.log({
              firmId: user.firmId,
              actorId: user.id,
              action: "crm.auth.login_failed",
              entityType: "SECURITY_EVENT",
              metadata: { reason: "invalid_credentials" },
            });
          }
          return sendCrmError(req, res, 401, "INVALID_CREDENTIALS", "Invalid credentials.");
        }
      }

      const firm = await firmsCol.findOne({ id: user.firmId });
      if (!firm || firm.status !== "ACTIVE") {
        return sendCrmError(req, res, 403, "FIRM_INACTIVE", "Firm membership is suspended or inactive.");
      }

      const payload = await issueSessionForUser(req, res, user, firm);
      if (auditLogger) {
        await auditLogger.log({
          firmId: user.firmId,
          actorId: user.id,
          actorUsername: user.username,
          actorRole: user.role,
          action: "crm.auth.login_success",
          entityType: "SECURITY_EVENT",
          metadata: { role: normalizeRole(user.role) },
        });
      }
      return res.status(200).json(payload);
    }),
  );

  router.post(
    "/auth/refresh",
    handleAsync(async (req, res) => {
      if (!requireReadyDb(req, res)) return;
      const cookies = parseCookies(req.headers?.cookie);
      const refreshToken = cookies[REFRESH_COOKIE] || req.body?.refreshToken;
      const requestId = req.body?.requestId;
      if (requestId !== undefined && (typeof requestId !== "string" || !/^[a-f\d]{32,64}$/i.test(requestId))) {
        return sendCrmError(req, res, 400, "VALIDATION_ERROR", "Invalid refresh request ID.");
      }

      const payload = verifyToken(refreshToken, refreshSecret);
      const scope = payload?.type === "refresh" ? sessionScope(payload) : null;
      if (!scope) {
        return sendCrmError(req, res, 401, "INVALID_REFRESH_TOKEN", "Invalid or expired refresh token.");
      }

      const sessionsCol = dbManager.getCollection("sessions");
      const usersCol = dbManager.getCollection("users");
      const firmsCol = dbManager.getCollection("firms");

      const [user, firm] = await Promise.all([
        usersCol.findOne({ id: scope.userId, firmId: scope.firmId, active: true }),
        firmsCol.findOne({ id: scope.firmId }),
      ]);
      if (!activeSessionUser(user)) {
        await revokeSessionFamily(sessionsCol, scope, "inactive_account");
        return sendCrmError(req, res, 401, "SESSION_REVOKED", "Refresh session is not active.");
      }
      if (!firm || firm.status !== "ACTIVE") {
        await revokeSessionFamily(sessionsCol, scope, "firm_inactive");
        return sendCrmError(req, res, 403, "FIRM_INACTIVE", "Firm membership is suspended or inactive.");
      }

      const outcome = await rotateSessionFamily(
        sessionsCol,
        scope,
        payload.tokenVersion,
        requestId,
        user,
        accessTtlSeconds,
      );
      if (outcome.kind === "busy") {
        return sendCrmError(req, res, 503, "REFRESH_BUSY", "Refresh is busy. Retry the same request.");
      }
      if (outcome.kind === "reuse") {
        return sendCrmError(req, res, 401, "REFRESH_REUSE", "Refresh token reuse detected. Sign in again.");
      }
      if (outcome.kind === "inactive") {
        return sendCrmError(req, res, 401, "SESSION_REVOKED", "Refresh session is not active.");
      }

      const tokens = signFamilyTokens(outcome.family, tokenSecret, refreshSecret);
      const csrfToken = setSessionCookies(req, res, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTtlSeconds,
        refreshTtlSeconds,
      });
      const settings = await service.readWorkspaceSettings(scope.firmId, firm);

      return res.status(200).json({
        authenticated: true,
        user: {
          id: user.id,
          username: user.username,
          role: normalizeRole(user.role),
          firmId: scope.firmId,
          displayName: user.displayName || user.username,
        },
        firm: {
          id: firm.id,
          name: firm.name,
          timezone: settings.timezone || "Asia/Kolkata",
          status: firm.status,
        },
        csrfToken,
        expiresIn: tokens.expiresIn,
      });
    }),
  );

  router.get(
    "/auth/me",
    requireCrmSession,
    handleAsync(async (req, res) => {
      const settings = await service.readWorkspaceSettings(req.tenant.firmId, req.firm);
      const cookies = req.cookies || parseCookies(req.headers?.cookie);
      const csrfToken = cookies[CSRF_COOKIE] || generateCsrfToken();
      return res.json({
        authenticated: true,
        user: {
          id: req.user.id,
          username: req.user.username,
          role: req.user.role,
          firmId: req.user.firmId,
          displayName: req.user.displayName,
        },
        firm: {
          id: req.firm.id,
          name: req.firm.name,
          timezone: settings.timezone || "Asia/Kolkata",
          status: req.firm.status,
        },
        csrfToken,
        permissions: getRolePermissions(req.user.role),
      });
    }),
  );

  router.post(
    "/auth/logout",
    (req, res, next) => {
      getRequestId(req);
      const cookies = parseCookies(req.headers?.cookie);
      req.cookies = cookies;
      const bearer = readBearer(req);
      if (bearer !== null) {
        const access = bearer ? verifyToken(bearer, tokenSecret) : null;
        if (!access || access.type !== "access") {
          return sendCrmError(req, res, 401, "AUTH_REQUIRED", "Invalid or expired bearer token.");
        }
        req.authSource = "bearer";
        req.bearerVerified = true;
        req.verifiedBearerAccess = access;
      } else {
        req.authSource = (cookies[ACCESS_COOKIE] || cookies[REFRESH_COOKIE]) ? "cookie" : null;
        req.bearerVerified = false;
      }
      return requireCsrf(req, res, next);
    },
    handleAsync(async (req, res) => {
      if (!requireReadyDb(req, res)) return;
      const cookies = req.cookies || parseCookies(req.headers?.cookie);
      const accessRaw = req.authSource === "bearer" ? readBearer(req) : cookies[ACCESS_COOKIE];
      const refreshRaw = req.authSource === "bearer" ? req.body?.refreshToken : (cookies[REFRESH_COOKIE] || req.body?.refreshToken);
      const access = req.verifiedBearerAccess || verifyToken(accessRaw, tokenSecret);
      const refresh = verifyToken(refreshRaw, refreshSecret);
      const accessScope = access?.type === "access" ? sessionScope(access) : null;
      const refreshScope = refresh?.type === "refresh" ? sessionScope(refresh) : null;
      if (
        accessScope &&
        refreshScope &&
        (accessScope.id !== refreshScope.id ||
          accessScope.userId !== refreshScope.userId ||
          accessScope.firmId !== refreshScope.firmId)
      ) {
        return sendCrmError(req, res, 400, "SESSION_MISMATCH", "Logout credentials refer to different sessions.");
      }
      const scope = refreshScope ?? accessScope;
      if (!scope) {
        return sendCrmError(req, res, 401, "AUTH_REQUIRED", "Logout requires an active credential.");
      }
      const sessionsCol = dbManager.getCollection("sessions");
      if (await revokeSessionFamily(sessionsCol, scope, "logout")) {
        if (auditLogger) {
          await auditLogger.log({
            firmId: scope.firmId,
            actorId: scope.userId,
            action: "crm.auth.logout",
            entityType: "SECURITY_EVENT",
            metadata: { sessionFamilyId: scope.id },
          });
        }
      }
      clearSessionCookies(req, res);
      return res.json({ ok: true });
    }),
  );

  // All routes below require authenticated active session + firm + CSRF (for cookie auth)
  router.use(requireCrmSession, requireCsrf);

  // Workspace Settings
  router.get(
    "/workspace/settings",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const settings = await service.readWorkspaceSettings(req.tenant.firmId, req.firm);
      res.json({ settings });
    }),
  );

  router.patch(
    "/workspace/settings",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const result = await service.updateWorkspaceSettings(req, req.body);
      res.json(result);
    }),
  );

  // Today & Calendar
  router.get(
    "/today",
    requireCrmPermission(PERMISSIONS.TASKS_READ),
    handleAsync(async (req, res) => {
      const result = await service.getToday(req, req.query);
      res.json(result);
    }),
  );

  router.get(
    "/calendar",
    requireCrmPermission(PERMISSIONS.TASKS_READ),
    handleAsync(async (req, res) => {
      const result = await service.getCalendar(req, req.query);
      res.json(result);
    }),
  );

  // Tasks
  router.get(
    "/tasks",
    requireCrmPermission(PERMISSIONS.TASKS_READ),
    handleAsync(async (req, res) => {
      const result = await service.listTasks(req, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/tasks",
    requireCrmPermission(PERMISSIONS.TASKS_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/clients/${req.params.id}/tasks`, async () => ({
        statusCode: 201,
        responseBody: await service.createTask(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.get(
    "/tasks/:id",
    requireCrmPermission(PERMISSIONS.TASKS_READ),
    handleAsync(async (req, res) => {
      const result = await service.getTask(req, req.params.id);
      res.json(result);
    }),
  );

  for (const [suffix, actionKind] of [
    ["start", "START"],
    ["complete", "COMPLETE"],
    ["snooze", "SNOOZE"],
    ["reschedule", "RESCHEDULE"],
    ["block", "BLOCK"],
    ["cancel", "CANCEL"],
    ["reopen", "REOPEN"],
  ]) {
    router.post(
      `/tasks/:id/${suffix}`,
      requireCrmPermission(PERMISSIONS.TASKS_WRITE),
      handleAsync(async (req, res) => {
        const out = await service.runIdempotent(req, `/tasks/${req.params.id}/${suffix}`, async () => ({
          statusCode: 200,
          responseBody: await service.transitionTask(req, req.params.id, actionKind, req.body),
        }));
        res.status(out.statusCode).json(out.responseBody);
      }),
    );
  }

  // Clients, Timeline & Interactions
  router.get(
    "/clients",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.listClients(req, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/clients",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, "/clients", async () => ({
        statusCode: 201,
        responseBody: await service.createClient(req, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.get(
    "/clients/:id",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.getClientDetail(req, req.params.id);
      const linksCol = dbManager.getCollection("crmPortfolioLinks");
      let portfolioLinks = Array.isArray(result.portfolioLinks) ? result.portfolioLinks : [];
      if (!Array.isArray(result.portfolioLinks) && linksCol) {
        portfolioLinks = await linksCol
          .find({ firmId: req.tenant.firmId, crmClientId: req.params.id }, { projection: { _id: 0 } })
          .sort({ linkedAt: -1 })
          .toArray();
      }
      if (portfolioLinks.length > 0) {
        const events = Array.isArray(result.financialEvents) ? result.financialEvents : [];
        const eventsCountByLink = new Map();
        for (const ev of events) {
          if (ev.linkId && ev.status !== "CANCELLED") {
            eventsCountByLink.set(ev.linkId, (eventsCountByLink.get(ev.linkId) || 0) + 1);
          }
        }
        portfolioLinks = portfolioLinks.map((link) => ({
          ...link,
          eventsCount: eventsCountByLink.get(link.id) || 0,
        }));
      }
      res.json({ ...result, portfolioLinks });
    }),
  );

  router.patch(
    "/clients/:id",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.updateClient(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/archive",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.archiveClient(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/restore",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.restoreClient(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.get(
    "/clients/:id/timeline",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.getClientTimeline(req, req.params.id, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/interactions",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/clients/${req.params.id}/interactions`, async () => ({
        statusCode: 201,
        responseBody: await service.logInteraction(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  // Onboarding
  router.post(
    "/clients/:id/onboarding",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/clients/${req.params.id}/onboarding`, async () => ({
        statusCode: 201,
        responseBody: await service.createOnboardingCase(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.get(
    "/clients/:id/onboarding",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.listOnboardingCases(req, req.params.id);
      res.json(result);
    }),
  );

  router.get(
    "/onboarding",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.listOnboardingCases(req);
      res.json(result);
    }),
  );

  router.patch(
    "/onboarding/:id/steps/:stepKey",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.updateOnboardingStep(req, req.params.id, req.params.stepKey, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/onboarding/:id/transition",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.transitionOnboardingCase(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  // Opportunities
  router.get(
    "/opportunities",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.listOpportunities(req, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/opportunities",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/clients/${req.params.id}/opportunities`, async () => ({
        statusCode: 201,
        responseBody: await service.createOpportunity(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.patch(
    "/opportunities/:id",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.updateOpportunity(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/opportunities/:id/transition",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/opportunities/${req.params.id}/transition`, async () => ({
        statusCode: 200,
        responseBody: await service.transitionOpportunity(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  // Financial Events
  router.get(
    "/financial-events",
    requireCrmPermission(PERMISSIONS.TASKS_READ),
    handleAsync(async (req, res) => {
      const result = await service.listFinancialEvents(req, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/financial-events",
    requireCrmPermission(PERMISSIONS.TASKS_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/clients/${req.params.id}/financial-events`, async () => ({
        statusCode: 201,
        responseBody: await service.createFinancialEvent(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.patch(
    "/financial-events/:id",
    requireCrmPermission(PERMISSIONS.TASKS_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.updateFinancialEvent(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/financial-events/:id/cancel",
    requireCrmPermission(PERMISSIONS.TASKS_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.cancelFinancialEvent(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  // CSV Imports
  router.post(
    "/imports",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.createImportJob(req, req.body);
      res.status(201).json(result);
    }),
  );

  router.get(
    "/imports/:id",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await service.getImportJob(req, req.params.id);
      res.json(result);
    }),
  );

  router.post(
    "/imports/:id/preview",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.previewImportJob(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/imports/:id/commit",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const result = await service.commitImportJob(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  // Reports, Exports & Audit
  router.get(
    "/reports/workload",
    requireCrmPermission(PERMISSIONS.REPORTS_READ),
    handleAsync(async (req, res) => {
      const result = await service.getWorkloadReport(req);
      res.json(result);
    }),
  );

  router.get(
    "/reports/pipeline",
    requireCrmPermission(PERMISSIONS.REPORTS_READ),
    handleAsync(async (req, res) => {
      const result = await service.getPipelineReport(req);
      res.json(result);
    }),
  );

  router.get(
    "/reports/maturities",
    requireCrmPermission(PERMISSIONS.REPORTS_READ),
    handleAsync(async (req, res) => {
      const result = await service.getMaturitiesReport(req, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/exports",
    requireCrmPermission(PERMISSIONS.CRM_EXPORT),
    handleAsync(async (req, res) => {
      const exported = await service.createExport(req, req.body);
      const accept = String(req.headers?.accept || "").toLowerCase();
      if (accept === "text/csv" || req.query?.raw === "1") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
        return res.status(200).send(exported.csv);
      }
      return res.json({
        filename: exported.filename,
        contentType: "text/csv",
        csv: exported.csv,
        rowCount: exported.rowCount,
      });
    }),
  );

  router.get(
    "/audit",
    requireCrmPermission(PERMISSIONS.AUDIT_READ),
    handleAsync(async (req, res) => {
      const result = await service.getAuditLogs(req, req.query);
      res.json(result);
    }),
  );

  router.use(
    "/",
    createCrmIntegrationRouter({
      integrationService,
      service,
      requireCrmPermission,
      handleAsync,
    }),
  );

  router.use(
    "/",
    createCrmPhase3Router({
      phase3Service,
      service,
      requireCrmPermission,
      handleAsync,
    }),
  );

  return router;
}

module.exports = { createCrmRouter };
