const crypto = require("node:crypto");
const { safeEqual, verifyToken } = require("./crypto");
const { sessionScope, isCurrentSession } = require("./sessionFamilies");
const { normalizeRole } = require("./rbac");
const { DEFAULT_FIRM_ID } = require("../db/migration");

const ACCESS_COOKIE = "aa_desk_access";
const REFRESH_COOKIE = "aa_desk_refresh";
const CSRF_COOKIE = "aa_desk_csrf";
const STATE_CHANGING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function getRequestId(req) {
  if (req.requestId) return req.requestId;
  const incoming = req.headers?.["x-request-id"];
  const valid = typeof incoming === "string" && /^[a-zA-Z0-9._-]{4,128}$/.test(incoming.trim());
  req.requestId = valid ? incoming.trim() : crypto.randomUUID();
  return req.requestId;
}

function sendCrmError(req, res, status, code, message, fieldErrors) {
  const requestId = getRequestId(req);
  res.setHeader("X-Request-Id", requestId);
  const body = {
    code,
    error: message,
    message,
    requestId,
  };
  if (fieldErrors && Object.keys(fieldErrors).length > 0) {
    body.fieldErrors = fieldErrors;
  }
  return res.status(status).json(body);
}

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== "string" || !header.trim()) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function readBearer(req) {
  const header = req.headers?.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : null;
}

