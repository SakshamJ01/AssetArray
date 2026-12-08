const { createAuditedTransaction } = require("../backend/db/auditedTransaction");

test("mutation and required audit share a transaction and errors propagate", async () => {
  const session = { withTransaction: (operation: () => Promise<unknown>) => operation() };
  const auditError = new Error("Audit rejected");
  const logRequired = jest.fn().mockRejectedValue(auditError);
  const mutation = jest.fn().mockResolvedValue({ revision: 1 });
  const event = { firmId: "firm-a", action: "SYNTHETIC" };
  const commit = createAuditedTransaction({
    getClient: () => ({ withSession: (operation: (value: typeof session) => Promise<unknown>) => operation(session) }),
    audit: { logRequired },
  });
  await expect(commit(mutation, () => event)).rejects.toBe(auditError);
  expect(mutation).toHaveBeenCalledWith(session);
  expect(logRequired).toHaveBeenCalledWith(event, session);
});

test("audit sequence collisions retry the entire transaction but no-op mutations add no audit event", async () => {
  const session = { withTransaction: (operation: () => Promise<unknown>) => operation() };
  const logRequired = jest.fn().mockRejectedValueOnce({ code: 11000, keyPattern: { sequence: 1 } });
  const mutation = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const commit = createAuditedTransaction({
    getClient: () => ({ withSession: (operation: (value: typeof session) => Promise<unknown>) => operation(session) }),
    audit: { logRequired },
  });
  await expect(commit(mutation, () => ({ firmId: "firm-a" }))).resolves.toBe(false);
  expect(mutation).toHaveBeenCalledTimes(2);
  expect(logRequired).toHaveBeenCalledTimes(1);
});

test("all audit events of one change are written in order in the same session", async () => {
  const session = { withTransaction: (operation: () => Promise<unknown>) => operation() };
  const logRequired = jest.fn().mockResolvedValue({});
  const commit = createAuditedTransaction({
    getClient: () => ({ withSession: (operation: (value: typeof session) => Promise<unknown>) => operation(session) }),
    audit: { logRequired },
  });
  const events = [
    { firmId: "firm-a", action: "TASK_COMPLETED" },
    { firmId: "firm-a", action: "TASK_ASSIGNED" },
  ];
  await expect(commit(async () => true, () => events)).resolves.toBe(true);
  expect(logRequired.mock.calls).toEqual(events.map(event => [event, session]));
  await expect(commit(async () => true, () => [])).rejects.toThrow(/requires a firm-scoped audit event/);
});
