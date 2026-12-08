async function saveBackup(collection, { user, ciphertext, expectedRevision, environment }, session) {
  const scope = { firmId: user.firmId, ownerId: user.id };
  const revision = expectedRevision + 1;
  const updatedAt = new Date().toISOString();
  // Older rows first become writable as revision 1 after a device reads them.
  const selector = expectedRevision === 1
    ? { ...scope, $or: [{ revision: 1 }, { revision: 0 }, { revision: { $exists: false } }] }
    : { ...scope, revision: expectedRevision };
  try {
    const result = await collection.updateOne(selector, [{
      $set: {
        previous: {
          $cond: [
            { $eq: [{ $type: "$ciphertext" }, "string"] },
            {
              ciphertext: "$ciphertext",
              revision: { $cond: [{ $gt: ["$revision", 0] }, "$revision", 1] },
              updatedAt: { $ifNull: ["$updatedAt", null] },
              environment: { $ifNull: ["$environment", null] },
            },
            "$$REMOVE",
          ],
        },
        ownerId: { $literal: scope.ownerId },
        firmId: { $literal: scope.firmId },
        revision,
        ciphertext: { $literal: ciphertext },
        updatedAt,
        environment: { $literal: environment },
        updatedById: { $literal: user.id },
        provenance: "client-encrypted-sync",
      },
    }], { upsert: expectedRevision === 0, session });
    if (!result.matchedCount && !result.upsertedCount) return null;
    return { ownerId: user.id, revision, updatedAt };
  } catch (error) {
    // A competing initial write can win the unique firm/owner insert.
    if (!session && error.code === 11000) return null;
    throw error;
  }
}

module.exports = { saveBackup };
