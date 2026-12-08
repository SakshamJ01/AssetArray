function createAuditedTransaction({ getClient, audit }) {
  return async function commit(mutation, describeEvent) {
    const client = getClient();
    if (!client) {
      throw Object.assign(new Error("This operation requires a transaction-capable database."), { status: 503 });
    }

    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return await client.withSession(session => session.withTransaction(async () => {
          const result = await mutation(session);
          if (result) await audit.logRequired(describeEvent(result), session);
          return result;
        }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, timeoutMS: 5000 }));
      } catch (error) {
        // A nontransactional audit writer can claim the same sequence first.
        // Restart the whole transaction with a fresh snapshot in that case.
        if (error.code === 11000 && error.keyPattern?.sequence) continue;
        if (error.code === 20) {
          throw Object.assign(new Error("This operation requires a transaction-capable database."), { status: 503 });
        }
        throw error;
      }
    }
    throw Object.assign(new Error("Audit storage is busy. Retry shortly."), { status: 503 });
  };
}

module.exports = { createAuditedTransaction };
