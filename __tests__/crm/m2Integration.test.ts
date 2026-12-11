import http from "node:http";
import crypto from "node:crypto";
const express = require("express");

const { createCrmRouter } = require("../../backend/crm/crmRoutes");
const { createWealthRouter } = require("../../backend/wealth/wealthRoutes");
const { createWealthProjectionService } = require("../../backend/wealth/wealthProjectionService");
const { createEventProjectionRouter } = require("../../backend/portfolios/eventProjectionRoutes");
const { createClientAccess } = require("../../backend/auth/clientAccess");
const { resolveTenant } = require("../../backend/auth/middleware");
const { createRequireCrmSession, CSRF_COOKIE } = require("../../backend/auth/cookieSession");
const {
  createOutboxWorker,
  PORTFOLIO_EVENT_TOPIC,
  applyIncomingPortfolioEvent,
} = require("../../backend/crm/outboxWorker");
const { hashPassword, newPasswordSalt } = require("../../backend/auth/crypto");
const { AuditLogger } = require("../../backend/audit/auditLogger");
const { todayInTimezone, addDaysToDateStr } = require("../../backend/crm/crmModels");

/**
 * Stateful in-memory MongoDB collection harness for M2 integration & contract tests.
 * NOTE: Real MongoDB replica-set multi-document transaction rollback and process restart durability
 * cannot be proved in-memory and require `mongo:8.0 --replSet` in CI or isolated MongoDB Atlas staging.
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
    let cur = obj;
    for (const p of path.split(".")) {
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

  async insertOne(doc: any) {
    const stored = this.clone(doc);
    if (stored._id === undefined) {
      stored._id = `oid_${this.docs.length + 1}_${Math.random().toString(36).slice(2, 8)}`;
    }
    this.checkUniqueness(stored);
    this.docs.push(stored);
    return { acknowledged: true, insertedId: stored._id };
  }

  async findOne(filter: any = {}, opts: any = {}) {
    let candidates = this.docs.filter((d) => this.matches(d, filter));
    if (opts.sort) candidates = this.sortDocs(candidates, opts.sort);
    if (candidates.length === 0) return null;
    return this.applyProjection(candidates[0], opts.projection);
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
        const created = this.applyUpdate({ ...filter }, update);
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

  async deleteOne(filter: any = {}) {
    const idx = this.docs.findIndex((d) => this.matches(d, filter));
    if (idx === -1) return { acknowledged: true, deletedCount: 0 };
    this.docs.splice(idx, 1);
    return { acknowledged: true, deletedCount: 1 };
  }

  all() {
    return this.docs.map((d) => this.clone(d));
  }
}

const TOKEN_SECRET = "m2-test-token-secret-32chars-minimum!";
const REFRESH_SECRET = "m2-test-refresh-secret-32chars-min!";

function createM2Harness() {
  const collections: Record<string, StatefulCollection> = {
    firms: new StatefulCollection([{ keys: ["id"] }]),
    users: new StatefulCollection([{ keys: ["id"] }, { keys: ["username"] }]),
    sessions: new StatefulCollection([{ keys: ["id"] }]),
    auditEvents: new StatefulCollection([{ keys: ["id"] }]),
    // Wealth domain collections
    clients: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    clientIdentityLinks: new StatefulCollection([
      { keys: ["firmId", "userId", "deviceClientId"] },
      { keys: ["firmId", "userId", "clientId"] },
    ]),
    households: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    portfolios: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    portfolioEventProjections: new StatefulCollection([
      { keys: ["firmId", "userId", "linkId", "sourceEventId"] },
    ]),
    workflowTasks: new StatefulCollection([{ keys: ["tenantId", "taskId"] }]),
    // CRM domain collections
    crmWorkspaceSettings: new StatefulCollection([{ keys: ["firmId"] }]),
    crmClients: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmClientConsents: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmClientAssignments: new StatefulCollection([{ keys: ["firmId", "userId", "clientId"] }]),
    crmInteractions: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmTasks: new StatefulCollection([
      { keys: ["firmId", "id"] },
      { keys: ["firmId", "generationKey"], partial: (d) => typeof d.generationKey === "string" },
    ]),
    crmOnboardingCases: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmOpportunities: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmFinancialEvents: new StatefulCollection([
      { keys: ["firmId", "id"] },
      { keys: ["firmId", "linkId", "sourceEventId"], partial: (d) => typeof d.linkId === "string" },
    ]),
    crmPortfolioLinks: new StatefulCollection([
      { keys: ["firmId", "id"] },
      {
        keys: ["firmId", "crmClientId", "portfolioId"],
        partial: (d) => ["PENDING_SYNC", "ACTIVE", "STALE", "ERROR"].includes(d.status),
      },
    ]),
    crmImportJobs: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmOutboxEvents: new StatefulCollection([{ keys: ["eventId"] }]),
    crmProcessedEvents: new StatefulCollection([{ keys: ["consumerId", "eventId"] }]),
    crmIdempotency: new StatefulCollection([{ keys: ["firmId", "userId", "key", "method", "path"] }]),
  };

  let dbConnected = true;
  let wealthAvailable = true;
  const wealthOnlyCollections = new Set([
    "clients",
    "portfolios",
    "portfolioEventProjections",
    "clientIdentityLinks",
  ]);

  const dbManager: any = {
    get isConnected() {
      return dbConnected;
    },
    supportsTransactions: true,
    crmIndexesReady: true,
    db: {
      command: async () => {
        if (!dbConnected) throw new Error("DB disconnected");
        return { ok: 1 };
      },
    },
    getCollection: (name: string) => {
      if (!dbConnected) return null;
      if (!wealthAvailable && wealthOnlyCollections.has(name)) return null;
      return collections[name] || null;
    },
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

  const clientAccess = createClientAccess(dbManager);
  const wealthProjectionService = createWealthProjectionService({
    dbManager,
    auditedCommit,
    auditLogger,
    clientAccess,
  });

  const outboxWorker = createOutboxWorker({ dbManager, auditedCommit, auditLogger });
  outboxWorker.registerConsumer(PORTFOLIO_EVENT_TOPIC, applyIncomingPortfolioEvent);

  const app = express();
  app.use(express.json({ limit: "6mb" }));
  app.use(
    "/api/crm/v1",
    createCrmRouter({
      dbManager,
      auditedCommit,
      auditLogger,
      tokenSecret: TOKEN_SECRET,
      refreshSecret: REFRESH_SECRET,
      accessTtlSeconds: 900,
      refreshTtlSeconds: 86400,
      authRequired: true,
      isDbConnected: () => dbConnected,
      wealthProjectionService,
    }),
  );
  app.use(
    "/api/wealth/v1",
    createWealthRouter({
      dbManager,
      auditedCommit,
      auditLogger,
      clientAccess,
      wealthProjectionService,
      tokenSecret: TOKEN_SECRET,
      authRequired: true,
      isDbConnected: () => dbConnected,
    }),
  );
  const requireCrmSession = createRequireCrmSession({
    dbManager,
    tokenSecret: TOKEN_SECRET,
    authRequired: true,
    isDbReady: () => dbConnected,
  });
  app.use(
    "/api/v4/links/:linkId/events",
    requireCrmSession,
    resolveTenant,
    createEventProjectionRouter(dbManager, auditedCommit, clientAccess),
  );

  return {
    app,
    collections,
    dbManager,
    auditLogger,
    auditedCommit,
    wealthProjectionService,
    outboxWorker,
    setWealthAvailable: (flag: boolean) => {
      wealthAvailable = flag;
    },
    setDbConnected: (flag: boolean) => {
      dbConnected = flag;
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
  }

  async req(
    method: string,
    path: string,
    body?: any,
    opts: { headers?: Record<string, string>; prefix?: string } = {},
  ) {
    const prefix = opts.prefix || "/api/crm/v1";
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(opts.headers || {}),
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (Object.keys(this.cookies).length > 0) {
      headers["Cookie"] = Object.entries(this.cookies)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("; ");
    }
    const res = await fetch(`${this.baseUrl}${prefix}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.absorbSetCookies(res.headers);
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, headers: res.headers, body: json };
  }

  async login(username: string, password = "TestPassword#2026") {
    return this.req("POST", "/auth/session", { username, password });
  }

  csrfHeaders(extra: Record<string, string> = {}) {
    return {
      "X-CSRF-Token": this.cookies[CSRF_COOKIE] || "",
      ...extra,
    };
  }
}

function sha256Hex(v: string) {
  return crypto.createHash("sha256").update(v).digest("hex");
}

async function seedSyntheticFixtures(harness: ReturnType<typeof createM2Harness>) {
  await harness.collections.firms.insertOne({ id: "firm_a", name: "Firm Alpha", status: "ACTIVE" });
  await harness.collections.firms.insertOne({ id: "firm_b", name: "Firm Beta", status: "ACTIVE" });

  const makeUser = async (id: string, username: string, role: string, firmId: string) => {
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
      passwordHash: hashPassword("TestPassword#2026", salt),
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

describe("AssetArray Client Desk M2 — Integration, Outbox, Summary Truth & Crosswalk Gate (FR-21..FR-25, AA-28, §24-26, §30.1)", () => {
  let harness: ReturnType<typeof createM2Harness>;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    harness = createM2Harness();
    await seedSyntheticFixtures(harness);
    const started = await startServer(harness.app);
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  test("Blueprint §24 (Meera Sharma maturity 20 Jan 2027, 14d & 7d offsets, revision 2 -> 22 Jan preserving DONE historical task), FR-21..FR-24, and Idempotency-Key", async () => {
    const admin = new HttpTestClient(baseUrl);
    const adv1 = new HttpTestClient(baseUrl);
    await admin.login("admin_a");
    await adv1.login("adv_a1");

    // Configure firm defaultLeadDays = [14, 7]
    const ws = await admin.req(
      "PATCH",
      "/workspace/settings",
      { expectedVersion: 0, defaultLeadDays: [14, 7], weekendShiftPolicy: "KEEP_EXACT" },
      { headers: admin.csrfHeaders() },
    );
    expect(ws.status).toBe(200);

    // Seed Wealth client (Meera Sharma) & authorized Bond portfolio (verified maturity 2027-01-20)
    await harness.collections.clients.insertOne({
      id: "wc_meera",
      firmId: "firm_a",
      name: "Meera Sharma",
      email: "meera.sharma@example.com",
      phone: "+91 98200 10001",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_meera_bonds",
      firmId: "firm_a",
      clientId: "wc_meera",
      name: "Meera Fixed Income Core",
      mandateType: "Advisory",
      custodianType: "NSDL",
      currency: "INR",
      cashBalance: "250000.00",
      dataPrivacyMode: "DATA_MINIMIZED",
      version: 1,
      updatedAt: "2026-12-08T06:00:00Z",
      holdings: [
        {
          id: "h_rec_54ec",
          assetClass: "Bonds",
          assetName: "REC 54EC Bond 2027",
          ticker: "REC54EC",
          currentValue: "1500000.00",
          fixedIncomeTerms: {
            schemaVersion: 1,
            status: "VERIFIED",
            source: "NSDL Demat Statement",
            verificationDate: "2026-12-08",
            issueDate: "2022-01-20",
            maturityDate: "2027-01-20",
            calendarTimeZone: "Asia/Kolkata",
            couponRatePct: "5.25",
            couponFrequency: "ANNUAL",
            schedule: [],
          },
        },
      ],
    });

    // Create CRM client for Meera Sharma
    const crmClientRes = await adv1.req(
      "POST",
      "/clients",
      { displayName: "Meera Sharma", phone: "+91 98200 10001", email: "meera.sharma@example.com" },
      { headers: adv1.csrfHeaders() },
    );
    expect(crmClientRes.status).toBe(201);
    const crmClientId = crmClientRes.body.client.id;

    // 1. Discover candidates (INT-01)
    const candRes = await adv1.req("GET", `/clients/${crmClientId}/link-candidates?clientRef=Meera`);
    expect(candRes.status).toBe(200);
    expect(candRes.body.items).toHaveLength(1);
    expect(candRes.body.items[0]).toMatchObject({
      wealthClientId: "wc_meera",
      portfolioId: "pf_meera_bonds",
      hasFixedIncomeTerms: true,
      alreadyLinked: false,
    });

    // 2. Create portfolio link with Idempotency-Key (replay + conflict)
    const linkPayload = {
      wealthClientId: "wc_meera",
      portfolioId: "pf_meera_bonds",
      scopes: ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"],
      consentRef: "CONSENT-MEERA-2026-12-08",
    };
    const linkHeaders = adv1.csrfHeaders({ "Idempotency-Key": "idem-link-meera-1" });
    const linkRes = await adv1.req("POST", `/clients/${crmClientId}/portfolio-links`, linkPayload, {
      headers: linkHeaders,
    });
    expect(linkRes.status).toBe(201);
    expect(linkRes.body.link.status).toBe("ACTIVE");
    expect(linkRes.body.eventsSynced).toBe(1);
    const linkId = linkRes.body.link.id;

    // Replay returns same link
    const linkReplay = await adv1.req("POST", `/clients/${crmClientId}/portfolio-links`, linkPayload, {
      headers: linkHeaders,
    });
    expect(linkReplay.status).toBe(201);
    expect(linkReplay.body.link.id).toBe(linkId);

    // Different payload with same Idempotency-Key -> 409 IDEMPOTENCY_CONFLICT
    const linkIdemConflict = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      { ...linkPayload, consentRef: "DIFFERENT-REF" },
      { headers: linkHeaders },
    );
    expect(linkIdemConflict.status).toBe(409);
    expect(linkIdemConflict.body.code).toBe("IDEMPOTENCY_CONFLICT");

    // Duplicate active link without idempotency key -> 409 LINK_ALREADY_EXISTS
    const dupLink = await adv1.req("POST", `/clients/${crmClientId}/portfolio-links`, linkPayload, {
      headers: adv1.csrfHeaders(),
    });
    expect(dupLink.status).toBe(409);
    expect(dupLink.body.code).toBe("LINK_ALREADY_EXISTS");

    // Verify 14d (2027-01-06) and 7d (2027-01-13) tasks were created
    const linkDetail = await adv1.req("GET", `/portfolio-links/${linkId}`);
    expect(linkDetail.status).toBe(200);
    expect(linkDetail.body.events).toHaveLength(1);
    const linkedEvent = linkDetail.body.events[0];
    expect(linkedEvent.origin).toBe("ASSETARRAY_LINKED");
    expect(linkedEvent.eventDate).toBe("2027-01-20");
    expect(linkedEvent.instrumentLabel).toBe("REC 54EC Bond 2027");

    const tasksList = await adv1.req("GET", `/tasks?clientId=${crmClientId}`);
    expect(tasksList.status).toBe(200);
    const maturityTasks = tasksList.body.items.filter((t: any) => t.sourceEventId === linkedEvent.id);
    expect(maturityTasks).toHaveLength(2);
    const task14d = maturityTasks.find((t: any) => t.dueDate === "2027-01-06");
    const task7d = maturityTasks.find((t: any) => t.dueDate === "2027-01-13");
    expect(task14d).toBeTruthy();
    expect(task7d).toBeTruthy();
    expect(task14d.origin).toBe("ASSETARRAY_LINKED");

    // 3. Complete the 14-day task (simulating 6 Jan call completed)
    const complete14 = await adv1.req(
      "POST",
      `/tasks/${task14d.id}/complete`,
      { expectedVersion: task14d.version, outcome: "Called Meera about maturity" },
      { headers: adv1.csrfHeaders() },
    );
    expect(complete14.status).toBe(200);
    expect(complete14.body.task.status).toBe("DONE");

    // Also add an independent MANUAL task to verify it is never touched by linked syncs
    const manualTaskRes = await adv1.req(
      "POST",
      `/clients/${crmClientId}/tasks`,
      { title: "Manual tax doc reminder", dueDate: "2027-01-10" },
      { headers: adv1.csrfHeaders() },
    );
    expect(manualTaskRes.status).toBe(201);
    const manualTaskId = manualTaskRes.body.task.id;

    // 4. Publish revision 2 via /api/wealth/v1/event-projections moving maturity date to 2027-01-22
    // Wait: derived event currently has sourceRevision = 1, so we first query current event or publish rev 1->2:
    // publishEventProjection checks currentRev in portfolioEventProjections (0 if not stored yet, so expectedRevision: 0 creates rev 1, then expectedRevision: 1 updates to rev 2).
    const pubRev1 = await adv1.req(
      "POST",
      "/event-projections",
      {
        portfolioId: "pf_meera_bonds",
        wealthClientId: "wc_meera",
        sourceEventId: linkedEvent.sourceEventId,
        status: "CONFIRMED",
        expectedRevision: 0,
        sharingConfirmed: true,
        kind: "MATURITY",
        instrumentLabel: "REC 54EC Bond 2027",
        eventDate: "2027-01-20",
        dateTimezone: "Asia/Kolkata",
        sourceVerifiedOn: "2026-12-08",
        reminderOffsets: [14, 7],
      },
      { prefix: "/api/wealth/v1", headers: adv1.csrfHeaders() },
    );
    expect(pubRev1.status).toBe(201);

    const pubRev2 = await adv1.req(
      "POST",
      "/event-projections",
      {
        portfolioId: "pf_meera_bonds",
        wealthClientId: "wc_meera",
        sourceEventId: linkedEvent.sourceEventId,
        status: "CONFIRMED",
        expectedRevision: 1,
        sharingConfirmed: true,
        kind: "MATURITY",
        instrumentLabel: "REC 54EC Bond 2027",
        eventDate: "2027-01-22",
        dateTimezone: "Asia/Kolkata",
        sourceVerifiedOn: "2026-12-10",
        reminderOffsets: [14, 7],
      },
      { prefix: "/api/wealth/v1", headers: adv1.csrfHeaders() },
    );
    expect(pubRev2.status).toBe(200);
    expect(pubRev2.body.event.sourceRevision).toBe(2);

    // Run outboxWorker sweep -> processes outbox events
    const sweep = await harness.outboxWorker.runSweep(new Date().toISOString());
    expect(sweep.processedCount).toBeGreaterThanOrEqual(2);

    // Verify:
    // - linkedEvent moved to 2027-01-22 with sourceRevision=2
    // - 14d task remains DONE on 2027-01-06!
    // - 7d pending task rescheduled from 2027-01-13 -> 2027-01-15!
    // - manual task untouched
    const afterRev2Link = await adv1.req("GET", `/portfolio-links/${linkId}`);
    expect(afterRev2Link.body.events[0].eventDate).toBe("2027-01-22");
    expect(afterRev2Link.body.events[0].sourceRevision).toBe(2);

    const t14After = await adv1.req("GET", `/tasks/${task14d.id}`);
    expect(t14After.body.task.status).toBe("DONE");
    expect(t14After.body.task.dueDate).toBe("2027-01-06");

    const t7After = await adv1.req("GET", `/tasks/${task7d.id}`);
    expect(t7After.body.task.status).toBe("OPEN");
    expect(t7After.body.task.dueDate).toBe("2027-01-15");

    const manualAfter = await adv1.req("GET", `/tasks/${manualTaskId}`);
    expect(manualAfter.body.task.status).toBe("OPEN");
    expect(manualAfter.body.task.dueDate).toBe("2027-01-10");

    // 5. Idempotency on resync & revoke + post-revoke cleanup
    const resyncHeaders = adv1.csrfHeaders({ "Idempotency-Key": "idem-resync-1" });
    const resync1 = await adv1.req("POST", `/portfolio-links/${linkId}/resync`, {}, { headers: resyncHeaders });
    const resyncReplay = await adv1.req("POST", `/portfolio-links/${linkId}/resync`, {}, { headers: resyncHeaders });
    expect(resync1.status).toBe(200);
    expect(resyncReplay.status).toBe(200);
    expect(resyncReplay.body.link.version).toBe(resync1.body.link.version);

    const revokeHeaders = adv1.csrfHeaders({ "Idempotency-Key": "idem-revoke-1" });
    const revokePayload = { expectedVersion: resync1.body.link.version, reason: "Consent expired" };
    const revoke1 = await adv1.req("POST", `/portfolio-links/${linkId}/revoke`, revokePayload, {
      headers: revokeHeaders,
    });
    const revokeReplay = await adv1.req("POST", `/portfolio-links/${linkId}/revoke`, revokePayload, {
      headers: revokeHeaders,
    });
    const revokeConflict = await adv1.req(
      "POST",
      `/portfolio-links/${linkId}/revoke`,
      { expectedVersion: resync1.body.link.version, reason: "Different reason" },
      { headers: revokeHeaders },
    );
    expect(revoke1.status).toBe(200);
    expect(revoke1.body.link.status).toBe("REVOKED");
    expect(revoke1.body.cancelledTasksCount).toBe(1); // Only pending 7d task cancelled; 14d DONE & manual OPEN preserved!
    expect(revokeReplay.status).toBe(200);
    expect(revokeReplay.body.link.status).toBe("REVOKED");
    expect(revokeConflict.status).toBe(409);

    // Check task states after revoke
    expect((await adv1.req("GET", `/tasks/${task7d.id}`)).body.task.status).toBe("CANCELLED");
    expect((await adv1.req("GET", `/tasks/${task14d.id}`)).body.task.status).toBe("DONE");
    expect((await adv1.req("GET", `/tasks/${manualTaskId}`)).body.task.status).toBe("OPEN");

    // Re-linking after REVOKED is permitted by partial unique index
    const relink = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      { ...linkPayload, consentRef: "CONSENT-MEERA-REAUTHORIZED" },
      { headers: adv1.csrfHeaders() },
    );
    expect(relink.status).toBe(201);
    expect(relink.body.link.status).toBe("ACTIVE");
  });

  test("§25 Failure Matrix: Wealth offline (manual CRM works + summary stale), duplicate event dedupe, stale sourceRevision ignored, CANCELLED/ESTIMATED/UNKNOWN/past-due, link revoked during job, NODE_ENV=production untrusted provenance 422 -> DEAD_LETTER", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_fail",
      firmId: "firm_a",
      name: "Failure Matrix Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_fail",
      firmId: "firm_a",
      clientId: "wc_fail",
      name: "Fail Matrix Bonds",
      currency: "INR",
      version: 1,
      holdings: [],
    });

    const crmClientRes = await adv1.req(
      "POST",
      "/clients",
      { displayName: "Failure Matrix CRM" },
      { headers: adv1.csrfHeaders() },
    );
    const crmClientId = crmClientRes.body.client.id;

    // Link portfolio (initially 0 events)
    const linkRes = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      {
        wealthClientId: "wc_fail",
        portfolioId: "pf_fail",
        scopes: ["EVENT_DATES", "SUMMARY"],
        consentRef: "CONSENT-FAIL-1",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(linkRes.status).toBe(201);
    const linkId = linkRes.body.link.id;

    // Manual CRM task + manual financial event to prove preservation & offline availability
    const manualFe = await adv1.req(
      "POST",
      `/clients/${crmClientId}/financial-events`,
      { type: "MATURITY", instrumentLabel: "Manual FD", eventDate: "2028-05-10", leadDays: [7] },
      { headers: adv1.csrfHeaders() },
    );
    expect(manualFe.status).toBe(201);
    const manualTaskId = manualFe.body.tasks[0].id;

    // 1. Wealth offline/unavailable -> summary returns stale/unavailable, manual CRM flows still succeed
    harness.setWealthAvailable(false);
    const summaryOffline = await adv1.req("GET", `/clients/${crmClientId}/portfolio-summary`);
    expect(summaryOffline.status).toBe(200);
    expect(summaryOffline.body).toMatchObject({
      available: false,
      stale: true,
      summary: null,
    });

    const offlineManualTask = await adv1.req(
      "POST",
      `/clients/${crmClientId}/tasks`,
      { title: "Manual call while Wealth offline", dueDate: "2027-02-01" },
      { headers: adv1.csrfHeaders() },
    );
    expect(offlineManualTask.status).toBe(201);

    // Resync while Wealth unavailable -> 503 and link becomes STALE
    const resyncOffline = await adv1.req("POST", `/portfolio-links/${linkId}/resync`, {}, { headers: adv1.csrfHeaders() });
    expect(resyncOffline.status).toBe(503);
    const linkWhileStale = await adv1.req("GET", `/portfolio-links/${linkId}`);
    expect(linkWhileStale.body.link.status).toBe("STALE");

    harness.setWealthAvailable(true);
    const resyncRecovered = await adv1.req("POST", `/portfolio-links/${linkId}/resync`, {}, { headers: adv1.csrfHeaders() });
    expect(resyncRecovered.status).toBe(200);
    expect(resyncRecovered.body.link.status).toBe("ACTIVE");

    // 2. Duplicate outbox event deduplicated via crmProcessedEvents + generationKey
    const outboxEvId = crypto.randomUUID();
    const sharedSourceEventId = sha256Hex("src-ev-dedupe-1");
    const basePayload = {
      schemaVersion: 1,
      eventId: outboxEvId,
      type: PORTFOLIO_EVENT_TOPIC,
      firmId: "firm_a",
      wealthClientId: "wc_fail",
      portfolioId: "pf_fail",
      sourceEventId: sharedSourceEventId,
      sourceRevision: 2,
      kind: "MATURITY",
      instrumentRef: sha256Hex("inst-1"),
      instrumentLabel: "Hidden Without Scope",
      eventDate: "2028-06-15",
      dateTimezone: "Asia/Kolkata",
      status: "CONFIRMED",
      sourceAsOf: "2026-12-11T10:00:00Z",
      occurredAt: "2026-12-11T10:00:00Z",
      provenance: "ADVISER_VERIFIED",
      reminderOffsets: [7],
    };

    const firstApply = await applyIncomingPortfolioEvent(
      { eventId: outboxEvId, payload: basePayload },
      { dbManager: harness.dbManager, auditedCommit: harness.auditedCommit, auditLogger: harness.auditLogger },
    );
    expect(firstApply.appliedCount).toBe(1);

    // Exact duplicate eventId skipped via crmProcessedEvents
    const dupApply = await applyIncomingPortfolioEvent(
      { eventId: outboxEvId, payload: basePayload },
      { dbManager: harness.dbManager, auditedCommit: harness.auditedCommit, auditLogger: harness.auditLogger },
    );
    expect(dupApply).toMatchObject({ skipped: true, reason: "DUPLICATE_EVENT" });

    // MINIMAL_LABELS was NOT granted on this link -> instrumentLabel must remain null
    const linkedEvents = harness.collections.crmFinancialEvents
      .all()
      .filter((e) => e.linkId === linkId && e.sourceEventId === sharedSourceEventId);
    expect(linkedEvents).toHaveLength(1);
    expect(linkedEvents[0].instrumentLabel).toBeNull();

    // 3. Older or equal sourceRevision (with a new outbox eventId) is ignored
    const staleRevOutboxId = crypto.randomUUID();
    const staleApply = await applyIncomingPortfolioEvent(
      {
        eventId: staleRevOutboxId,
        payload: { ...basePayload, eventId: staleRevOutboxId, sourceRevision: 2, eventDate: "2028-07-01" },
      },
      { dbManager: harness.dbManager, auditedCommit: harness.auditedCommit, auditLogger: harness.auditLogger },
    );
    expect(staleApply.appliedCount).toBe(0);
    const stillOldDate = await harness.collections.crmFinancialEvents.findOne({
      firmId: "firm_a",
      linkId,
      sourceEventId: sharedSourceEventId,
    });
    expect(stillOldDate.eventDate).toBe("2028-06-15");

    // 4. Date cancelled -> cancels only pending linked task; manual task untouched
    const linkedTasksBeforeCancel = harness.collections.crmTasks
      .all()
      .filter((t) => t.sourceEventId === stillOldDate.id);
    expect(linkedTasksBeforeCancel).toHaveLength(1);
    expect(linkedTasksBeforeCancel[0].status).toBe("OPEN");

    const cancelEventId = crypto.randomUUID();
    const cancelApply = await applyIncomingPortfolioEvent(
      {
        eventId: cancelEventId,
        payload: {
          ...basePayload,
          eventId: cancelEventId,
          sourceRevision: 3,
          status: "CANCELLED",
        },
      },
      { dbManager: harness.dbManager, auditedCommit: harness.auditedCommit, auditLogger: harness.auditLogger },
    );
    expect(cancelApply.appliedCount).toBe(1);
    const linkedTaskAfterCancel = await harness.collections.crmTasks.findOne({ id: linkedTasksBeforeCancel[0].id });
    expect(linkedTaskAfterCancel.status).toBe("CANCELLED");
    const manualTaskAfterCancel = await harness.collections.crmTasks.findOne({ id: manualTaskId });
    expect(manualTaskAfterCancel.status).toBe("OPEN");

    // 5. ESTIMATED -> single VERIFY_ESTIMATED_DATE, UNKNOWN -> zero reminders, Past-due CONFIRMED -> single MATURITY_REVIEW
    const todayIst = todayInTimezone("Asia/Kolkata");
    for (const tc of [
      {
        sourceEventId: sha256Hex("est-ev"),
        status: "ESTIMATED",
        eventDate: addDaysToDateStr(todayIst, 30),
        expectedTypes: ["VERIFY_ESTIMATED_DATE"],
      },
      {
        sourceEventId: sha256Hex("unk-ev"),
        status: "UNKNOWN",
        eventDate: addDaysToDateStr(todayIst, 30),
        expectedTypes: [],
      },
      {
        sourceEventId: sha256Hex("past-ev"),
        status: "CONFIRMED",
        eventDate: "2020-01-15",
        expectedTypes: ["MATURITY_REVIEW"],
      },
    ]) {
      const evId = crypto.randomUUID();
      await applyIncomingPortfolioEvent(
        {
          eventId: evId,
          payload: {
            ...basePayload,
            eventId: evId,
            sourceEventId: tc.sourceEventId,
            sourceRevision: 1,
            status: tc.status,
            eventDate: tc.eventDate,
          },
        },
        { dbManager: harness.dbManager, auditedCommit: harness.auditedCommit, auditLogger: harness.auditLogger },
      );
      const fe = await harness.collections.crmFinancialEvents.findOne({
        firmId: "firm_a",
        linkId,
        sourceEventId: tc.sourceEventId,
      });
      const tasks = harness.collections.crmTasks.all().filter((t) => t.sourceEventId === fe.id);
      expect(tasks.map((t) => t.type)).toEqual(tc.expectedTypes);
    }

    // 6. NODE_ENV=production rejects demo/test provenance -> 422 on Wealth API and DEAD_LETTER in outboxWorker
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const prodReject = await adv1.req(
        "POST",
        "/event-projections",
        {
          portfolioId: "pf_fail",
          wealthClientId: "wc_fail",
          sourceEventId: sha256Hex("demo-ev"),
          status: "CONFIRMED",
          expectedRevision: 0,
          sharingConfirmed: true,
          kind: "MATURITY",
          eventDate: "2028-09-01",
          provenance: "demo_seed_v1",
        },
        { prefix: "/api/wealth/v1", headers: adv1.csrfHeaders() },
      );
      expect(prodReject.status).toBe(422);
      expect(prodReject.body.code).toBe("UNTRUSTED_PROVENANCE");

      const badOutboxId = crypto.randomUUID();
      await harness.collections.crmOutboxEvents.insertOne({
        eventId: badOutboxId,
        topic: PORTFOLIO_EVENT_TOPIC,
        firmId: "firm_a",
        payload: {
          ...basePayload,
          eventId: badOutboxId,
          sourceEventId: sha256Hex("bad-prod-outbox"),
          sourceRevision: 1,
          provenance: "test_fixture",
        },
        state: "PENDING",
        attempts: 0,
        availableAt: new Date(Date.now() - 1000).toISOString(),
      });
      const deadSweep = await harness.outboxWorker.runSweep(new Date().toISOString());
      expect(deadSweep.deadLetterCount).toBe(1);
      const deadDoc = await harness.collections.crmOutboxEvents.findOne({ eventId: badOutboxId });
      expect(deadDoc.state).toBe("DEAD_LETTER");
      expect(deadDoc.lastError).toMatch(/rejected in production/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    // 7. Link revoked during job / Wealth portfolio removed before resync
    const curLink = await adv1.req("GET", `/portfolio-links/${linkId}`);
    await adv1.req(
      "POST",
      `/portfolio-links/${linkId}/revoke`,
      { expectedVersion: curLink.body.link.version, reason: "Revoked before outbox delivery" },
      { headers: adv1.csrfHeaders() },
    );
    const postRevokeEvId = crypto.randomUUID();
    const postRevokeApply = await applyIncomingPortfolioEvent(
      {
        eventId: postRevokeEvId,
        payload: {
          ...basePayload,
          eventId: postRevokeEvId,
          sourceEventId: sha256Hex("post-revoke-ev"),
          sourceRevision: 1,
          eventDate: "2029-01-01",
        },
      },
      { dbManager: harness.dbManager, auditedCommit: harness.auditedCommit, auditLogger: harness.auditLogger },
    );
    expect(postRevokeApply).toMatchObject({ skipped: true, reason: "NO_ACTIVE_LINK", appliedCount: 0 });
  });

  test("AA-28 Summary projection zero/null/cash separation, SCOPE_DENIED, and eventProjectionRoutes outbox atomic emit", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_sum",
      firmId: "firm_a",
      name: "Summary Truth Client",
      assignedUserIds: ["u_adv_a1"],
    });

    // Empty holdings + null cash -> totalRecordedValue: "0", cashBalance: null, INSUFFICIENT_DATA
    await harness.collections.portfolios.insertOne({
      id: "pf_empty",
      firmId: "firm_a",
      clientId: "wc_sum",
      name: "Empty Portfolio",
      currency: "INR",
      cashBalance: null,
      version: 1,
      holdings: [],
    });
    // Partial holdings (1 valued, 1 null) + cash "75000.50" -> totalRecordedValue: null, cashBalance: "75000.5", PARTIAL
    await harness.collections.portfolios.insertOne({
      id: "pf_partial",
      firmId: "firm_a",
      clientId: "wc_sum",
      name: "Partial Portfolio",
      currency: "INR",
      cashBalance: "75000.50",
      version: 2,
      holdings: [
        { id: "h1", assetClass: "Bonds", assetName: "SGB 2028", currentValue: "125000.25" },
        { id: "h2", assetClass: "Equity", assetName: "Unvalued Private Share", currentValue: null },
      ],
    });

    const emptyRes = await adv1.req("GET", "/portfolios/pf_empty/summary-projection", undefined, {
      prefix: "/api/wealth/v1",
    });
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body).toMatchObject({
      holdingsCount: 0,
      knownValuedCount: 0,
      unknownValuedCount: 0,
      totalRecordedValue: "0",
      cashBalance: null,
      dataQuality: "INSUFFICIENT_DATA",
    });

    const partialRes = await adv1.req("GET", "/portfolios/pf_partial/summary-projection", undefined, {
      prefix: "/api/wealth/v1",
    });
    expect(partialRes.status).toBe(200);
    expect(partialRes.body).toMatchObject({
      holdingsCount: 2,
      knownValuedCount: 1,
      unknownValuedCount: 1,
      totalRecordedValue: null, // Never fabricated or summed as zero!
      cashBalance: "75000.5",
      dataQuality: "PARTIAL",
    });

    // Link CRM client WITHOUT SUMMARY scope -> 403 SCOPE_DENIED
    const crmClientRes = await adv1.req(
      "POST",
      "/clients",
      { displayName: "Summary Scope Client" },
      { headers: adv1.csrfHeaders() },
    );
    const crmClientId = crmClientRes.body.client.id;

    const noSummaryLink = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      {
        wealthClientId: "wc_sum",
        portfolioId: "pf_partial",
        scopes: ["EVENT_DATES"],
        consentRef: "CONSENT-EVENTS-ONLY",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(noSummaryLink.status).toBe(201);
    const deniedSummary = await adv1.req("GET", `/clients/${crmClientId}/portfolio-summary`);
    expect(deniedSummary.status).toBe(403);
    expect(deniedSummary.body.code).toBe("SCOPE_DENIED");

    // Verify eventProjectionRoutes (/api/v4/links/:linkId/events) atomically inserts crmOutboxEvents
    const identityLinkId = crypto.randomUUID();
    await harness.collections.clientIdentityLinks.insertOne({
      id: identityLinkId,
      firmId: "firm_a",
      userId: "u_adv_a1",
      clientId: "wc_sum",
      deviceClientId: "dev_sum_1",
      createdAt: new Date().toISOString(),
    });
    const devicePortfolioId = sha256Hex("device-portfolio:" + identityLinkId);
    await harness.collections.portfolios.insertOne({
      id: devicePortfolioId,
      firmId: "firm_a",
      clientId: "wc_sum",
      name: "Device Linked Portfolio",
      currency: "INR",
      version: 1,
      holdings: [],
    });
    const crmLinkForDevice = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      {
        wealthClientId: "wc_sum",
        portfolioId: devicePortfolioId,
        scopes: ["EVENT_DATES", "SUMMARY"],
        consentRef: "CONSENT-DEVICE-PORTFOLIO",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(crmLinkForDevice.status).toBe(201);

    const v4SourceEventId = sha256Hex("v4-device-event-1");
    const v4InstrumentRef = sha256Hex("v4-inst-1");
    const v4Pub = await adv1.req(
      "POST",
      `/links/${identityLinkId}/events`,
      {
        sourceEventId: v4SourceEventId,
        instrumentRef: v4InstrumentRef,
        kind: "COUPON_DUE",
        eventDate: "2027-08-15",
        dateTimezone: "Asia/Kolkata",
        sourceVerifiedOn: "2026-12-10",
        status: "CONFIRMED",
        expectedRevision: 0,
        sharingConfirmed: true,
        reminderOffsets: [7],
      },
      { prefix: "/api/v4", headers: adv1.csrfHeaders() },
    );
    expect(v4Pub.status).toBe(201);

    // Outbox event must have been atomically inserted
    const queued = harness.collections.crmOutboxEvents
      .all()
      .filter((e) => e.topic === PORTFOLIO_EVENT_TOPIC && e.payload?.sourceEventId === v4SourceEventId);
    expect(queued).toHaveLength(1);

    const sweep = await harness.outboxWorker.runSweep(new Date().toISOString());
    expect(sweep.processedCount).toBe(1);

    const syncedEvent = await harness.collections.crmFinancialEvents.findOne({
      firmId: "firm_a",
      linkId: crmLinkForDevice.body.link.id,
      sourceEventId: v4SourceEventId,
    });
    expect(syncedEvent).toBeTruthy();
    expect(syncedEvent.eventDate).toBe("2027-08-15");
    expect(syncedEvent.type).toBe("COUPON_DUE");
  });

  test("INT-01..05 Cross-tenant & unassigned adviser 404/403 isolation + GET /migration/crosswalk-preview read-only zero-write verification (ADMIN vs non-admin 403)", async () => {
    const admin = new HttpTestClient(baseUrl);
    const adv1 = new HttpTestClient(baseUrl);
    const adv2 = new HttpTestClient(baseUrl);
    const analyst = new HttpTestClient(baseUrl);
    const ops = new HttpTestClient(baseUrl);
    const comp = new HttpTestClient(baseUrl);
    const firmB = new HttpTestClient(baseUrl);

    await Promise.all([
      admin.login("admin_a"),
      adv1.login("adv_a1"),
      adv2.login("adv_a2"),
      analyst.login("analyst_a"),
      ops.login("ops_a"),
      comp.login("comp_a"),
      firmB.login("adv_b1"),
    ]);

    // Seed Wealth records in firm_a (assigned only to u_adv_a1)
    await harness.collections.clients.insertOne({
      id: "wc_iso_1",
      firmId: "firm_a",
      name: "Linked Wealth Client",
      email: "linked@example.com",
      phone: "+91 98200 77701",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.clients.insertOne({
      id: "wc_iso_ext",
      firmId: "firm_a",
      name: "ExternalRef Wealth Client",
      email: "extref@example.com",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.clients.insertOne({
      id: "wc_iso_contact",
      firmId: "firm_a",
      name: "Contact Candidate Wealth",
      email: "contactmatch@example.com",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.clients.insertOne({
      id: "wc_iso_only",
      firmId: "firm_a",
      name: "Wealth Only Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_iso_1",
      firmId: "firm_a",
      clientId: "wc_iso_1",
      name: "Iso Portfolio 1",
      currency: "INR",
      version: 1,
      holdings: [],
    });

    // Firm B wealth record (must never appear in Firm A crosswalk or candidates)
    await harness.collections.clients.insertOne({
      id: "wc_firm_b",
      firmId: "firm_b",
      name: "Firm B Wealth",
      assignedUserIds: ["u_adv_b1"],
    });

    // CRM records in firm_a
    const c1 = (
      await adv1.req("POST", "/clients", { displayName: "Linked CRM Client", email: "linked@example.com" }, { headers: adv1.csrfHeaders() })
    ).body.client;
    await adv1.req(
      "POST",
      "/clients",
      { displayName: "ExtRef CRM Client", externalRef: "wc_iso_ext" },
      { headers: adv1.csrfHeaders() },
    );
    await adv1.req(
      "POST",
      "/clients",
      { displayName: "Contact CRM Client", email: "contactmatch@example.com" },
      { headers: adv1.csrfHeaders() },
    );
    await adv1.req(
      "POST",
      "/clients",
      { displayName: "CRM Only Client", email: "crmonly@example.com" },
      { headers: adv1.csrfHeaders() },
    );

    const linkRes = await adv1.req(
      "POST",
      `/clients/${c1.id}/portfolio-links`,
      {
        wealthClientId: "wc_iso_1",
        portfolioId: "pf_iso_1",
        scopes: ["EVENT_DATES", "SUMMARY"],
        consentRef: "CONSENT-ISO-1",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(linkRes.status).toBe(201);
    const linkId = linkRes.body.link.id;

    // Unassigned Firm A adviser (adv2) & Firm B adviser (firmB) receive 404 on CRM & Wealth endpoints
    for (const outsider of [adv2, firmB]) {
      const checks = await Promise.all([
        outsider.req("GET", `/clients/${c1.id}/link-candidates`),
        outsider.req(
          "POST",
          `/clients/${c1.id}/portfolio-links`,
          { wealthClientId: "wc_iso_1", portfolioId: "pf_iso_1", scopes: ["EVENT_DATES"], consentRef: "HIJACK" },
          { headers: outsider.csrfHeaders() },
        ),
        outsider.req("GET", `/portfolio-links/${linkId}`),
        outsider.req("POST", `/portfolio-links/${linkId}/revoke`, { expectedVersion: 2 }, { headers: outsider.csrfHeaders() }),
        outsider.req("POST", `/portfolio-links/${linkId}/resync`, {}, { headers: outsider.csrfHeaders() }),
        outsider.req("GET", `/clients/${c1.id}/portfolio-summary`),
        outsider.req("GET", "/portfolios/pf_iso_1/event-projection", undefined, {
          prefix: "/api/wealth/v1",
        }),
        outsider.req("GET", "/portfolios/pf_iso_1/summary-projection", undefined, {
          prefix: "/api/wealth/v1",
        }),
      ]);
      for (const r of checks) {
        expect(r.status).toBe(404);
      }
      const cands = await outsider.req("GET", "/portfolio-candidates", undefined, { prefix: "/api/wealth/v1" });
      expect(cands.status).toBe(200);
      expect(cands.body.items.some((i: any) => i.portfolioId === "pf_iso_1")).toBe(false);
    }

    // Crosswalk preview: non-admin roles receive 403
    for (const nonAdmin of [adv1, analyst, ops, comp]) {
      const denied = await nonAdmin.req("GET", "/migration/crosswalk-preview");
      expect(denied.status).toBe(403);
    }

    // Snapshot counts before ADMIN crosswalk preview
    const beforeCounts = Object.fromEntries(
      Object.entries(harness.collections).map(([k, col]) => [k, col.all().length]),
    );

    const previewRes = await admin.req("GET", "/migration/crosswalk-preview");
    expect(previewRes.status).toBe(200);
    expect(previewRes.body).toMatchObject({
      dryRun: true,
      readOnly: true,
      firmId: "firm_a",
      counts: {
        alreadyLinked: 1,
        exactExternalRefMatches: 1,
        contactCandidates: 1,
        wealthOnly: 1,
        crmOnly: 1,
        conflicts: 0,
      },
    });
    expect(previewRes.body.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(previewRes.body)).not.toContain("wc_firm_b");

    // Zero writes verified across every collection
    const afterCounts = Object.fromEntries(
      Object.entries(harness.collections).map(([k, col]) => [k, col.all().length]),
    );
    expect(afterCounts).toEqual(beforeCounts);
  });

  test("Regression Blocker #1: PATCH and CANCEL on ASSETARRAY_LINKED financial events return 409 LINKED_EVENT_READ_ONLY without mutating event or sourceRevision", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_ro",
      firmId: "firm_a",
      name: "Read Only Event Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_ro",
      firmId: "firm_a",
      clientId: "wc_ro",
      name: "RO Bond Portfolio",
      currency: "INR",
      version: 1,
      holdings: [
        {
          id: "h_ro_1",
          assetClass: "Bonds",
          assetName: "NHAI Tax Free 2027",
          currentValue: "500000.00",
          fixedIncomeTerms: {
            schemaVersion: 1,
            status: "VERIFIED",
            source: "NSDL",
            verificationDate: "2026-12-08",
            maturityDate: "2027-06-15",
            calendarTimeZone: "Asia/Kolkata",
          },
        },
      ],
    });

    const crmClientId = (
      await adv1.req("POST", "/clients", { displayName: "RO CRM Client" }, { headers: adv1.csrfHeaders() })
    ).body.client.id;

    const linkRes = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      {
        wealthClientId: "wc_ro",
        portfolioId: "pf_ro",
        scopes: ["EVENT_DATES", "MINIMAL_LABELS"],
        consentRef: "CONSENT-RO-1",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(linkRes.status).toBe(201);
    expect(linkRes.body.eventsSynced).toBe(1);

    const linkDetail = await adv1.req("GET", `/portfolio-links/${linkRes.body.link.id}`);
    const linkedEvent = linkDetail.body.events[0];
    expect(linkedEvent.origin).toBe("ASSETARRAY_LINKED");

    const patchRes = await adv1.req(
      "PATCH",
      `/financial-events/${linkedEvent.id}`,
      { expectedVersion: linkedEvent.version, eventDate: "2027-07-01" },
      { headers: adv1.csrfHeaders() },
    );
    expect(patchRes.status).toBe(409);
    expect(patchRes.body.code).toBe("LINKED_EVENT_READ_ONLY");

    const cancelRes = await adv1.req(
      "POST",
      `/financial-events/${linkedEvent.id}/cancel`,
      { expectedVersion: linkedEvent.version, reason: "Attempt manual cancel" },
      { headers: adv1.csrfHeaders() },
    );
    expect(cancelRes.status).toBe(409);
    expect(cancelRes.body.code).toBe("LINKED_EVENT_READ_ONLY");

    const storedAfter = await harness.collections.crmFinancialEvents.findOne({
      firmId: "firm_a",
      id: linkedEvent.id,
    });
    expect(storedAfter.status).toBe("CONFIRMED");
    expect(storedAfter.eventDate).toBe("2027-06-15");
    expect(storedAfter.sourceRevision).toBe(linkedEvent.sourceRevision);
    expect(storedAfter.version).toBe(linkedEvent.version);
  });

  test("Regression Blocker #2a: resyncPortfolioLink returning 403 WEALTH_ACCESS_DENIED cancels both crmTasks and crmFinancialEvents", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_deny",
      firmId: "firm_a",
      name: "Denied Sync Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_deny",
      firmId: "firm_a",
      clientId: "wc_deny",
      name: "Denied Portfolio",
      currency: "INR",
      version: 1,
      holdings: [
        {
          id: "h_deny_1",
          assetClass: "Bonds",
          assetName: "PFC Bond 2027",
          currentValue: "300000.00",
          fixedIncomeTerms: {
            schemaVersion: 1,
            status: "VERIFIED",
            source: "NSDL",
            verificationDate: "2026-12-08",
            maturityDate: "2027-09-20",
            calendarTimeZone: "Asia/Kolkata",
          },
        },
      ],
    });

    const crmClientId = (
      await adv1.req("POST", "/clients", { displayName: "Denied CRM Client" }, { headers: adv1.csrfHeaders() })
    ).body.client.id;

    const linkRes = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      {
        wealthClientId: "wc_deny",
        portfolioId: "pf_deny",
        scopes: ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"],
        consentRef: "CONSENT-DENY-1",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(linkRes.status).toBe(201);
    const linkId = linkRes.body.link.id;

    // Revoke adviser assignment on Wealth client -> verifyPortfolioLinkAccess throws 404/403
    await harness.collections.clients.updateOne(
      { firmId: "firm_a", id: "wc_deny" },
      { $set: { assignedUserIds: ["u_adv_a2"] } },
    );

    const resyncRes = await adv1.req("POST", `/portfolio-links/${linkId}/resync`, {}, { headers: adv1.csrfHeaders() });
    expect(resyncRes.status).toBe(403);
    expect(resyncRes.body.code).toBe("WEALTH_ACCESS_DENIED");

    const updatedLink = await harness.collections.crmPortfolioLinks.findOne({ firmId: "firm_a", id: linkId });
    expect(updatedLink.status).toBe("DENIED");

    const eventsAfter = harness.collections.crmFinancialEvents
      .all()
      .filter((e) => e.firmId === "firm_a" && e.linkId === linkId);
    expect(eventsAfter.length).toBeGreaterThan(0);
    expect(eventsAfter.every((e) => e.status === "CANCELLED" && e.cancelReason === "Wealth portfolio access revoked")).toBe(
      true,
    );

    const tasksAfter = harness.collections.crmTasks
      .all()
      .filter((t) => t.firmId === "firm_a" && t.linkId === linkId && t.source === "FINANCIAL_EVENT");
    expect(tasksAfter.length).toBeGreaterThan(0);
    expect(tasksAfter.every((t) => t.status === "CANCELLED")).toBe(true);
  });

  test("Regression Blocker #3: archiveClient revokes active links, cancels ASSETARRAY_LINKED events & linked pending tasks regardless of taskPolicy, and clears active portfolio-summary", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_arch",
      firmId: "firm_a",
      name: "Archive Wealth Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_arch",
      firmId: "firm_a",
      clientId: "wc_arch",
      name: "Archive Portfolio",
      currency: "INR",
      version: 1,
      holdings: [
        {
          id: "h_arch_1",
          assetClass: "Bonds",
          assetName: "IRFC Bond 2028",
          currentValue: "400000.00",
          fixedIncomeTerms: {
            schemaVersion: 1,
            status: "VERIFIED",
            source: "NSDL",
            verificationDate: "2026-12-08",
            maturityDate: "2028-03-15",
            calendarTimeZone: "Asia/Kolkata",
          },
        },
      ],
    });

    const crmClient = (
      await adv1.req("POST", "/clients", { displayName: "Archive CRM Client" }, { headers: adv1.csrfHeaders() })
    ).body.client;

    const linkRes = await adv1.req(
      "POST",
      `/clients/${crmClient.id}/portfolio-links`,
      {
        wealthClientId: "wc_arch",
        portfolioId: "pf_arch",
        scopes: ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"],
        consentRef: "CONSENT-ARCH-1",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(linkRes.status).toBe(201);
    const linkId = linkRes.body.link.id;

    // Add a manual task to verify taskPolicy: "KEEP" preserves manual tasks while cancelling linked tasks
    const manualTaskRes = await adv1.req(
      "POST",
      `/clients/${crmClient.id}/tasks`,
      { title: "Keep manual task on archive", dueDate: "2027-04-01" },
      { headers: adv1.csrfHeaders() },
    );
    expect(manualTaskRes.status).toBe(201);

    const archRes = await adv1.req(
      "POST",
      `/clients/${crmClient.id}/archive`,
      { expectedVersion: crmClient.version, archiveReason: "Client moved abroad", taskPolicy: "KEEP" },
      { headers: adv1.csrfHeaders() },
    );
    expect(archRes.status).toBe(200);
    expect(archRes.body.client.archivedAt).toBeTruthy();

    const linkAfter = await harness.collections.crmPortfolioLinks.findOne({ firmId: "firm_a", id: linkId });
    expect(linkAfter.status).toBe("REVOKED");
    expect(linkAfter.revokeReason).toContain("Client archived: Client moved abroad");

    const linkedEvents = harness.collections.crmFinancialEvents
      .all()
      .filter((e) => e.firmId === "firm_a" && e.linkId === linkId);
    expect(linkedEvents.length).toBeGreaterThan(0);
    expect(linkedEvents.every((e) => e.status === "CANCELLED")).toBe(true);

    const linkedTasks = harness.collections.crmTasks
      .all()
      .filter((t) => t.firmId === "firm_a" && t.linkId === linkId && t.source === "FINANCIAL_EVENT");
    expect(linkedTasks.length).toBeGreaterThan(0);
    expect(linkedTasks.every((t) => t.status === "CANCELLED")).toBe(true);

    const manualTaskAfter = await harness.collections.crmTasks.findOne({ id: manualTaskRes.body.task.id });
    expect(manualTaskAfter.status).toBe("OPEN");

    const summaryAfter = await adv1.req("GET", `/clients/${crmClient.id}/portfolio-summary`);
    expect(summaryAfter.status).toBe(404);
  });

  test("Regression BUG-M2-01: concurrent POST /clients/:id/portfolio-links with delayed projection and identical Idempotency-Key both return 201 with identical link.id, and mismatched payload returns 409 IDEMPOTENCY_CONFLICT", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_conc_1",
      firmId: "firm_a",
      name: "Concurrent Idem Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_conc_1",
      firmId: "firm_a",
      clientId: "wc_conc_1",
      name: "Concurrent Portfolio",
      currency: "INR",
      version: 1,
      holdings: [
        {
          id: "h_conc_1",
          assetClass: "Bonds",
          assetName: "NABARD Bond 2027",
          currentValue: "200000.00",
          fixedIncomeTerms: {
            schemaVersion: 1,
            status: "VERIFIED",
            source: "NSDL",
            verificationDate: "2026-12-08",
            maturityDate: "2027-11-15",
            calendarTimeZone: "Asia/Kolkata",
          },
        },
      ],
    });

    const crmClientId = (
      await adv1.req("POST", "/clients", { displayName: "Concurrent CRM" }, { headers: adv1.csrfHeaders() })
    ).body.client.id;

    const origGetProj = harness.wealthProjectionService.getPortfolioEventProjection;
    harness.wealthProjectionService.getPortfolioEventProjection = async (...args: any[]) => {
      await new Promise((r) => setTimeout(r, 150));
      return origGetProj(...args);
    };

    try {
      const payload = {
        wealthClientId: "wc_conc_1",
        portfolioId: "pf_conc_1",
        scopes: ["EVENT_DATES", "MINIMAL_LABELS"],
        consentRef: "CONSENT-CONC-1",
      };
      const headers = adv1.csrfHeaders({ "Idempotency-Key": "idem-concurrent-link-1" });

      const [r1, r2] = await Promise.all([
        adv1.req("POST", `/clients/${crmClientId}/portfolio-links`, payload, { headers }),
        adv1.req("POST", `/clients/${crmClientId}/portfolio-links`, payload, { headers }),
      ]);

      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      expect(r1.body.link.id).toBe(r2.body.link.id);

      const conflict = await adv1.req(
        "POST",
        `/clients/${crmClientId}/portfolio-links`,
        { ...payload, consentRef: "CONSENT-CONC-MISMATCH" },
        { headers },
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
    } finally {
      harness.wealthProjectionService.getPortfolioEventProjection = origGetProj;
    }
  });

  test("Regression BUG-M2-02: mid-flight revoke during createPortfolioLink initial sync fails creation with 409, keeps link REVOKED, and inserts 0 events/tasks", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_race_rev",
      firmId: "firm_a",
      name: "Race Revoke Wealth",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_race_rev",
      firmId: "firm_a",
      clientId: "wc_race_rev",
      name: "Race Revoke Portfolio",
      currency: "INR",
      version: 1,
      holdings: [
        {
          id: "h_race_rev_1",
          assetClass: "Bonds",
          assetName: "SIDBI Bond 2027",
          currentValue: "350000.00",
          fixedIncomeTerms: {
            schemaVersion: 1,
            status: "VERIFIED",
            source: "NSDL",
            verificationDate: "2026-12-08",
            maturityDate: "2027-12-01",
            calendarTimeZone: "Asia/Kolkata",
          },
        },
      ],
    });

    const crmClientId = (
      await adv1.req("POST", "/clients", { displayName: "Race Revoke CRM" }, { headers: adv1.csrfHeaders() })
    ).body.client.id;

    let markSyncEntered!: () => void;
    const syncEntered = new Promise<void>((resolve) => {
      markSyncEntered = resolve;
    });
    let releaseSync!: () => void;
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });

    const origGetProj = harness.wealthProjectionService.getPortfolioEventProjection;
    harness.wealthProjectionService.getPortfolioEventProjection = async (...args: any[]) => {
      markSyncEntered();
      await syncGate;
      return origGetProj(...args);
    };

    try {
      const createPromise = adv1.req(
        "POST",
        `/clients/${crmClientId}/portfolio-links`,
        {
          wealthClientId: "wc_race_rev",
          portfolioId: "pf_race_rev",
          scopes: ["EVENT_DATES", "MINIMAL_LABELS"],
          consentRef: "CONSENT-RACE-REVOKE",
        },
        { headers: adv1.csrfHeaders() },
      );

      await syncEntered;
      const pendingLink = await harness.collections.crmPortfolioLinks.findOne({
        firmId: "firm_a",
        crmClientId,
        portfolioId: "pf_race_rev",
      });
      expect(pendingLink).toBeTruthy();
      expect(pendingLink.status).toBe("PENDING_SYNC");

      const revokeRes = await adv1.req(
        "POST",
        `/portfolio-links/${pendingLink.id}/revoke`,
        { expectedVersion: pendingLink.version, reason: "Revoked mid-sync" },
        { headers: adv1.csrfHeaders() },
      );
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.link.status).toBe("REVOKED");

      releaseSync();
      const createRes = await createPromise;
      expect(createRes.status).toBe(409);
      expect(createRes.body.code).toBe("INVALID_LINK_STATE");

      const finalLink = await harness.collections.crmPortfolioLinks.findOne({ firmId: "firm_a", id: pendingLink.id });
      expect(finalLink.status).toBe("REVOKED");

      const activeEvents = harness.collections.crmFinancialEvents
        .all()
        .filter((e) => e.linkId === pendingLink.id && e.status !== "CANCELLED");
      const activeTasks = harness.collections.crmTasks
        .all()
        .filter((t) => t.linkId === pendingLink.id && t.status !== "CANCELLED");
      expect(activeEvents).toHaveLength(0);
      expect(activeTasks).toHaveLength(0);
    } finally {
      harness.wealthProjectionService.getPortfolioEventProjection = origGetProj;
    }
  });

  test("Regression Observation #1 & Control-Char Hygiene: GET /portfolio-links/:id denies user lacking PORTFOLIO_READ (403) and consentRef with \\r\\n returns 400", async () => {
    const adv1 = new HttpTestClient(baseUrl);
    await adv1.login("adv_a1");

    await harness.collections.clients.insertOne({
      id: "wc_hyg",
      firmId: "firm_a",
      name: "Hygiene Client",
      assignedUserIds: ["u_adv_a1"],
    });
    await harness.collections.portfolios.insertOne({
      id: "pf_hyg",
      firmId: "firm_a",
      clientId: "wc_hyg",
      name: "Hygiene Portfolio",
      currency: "INR",
      version: 1,
      holdings: [],
    });

    const crmClientId = (
      await adv1.req("POST", "/clients", { displayName: "Hygiene CRM" }, { headers: adv1.csrfHeaders() })
    ).body.client.id;

    // Control characters in consentRef -> 400 VALIDATION_ERROR
    const badConsent = await adv1.req(
      "POST",
      `/clients/${crmClientId}/portfolio-links`,
      {
        wealthClientId: "wc_hyg",
        portfolioId: "pf_hyg",
        scopes: ["EVENT_DATES"],
        consentRef: "CONSENT-1\r\nInjected: header",
      },
      { headers: adv1.csrfHeaders() },
    );
    expect(badConsent.status).toBe(400);
    expect(badConsent.body.code).toBe("VALIDATION_ERROR");

    // Mount integration router directly with user having CLIENT_READ but lacking PORTFOLIO_READ
    const { createCrmIntegrationRouter } = require("../../backend/crm/crmIntegrationRoutes");
    const { PERMISSIONS } = require("../../backend/auth/rbac");
    const limitedApp = express();
    limitedApp.use(express.json());
    limitedApp.use(
      "/api/crm/v1",
      createCrmIntegrationRouter({
        integrationService: {
          getPortfolioLink: async () => {
            throw new Error("Should not be called without PORTFOLIO_READ");
          },
        },
        service: { runIdempotent: async (_r: any, _p: any, fn: any) => ({ replay: false, ...(await fn()) }) },
        requireCrmPermission: (perm: string) => (_req: any, res: any, next: any) => {
          const granted = new Set([PERMISSIONS.CLIENT_READ]);
          if (!granted.has(perm)) {
            return res.status(403).json({ code: "FORBIDDEN", message: `Missing ${perm}` });
          }
          return next();
        },
        handleAsync: (fn: any) => (req: any, res: any) => fn(req, res),
      }),
    );

    const limitedStarted = await startServer(limitedApp);
    try {
      const limitedClient = new HttpTestClient(limitedStarted.baseUrl);
      const denied = await limitedClient.req("GET", "/portfolio-links/some-link-id");
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe("FORBIDDEN");
    } finally {
      await new Promise<void>((resolve) => limitedStarted.server.close(() => resolve()));
    }
  });
});
