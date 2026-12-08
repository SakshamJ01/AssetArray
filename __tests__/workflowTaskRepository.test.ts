const { createTaskRepository } = require("../backend/v4/tasks/taskRepository");

test("new task repositories read shared storage with firm isolation and reject stale writes", async () => {
  const rows: Record<string, any> = {};
  const key = ({ tenantId, taskId }: any) => JSON.stringify([tenantId, taskId]);
  const collection = {
    async insertOne(task: any) {
      if (rows[key(task)]) throw Object.assign(new Error("duplicate"), { code: 11000, keyPattern: { taskId: 1 } });
      rows[key(task)] = structuredClone(task);
    },
    async findOne(filter: any) {
      return structuredClone(rows[key(filter)] ?? null);
    },
    async replaceOne(filter: any, task: any) {
      if (rows[key(filter)]?.revision !== filter.revision) return { matchedCount: 0 };
      rows[key(filter)] = structuredClone(task);
      return { matchedCount: 1 };
    },
  };
  const first = createTaskRepository(() => collection);
  const second = createTaskRepository(() => collection);
  const task = { tenantId: "firm_a", taskId: "same_id", status: "OPEN" };
  expect(await first.create(task)).toBe(true);
  expect(await second.create(task)).toBe(false);
  expect(await second.get("firm_a", task.taskId)).toMatchObject(task);
  expect(await second.get("firm_b", task.taskId)).toBeNull();
  expect(await second.create({ ...task, tenantId: "firm_b" })).toBe(true);
  expect(await second.replace({ ...task, status: "DONE" }, 0)).toBe(true);
  expect(await first.replace({ ...task, status: "CANCELLED" }, 0)).toBe(false);
  expect(await first.get("firm_b", task.taskId)).toMatchObject({ status: "OPEN" });
});

test("unavailable MongoDB does not fall back to ephemeral task writes", async () => {
  const repository = createTaskRepository(() => null);
  await expect(repository.create({ tenantId: "firm_a", taskId: "t" }))
    .rejects.toMatchObject({ status: 503 });
});
