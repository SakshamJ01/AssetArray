async function saveBackup(collection, { user, ciphertext, expectedRevision, environment }) {
  const scope = { firmId: user.firmId, ownerId: user.id };
  const revision = expectedRevision + 1;
  const updatedAt = new Date().toISOString();
  // Older rows first become writable as revision 1 after a device reads them.
  const selector = expectedRevision === 1
    ? { ...scope, $or: [{ revision: 1 }, { revision: 0 }, { revision: { $exists: false } }] }
    : { ...scope, revision: expectedRevision };
  try {
    const result = await collection.updateOne(selector, {
      $set: {
        ...scope, revision, ciphertext, updatedAt, environment,
        updatedById: user.id, provenance: "client-encrypted-sync",
      },
    }, { upsert: expectedRevision === 0 });
    if (!result.matchedCount && !result.upsertedCount) return null;
    return { ownerId: user.id, revision, updatedAt };
  } catch (error) {
    // A competing initial write can win the unique firm/owner insert.
    if (error.code === 11000) return null;
    throw error;
  }
}

module.exports = { saveBackup };
