import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import ts from "typescript";

const express = require(path.join(process.cwd(), "backend", "node_modules", "express"));
const { createCrmRouter } = require("../../backend/crm/crmRoutes");
const { AuditLogger } = require("../../backend/audit/auditLogger");
const { hashPassword, newPasswordSalt } = require("../../backend/auth/crypto");

function getByPath(obj: any, dotPath: string): unknown {
  const parts = dotPath.split(".");
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[p];
  }
  return cur;
}

function matchesFilter(doc: any, filter: Record<string, any> = {}): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === "$or") {
      if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (key === "$and") {
      if (!Array.isArray(cond) || !cond.every((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    const val = getByPath(doc, key);
    if (cond instanceof RegExp) {
      if (Array.isArray(val)) {
        if (!val.some((item) => cond.test(String(item)))) return false;
      } else if (!cond.test(String(val ?? ""))) {
        return false;
      }
      continue;
    }
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      const ops = Object.keys(cond);
      if (ops.some((k) => k.startsWith("$"))) {
        for (const op of ops) {
          const target = cond[op];
          if (op === "$in") {
            if (!Array.isArray(target) || !target.includes(val)) return false;
          } else if (op === "$ne") {
            if (val === target) return false;
          } else if (op === "$gt") {
            if (!((val as any) > target)) return false;
          } else if (op === "$gte") {
            if (!((val as any) >= target)) return false;
          } else if (op === "$lt") {
            if (!((val as any) < target)) return false;
          } else if (op === "$lte") {
            if (!((val as any) <= target)) return false;
          } else if (op === "$exists") {
            if (Boolean(val !== undefined) !== Boolean(target)) return false;
          }
        }
        continue;
      }
    }
    if (Array.isArray(val)) {
      if (!val.includes(cond)) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function applyUpdate(doc: Record<string, any>, update: Record<string, any>) {
  if (update.$set) {
    for (const [k, v] of Object.entries(update.$set)) {
      doc[k] = structuredClone(v);
    }
  }
  if (update.$unset) {
    for (const k of Object.keys(update.$unset)) {
      delete doc[k];
    }
  }
  if (update.$inc) {
    for (const [k, v] of Object.entries(update.$inc)) {
      doc[k] = (doc[k] || 0) + (v as number);
    }
  }
}

function makeCollection(name: string, uniqueKeys: string[][] = []) {
  const rows: Record<string, any>[] = [];
  const checkUnique = (doc: Record<string, any>, excludeIdx = -1) => {
    for (const keys of uniqueKeys) {
      const match = rows.findIndex(
        (r, idx) => idx !== excludeIdx && keys.every((k) => r[k] !== undefined && r[k] === doc[k])
      );
      if (match !== -1) {
        const err: any = new Error(`E11000 duplicate key error on ${name}`);
        err.code = 11000;
        throw err;
      }
    }
  };
  return {
    rows,
    async findOne(filter: Record<string, any> = {}) {
      const hit = rows.find((r) => matchesFilter(r, filter));
      return hit ? structuredClone(hit) : null;
    },
    find(filter: Record<string, any> = {}) {
      let result = rows.filter((r) => matchesFilter(r, filter)).map((r) => structuredClone(r));
      const cursor = {
        sort(spec: Record<string, number>) {
          const entries = Object.entries(spec);
          result.sort((a, b) => {
            for (const [k, dir] of entries) {
              const av = a[k] ?? "";
              const bv = b[k] ?? "";
              if (av < bv) return -1 * dir;
              if (av > bv) return 1 * dir;
            }
            return 0;
          });
          return cursor;
        },
        limit(n: number) {
          result = result.slice(0, n);
          return cursor;
        },
        project() {
          return cursor;
        },
        async toArray() {
          return result;
        },
      };
      return cursor;
    },
    async insertOne(doc: Record<string, any>) {
      const copy = structuredClone(doc);
      checkUnique(copy);
      rows.push(copy);
      return { insertedId: copy.id || rows.length };
    },
    async updateOne(filter: Record<string, any>, update: Record<string, any>, opts: any = {}) {
      const idx = rows.findIndex((r) => matchesFilter(r, filter));
      if (idx === -1) {
        if (opts.upsert) {
          const base = { ...filter };
          applyUpdate(base, update);
          checkUnique(base);
          rows.push(base);
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        return { matchedCount: 0, modifiedCount: 0 };
      }
      applyUpdate(rows[idx], update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter: Record<string, any>, update: Record<string, any>) {
      let count = 0;
      for (const r of rows) {
        if (matchesFilter(r, filter)) {
          applyUpdate(r, update);
          count++;
        }
      }
      return { matchedCount: count, modifiedCount: count };
    },
    async countDocuments(filter: Record<string, any> = {}) {
      return rows.filter((r) => matchesFilter(r, filter)).length;
    },
  };
}

function makeDbManager() {
  const cols: Record<string, ReturnType<typeof makeCollection>> = {
    firms: makeCollection("firms", [["id"]]),
    users: makeCollection("users", [["id"], ["username"]]),
    sessions: makeCollection("sessions", [["id"]]),
    auditEvents: makeCollection("auditEvents", [["id"]]),
    crmWorkspaceSettings: makeCollection("crmWorkspaceSettings", [["firmId"]]),
    crmClients: makeCollection("crmClients", [["firmId", "id"]]),
    crmClientConsents: makeCollection("crmClientConsents", [["firmId", "id"]]),
    crmClientAssignments: makeCollection("crmClientAssignments", [["firmId", "userId", "clientId"]]),
    crmInteractions: makeCollection("crmInteractions", [["firmId", "id"]]),
    crmTasks: makeCollection("crmTasks", [["firmId", "id"], ["firmId", "generationKey"]]),
    crmOnboardingCases: makeCollection("crmOnboardingCases", [["firmId", "id"]]),
    crmOpportunities: makeCollection("crmOpportunities", [["firmId", "id"]]),
    crmFinancialEvents: makeCollection("crmFinancialEvents", [["firmId", "id"]]),
    crmPortfolioLinks: makeCollection("crmPortfolioLinks", [["firmId", "id"]]),
    crmImportJobs: makeCollection("crmImportJobs", [["firmId", "id"]]),
    crmOutboxEvents: makeCollection("crmOutboxEvents", [["eventId"]]),
    crmProcessedEvents: makeCollection("crmProcessedEvents", [["consumerId", "eventId"]]),
    crmIdempotency: makeCollection("crmIdempotency", [["firmId", "userId", "key", "method", "path"]]),
  };
  return {
    isConnected: true,
    supportsTransactions: true,
    crmIndexesReady: true,
    db: { command: async () => ({ ok: 1 }) },
    getCollection(name: string) {
      return cols[name] || null;
    },
  };
}

function httpReq(
  server: http.Server,
  method: string,
  urlPath: string,
  { headers = {}, body }: { headers?: Record<string, string>; body?: unknown } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : null;
    const addr = server.address() as { port: number };
    const finalHeaders: Record<string, string | number> = { ...headers };
    if (payload !== null && !finalHeaders["Content-Type"]) {
      finalHeaders["Content-Type"] = "application/json";
    }
    if (payload !== null) {
      finalHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { hostname: "127.0.0.1", port: addr.port, path: urlPath, method, headers: finalHeaders },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          let parsed: any = raw;
          try {
            parsed = JSON.parse(raw);
          } catch {
            // Keep raw text
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function parseSetCookies(setCookieHeader: string[] = []): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const line of setCookieHeader) {
    const [pair] = line.split(";");
    const idx = pair.indexOf("=");
    if (idx > 0) {
      jar[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return jar;
}

function cookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("; ");
}

function loadClientDeskTsModule(filePath: string, extraRequireMap: Record<string, unknown> = {}) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/import\.meta\.env/g, "({})");
  const { outputText } = ts.transpileModule(raw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} as any };
  const dir = path.dirname(filePath);
  const localRequire = (spec: string) => {
    if (extraRequireMap[spec]) return extraRequireMap[spec];
    const resolved = path.resolve(dir, spec);
    for (const ext of ["", ".ts", ".tsx", ".js"]) {
      if (fs.existsSync(resolved + ext) && fs.statSync(resolved + ext).isFile()) {
        if (ext === ".ts" || ext === ".tsx" || resolved.endsWith(".ts")) {
          return loadClientDeskTsModule(resolved + ext, extraRequireMap);
        }
        return require(resolved + ext);
      }
    }
    return require(spec);
  };
  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, localRequire, mod);
  return mod.exports;
}

describe("Client Desk M1 Gate 2 Challenger Regressions", () => {
  let dbManager: ReturnType<typeof makeDbManager>;
  let server: http.Server;
  let authHeaders: Record<string, string>;
  let clientId: string;

  beforeAll(async () => {
    dbManager = makeDbManager();
    await dbManager.getCollection("firms")!.insertOne({ id: "firm_a", name: "Firm Alpha", status: "ACTIVE" });

    const salt = newPasswordSalt();
    await dbManager.getCollection("users")!.insertOne({
      id: "u_adv_1",
      firmId: "firm_a",
      username: "adv_1",
      displayName: "Adviser One",
      role: "ADVISOR",
      active: true,
      status: "ACTIVE",
      passwordSalt: salt,
      passwordHash: hashPassword("Password123!", salt),
      createdAt: new Date().toISOString(),
    });

    const app = express();
    app.use(express.json());
    app.use(
      "/api/crm/v1",
      createCrmRouter({
        dbManager,
        auditLogger: new AuditLogger(dbManager.getCollection("auditEvents")),
        tokenSecret: "test-token-secret-32-chars-minimum-1234",
        refreshSecret: "test-refresh-secret-32-chars-minimum-123",
        authRequired: true,
      })
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const loginRes = await httpReq(server, "POST", "/api/crm/v1/auth/session", {
      body: { username: "adv_1", password: "Password123!" },
    });
    const jar = parseSetCookies(loginRes.headers["set-cookie"]);
    authHeaders = {
      Cookie: cookieHeader(jar),
      "X-CSRF-Token": jar.aa_desk_csrf,
    };

    const clientRes = await httpReq(server, "POST", "/api/crm/v1/clients", {
      headers: authHeaders,
      body: { displayName: "Meera Sharma", phone: "9820011223", email: "meera@example.com" },
    });
    clientId = clientRes.body.client.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test("BUG-M1-1: POST /clients/:id/interactions rejects Mongo operator objects in completeTaskId without completing arbitrary tasks", async () => {
    const taskRes = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/tasks`, {
      headers: authHeaders,
      body: { title: "Protected Task", dueDate: "2026-12-20" },
    });
    const taskId = taskRes.body.task.id;

    const res = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/interactions`, {
      headers: authHeaders,
      body: {
        channel: "CALL",
        outcome: "CONNECTED",
        note: "Operator injection attempt",
        completeTaskId: { $ne: null },
      },
    });

    expect(res.status).toBe(400);
    const taskAfter = await dbManager.getCollection("crmTasks")!.findOne({ firmId: "firm_a", id: taskId });
    expect(taskAfter?.status).toBe("OPEN");
  });

  test("BUG-M1-2: POST /auth/logout does not bypass CSRF when an invalid Authorization: Bearer header accompanies session cookies", async () => {
    const loginRes = await httpReq(server, "POST", "/api/crm/v1/auth/session", {
      body: { username: "adv_1", password: "Password123!" },
    });
    const jar = parseSetCookies(loginRes.headers["set-cookie"]);

    const logoutRes = await httpReq(server, "POST", "/api/crm/v1/auth/logout", {
      headers: {
        Cookie: cookieHeader(jar),
        Authorization: "Bearer invalid.garbage.token",
      },
      body: {},
    });

    expect([401, 403]).toContain(logoutRes.status);

    // Original cookie session must remain active after failed logout attempt
    const meRes = await httpReq(server, "GET", "/api/crm/v1/auth/me", {
      headers: { Cookie: cookieHeader(jar) },
    });
    expect(meRes.status).toBe(200);
  });

  test("BUG-M1-3: POST /tasks/:id/complete validates nextFollowUp before mutating the target task", async () => {
    const taskRes = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/tasks`, {
      headers: authHeaders,
      body: { title: "Atomic completion check", dueDate: "2026-12-22" },
    });
    const taskId = taskRes.body.task.id;

    const res = await httpReq(server, "POST", `/api/crm/v1/tasks/${taskId}/complete`, {
      headers: authHeaders,
      body: {
        expectedVersion: 1,
        outcome: "Connected",
        nextFollowUp: { title: "", dueDate: "2026-02-30" },
      },
    });

    expect(res.status).toBe(400);
    const taskAfter = await dbManager.getCollection("crmTasks")!.findOne({ firmId: "firm_a", id: taskId });
    expect(taskAfter?.status).toBe("OPEN");
    expect(taskAfter?.version).toBe(1);
  });

  test("BUG-M1-4: Impossible calendar dates like 2026-02-30 are rejected instead of rolling over to March 2", async () => {
    const taskRes = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/tasks`, {
      headers: authHeaders,
      body: { title: "Snooze date validation", dueDate: "2026-12-22" },
    });
    const taskId = taskRes.body.task.id;

    const snoozeRes = await httpReq(server, "POST", `/api/crm/v1/tasks/${taskId}/snooze`, {
      headers: authHeaders,
      body: { expectedVersion: 1, snoozedUntil: "2026-02-30" },
    });
    expect(snoozeRes.status).toBe(400);

    const taskAfter = await dbManager.getCollection("crmTasks")!.findOne({ firmId: "firm_a", id: taskId });
    expect(taskAfter?.status).toBe("OPEN");

    const interactionRes = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/interactions`, {
      headers: authHeaders,
      body: {
        channel: "CALL",
        outcome: "CONNECTED",
        note: "Bad date probe",
        performedAt: "2026-02-30T10:00:00Z",
      },
    });
    expect(interactionRes.status).toBe(400);
  });

  test("BUG-M1-5: Invalid timezone values are rejected with 400 on task, interaction follow-up, and financial event creation", async () => {
    const badTask = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/tasks`, {
      headers: authHeaders,
      body: { title: "Invalid TZ task", dueDate: "2026-12-25", timezone: "Invalid/Mars_City" },
    });
    expect(badTask.status).toBe(400);

    const badEvent = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/financial-events`, {
      headers: authHeaders,
      body: { type: "MATURITY", eventDate: "2026-12-28", timezone: "Invalid/Mars_City" },
    });
    expect(badEvent.status).toBe(400);

    const badInteraction = await httpReq(server, "POST", `/api/crm/v1/clients/${clientId}/interactions`, {
      headers: authHeaders,
      body: {
        channel: "CALL",
        outcome: "CONNECTED",
        note: "Valid note",
        nextFollowUp: {
          title: "Follow up",
          dueDate: "2026-12-29",
          timezone: "Invalid/Mars_City",
        },
      },
    });
    expect(badInteraction.status).toBe(400);
  });

  test("BUG-M1-6: String contactConsent 'OPTED_OUT' does not silently coerce to true in POST /clients", async () => {
    const res = await httpReq(server, "POST", "/api/crm/v1/clients", {
      headers: authHeaders,
      body: { displayName: "Opted Out Client", contactConsent: "OPTED_OUT" },
    });

    expect(res.status === 400 || res.body?.client?.contactConsent === false).toBe(true);
  });

  test("BUG-M1-7: client-desk apiRequest clears caches/drafts and triggers sessionExpiredHandler on 403 FIRM_INACTIVE", async () => {
    const queryStorePath = path.join(process.cwd(), "client-desk", "src", "api", "queryStore.ts");
    const apiClientPath = path.join(process.cwd(), "client-desk", "src", "api", "client.ts");
    const storeMod = loadClientDeskTsModule(queryStorePath);
    const clientMod = loadClientDeskTsModule(apiClientPath, { "./queryStore": storeMod });

    storeMod.setScopeIdentity("firm_a", "u_adv_1");
    storeMod.setCachedQuery("clients", [{ id: "c1" }]);
    storeMod.setDraft("draft1", "sensitive unsaved note");

    let expiredReason: string | null = null;
    clientMod.registerSessionExpiredHandler((reason: string) => {
      expiredReason = reason;
    });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: "FIRM_INACTIVE",
          error: "Firm membership is suspended or inactive.",
          message: "Firm membership is suspended or inactive.",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;

    try {
      await expect(clientMod.apiRequest("/clients")).rejects.toThrow();
      expect(storeMod.__getDebugCountsForTest()).toEqual({ cacheSize: 0, draftSize: 0 });
      expect(expiredReason).toMatch(/suspended|inactive/i);
    } finally {
      globalThis.fetch = prevFetch;
      clientMod.registerSessionExpiredHandler(null);
    }
  });

  test("BUG-M1-8: POST /imports/:id/preview rejects non-allowlisted mapping targets like __proto__ or firmId", async () => {
    const impCreate = await httpReq(server, "POST", "/api/crm/v1/imports", {
      headers: authHeaders,
      body: { csvText: "Name,Evil\nAlice,firm_b\n" },
    });
    expect(impCreate.status).toBe(201);

    const impPreview = await httpReq(server, "POST", `/api/crm/v1/imports/${impCreate.body.job.id}/preview`, {
      headers: authHeaders,
      body: { mapping: { Name: "displayName", Evil: "__proto__" } },
    });

    expect(impPreview.status).toBe(400);
  });
});
