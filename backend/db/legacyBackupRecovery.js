const { createHash } = require("node:crypto");
const { saveBackup } = require("./syncBackups");

const validLegacyOwnerId = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const validSourceDigest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const digest = ciphertext => createHash("sha256").update(ciphertext).digest("hex");
const MAX_BACKUP_BYTES = 4 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function isAuthenticatedBackup(ciphertext) {
  if (typeof ciphertext !== "string" || Buffer.byteLength(ciphertext, "utf8") > MAX_BACKUP_BYTES ||
      !ciphertext.startsWith("AA2.") || !BASE64.test(ciphertext.slice(4))) return false;
  try {
    const envelope = JSON.parse(Buffer.from(ciphertext.slice(4), "base64").toString("utf8"));
    return envelope?.v === 2 && envelope.iter === 100000 &&
      typeof envelope.salt === "string" && /^[a-f0-9]{32}$/i.test(envelope.salt) &&
      typeof envelope.iv === "string" && /^[a-f0-9]{32}$/i.test(envelope.iv) &&
      typeof envelope.mac === "string" && /^[a-f0-9]{64}$/.test(envelope.mac) &&
      typeof envelope.ct === "string" && BASE64.test(envelope.ct) && envelope.ct.length % 4 === 0;
  } catch {
    return false;
  }
}

async function findLegacyBackup(collection, { user, legacyOwnerId, environment }, session) {
  if (!validLegacyOwnerId(legacyOwnerId) || legacyOwnerId === user.id) return null;
  // Only the recorded uploader in the original firm can recover this row.
  // Knowing the old PIN-derived ID alone never grants access.
  const legacy = await collection.findOne({
    firmId: user.firmId, ownerId: legacyOwnerId, updatedById: user.id,
    provenance: "client-encrypted-sync", environment,
    revision: { $exists: false },
  }, { session, projection: { _id: 0, ciphertext: 1 } });
  if (typeof legacy?.ciphertext !== "string" || !legacy.ciphertext ||
      Buffer.byteLength(legacy.ciphertext, "utf8") > MAX_BACKUP_BYTES) return null;
  return { ciphertext: legacy.ciphertext, sourceDigest: digest(legacy.ciphertext) };
}

async function migrateLegacyBackup(collection, input, session) {
  const { user, ciphertext, sourceDigest, environment } = input;
  const source = await findLegacyBackup(collection, input, session);
  if (!source) return { kind: "unavailable" };
  if (source.sourceDigest !== sourceDigest) return { kind: "changed" };
  const scope = { firmId: user.firmId, ownerId: user.id };
  const existing = await collection.findOne(scope, { session, projection: {
    revision: 1, updatedAt: 1, legacyRecovery: 1,
  } });
  if (existing) {
    const replayed = existing.revision === 1 && existing.legacyRecovery?.sourceDigest === sourceDigest &&
      existing.legacyRecovery?.destinationDigest === digest(ciphertext);
    return replayed
      ? { kind: "replayed", saved: { ownerId: user.id, revision: 1, updatedAt: existing.updatedAt } }
      : { kind: "existing" };
  }
  const saved = await saveBackup(collection, { user, ciphertext, expectedRevision: 0, environment }, session);
  if (!saved) return { kind: "existing" };
  const updated = await collection.updateOne({ ...scope, revision: saved.revision }, { $set: {
    legacyRecovery: { sourceDigest, destinationDigest: digest(ciphertext) },
  } }, { session });
  if (updated.matchedCount !== 1) throw new Error("Could not verify the migrated account backup.");
  return { kind: "migrated", saved };
}

module.exports = { validLegacyOwnerId, validSourceDigest, isAuthenticatedBackup, findLegacyBackup, migrateLegacyBackup };
