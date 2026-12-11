import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
const express = require("express");

const { createCrmRouter } = require("../../backend/crm/crmRoutes");
const { createOutboxWorker } = require("../../backend/crm/outboxWorker");
const {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  CSRF_COOKIE,
} = require("../../backend/auth/cookieSession");
const { hashPassword, newPasswordSalt } = require("../../backend/auth/crypto");
const { AuditLogger } = require("../../backend/audit/auditLogger");
const { parseCsvMatrix, evaluateImportRows } = require("../../backend/crm/csvImport");
const { escapeCsvCell, buildCsvExport } = require("../../backend/crm/exportCsv");
const { computeFinancialEventReminders, todayInTimezone } = require("../../backend/crm/crmModels");

/**
 * Faithful stateful in-memory MongoDB collection harness for M1 unit & HTTP API verification.
 * NOTE: Real MongoDB replica-set transaction rollback and process restart durability
 * cannot be proved by an in-memory harness and require `mongo:8.0 --replSet` in CI
 * or isolated MongoDB Atlas staging.
 */
class StatefulCollection {
  private docs: any[] = [];
  private uniqueIndexes: Array<{ keys: string[]; partial?: (doc: any) => boolean }> = [];

  constructor(uniqueIndexes: Array<{ keys: string[]; partial?: (doc: any) => boolean }> = []) {
    this.uniqueIndexes = uniqueIndexes;
  }

  private clone<T>(val: T): T {
    if (val === undefined || val === null) return val;
    return JSON.parse(JSON.stringify(val));
  }

  private getPath(obj: any, path: string): any {
    const parts = path.split(".");
    let cur = obj;
    for (const p of parts) {
      if (cur == null || typeof cur !== "object") return undefined;
      cur = cur[p];
    }
    return cur;
  }

  private setPath(obj: any, path: string, value: any): void {
    const parts = path.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (cur[parts[i]] == null || typeof cur[parts[i]] !== "object") {
        cur[parts[i]] = {};
      }
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  private unsetPath(obj: any, path: string): void {
    const parts = path.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (cur == null || typeof cur !== "object") return;
      cur = cur[parts[i]];
    }
    if (cur && typeof cur === "object") {
      delete cur[parts[parts.length - 1]];
    }
  }

