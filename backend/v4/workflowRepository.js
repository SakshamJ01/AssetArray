function createWorkflowRepository(getCollection, {
  idField, sortField, versionField, initialVersion, commit, listProjection = { _id: 0 },
}) {
  function collection() {
    const records = getCollection();
    if (!records) throw Object.assign(new Error("Workflow storage is unavailable."), { status: 503 });
    return records;
  }

  return {
    list(tenantId, filters) {
      return collection().find({ ...filters, tenantId }, { projection: listProjection })
        .sort({ [sortField]: -1 }).toArray();
    },
    get(tenantId, id) {
      return collection().findOne({ tenantId, [idField]: id }, { projection: { _id: 0 } });
    },
    async create(record, event) {
      try {
        const insert = async (session) => {
          await collection().insertOne({ ...record, [versionField]: initialVersion }, { ignoreUndefined: true, session });
          return true;
        };
        return await (commit ? commit(insert, () => event) : insert());
      } catch (error) {
        if (error.code === 11000 && error.keyPattern?.[idField]) return false;
        throw error;
      }
    },
    async replace(record, version, event) {
      const replace = async (session) => {
        const result = await collection().replaceOne(
          { tenantId: record.tenantId, [idField]: record[idField], [versionField]: version },
          { ...record, [versionField]: version + 1 },
          { ignoreUndefined: true, session },
        );
        return result.matchedCount === 1;
      };
      return commit ? commit(replace, () => event) : replace();
    },
  };
}

module.exports = { createWorkflowRepository };
