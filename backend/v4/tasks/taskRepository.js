function createTaskRepository(getCollection) {
  function collection() {
    const tasks = getCollection();
    if (!tasks) {
      throw Object.assign(new Error("Task storage is unavailable"), { status: 503 });
    }
    return tasks;
  }

  return {
    list(tenantId, filters) {
      return collection().find({ tenantId, ...filters }, { projection: { _id: 0, revision: 0 } })
        .sort({ createdAt: -1 }).toArray();
    },
    get(tenantId, taskId) {
      return collection().findOne({ tenantId, taskId }, { projection: { _id: 0 } });
    },
    async create(task) {
      try {
        await collection().insertOne({ ...task, revision: 0 }, { ignoreUndefined: true });
        return true;
      } catch (error) {
        if (error.code === 11000) return false;
        throw error;
      }
    },
    async replace(task, revision) {
      const { tenantId, taskId } = task;
      const result = await collection().replaceOne(
        { tenantId, taskId, revision },
        { ...task, revision: revision + 1 },
        { ignoreUndefined: true }
      );
      return result.matchedCount === 1;
    },
  };
}

module.exports = { createTaskRepository };
