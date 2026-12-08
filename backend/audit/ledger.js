const { AuditModel } = require("./auditModel");

const CHAIN_VERSION = 2;
const hashPattern = /^[a-f0-9]{64}$/;
const identifierKeys = [
  "clientId", "portfolioId", "householdId", "jobId", "meetingId", "sessionFamilyId", "deliveryId",
  "priorOwner", "newOwner", "approvedBy", "decidedBy",
];
const enumKeys = [
  "status", "priorStatus", "newStatus", "priority", "source", "reportType", "decisionType",
  "resolution", "sentiment", "reasonCode", "publishedAt", "priorRole", "newRole",
];
const countKeys = ["revision", "committedVersion", "preparedCount", "discrepancyCount", "addedCount", "skippedCount", "limit", "candidateCount", "holdingsCount"];

function auditMetadata(value = {}) {
  const metadata = {};
  for (const key of identifierKeys) {
    if (typeof value[key] === "string" && value[key].length <= 200) metadata[key] = value[key];
  }
  for (const key of enumKeys) {
    if (typeof value[key] === "string" && /^[a-z0-9_.:-]{1,80}$/i.test(value[key])) metadata[key] = value[key];
  }
  for (const key of countKeys) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) metadata[key] = value[key];
  }
  if (typeof value.active === "boolean") metadata.active = value.active;
  for (const key of ["assignedUserIds", "editedFields"]) {
    if (Array.isArray(value[key]) && value[key].length <= 100 &&
        value[key].every(item => typeof item === "string" && /^[a-z0-9_.:-]{1,200}$/i.test(item))) {
      metadata[key] = value[key];
    }
  }
  if (value.recordCounts && typeof value.recordCounts === "object") {
    metadata.recordCounts = {};
    for (const key of ["totalRaw", "accepted", "rejected", "unmapped"]) {
      const count = value.recordCounts[key];
      if (Number.isSafeInteger(count) && count >= 0) metadata.recordCounts[key] = count;
    }
  }
  return metadata;
}

function makePersistedEvent({ firmId, actorId, actorRole, action, entityType, entityId, details, metadata }) {
  return AuditModel.createEvent({
    firmId, actorId, actorRole, action, entityType, entityId, metadata: auditMetadata({ ...details, ...metadata }),
  });
}

function publicAuditEvent(event) {
  const { id, firmId, actorId, actorRole, action, entityType, entityId, timestamp, chainVersion, sequence, prevHash, sha256Hash } = event;
  return { id, firmId, actorId, actorRole, action, entityType, entityId, timestamp, chainVersion, sequence, prevHash,
    sha256Hash, metadata: auditMetadata(event.metadata ?? {}) };
}

function matchesHead(checkpoint, lastEvent) {
  return checkpoint.sequence === (lastEvent?.sequence ?? 0) &&
    checkpoint.sha256Hash === (lastEvent?.sha256Hash ?? null);
}

function eventHashIsValid(event) {
  return Number.isSafeInteger(event.sequence) && event.sequence > 0 &&
    typeof event.sha256Hash === "string" && hashPattern.test(event.sha256Hash) &&
    AuditModel.computeSequencedHash(event) === event.sha256Hash;
}

async function verifyAuditLedger(events, heads, firmId, session) {
  const checkpoint = await heads.findOne({ _id: firmId }, { session });
  const unsequenced = await events.countDocuments({ firmId, chainVersion: { $ne: CHAIN_VERSION } }, { session });
  const cursor = events.find({ firmId, chainVersion: CHAIN_VERSION }, { session })
    .sort({ sequence: 1 }).limit(20_001);
  let last = null;
  try {
    for await (const event of cursor) {
      const expected = (last?.sequence ?? 0) + 1;
      if (expected > 20_000) return { status: "LIMIT_REACHED", checked: 20_000, unsequenced };
      if (event.sequence !== expected || event.prevHash !== (last?.sha256Hash ?? null) || !eventHashIsValid(event)) {
        return { status: "BROKEN", checked: expected - 1, firstInvalidSequence: expected, reason: "INVALID_EVENT", unsequenced };
      }
      last = event;
    }
  } finally {
    await cursor.close();
  }
  const checked = last?.sequence ?? 0;
  if (checkpoint && !matchesHead(checkpoint, last)) {
    return { status: "BROKEN", checked, reason: "CHECKPOINT_MISMATCH", unsequenced };
  }
  return { status: checkpoint ? "VERIFIED" : checked ? "UNANCHORED" : "NO_EVENTS", checked, unsequenced };
}

module.exports = { CHAIN_VERSION, makePersistedEvent, publicAuditEvent, matchesHead, eventHashIsValid, verifyAuditLedger };