  private matchesValue(docVal: any, cond: any): boolean {
    if (cond instanceof RegExp) {
      if (Array.isArray(docVal)) return docVal.some((v) => cond.test(String(v)));
      return docVal != null && cond.test(String(docVal));
    }
    if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
      const ops = Object.keys(cond);
      if (ops.some((k) => k.startsWith("$"))) {
        for (const op of ops) {
          const target = cond[op];
          if (op === "$in") {
            if (!Array.isArray(target)) return false;
            if (Array.isArray(docVal)) {
              if (!docVal.some((v) => target.includes(v))) return false;
            } else if (!target.includes(docVal)) {
              return false;
            }
          } else if (op === "$ne") {
            if (docVal === target) return false;
          } else if (op === "$lte") {
            if (docVal == null || !(docVal <= target)) return false;
          } else if (op === "$lt") {
            if (docVal == null || !(docVal < target)) return false;
          } else if (op === "$gte") {
            if (docVal == null || !(docVal >= target)) return false;
          } else if (op === "$gt") {
            if (docVal == null || !(docVal > target)) return false;
          } else if (op === "$exists") {
            const exists = docVal !== undefined;
            if (Boolean(target) !== exists) return false;
          } else if (op === "$type") {
            if (target === "string" && typeof docVal !== "string") return false;
          }
        }
        return true;
      }
    }
    if (Array.isArray(docVal)) {
      return docVal.includes(cond);
    }
    return docVal === cond;
  }

  private matches(doc: any, filter: any = {}): boolean {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [key, val] of Object.entries(filter)) {
      if (key === "$or") {
        if (!Array.isArray(val) || !val.some((clause) => this.matches(doc, clause))) return false;
      } else if (key === "$and") {
        if (!Array.isArray(val) || !val.every((clause) => this.matches(doc, clause))) return false;
      } else {
        const docVal = this.getPath(doc, key);
        if (!this.matchesValue(docVal, val)) return false;
      }
    }
    return true;
  }

  private checkUniqueness(candidate: any, ignoreIdx = -1): void {
    for (const idx of this.uniqueIndexes) {
      if (idx.partial && !idx.partial(candidate)) continue;
      for (let i = 0; i < this.docs.length; i++) {
        if (i === ignoreIdx) continue;
        const other = this.docs[i];
        if (idx.partial && !idx.partial(other)) continue;
        const same = idx.keys.every((k) => this.getPath(candidate, k) === this.getPath(other, k));
        if (same) {
          const err: any = new Error(`E11000 duplicate key error on ${idx.keys.join(",")}`);
          err.code = 11000;
          err.keyPattern = Object.fromEntries(idx.keys.map((k) => [k, 1]));
          throw err;
        }
      }
    }
  }

  private applyProjection(doc: any, projection?: Record<string, number>): any {
    const copy = this.clone(doc);
    if (!projection) return copy;
    const entries = Object.entries(projection);
    const includes = entries.filter(([k, v]) => k !== "_id" && v === 1).map(([k]) => k);
    const excludes = entries.filter(([, v]) => v === 0).map(([k]) => k);
    if (includes.length > 0) {
      const out: any = {};
      for (const k of includes) {
        if (copy[k] !== undefined) out[k] = copy[k];
      }
      if (projection._id !== 0 && copy._id !== undefined) out._id = copy._id;
      return out;
    }
    for (const k of excludes) {
      delete copy[k];
    }
    return copy;
  }

  private applyUpdate(doc: any, update: any): any {
    const next = this.clone(doc);
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        this.setPath(next, k, this.clone(v));
      }
    }
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) {
        this.unsetPath(next, k);
      }
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        const cur = Number(this.getPath(next, k) || 0);
        this.setPath(next, k, cur + Number(v));
      }
    }
    return next;
  }

  async insertOne(doc: any) {
    const stored = this.clone(doc);
    if (stored._id === undefined) stored._id = `oid_${this.docs.length + 1}_${Math.random().toString(36).slice(2, 8)}`;
    this.checkUniqueness(stored);
    this.docs.push(stored);
    return { acknowledged: true, insertedId: stored._id };
  }

  async findOne(filter: any = {}, opts: any = {}) {
    let candidates = this.docs.filter((d) => this.matches(d, filter));
    if (opts.sort) {
      candidates = this.sortDocs(candidates, opts.sort);
    }
    if (candidates.length === 0) return null;
    return this.applyProjection(candidates[0], opts.projection);
  }

  private sortDocs(list: any[], sortSpec: Record<string, 1 | -1>): any[] {
    const keys = Object.entries(sortSpec);
    return [...list].sort((a, b) => {
      for (const [k, dir] of keys) {
        const va = this.getPath(a, k);
        const vb = this.getPath(b, k);
        if (va === vb) continue;
        if (va == null) return dir === 1 ? -1 : 1;
        if (vb == null) return dir === 1 ? 1 : -1;
        if (va < vb) return dir === 1 ? -1 : 1;
        if (va > vb) return dir === 1 ? 1 : -1;
      }
      return 0;
    });
  }

  find(filter: any = {}, opts: any = {}) {
    let sortSpec: Record<string, 1 | -1> | null = opts.sort || null;
    let limitVal: number | null = typeof opts.limit === "number" ? opts.limit : null;
    const projection = opts.projection;

    const cursor: any = {
      sort: (spec: Record<string, 1 | -1>) => {
        sortSpec = spec;
        return cursor;
      },
      limit: (n: number) => {
        limitVal = n;
        return cursor;
      },
      toArray: async () => {
        let rows = this.docs.filter((d) => this.matches(d, filter));
        if (sortSpec) rows = this.sortDocs(rows, sortSpec);
        if (limitVal != null) rows = rows.slice(0, limitVal);
        return rows.map((d) => this.applyProjection(d, projection));
      },
    };
    return cursor;
  }

  async countDocuments(filter: any = {}) {
    return this.docs.filter((d) => this.matches(d, filter)).length;
  }

  async updateOne(filter: any, update: any, opts: any = {}) {
    const idx = this.docs.findIndex((d) => this.matches(d, filter));
    if (idx === -1) {
      if (opts.upsert) {
        const base = { ...filter };
        const created = this.applyUpdate(base, update);
        if (created._id === undefined) created._id = `oid_${this.docs.length + 1}`;
        this.checkUniqueness(created);
        this.docs.push(created);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      return { matchedCount: 0, modifiedCount: 0 };
    }
    const next = this.applyUpdate(this.docs[idx], update);
    this.checkUniqueness(next, idx);
    this.docs[idx] = next;
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async updateMany(filter: any, update: any) {
    let matched = 0;
    let modified = 0;
    for (let i = 0; i < this.docs.length; i++) {
      if (this.matches(this.docs[i], filter)) {
        matched++;
        const next = this.applyUpdate(this.docs[i], update);
        this.checkUniqueness(next, i);
        this.docs[i] = next;
        modified++;
      }
    }
    return { matchedCount: matched, modifiedCount: modified };
  }

  async findOneAndUpdate(filter: any, update: any, opts: any = {}) {
    let candidates = this.docs.filter((d) => this.matches(d, filter));
    if (opts.sort) candidates = this.sortDocs(candidates, opts.sort);
    if (candidates.length === 0) return { value: null };
    const target = candidates[0];
    const idx = this.docs.indexOf(target);
    const before = this.clone(target);
    const after = this.applyUpdate(target, update);
    this.checkUniqueness(after, idx);
    this.docs[idx] = after;
    return { value: opts.returnDocument === "before" ? before : this.clone(after) };
  }

  all() {
    return this.docs.map((d) => this.clone(d));
  }
}

function createStatefulHarness() {
  const collections: Record<string, StatefulCollection> = {
    firms: new StatefulCollection([{ keys: ["id"] }]),
    users: new StatefulCollection([{ keys: ["id"] }, { keys: ["username"] }]),
    sessions: new StatefulCollection([{ keys: ["id"] }]),
    auditEvents: new StatefulCollection([{ keys: ["id"] }]),
    crmWorkspaceSettings: new StatefulCollection([{ keys: ["firmId"] }]),
    crmClients: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmClientConsents: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmClientAssignments: new StatefulCollection([{ keys: ["firmId", "userId", "clientId"] }]),
    crmInteractions: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmTasks: new StatefulCollection([
      { keys: ["firmId", "id"] },
      {
        keys: ["firmId", "generationKey"],
        partial: (d) => typeof d.generationKey === "string",
      },
    ]),
    crmOnboardingCases: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmOpportunities: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmFinancialEvents: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmPortfolioLinks: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmImportJobs: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmOutboxEvents: new StatefulCollection([{ keys: ["eventId"] }]),
    crmProcessedEvents: new StatefulCollection([{ keys: ["consumerId", "eventId"] }]),
    crmIdempotency: new StatefulCollection([
      { keys: ["firmId", "userId", "key", "method", "path"] },
    ]),
  };

  let dbConnected = true;
  let supportsTransactions = true;
  let crmIndexesReady = true;

  const dbManager: any = {
    get isConnected() {
      return dbConnected;
    },
    get supportsTransactions() {
      return supportsTransactions;
    },
    get crmIndexesReady() {
      return crmIndexesReady;
    },
    db: {
      command: async () => {
        if (!dbConnected) throw new Error("DB disconnected");
        return { ok: 1 };
      },
    },
    getCollection: (name: string) => (dbConnected ? collections[name] || null : null),
  };

  const auditLogger = new AuditLogger(collections.auditEvents);
  const auditedCommit = async (mutation: (session: any) => Promise<any>, describeEvent: (res: any) => any) => {
    const res = await mutation({ __harnessSession: true });
    if (res && describeEvent) {
      const ev = describeEvent(res);
      const list = Array.isArray(ev) ? ev : [ev];
      for (const item of list) {
        if (item) await auditLogger.log(item);
      }
    }
    return res;
  };

  const app = express();
  app.use(express.json({ limit: "6mb" }));
  app.use(
    "/api/crm/v1",
    createCrmRouter({
      dbManager,
      auditedCommit,
      auditLogger,
      tokenSecret: "m1-test-token-secret-32chars-minimum!",
      refreshSecret: "m1-test-refresh-secret-32chars-min!",
      accessTtlSeconds: 900,
      refreshTtlSeconds: 86400,
      authRequired: true,
      isDbConnected: () => dbConnected,
    })
  );

  const outboxWorker = createOutboxWorker({ dbManager, auditedCommit, auditLogger });

  return {
    app,
    collections,
    dbManager,
    auditLogger,
    auditedCommit,
    outboxWorker,
    setDbState: (opts: { connected?: boolean; tx?: boolean; indexes?: boolean }) => {
      if (opts.connected !== undefined) dbConnected = opts.connected;
      if (opts.tx !== undefined) supportsTransactions = opts.tx;
      if (opts.indexes !== undefined) crmIndexesReady = opts.indexes;
    },
  };
}

class HttpTestClient {
  private baseUrl: string;
  public cookies: Record<string, string> = {};

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private absorbSetCookies(headers: Headers) {
    const setCookies =
      typeof (headers as any).getSetCookie === "function"
        ? (headers as any).getSetCookie()
        : headers.get("set-cookie")
        ? [headers.get("set-cookie")]
        : [];
    for (const raw of setCookies) {
      if (!raw) continue;
      const first = String(raw).split(";")[0];
      const eq = first.indexOf("=");
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const val = decodeURIComponent(first.slice(eq + 1).trim());
      if (raw.includes("Max-Age=0") || val === "") {
        delete this.cookies[name];
      } else {
        this.cookies[name] = val;
      }
    }
    return setCookies;
  }

  async req(
    method: string,
    path: string,
    body?: any,
    opts: {
      headers?: Record<string, string>;
      useCookies?: boolean;
      bearer?: string;
      rawSetCookies?: boolean;
    } = {}
  ) {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(opts.headers || {}),
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const useCookies = opts.useCookies !== false;
    if (useCookies && Object.keys(this.cookies).length > 0) {
      headers["Cookie"] = Object.entries(this.cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ");
    }
    if (opts.bearer) {
      headers["Authorization"] = `Bearer ${opts.bearer}`;
    }

    const res = await fetch(`${this.baseUrl}/api/crm/v1${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookies = this.absorbSetCookies(res.headers);
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return {
      status: res.status,
      headers: res.headers,
      setCookies,
      body: json,
    };
  }

  async login(username: string, password: string) {
    const res = await this.req("POST", "/auth/session", { username, password });
    return res;
  }

  csrfHeaders(extra: Record<string, string> = {}) {
    return {
      "X-CSRF-Token": this.cookies[CSRF_COOKIE] || "",
      ...extra,
    };
  }
}

async function seedSyntheticUsers(harness: ReturnType<typeof createStatefulHarness>) {
  await harness.collections.firms.insertOne({ id: "firm_a", name: "Firm Alpha", status: "ACTIVE" });
  await harness.collections.firms.insertOne({ id: "firm_b", name: "Firm Beta", status: "ACTIVE" });

  const makeUser = async (
    id: string,
    username: string,
    role: string,
    firmId: string,
    password = "TestPassword#2026"
  ) => {
    const salt = newPasswordSalt();
    await harness.collections.users.insertOne({
      id,
      username,
      displayName: `${role} ${username}`,
      role,
      firmId,
      active: true,
      status: "ACTIVE",
      passwordSalt: salt,
      passwordHash: hashPassword(password, salt),
    });
  };

  await makeUser("u_admin_a", "admin_a", "ADMIN", "firm_a");
  await makeUser("u_adv_a1", "adv_a1", "ADVISOR", "firm_a");
  await makeUser("u_adv_a2", "adv_a2", "ADVISOR", "firm_a");
  await makeUser("u_analyst_a", "analyst_a", "ANALYST", "firm_a");
  await makeUser("u_ops_a", "ops_a", "OPERATIONS", "firm_a");
  await makeUser("u_comp_a", "comp_a", "COMPLIANCE", "firm_a");
  await makeUser("u_adv_b1", "adv_b1", "ADVISOR", "firm_b");
}

async function startServer(app: any): Promise<{ server: http.Server; baseUrl: string }> {
  return await new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr: any = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe("AssetArray Client Desk M1 — Unit & Live Express API Gate (FR-01..FR-20, FR-28)", () => {
  let harness: ReturnType<typeof createStatefulHarness>;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    harness = createStatefulHarness();
    await seedSyntheticUsers(harness);
    const started = await startServer(harness.app);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.NODE_ENV_OVERRIDE;
  });

  test("FR-01/FR-02/FR-28: health probes, HttpOnly cookies, double-submit CSRF (incl. logout), refresh rotation/reuse, and immediate user/firm denial", async () => {
    const client = new HttpTestClient(baseUrl);

    // Health live & ready
    const live = await client.req("GET", "/health/live");
    expect(live.status).toBe(200);
    expect(live.body.status).toBe("ok");

    const readyOk = await client.req("GET", "/health/ready");
    expect(readyOk.status).toBe(200);
    expect(readyOk.body).toMatchObject({ ready: true, db: "connected", transactionalWrites: true, crmIndexesReady: true });

    harness.setDbState({ tx: false });
    const readyNoTx = await client.req("GET", "/health/ready");
    expect(readyNoTx.status).toBe(503);
    expect(readyNoTx.body.ready).toBe(false);
    harness.setDbState({ tx: true });

    // Unauthenticated denied
    const unauth = await client.req("GET", "/auth/me");
    expect(unauth.status).toBe(401);
    expect(unauth.body.code).toBe("AUTH_REQUIRED");

    // Sign in -> verify HttpOnly cookies & readable CSRF cookie
    const login = await client.login("adv_a1", "TestPassword#2026");
    expect(login.status).toBe(200);
    expect(login.body.authenticated).toBe(true);
    expect(login.body.csrfToken).toBeTruthy();

    const accessCookieHeader = login.setCookies.find((c: string) => c.startsWith(`${ACCESS_COOKIE}=`));
    const refreshCookieHeader = login.setCookies.find((c: string) => c.startsWith(`${REFRESH_COOKIE}=`));
    const csrfCookieHeader = login.setCookies.find((c: string) => c.startsWith(`${CSRF_COOKIE}=`));
    expect(accessCookieHeader).toContain("HttpOnly");
    expect(refreshCookieHeader).toContain("HttpOnly");
    expect(refreshCookieHeader).toContain("Path=/api/crm/v1/auth");
    expect(csrfCookieHeader).not.toContain("HttpOnly");
    expect(client.cookies[CSRF_COOKIE]).toBe(login.body.csrfToken);

    // /auth/me works with cookie
    const me = await client.req("GET", "/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe("u_adv_a1");

    // State-changing route WITHOUT X-CSRF-Token -> 403 CSRF_INVALID
    const noCsrf = await client.req("POST", "/clients", { displayName: "Blocked By CSRF" });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe("CSRF_INVALID");

    // Logout WITHOUT X-CSRF-Token -> 403 CSRF_INVALID
    const badLogout = await client.req("POST", "/auth/logout", {});
    expect(badLogout.status).toBe(403);
    expect(badLogout.body.code).toBe("CSRF_INVALID");

    // Mismatched X-CSRF-Token -> 403 CSRF_INVALID
    const wrongCsrf = await client.req(
      "POST",
      "/clients",
      { displayName: "Wrong CSRF" },
      { headers: { "X-CSRF-Token": "wrong-csrf-token" } }
    );
    expect(wrongCsrf.status).toBe(403);

    // Refresh rotation + reuse detection
    const oldRefreshCookie = client.cookies[REFRESH_COOKIE];
    const refresh1 = await client.req("POST", "/auth/refresh", {
      requestId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    expect(refresh1.status).toBe(200);
    expect(refresh1.body.authenticated).toBe(true);
    expect(client.cookies[REFRESH_COOKIE]).not.toBe(oldRefreshCookie);

    // Replaying old refresh token with DIFFERENT requestId triggers reuse revocation
    client.cookies[REFRESH_COOKIE] = oldRefreshCookie;
    const reuse = await client.req("POST", "/auth/refresh", {
      requestId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe("REFRESH_REUSE");

    // Existing access token is immediately denied after family revocation
    const afterReuse = await client.req("GET", "/auth/me");
    expect(afterReuse.status).toBe(401);
    expect(afterReuse.body.code).toBe("SESSION_REVOKED");

    // Re-login and test immediate denial when user disabled (active: false)
    const login2 = await client.login("adv_a1", "TestPassword#2026");
    expect(login2.status).toBe(200);
    await harness.collections.users.updateOne({ id: "u_adv_a1" }, { $set: { active: false } });
    const afterDisable = await client.req("GET", "/clients");
    expect(afterDisable.status).toBe(401);
    expect(afterDisable.body.code).toBe("SESSION_REVOKED");

    // Re-enable user, suspend firm -> immediate 403 FIRM_INACTIVE
    await harness.collections.users.updateOne({ id: "u_adv_a1" }, { $set: { active: true } });
    await harness.collections.firms.updateOne({ id: "firm_a" }, { $set: { status: "SUSPENDED" } });
    const afterSuspend = await client.req("GET", "/clients");
    expect(afterSuspend.status).toBe(403);
    expect(afterSuspend.body.code).toBe("FIRM_INACTIVE");

    // Restore firm & logout cleanly with valid CSRF
    await harness.collections.firms.updateOne({ id: "firm_a" }, { $set: { status: "ACTIVE" } });
    const logoutOk = await client.req("POST", "/auth/logout", {}, { headers: client.csrfHeaders() });
    expect(logoutOk.status).toBe(200);
    expect(logoutOk.body.ok).toBe(true);
    const afterLogout = await client.req("GET", "/auth/me");
    expect(afterLogout.status).toBe(401);
  });

  test("FR-02/FR-16/FR-19: RBAC across 5 roles & 404 non-enumeration across tenants/unassigned advisers", async () => {
    const admin = new HttpTestClient(baseUrl);
    const adv1 = new HttpTestClient(baseUrl);
    const adv2 = new HttpTestClient(baseUrl);
    const analyst = new HttpTestClient(baseUrl);
    const ops = new HttpTestClient(baseUrl);
    const comp = new HttpTestClient(baseUrl);
    const firmB = new HttpTestClient(baseUrl);

    await Promise.all([
      admin.login("admin_a", "TestPassword#2026"),
      adv1.login("adv_a1", "TestPassword#2026"),
      adv2.login("adv_a2", "TestPassword#2026"),
      analyst.login("analyst_a", "TestPassword#2026"),
      ops.login("ops_a", "TestPassword#2026"),
      comp.login("comp_a", "TestPassword#2026"),
      firmB.login("adv_b1", "TestPassword#2026"),
    ]);

    // Advisor 1 creates client, task, interaction, financial event, onboarding, opportunity, and import job
    const cRes = await adv1.req(
      "POST",
      "/clients",
      { displayName: "Aarav Mehta", phone: "+91 98200 11223", email: "aarav@example.com" },
      { headers: adv1.csrfHeaders() }
    );
    expect(cRes.status).toBe(201);
    const clientId = cRes.body.client.id;

    const tRes = await adv1.req(
      "POST",
      `/clients/${clientId}/tasks`,
      { title: "Follow up portfolio review", dueDate: "2026-12-15" },
      { headers: adv1.csrfHeaders() }
    );
    expect(tRes.status).toBe(201);
    const taskId = tRes.body.task.id;

    const obRes = await adv1.req("POST", `/clients/${clientId}/onboarding`, {}, { headers: adv1.csrfHeaders() });
    expect(obRes.status).toBe(201);
    const obId = obRes.body.onboardingCase.id;

    const oppRes = await adv1.req(
      "POST",
      `/clients/${clientId}/opportunities`,
      { productCategory: "Bonds", indicatedAmount: "500000.00" },
      { headers: adv1.csrfHeaders() }
    );
    expect(oppRes.status).toBe(201);
    const oppId = oppRes.body.opportunity.id;

    const feRes = await adv1.req(
      "POST",
      `/clients/${clientId}/financial-events`,
      { type: "MATURITY", instrumentLabel: "HDFC FD", eventDate: "2026-12-20", leadDays: [7] },
      { headers: adv1.csrfHeaders() }
    );
    expect(feRes.status).toBe(201);
    const feId = feRes.body.event.id;

    const impRes = await adv1.req(
      "POST",
      "/imports",
      { csvText: "displayName,phone\nNew Lead,+919811122233", fileName: "test.csv" },
      { headers: adv1.csrfHeaders() }
    );
    expect(impRes.status).toBe(201);
    const impId = impRes.body.job.id;

    // Advisor 2 (same firm, unassigned) & Firm B receive 404 (not 403) on all resource endpoints
    for (const outsider of [adv2, firmB]) {
      const checks = await Promise.all([
        outsider.req("GET", `/clients/${clientId}`),
        outsider.req("PATCH", `/clients/${clientId}`, { expectedVersion: 1, notes: "Hijack" }, { headers: outsider.csrfHeaders() }),
        outsider.req("GET", `/clients/${clientId}/timeline`),
        outsider.req("POST", `/clients/${clientId}/interactions`, { channel: "CALL", outcome: "CONNECTED", note: "Spy" }, { headers: outsider.csrfHeaders() }),
        outsider.req("GET", `/tasks/${taskId}`),
        outsider.req("POST", `/tasks/${taskId}/start`, { expectedVersion: 1 }, { headers: outsider.csrfHeaders() }),
        outsider.req("PATCH", `/onboarding/${obId}/steps/KYC_DOCS`, { expectedVersion: 1, status: "COMPLETED" }, { headers: outsider.csrfHeaders() }),
        outsider.req("PATCH", `/opportunities/${oppId}`, { expectedVersion: 1, description: "Spy" }, { headers: outsider.csrfHeaders() }),
        outsider.req("PATCH", `/financial-events/${feId}`, { expectedVersion: 1, sourceNote: "Spy" }, { headers: outsider.csrfHeaders() }),
        outsider.req("GET", `/imports/${impId}`),
      ]);
      for (const r of checks) {
        expect(r.status).toBe(404);
      }
      // Scoped exports return 0 rows for outsider
      const exp = await outsider.req("POST", "/exports", { kind: "CLIENTS" }, { headers: outsider.csrfHeaders() });
      expect(exp.status).toBe(200);
      expect(exp.body.rowCount).toBe(0);
    }

    // ADMIN can read firm-wide client and update workspace settings + read audit
    expect((await admin.req("GET", `/clients/${clientId}`)).status).toBe(200);
    expect((await admin.req("GET", "/audit")).status).toBe(200);
    expect(
      (
        await admin.req(
          "PATCH",
          "/workspace/settings",
          { expectedVersion: 0, weekendShiftPolicy: "PREVIOUS_WORKING_DAY" },
          { headers: admin.csrfHeaders() }
        )
      ).status
    ).toBe(200);

    // Non-admin roles cannot update workspace settings (CRM_ADMIN)
    for (const nonAdmin of [adv1, analyst, ops, comp]) {
      const r = await nonAdmin.req(
        "PATCH",
        "/workspace/settings",
        { expectedVersion: 1, defaultFollowUpDays: 5 },
        { headers: nonAdmin.csrfHeaders() }
      );
      expect(r.status).toBe(403);
    }

    // ANALYST is read-only: cannot write clients, tasks, or export CSV; cannot read audit
    expect(
      (await analyst.req("POST", "/clients", { displayName: "Blocked" }, { headers: analyst.csrfHeaders() })).status
    ).toBe(403);
    expect(
      (await analyst.req("POST", `/clients/${clientId}/tasks`, { title: "Blocked", dueDate: "2026-12-20" }, { headers: analyst.csrfHeaders() })).status
    ).toBe(403);
    expect(
      (await analyst.req("POST", "/exports", { kind: "CLIENTS" }, { headers: analyst.csrfHeaders() })).status
    ).toBe(403);
    expect((await analyst.req("GET", "/audit")).status).toBe(403);

    // COMPLIANCE can export & read audit, cannot write clients/tasks
    expect((await comp.req("GET", "/audit")).status).toBe(200);
    expect(
      (await comp.req("POST", "/exports", { kind: "CLIENTS" }, { headers: comp.csrfHeaders() })).status
    ).toBe(200);
    expect(
      (await comp.req("POST", "/clients", { displayName: "Blocked Comp" }, { headers: comp.csrfHeaders() })).status
    ).toBe(403);

    // OPERATIONS can write clients/tasks/export, cannot read audit
    expect((await ops.req("GET", "/audit")).status).toBe(403);
    expect(
      (await ops.req("POST", "/clients", { displayName: "Ops Client" }, { headers: ops.csrfHeaders() })).status
    ).toBe(201);
  });

  test("FR-04/FR-08/FR-09/FR-10/FR-11: Idempotency-Key replay/conflict, CAS 409, atomic interaction+task+followUp, task state machine, and outboxWorker snooze wakeup", async () => {
    const adv = new HttpTestClient(baseUrl);
    await adv.login("adv_a1", "TestPassword#2026");

    // Idempotent client creation + conflict on different payload
    const idemHeaders = adv.csrfHeaders({ "Idempotency-Key": "idem-client-1" });
    const c1 = await adv.req("POST", "/clients", { displayName: "Neha Kapoor", phone: "9810011223" }, { headers: idemHeaders });
    const c1Replay = await adv.req("POST", "/clients", { displayName: "Neha Kapoor", phone: "9810011223" }, { headers: idemHeaders });
    const c1Conflict = await adv.req("POST", "/clients", { displayName: "Different Name", phone: "9810011223" }, { headers: idemHeaders });

    expect(c1.status).toBe(201);
    expect(c1Replay.status).toBe(201);
    expect(c1Replay.body.client.id).toBe(c1.body.client.id);
    expect(c1Conflict.status).toBe(409);
    expect(c1Conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await adv.req("GET", "/clients")).body.items.length).toBe(1);

    const clientId = c1.body.client.id;

    // CAS VERSION_CONFLICT on client PATCH
    const patchOk = await adv.req("PATCH", `/clients/${clientId}`, { expectedVersion: 1, city: "Pune" }, { headers: adv.csrfHeaders() });
    expect(patchOk.status).toBe(200);
    expect(patchOk.body.client.version).toBe(2);
    const patchStale = await adv.req("PATCH", `/clients/${clientId}`, { expectedVersion: 1, city: "Delhi" }, { headers: adv.csrfHeaders() });
    expect(patchStale.status).toBe(409);
    expect(patchStale.body.code).toBe("VERSION_CONFLICT");

    // Create initial task & test task state machine transitions + invalid transition invariant
    const todayIst = todayInTimezone("Asia/Kolkata");
    const taskRes = await adv.req(
      "POST",
      `/clients/${clientId}/tasks`,
      { title: "Initial KYC call", dueDate: todayIst, priority: "HIGH" },
      { headers: adv.csrfHeaders() }
    );
    expect(taskRes.status).toBe(201);
    let task = taskRes.body.task;

    // start -> IN_PROGRESS
    const started = await adv.req("POST", `/tasks/${task.id}/start`, { expectedVersion: task.version }, { headers: adv.csrfHeaders() });
    expect(started.status).toBe(200);
    expect(started.body.task.status).toBe("IN_PROGRESS");
    task = started.body.task;

    // block -> BLOCKED
    const blocked = await adv.req("POST", `/tasks/${task.id}/block`, { expectedVersion: task.version, blockedReason: "Waiting PAN" }, { headers: adv.csrfHeaders() });
    expect(blocked.status).toBe(200);
    expect(blocked.body.task.status).toBe("BLOCKED");
    task = blocked.body.task;

    // reschedule -> keeps BLOCKED or updates dueDate
    const resched = await adv.req("POST", `/tasks/${task.id}/reschedule`, { expectedVersion: task.version, dueDate: "2026-12-28" }, { headers: adv.csrfHeaders() });
    expect(resched.status).toBe(200);
    expect(resched.body.task.dueDate).toBe("2026-12-28");
    task = resched.body.task;

    // cancel -> CANCELLED
    const cancelled = await adv.req("POST", `/tasks/${task.id}/cancel`, { expectedVersion: task.version, cancelledReason: "Postponed" }, { headers: adv.csrfHeaders() });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.task.status).toBe("CANCELLED");
    task = cancelled.body.task;

    // invalid transition CANCELLED -> SNOOZE must return 409 and leave state/version unchanged
    const invalidSnooze = await adv.req(
      "POST",
      `/tasks/${task.id}/snooze`,
      { expectedVersion: task.version, snoozedUntil: "2026-12-30" },
      { headers: adv.csrfHeaders() }
    );
    expect(invalidSnooze.status).toBe(409);
    expect(invalidSnooze.body.code).toBe("INVALID_TASK_TRANSITION");
    const afterInvalid = await adv.req("GET", `/tasks/${task.id}`);
    expect(afterInvalid.body.task.status).toBe("CANCELLED");
    expect(afterInvalid.body.task.version).toBe(task.version);

    // reopen -> OPEN
    const reopened = await adv.req("POST", `/tasks/${task.id}/reopen`, { expectedVersion: task.version }, { headers: adv.csrfHeaders() });
    expect(reopened.status).toBe(200);
    expect(reopened.body.task.status).toBe("OPEN");
    task = reopened.body.task;

    // snooze in the past -> outboxWorker.runSweep() wakes back to OPEN with $inc version
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const snoozed = await adv.req("POST", `/tasks/${task.id}/snooze`, { expectedVersion: task.version, snoozedUntil: pastIso }, { headers: adv.csrfHeaders() });
    expect(snoozed.status).toBe(200);
    expect(snoozed.body.task.status).toBe("SNOOZED");
    const snoozeVer = snoozed.body.task.version;

    const sweep = await harness.outboxWorker.runSweep(new Date().toISOString());
    expect(sweep.wokenCount).toBe(1);
    const woken = await adv.req("GET", `/tasks/${task.id}`);
    expect(woken.body.task.status).toBe("OPEN");
    expect(woken.body.task.version).toBe(snoozeVer + 1);
    task = woken.body.task;

    // Atomic interaction logging + completing linked task + creating next follow-up
    const interRes = await adv.req(
      "POST",
      `/clients/${clientId}/interactions`,
      {
        channel: "CALL",
        outcome: "CONNECTED",
        note: "Discussed bond allocation; promised proposal by Friday.",
        completeTaskId: task.id,
        expectedTaskVersion: task.version,
        nextFollowUp: {
          title: "Send bond proposal",
          dueDate: todayIst,
          priority: "HIGH",
        },
      },
      { headers: adv.csrfHeaders({ "Idempotency-Key": "idem-inter-1" }) }
    );
    expect(interRes.status).toBe(201);
    expect(interRes.body.interaction.channel).toBe("CALL");
    expect(interRes.body.completedTask.status).toBe("DONE");
    expect(interRes.body.nextTask.status).toBe("OPEN");
    expect(interRes.body.client.lastContactAt).toBeTruthy();

    // Idempotent repeat completion on already-DONE task succeeds without error
    const repeatComplete = await adv.req(
      "POST",
      `/tasks/${task.id}/complete`,
      { expectedVersion: task.version, outcome: "Completed" },
      { headers: adv.csrfHeaders() }
    );
    expect(repeatComplete.status).toBe(200);
    expect(repeatComplete.body.task.status).toBe("DONE");

    // Today queue reflects nextTask dueToday
    const todayQueue = await adv.req("GET", `/today?date=${todayIst}`);
    expect(todayQueue.status).toBe(200);
    expect(todayQueue.body.dueToday.some((t: any) => t.id === interRes.body.nextTask.id)).toBe(true);

    // Table-driven Idempotency-Key replay & 409 conflict across opportunities, financial-events, onboarding, and opportunity transition
    const idemCases: Array<{
      label: string;
      path: string;
      key: string;
      payloadA: Record<string, any>;
      payloadB: Record<string, any>;
      expectedStatus: number;
      extractId: (body: any) => string;
      countFn: () => number;
    }> = [
      {
        label: "opportunities",
        path: `/clients/${clientId}/opportunities`,
        key: "idem-opp-1",
        payloadA: { productCategory: "Bonds", indicatedAmount: "250000.00" },
        payloadB: { productCategory: "Equities", indicatedAmount: "250000.00" },
        expectedStatus: 201,
        extractId: (b) => b.opportunity.id,
        countFn: () => harness.collections.crmOpportunities.all().length,
      },
      {
        label: "financial-events",
        path: `/clients/${clientId}/financial-events`,
        key: "idem-fe-1",
        payloadA: { type: "MATURITY", instrumentLabel: "Idem FD", eventDate: "2030-10-10", leadDays: [7] },
        payloadB: { type: "MATURITY", instrumentLabel: "Different FD", eventDate: "2030-10-10", leadDays: [7] },
        expectedStatus: 201,
        extractId: (b) => b.event.id,
        countFn: () => harness.collections.crmFinancialEvents.all().length,
      },
      {
        label: "onboarding",
        path: `/clients/${clientId}/onboarding`,
        key: "idem-ob-1",
        payloadA: { caseRef: "CASE-IDEM-1" },
        payloadB: { caseRef: "CASE-IDEM-2" },
        expectedStatus: 201,
        extractId: (b) => b.onboardingCase.id,
        countFn: () => harness.collections.crmOnboardingCases.all().length,
      },
    ];

    let createdOppId = "";
    for (const tc of idemCases) {
      const headers = adv.csrfHeaders({ "Idempotency-Key": tc.key });
      const first = await adv.req("POST", tc.path, tc.payloadA, { headers });
      const replay = await adv.req("POST", tc.path, tc.payloadA, { headers });
      const conflict = await adv.req("POST", tc.path, tc.payloadB, { headers });

      expect(first.status).toBe(tc.expectedStatus);
      expect(replay.status).toBe(tc.expectedStatus);
      expect(tc.extractId(replay.body)).toBe(tc.extractId(first.body));
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
      expect(tc.countFn()).toBe(1);

      if (tc.label === "opportunities") {
        createdOppId = tc.extractId(first.body);
      }
    }

    // Idempotency-Key replay & 409 conflict on POST /opportunities/:id/transition
    const oppTransHeaders = adv.csrfHeaders({ "Idempotency-Key": "idem-opp-trans-1" });
    const tFirst = await adv.req(
      "POST",
      `/opportunities/${createdOppId}/transition`,
      { expectedVersion: 1, stage: "DETAILS_SHARED" },
      { headers: oppTransHeaders }
    );
    const tReplay = await adv.req(
      "POST",
      `/opportunities/${createdOppId}/transition`,
      { expectedVersion: 1, stage: "DETAILS_SHARED" },
      { headers: oppTransHeaders }
    );
    const tConflict = await adv.req(
      "POST",
      `/opportunities/${createdOppId}/transition`,
      { expectedVersion: 1, stage: "IN_REVIEW" },
      { headers: oppTransHeaders }
    );
    expect(tFirst.status).toBe(200);
    expect(tReplay.status).toBe(200);
    expect(tReplay.body.opportunity.version).toBe(2);
    expect(tConflict.status).toBe(409);
    expect(tConflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  test("FR-15/§23-24: Manual financial events — KEEP_EXACT vs PREVIOUS_WORKING_DAY weekend/holiday shift, past-date MATURITY_REVIEW, ESTIMATED, UNKNOWN, DONE task preservation, and production provenance rejection", async () => {
    const admin = new HttpTestClient(baseUrl);
    await admin.login("admin_a", "TestPassword#2026");

    const c = await admin.req("POST", "/clients", { displayName: "Rohan Verma" }, { headers: admin.csrfHeaders() });
    const clientId = c.body.client.id;

    // 2030-06-16 is a Sunday. Offset 1 day = 2030-06-15 (Saturday).
    // With KEEP_EXACT -> dueDate stays 2030-06-15.
    const keepExact = await admin.req(
      "POST",
      `/clients/${clientId}/financial-events`,
      { type: "MATURITY", instrumentLabel: "REC 54EC", eventDate: "2030-06-16", leadDays: [1], status: "CONFIRMED" },
      { headers: admin.csrfHeaders() }
    );
    expect(keepExact.status).toBe(201);
    expect(keepExact.body.event.eventDate).toBe("2030-06-16");
    expect(keepExact.body.tasks).toHaveLength(1);
    expect(keepExact.body.tasks[0].dueDate).toBe("2030-06-15");
    expect(keepExact.body.tasks[0].generationKey).toBe(
      `firm_a:manual:${keepExact.body.event.id}:1:MATURITY_REMINDER`
    );

    // Switch workspace policy to PREVIOUS_WORKING_DAY + holiday 2030-06-14 (Friday) -> shifts back to 2030-06-13 (Thursday)
    const wsPatch = await admin.req(
      "PATCH",
      "/workspace/settings",
      {
        expectedVersion: 0,
        weekendShiftPolicy: "PREVIOUS_WORKING_DAY",
        holidays: ["2030-06-14"],
      },
      { headers: admin.csrfHeaders() }
    );
    expect(wsPatch.status).toBe(200);

    const shifted = await admin.req(
      "POST",
      `/clients/${clientId}/financial-events`,
      { type: "COUPON_DUE", instrumentLabel: "NHAI Bond", eventDate: "2030-06-16", leadDays: [1], status: "CONFIRMED" },
      { headers: admin.csrfHeaders() }
    );
    expect(shifted.status).toBe(201);
    expect(shifted.body.event.eventDate).toBe("2030-06-16"); // eventDate preserved untouched
    expect(shifted.body.tasks[0].dueDate).toBe("2030-06-13");

    // Past-date CONFIRMED event creates single MATURITY_REVIEW task due today
    const todayIst = todayInTimezone("Asia/Kolkata");
    const pastEv = await admin.req(
      "POST",
      `/clients/${clientId}/financial-events`,
      { type: "MATURITY", instrumentLabel: "Past FD", eventDate: "2020-01-10", leadDays: [30, 7, 1], status: "CONFIRMED" },
      { headers: admin.csrfHeaders() }
    );
    expect(pastEv.status).toBe(201);
    expect(pastEv.body.tasks).toHaveLength(1);
    expect(pastEv.body.tasks[0].type).toBe("MATURITY_REVIEW");
    expect(pastEv.body.tasks[0].dueDate).toBe(todayIst);

    // Complete that task, then update the event -> DONE task stays DONE untouched
    const taskToComplete = pastEv.body.tasks[0];
    await admin.req(
      "POST",
      `/tasks/${taskToComplete.id}/complete`,
      { expectedVersion: taskToComplete.version, outcome: "Reviewed" },
      { headers: admin.csrfHeaders() }
    );
    await admin.req(
      "PATCH",
      `/financial-events/${pastEv.body.event.id}`,
      { expectedVersion: pastEv.body.event.version, sourceNote: "Updated note" },
      { headers: admin.csrfHeaders() }
    );
    const taskAfterUpdate = await admin.req("GET", `/tasks/${taskToComplete.id}`);
    expect(taskAfterUpdate.body.task.status).toBe("DONE");

    // ESTIMATED event creates single VERIFY_ESTIMATED_DATE task
    const estEv = await admin.req(
      "POST",
      `/clients/${clientId}/financial-events`,
      { type: "RENEWAL", instrumentLabel: "Est FD", eventDate: "2030-08-20", leadDays: [14, 7], status: "ESTIMATED" },
      { headers: admin.csrfHeaders() }
    );
    expect(estEv.status).toBe(201);
    expect(estEv.body.tasks).toHaveLength(1);
    expect(estEv.body.tasks[0].type).toBe("VERIFY_ESTIMATED_DATE");

    // UNKNOWN event creates zero reminders
    const unkEv = await admin.req(
      "POST",
      `/clients/${clientId}/financial-events`,
      { type: "MATURITY", instrumentLabel: "Unknown FD", eventDate: "2030-09-01", status: "UNKNOWN" },
      { headers: admin.csrfHeaders() }
    );
    expect(unkEv.status).toBe(201);
    expect(unkEv.body.tasks).toHaveLength(0);

    // NODE_ENV=production rejects demo/test provenance (HTTP 422)
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const prodDemo = await admin.req(
        "POST",
        `/clients/${clientId}/financial-events`,
        { type: "MATURITY", eventDate: "2030-09-10", provenance: "demo_seed" },
        { headers: admin.csrfHeaders() }
      );
      expect(prodDemo.status).toBe(422);
      expect(prodDemo.body.code).toBe("UNTRUSTED_PROVENANCE");

      expect(() =>
        computeFinancialEventReminders({
          firmId: "firm_a",
          event: { id: "e1", type: "MATURITY", eventDate: "2030-09-10", status: "CONFIRMED", provenance: "test-fixture" },
        })
      ).toThrow(/rejected in production/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  test("FR-17/FR-19: CSV Import (UTF-8 BOM, quoted multiline, duplicates, preview=0 writes, commit summary) & CSV Export formula neutralization", async () => {
    // Unit check for BOM + quoted multiline + escaped quotes
    const csvWithBom =
      '\uFEFFdisplayName,phone,email,notes\r\n"Sharma, Meera",+91 98200 11223,meera@example.com,"Line 1\n""Quoted"" line 2"\r\n';
    const parsed = parseCsvMatrix(csvWithBom);
    expect(parsed.headers).toEqual(["displayName", "phone", "email", "notes"]);
    expect(parsed.dataRows[0][0]).toBe("Sharma, Meera");
    expect(parsed.dataRows[0][3]).toBe('Line 1\n"Quoted" line 2');

    // Unit check for CSV formula neutralization
    for (const payload of ["=CMD()", "+SUM(A1)", "-1+1", "@SUM(A1)", "\t=1", "\r=1", "\n=1", "  =CMD()"]) {
      const escaped = escapeCsvCell(payload);
      const unquoted = escaped.startsWith('"') ? escaped.slice(1) : escaped;
      expect(unquoted.startsWith("'")).toBe(true);
    }

    const adv = new HttpTestClient(baseUrl);
    await adv.login("adv_a1", "TestPassword#2026");

    // Seed existing client + formula-injection-attempt client name
    const existing = await adv.req(
      "POST",
      "/clients",
      { displayName: "=HYPERLINK(\"http://evil\",\"Meera\")", phone: "+919820011223", email: "meera@example.com" },
      { headers: adv.csrfHeaders() }
    );
    expect(existing.status).toBe(201);

    // Stage CSV with 1 valid row, 1 duplicate row (matching phone), 1 invalid email row
    const importCsv = [
      "\uFEFFdisplayName,phone,email,notes",
      '"Kapoor, Kabir",+919833344555,kabir@example.com,"Interested in\nPSU bonds"',
      "Meera Dup,+91 98200 11223,other@example.com,Duplicate phone",
      "Bad Email,,not-an-email,Invalid row",
    ].join("\n");

    const staged = await adv.req("POST", "/imports", { csvText: importCsv, fileName: "leads.csv" }, { headers: adv.csrfHeaders() });
    expect(staged.status).toBe(201);
    const jobId = staged.body.job.id;

    // Preview produces summary & duplicate candidates with ZERO writes to crm_clients
    const preview = await adv.req("POST", `/imports/${jobId}/preview`, {}, { headers: adv.csrfHeaders() });
    expect(preview.status).toBe(200);
    expect(preview.body.job.summary).toEqual({ totalRows: 3, validCount: 1, duplicateCount: 1, errorCount: 1 });
    expect(preview.body.job.rows[1].duplicateCandidates[0].reason).toBe("PHONE_MATCH");
    expect(harness.collections.crmClients.all()).toHaveLength(1); // zero writes during preview!

    // Commit with SKIP on duplicate row
    const commit = await adv.req(
      "POST",
      `/imports/${jobId}/commit`,
      { resolutions: { row_1: "CREATE", row_2: "SKIP" } },
      { headers: adv.csrfHeaders() }
    );
    expect(commit.status).toBe(200);
    expect(commit.body).toMatchObject({ createdCount: 1, skippedCount: 1, updatedCount: 0, errorCount: 1 });
    expect(harness.collections.crmClients.all()).toHaveLength(2);

    // Export CSV neutralizes formula triggers
    const exported = await adv.req("POST", "/exports", { kind: "CLIENTS" }, { headers: adv.csrfHeaders() });
    expect(exported.status).toBe(200);
    expect(exported.body.rowCount).toBe(2);
    expect(exported.body.csv).toContain("'=HYPERLINK");
    expect(buildCsvExport("CLIENTS", [{ id: "1", displayName: "+1+1" }]).csv).toContain("'+1+1");
  });

  test("backend/server.js: /api/crm/v1/health/live (200) and /api/crm/v1/health/ready (503 JSON) bypass rateLimiter when DB is disconnected", async () => {
    const freePort = await new Promise<number>((resolve, reject) => {
      const s = net.createServer();
      s.on("error", reject);
      s.listen(0, "127.0.0.1", () => {
        const addr: any = s.address();
        const port = addr.port;
        s.close(() => resolve(port));
      });
    });

    const serverPath = path.join(process.cwd(), "backend", "server.js");
    const child = spawn(process.execPath, [serverPath], {
      cwd: path.join(process.cwd(), "backend"),
      env: {
        ...process.env,
        NODE_ENV: "development",
        PORT: String(freePort),
        MONGO_URI: "mongodb://127.0.0.1:1",
        AUTH_REQUIRED: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let logs = "";
    child.stdout.on("data", (chunk) => {
      logs += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      logs += String(chunk);
    });

    try {
      const base = `http://127.0.0.1:${freePort}`;
      const deadline = Date.now() + 25_000;
      let liveRes: Response | null = null;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`backend/server.js exited early (${child.exitCode}). Logs: ${logs}`);
        }
        try {
          liveRes = await fetch(`${base}/api/crm/v1/health/live`);
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      if (!liveRes) {
        throw new Error(`backend/server.js did not become reachable on ${base}. Logs: ${logs}`);
      }

      expect(liveRes.status).toBe(200);
      const liveJson: any = await liveRes.json();
      expect(liveJson).toMatchObject({ status: "ok", service: "assetarray-client-desk" });

      const readyRes = await fetch(`${base}/api/crm/v1/health/ready`);
      expect(readyRes.status).toBe(503);
      const readyJson: any = await readyRes.json();
      expect(readyJson).toEqual({
        ready: false,
        db: "unavailable",
        transactionalWrites: false,
        crmIndexesReady: false,
      });

      // Contrast: non-health CRM route hits rateLimiter and returns 503 rate-limit unavailable JSON when DB is disconnected
      const gatedRes = await fetch(`${base}/api/crm/v1/clients`);
      expect(gatedRes.status).toBe(503);
      const gatedJson: any = await gatedRes.json();
      expect(gatedJson.error).toMatch(/Request limiting is temporarily unavailable/i);
    } finally {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }, 35000);
});
