function createWorkflowRepository(getCollection, { idField, sortField, versionField, initialVersion }) {
  function collection() {
    const records = getCollection();
    if (!records) throw Object.assign(new Error("Workflow storage is unavailable."), { status: 503 });
    return records;
  }

  return {
    list(tenantId, filters) {
      return collection().find({ ...filters, tenantId }, { projection: { _id: 0 } })
        .sort({ [sortField]: -1 }).toArray();
    },
    get(tenantId, id) {
      return collection().findOne({ tenantId, [idField]: id }, { projection: { _id: 0 } });
    },
    async create(record) {
      try {
        await collection().insertOne({ ...record, [versionField]: initialVersion }, { ignoreUndefined: true });
        return true;
      } catch (error) {
        if (error.code === 11000) return false;
        throw error;
      }
    },
    async replace(record, version) {
      const result = await collection().replaceOne(
        { tenantId: record.tenantId, [idField]: record[idField], [versionField]: version },
        { ...record, [versionField]: version + 1 },
        { ignoreUndefined: true },
      );
      return result.matchedCount === 1;
    },
  };
}

module.exports = { createWorkflowRepository };