function isHttpsRequest(req) {
  if (process.env.NODE_ENV === "production") return true;
  if (req.secure) return true;
  const proto = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

function resolveCookiePolicy(req) {
  const sameSiteEnv = String(process.env.COOKIE_SAME_SITE || "lax").trim().toLowerCase();
  const sameSite = sameSiteEnv === "none" ? "None" : "Lax";
  const secure = isHttpsRequest(req) || sameSite === "None";
  return { sameSite, secure };
}

function serializeCookie(name, value, { httpOnly = false, path = "/", maxAgeSeconds, expires, sameSite = "Lax", secure = false } = {}) {
  const parts = [`${name}=${encodeURIComponent(value ?? "")}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (Number.isInteger(maxAgeSeconds)) parts.push(`Max-Age=${maxAgeSeconds}`);
  if (expires instanceof Date) parts.push(`Expires=${expires.toUTCString()}`);
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function appendSetCookies(res, cookieStrings) {
  const existing = res.getHeader("Set-Cookie");
  const list = Array.isArray(existing) ? existing : existing ? [String(existing)] : [];
  res.setHeader("Set-Cookie", [...list, ...cookieStrings]);
}

function generateCsrfToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function setSessionCookies(req, res, { accessToken, refreshToken, accessTtlSeconds, refreshTtlSeconds, csrfToken }) {
  const { sameSite, secure } = resolveCookiePolicy(req);
  const csrf = csrfToken || generateCsrfToken();
  appendSetCookies(res, [
    serializeCookie(ACCESS_COOKIE, accessToken, {
      httpOnly: true,
      path: "/",
      maxAgeSeconds: accessTtlSeconds,
      sameSite,
      secure,
    }),
    serializeCookie(REFRESH_COOKIE, refreshToken, {
      httpOnly: true,
      path: "/api/crm/v1/auth",
      maxAgeSeconds: refreshTtlSeconds,
      sameSite,
      secure,
    }),
    serializeCookie(CSRF_COOKIE, csrf, {
      httpOnly: false,
      path: "/",
      maxAgeSeconds: refreshTtlSeconds,
      sameSite,
      secure,
    }),
  ]);
  return csrf;
}

function clearSessionCookies(req, res) {
  const { sameSite, secure } = resolveCookiePolicy(req);
  const expired = new Date(0);
  appendSetCookies(res, [
    serializeCookie(ACCESS_COOKIE, "", {
      httpOnly: true,
      path: "/",
      maxAgeSeconds: 0,
      expires: expired,
      sameSite,
      secure,
    }),
    serializeCookie(REFRESH_COOKIE, "", {
      httpOnly: true,
      path: "/api/crm/v1/auth",
      maxAgeSeconds: 0,
      expires: expired,
      sameSite,
      secure,
    }),
    serializeCookie(CSRF_COOKIE, "", {
      httpOnly: false,
      path: "/",
      maxAgeSeconds: 0,
      expires: expired,
      sameSite,
      secure,
    }),
  ]);
}

function activeSessionUser(user) {
  return user?.active === true && (!user.status || user.status === "ACTIVE") && Boolean(normalizeRole(user.role));
}

function requireCsrf(req, res, next) {
  if (!STATE_CHANGING_METHODS.has(String(req.method || "").toUpperCase())) {
    return next();
  }
  const bearer = readBearer(req);
  if (bearer && req.authSource === "bearer" && req.bearerVerified === true) {
    return next();
  }
  const cookies = req.cookies || parseCookies(req.headers?.cookie);
  const usesCookieAuth = req.authSource === "cookie" || Boolean(cookies[ACCESS_COOKIE] || cookies[REFRESH_COOKIE]);
  if (!usesCookieAuth) {
    return next();
  }
  const cookieCsrf = cookies[CSRF_COOKIE];
  const headerCsrf = req.headers?.["x-csrf-token"];
  if (typeof cookieCsrf !== "string" || !cookieCsrf || typeof headerCsrf !== "string" || !headerCsrf ||
      !safeEqual(cookieCsrf, headerCsrf)) {
    return sendCrmError(req, res, 403, "CSRF_INVALID", "Missing or invalid CSRF token.");
  }
  return next();
}

function createRequireCrmSession({ dbManager, tokenSecret, authRequired = true, isDbReady = () => true }) {
  return async function requireCrmSession(req, res, next) {
    getRequestId(req);
    const cookies = parseCookies(req.headers?.cookie);
    req.cookies = cookies;
    const bearer = readBearer(req);
    const cookieAccess = cookies[ACCESS_COOKIE];

    if (!authRequired && process.env.NODE_ENV !== "production" && bearer === null && !cookieAccess) {
      req.authSource = "dev";
      req.bearerVerified = false;
      req.user = {
        id: "dev-owner",
        username: "dev-owner",
        displayName: "Dev Owner",
        email: null,
        role: "ADVISOR",
        firmId: DEFAULT_FIRM_ID,
      };
      req.tenant = { firmId: DEFAULT_FIRM_ID };
      req.firm = { id: DEFAULT_FIRM_ID, name: "Primary Advisory Practice", status: "ACTIVE" };
      return next();
    }

    let token = null;
    if (bearer !== null) {
      req.authSource = "bearer";
      req.bearerVerified = false;
      token = bearer;
      if (!token) {
        return sendCrmError(req, res, 401, "TOKEN_INVALID", "Invalid or expired access token.");
      }
    } else if (cookieAccess) {
      req.authSource = "cookie";
      req.bearerVerified = false;
      token = cookieAccess;
    } else {
      req.authSource = null;
      req.bearerVerified = false;
      return sendCrmError(req, res, 401, "AUTH_REQUIRED", "Authentication required.");
    }

    const payload = verifyToken(token, tokenSecret);
    if (!payload || payload.type !== "access") {
      return sendCrmError(req, res, 401, "TOKEN_INVALID", "Invalid or expired access token.");
    }
    if (req.authSource === "bearer") {
      req.bearerVerified = true;
    }

    const scope = sessionScope(payload);
    const role = normalizeRole(payload.role);
    if (!scope || !role) {
      return sendCrmError(req, res, 401, "TOKEN_CLAIMS_INVALID", "Incomplete or invalid identity claims.");
    }

    const sessionsCol = dbManager.getCollection("sessions");
    const usersCol = dbManager.getCollection("users");
    const firmsCol = dbManager.getCollection("firms");
    if (!isDbReady() || !sessionsCol || !usersCol || !firmsCol) {
      return sendCrmError(req, res, 503, "DB_UNAVAILABLE", "Session storage is unavailable.");
    }

    try {
      const [family, user, firm] = await Promise.all([
        sessionsCol.findOne(scope),
        usersCol.findOne({ id: scope.userId, firmId: scope.firmId, active: true }),
        firmsCol.findOne({ id: scope.firmId }),
      ]);

      if (!isCurrentSession(family, payload.tokenVersion, Date.now()) ||
          !activeSessionUser(user) ||
          normalizeRole(user.role) !== role) {
        return sendCrmError(req, res, 401, "SESSION_REVOKED", "Session is no longer active or permissions changed.");
      }

      if (!firm || firm.status !== "ACTIVE") {
        return sendCrmError(req, res, 403, "FIRM_INACTIVE", "Firm membership is suspended or inactive.");
      }

      req.user = {
        id: scope.userId,
        username: user.username,
        displayName: user.displayName || user.username,
        email: user.email || null,
        role,
        firmId: scope.firmId,
        sessionId: payload.tokenVersion,
        sessionFamilyId: scope.id,
      };
      req.tenant = { firmId: scope.firmId };
      req.firm = firm;
      return next();
    } catch {
      return sendCrmError(req, res, 503, "DB_UNAVAILABLE", "Session storage is unavailable.");
    }
  };
}

module.exports = {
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
};
