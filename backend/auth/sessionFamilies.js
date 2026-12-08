const { createHash, randomUUID } = require("node:crypto");
const { normalizeRole } = require("./rbac");
const { isRefreshSessionUsable, signToken } = require("./crypto");

const REFRESH_RETRY_MS = 30_000;

function sessionScope(payload) {
  if (!payload || typeof payload.sub !== "string" || !payload.sub ||
      typeof payload.firmId !== "string" || !payload.firmId ||
      typeof payload.tokenVersion !== "string" || !payload.tokenVersion ||
      (payload.familyId !== undefined && (typeof payload.familyId !== "string" || !payload.familyId))) return null;
  return { id: payload.familyId ?? payload.tokenVersion, userId: payload.sub, firmId: payload.firmId };
}

function isCurrentSession(session, version, now) {
  return isRefreshSessionUsable(session, now) && (session.currentId ?? session.id) === version;
}

function createSessionFamily(user, refreshSeconds, accessSeconds, now = Date.now()) {
  const id = randomUUID();
  return {
    id, currentId: id, userId: user.id, firmId: user.firmId,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + refreshSeconds * 1000).toISOString(),
    accessExpiresAt: accessExpiry(now, accessSeconds, now + refreshSeconds * 1000),
    issuedRole: normalizeRole(user.role), issuedUsername: user.username,
    revoked: false,
  };
}

function accessExpiry(now, seconds, deadline) {
  return Math.min(Math.floor(now / 1000) + seconds, Math.floor(deadline / 1000));
}

function signFamilyTokens(session, accessSecret, refreshSecret, now = Date.now()) {
  const claims = { sub: session.userId, username: session.issuedUsername, role: session.issuedRole,
    firmId: session.firmId, tokenVersion: session.currentId, familyId: session.id };
  const refreshExpiry = Math.floor(Date.parse(session.expiresAt) / 1000);
  return {
    accessToken: signToken({ ...claims, type: "access" }, accessSecret, 0, session.accessExpiresAt),
    refreshToken: signToken({ ...claims, type: "refresh" }, refreshSecret, 0, refreshExpiry),
    expiresIn: Math.max(0, session.accessExpiresAt - Math.floor(now / 1000)),
  };
}

async function revokeSessionFamily(collection, scope, reason, now = Date.now()) {
  const result = await collection.updateOne({ ...scope, revoked: false }, {
    $set: { revoked: true, revokedAt: new Date(now).toISOString(), revokedReason: reason },
    $unset: { previousRequestHash: "", retryUntil: "" },
  });
  return result.modifiedCount === 1;
}

async function rotateSessionFamily(collection, scope, version, requestId, user, accessSeconds) {
  const requestHash = requestId ? createHash("sha256").update(requestId).digest("hex") : null;
  const role = normalizeRole(user.role);
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = Date.now();
    const family = await collection.findOne(scope);
    if (!isRefreshSessionUsable(family, now)) return { kind: "inactive" };

    if (!isCurrentSession(family, version, now)) {
      if (family.previousId === version && requestHash && family.previousRequestHash === requestHash &&
          now <= family.retryUntil && family.issuedRole === role && family.issuedUsername === user.username &&
          now < family.accessExpiresAt * 1000) {
        return { kind: "retried", family };
      }
      await revokeSessionFamily(collection, scope, "refresh_reuse", now);
      return { kind: "reuse" };
    }

    const change = {
      currentId: randomUUID(), previousId: version, previousRequestHash: requestHash,
      retryUntil: now + REFRESH_RETRY_MS, accessExpiresAt: accessExpiry(now, accessSeconds, Date.parse(family.expiresAt)),
      issuedRole: role, issuedUsername: user.username,
    };
    const compare = family.currentId === undefined
      ? { currentId: { $exists: false } }
      : { currentId: version };
    const result = await collection.updateOne({ ...scope, ...compare, revoked: false }, { $set: change });
    if (result.modifiedCount === 1) return { kind: "rotated", family: { ...family, ...change } };
  }
  return { kind: "busy" };
}

module.exports = { sessionScope, isCurrentSession, createSessionFamily, signFamilyTokens, revokeSessionFamily, rotateSessionFamily };
