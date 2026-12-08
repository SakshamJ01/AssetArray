const { createClientAccess } = require("../backend/auth/clientAccess");
const { createImportService } = require("../backend/v4/ingestion/importService");

const user = { id: "advisor-1", role: "ADVISOR", firmId: "firm-1" };

test("household access includes client records that link back to the household", async () => {
  const clients = {
    find: jest.fn(() => ({
      toArray: async () => [
        { id: "allowed", assignedUserIds: [user.id] },
        { id: "unassigned", householdId: "mixed", assignedUserIds: [] },
      ],
    })),
  };
  const access = createClientAccess({ getCollection: () => clients });
  const allowed = { id: "full-access", memberClientIds: ["allowed"] };
  const mixed = { id: "mixed", memberClientIds: ["allowed"] };
  const unresolved = { id: "legacy", primaryClientId: "unknown" };
  await expect(access.filterHouseholds({ user, tenant: { firmId: user.firmId } }, [allowed, mixed, unresolved]))
    .resolves.toEqual([allowed]);
});

test("retrying a completed import still authorizes the saved job inside the transaction", async () => {
  const session = {};
  const job = { jobId: "saved-import", clientId: "former-client", status: "COMPLETED" };
  const jobs = { findOne: jest.fn(async () => job) };
  const access = {
    checkExisting: jest.fn(async () => { throw Object.assign(new Error("Ingestion job not found."), { status: 404 }); }),
  };
  const commit = (mutation: (session: object) => Promise<unknown>) => mutation(session);
  const imports = createImportService({ getDb: () => ({ jobs }), access, commit });

  await expect(imports.apply(user, job.jobId)).rejects.toMatchObject({ status: 404 });
  expect(jobs.findOne).toHaveBeenCalledTimes(1);
  expect(access.checkExisting).toHaveBeenCalledWith({ user, tenant: { firmId: user.firmId } }, job, session, "Ingestion job not found.");
});
