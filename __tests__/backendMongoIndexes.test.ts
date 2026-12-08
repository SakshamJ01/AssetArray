const { DatabaseManager } = require("../backend/db/mongo");

describe("Database readiness and required indexes", () => {
  function managerWithCollections(createIndex: jest.Mock) {
    const manager = new DatabaseManager("mongodb://synthetic.invalid", "assetarray_test");
    const names = [
      "firms", "users", "sessions", "clients", "clientIdentityLinks", "portfolioEventProjections", "households", "portfolios", "sync",
      "broadcasts", "auditEvents", "legacyAudit", "aiResearch", "advisorTasks",
      "advisorActivity", "advisorDecisions", "workflowTasks", "workflowMeetings", "workflowDecisions", "workflowReports",
      "statementImports", "statementDiscrepancies", "rateLimits",
    ];
    manager.db = {} as any;
    manager.collections = Object.fromEntries(names.map((name) => [name, { createIndex }])) as any;
    return manager;
  }

  test("index creation errors fail the readiness gate instead of being swallowed", async () => {
    const createIndex = jest.fn(async (keys: any, options: any) => {
      if (keys.id === 1 && options?.unique) throw new Error("synthetic duplicate key");
      return "index";
    });
    const manager = managerWithCollections(createIndex);

    await expect(manager.ensureIndexes()).rejects.toThrow("synthetic duplicate key");
  });

  test("encrypted sync blobs have a unique tenant and owner key", async () => {
    const createIndex = jest.fn(async () => "index");
    const manager = managerWithCollections(createIndex);

    await manager.ensureIndexes();

    expect(createIndex).toHaveBeenCalledWith({ firmId: 1, ownerId: 1 }, { unique: true });
    expect(createIndex).toHaveBeenCalledWith({ tenantId: 1, taskId: 1 }, { unique: true });
    expect(createIndex).toHaveBeenCalledWith({ firmId: 1, createdAt: -1 });
    expect(createIndex).toHaveBeenCalledWith({ firmId: 1, userId: 1, deviceClientId: 1 }, { unique: true });
    expect(createIndex).toHaveBeenCalledWith({ firmId: 1, userId: 1, clientId: 1 }, { unique: true });
    expect(createIndex).toHaveBeenCalledWith({ firmId: 1, userId: 1, linkId: 1, sourceEventId: 1 }, { unique: true });
    expect(createIndex).toHaveBeenCalledWith(
      { firmId: 1, "identityImport.userId": 1, "identityImport.deviceClientId": 1 },
      { unique: true, partialFilterExpression: { "identityImport.deviceClientId": { $type: "string" } } },
    );
  });
});
