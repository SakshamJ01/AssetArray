const { createClientRouter } = require("../backend/clients/clientRoutes");
const { createPortfolioRouter } = require("../backend/portfolios/portfolioRoutes");
const commit = (mutation: () => Promise<unknown>) => mutation();

function matches(doc: any, query: any) {
  if (!doc) return false;
  return Object.entries(query).every(([key, value]: [string, any]) => {
    if (value && typeof value === "object" && "$exists" in value) return (key in doc) === value.$exists;
    if (Array.isArray(doc[key])) return doc[key].includes(value);
    return doc[key] === value;
  });
}

function mockCollection(initial: any[] = []) {
  const documents = new Map(initial.map((doc) => [doc.id, { ...doc }]));
  return {
    documents,
    async findOne(query: any) {
      const doc = documents.get(query.id);
      return matches(doc, query) ? { ...doc } : null;
    },
    async insertOne(doc: any) {
      documents.set(doc.id, { ...doc });
      return { acknowledged: true };
    },
    async updateOne(query: any, update: any) {
      const doc = documents.get(query.id);
      if (!matches(doc, query)) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(doc, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

async function invoke(router: any, method: string, routePath: string, req: any) {
  const layer = router.stack.find((entry: any) => entry.route?.path === routePath && entry.route.methods[method]);
  if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${routePath}`);
  const result: { status: number; body?: any; headers?: Record<string, string> } = { status: 200 };
  const res = {
    set(name: string, value: string) { (result.headers ??= {})[name] = value; return this; },
    status(code: number) { result.status = code; return this; },
    json(body: any) { result.body = body; return this; },
    end() { return this; },
  };
  const handlers = layer.route.stack.map((entry: any) => entry.handle);
  const run = async (index: number): Promise<void> => {
    if (index >= handlers.length) return;
    let downstream: Promise<void> | undefined;
    await handlers[index](req, res, () => {
      downstream = run(index + 1);
    });
    if (downstream) await downstream;
  };
  await run(0);
  return result;
}

const request = (body: any = {}, params: any = {}) => ({
  user: { id: "advisor_test", username: "advisor_test", role: "ADVISOR", firmId: "firm_test" },
  tenant: { firmId: "firm_test" },
  body,
  params,
  query: {},
  ip: "127.0.0.1",
});

describe("Backend domain route validation and optimistic concurrency", () => {
  test("identity review projects only identity fields from the advisor's assigned clients in the current firm", async () => {
    const projection = { _id: 0, id: 1, name: 1, email: 1, phone: 1, version: 1 };
    const find = jest.fn((query, options) => {
      expect(query).toEqual({ firmId: "firm_test", assignedUserIds: "advisor_test" });
      expect(options).toEqual({ projection });
      return { toArray: async () => [{ id: "client_test", name: "Client" }] };
    });
    const findLinks = jest.fn((query) => {
      expect(query).toEqual({ firmId: "firm_test", userId: "advisor_test" });
      return { toArray: async () => [
        { id: "link_visible", deviceClientId: "a", clientId: "client_test" },
        { id: "link_hidden", deviceClientId: "b", clientId: "hidden" },
      ] };
    });
    const router = createClientRouter({ getCollection: (name: string) => ({ find: name === "clients" ? find : findLinks }) }, commit);
    const result = await invoke(router, "get", "/review/identities", request());
    expect(result).toEqual({
      status: 200, headers: { "Cache-Control": "no-store" },
      body: {
        clients: [{ id: "client_test", name: "Client", version: 0 }],
        links: [{ id: "link_visible", deviceClientId: "a", clientId: "client_test" },
          { id: "link_hidden", deviceClientId: "b", clientId: null }],
        canManageLinks: true,
      },
    });
    const denied = await invoke(router, "get", "/review/identities", {
      ...request(), user: { ...request().user, role: "INVESTOR" },
    });
    expect(denied.status).toBe(403);
    expect(find).toHaveBeenCalledTimes(1);
    expect(findLinks).toHaveBeenCalledTimes(1);
  });

  test("identity link needs a reviewed, assigned, current client and retries do not write a duplicate", async () => {
    const clients = mockCollection([{ id: "canonical", firmId: "firm_test", assignedUserIds: ["advisor_test"], version: 2 }]);
    const stored = new Map<string, any>();
    const links = {
      updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
      findOne: jest.fn(async (query) => Array.from(stored.values()).find(link => matches(link, query))),
      insertOne: jest.fn(async link => { stored.set(link.id, link); }),
      deleteOne: jest.fn(async query => {
        if (!matches(stored.get(query.id), query)) return { deletedCount: 0 };
        stored.delete(query.id);
        return { deletedCount: 1 };
      }),
    };
    const events: any[] = [];
    const audited = async (mutate: () => Promise<unknown>, describe: (written: unknown) => unknown) => {
      const written = await mutate();
      if (written) events.push(describe(written));
      return written;
    };
    const router = createClientRouter({ getCollection: (name: string) => name === "clients" ? clients : links }, audited);
    const route = "/review/links";
    const draft = { deviceClientId: "legacy", clientId: "canonical", expectedVersion: 2, reviewConfirmed: true };
    expect((await invoke(router, "post", route, request({ ...draft, reviewConfirmed: false }))).status).toBe(400);
    expect((await invoke(router, "post", route, request({ ...draft, clientId: "unassigned" }))).status).toBe(404);
    expect((await invoke(router, "post", route, request({ ...draft, expectedVersion: 1 }))).status).toBe(409);
    const created = await invoke(router, "post", route, request(draft));
    expect(created.status).toBe(201);
    expect((await invoke(router, "post", route, request(draft))).body).toEqual(created.body);
    expect(links.insertOne).toHaveBeenCalledTimes(1);
    const id = created.body.link.id;
    const user = { ...request().user, id: "another_advisor" };
    expect((await invoke(router, "delete", route + "/:id", { ...request({}, { id }), user })).status).toBe(204);
    expect(stored.has(id)).toBe(true);
    expect((await invoke(router, "delete", route + "/:id", request({}, { id }))).status).toBe(204);
    expect(stored.has(id)).toBe(false);
    expect(events.map(event => event.action)).toEqual(["CLIENT_IDENTITY_LINK_RECORDED", "CLIENT_IDENTITY_LINK_REMOVED"]);
  });

  test("client updates reject unknown fields and stale versions", async () => {
    const clients = mockCollection([{
      id: "client_test", firmId: "firm_test", name: "Before", email: null, phone: null,
      category: "HNI", riskProfile: "Moderate", riskProfileScore: 60, kycStatus: "PENDING",
      status: "Lead", version: 1, createdAt: "2025-01-01T00:00:00.000Z", updatedAt: "2025-01-01T00:00:00.000Z",
      assignedUserIds: ["advisor_test"],
    }]);
    const router = createClientRouter({ getCollection: () => clients }, commit);

    const unknown = await invoke(router, "patch", "/:id", request({ expectedVersion: 1, "profile.$set": { role: "ADMIN" } }, { id: "client_test" }));
    expect(unknown.status).toBe(400);
    expect(clients.documents.get("client_test").name).toBe("Before");

    const stale = await invoke(router, "patch", "/:id", request({ expectedVersion: 0, name: "Stale" }, { id: "client_test" }));
    expect(stale.status).toBe(409);

    const updated = await invoke(router, "patch", "/:id", request({ expectedVersion: 1, name: "After" }, { id: "client_test" }));
    expect(updated.status).toBe(200);
    expect(updated.body.client.name).toBe("After");
    expect(updated.body.client.version).toBe(2);
  });

  test("a writer cannot read, edit, or grant access to an unrelated same-firm client", async () => {
    const clients = mockCollection([{
      id: "client_test", firmId: "firm_test", name: "Protected", version: 1, assignedUserIds: ["second_advisor"],
    }]);
    const router = createClientRouter({ getCollection: () => clients }, commit);
    const params = { id: "client_test" };
    const found = await invoke(router, "get", "/:id", request({}, params));
    const missing = await invoke(router, "get", "/:id", request({}, { id: "missing" }));
    expect(found).toEqual(missing);
    expect(found.status).toBe(404);
    expect((await invoke(router, "patch", "/:id", request({ expectedVersion: 1, name: "Changed" }, params))).status).toBe(404);
    expect((await invoke(router, "put", "/:id/assignments", request({ expectedVersion: 1, userIds: ["advisor_test"] }, params))).status).toBe(403);
    expect(clients.documents.get("client_test")).toMatchObject({ name: "Protected", assignedUserIds: ["second_advisor"] });
  });

  test("portfolio creation requires a same-tenant client and holdings writes require explicit versioned arrays", async () => {
    const clients = mockCollection([{ id: "client_test", firmId: "firm_test", name: "Synthetic" }]);
    const portfolios = mockCollection([{
      id: "portfolio_test", firmId: "firm_test", clientId: "client_test", cashBalance: 0,
      holdings: [], version: 1, createdAt: "2025-01-01T00:00:00.000Z", updatedAt: "2025-01-01T00:00:00.000Z",
    }]);
    const router = createPortfolioRouter({
      getCollection: (name: string) => name === "clients" ? clients : portfolios,
    }, undefined, commit);

    const unlinked = await invoke(router, "post", "/", request({ clientId: "missing_client" }));
    expect(unlinked.status).toBe(400);

    const missingArray = await invoke(router, "put", "/:id/holdings", request({ expectedVersion: 1 }, { id: "portfolio_test" }));
    expect(missingArray.status).toBe(400);

    const stale = await invoke(router, "put", "/:id/holdings", request({ expectedVersion: 0, holdings: [] }, { id: "portfolio_test" }));
    expect(stale.status).toBe(409);

    const updated = await invoke(router, "put", "/:id/holdings", request({
      expectedVersion: 1,
      holdings: [{ id: "zero_holding", quantity: 0, currentValue: 0, investedValue: 0 }],
    }, { id: "portfolio_test" }));
    expect(updated.status).toBe(200);
    expect(updated.body.portfolio.version).toBe(2);
    expect(updated.body.portfolio.holdings[0].quantity).toBe(0);
  });
});
