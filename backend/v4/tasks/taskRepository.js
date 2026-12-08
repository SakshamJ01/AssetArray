const { createWorkflowRepository } = require("../workflowRepository");

function createTaskRepository(getCollection, commit) {
  return createWorkflowRepository(getCollection, {
    idField: "taskId",
    sortField: "createdAt",
    versionField: "revision",
    initialVersion: 0,
    listProjection: { _id: 0, revision: 0, reminderLinkId: 0, reminderSourceCancelled: 0 },
    commit,
  });
}

module.exports = { createTaskRepository };
