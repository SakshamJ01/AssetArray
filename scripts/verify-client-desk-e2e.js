/**
 * AssetArray Client Desk — M2 End-to-End Playwright Walkthrough
 *
 * Serves the built `client-desk/dist/` PWA over local HTTP (`127.0.0.1`)
 * and mounts the live Express `createCrmRouter` + `createWealthRouter` + `outboxWorker`
 * backed by a stateful Mongo-collection store seeded ONLY with synthetic firm,
 * admin/advisor users, and authorized Wealth portfolios (with verified fixedIncomeTerms)
 * — ZERO preloaded CRM clients.
 *
 * Verifies full M2 user journey on BOTH Desktop (1280x800) and Mobile (390x844).
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { chromium } = require("playwright-core");

const { createCrmRouter } = require("../backend/crm/crmRoutes");
const { createWealthRouter } = require("../backend/wealth/wealthRoutes");
const { createWealthProjectionService } = require("../backend/wealth/wealthProjectionService");
const { createClientAccess } = require("../backend/auth/clientAccess");
const {
  createOutboxWorker,
  PORTFOLIO_EVENT_TOPIC,
  applyIncomingPortfolioEvent,
} = require("../backend/crm/outboxWorker");
const { hashPassword, newPasswordSalt } = require("../backend/auth/crypto");
const { AuditLogger } = require("../backend/audit/auditLogger");
const { todayInTimezone, addDaysToDateStr } = require("../backend/crm/crmModels");

const ROOT_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT_DIR, "client-desk", "dist");
const CHROME_PATH = process.env.CHROME_PATH || null;

class StatefulCollection {
  constructor(uniqueIndexes = []) {
    this.docs = [];
    this.uniqueIndexes = uniqueIndexes;
  }
  clone(val) {
    return val === undefined || val === null ? val : JSON.parse(JSON.stringify(val));
  }
  getPath(obj, p) {
    let cur = obj;
    for (const part of p.split(".")) {
      if (cur == null || typeof cur !== "object") return undefined;
      cur = cur[part];
    }
    return cur;
  }
  setPath(obj, p, val) {
    const parts = p.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (cur[parts[i]] == null || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = val;
  }
  unsetPath(obj, p) {
    const parts = p.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (cur == null || typeof cur !== "object") return;
      cur = cur[parts[i]];
    }
    if (cur && typeof cur === "object") delete cur[parts[parts.length - 1]];
  }
  matchesValue(docVal, cond) {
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
            } else if (!target.includes(docVal)) return false;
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
            if (Boolean(target) !== (docVal !== undefined)) return false;
          } else if (op === "$type") {
            if (target === "string" && typeof docVal !== "string") return false;
          }
        }
        return true;
      }
    }
    if (Array.isArray(docVal)) return docVal.includes(cond);
    return docVal === cond;
  }
  matches(doc, filter = {}) {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [k, v] of Object.entries(filter)) {
      if (k === "$or") {
        if (!Array.isArray(valSafe(v)) || !v.some((c) => this.matches(doc, c))) return false;
      } else if (k === "$and") {
        if (!Array.isArray(valSafe(v)) || !v.every((c) => this.matches(doc, c))) return false;
      } else if (!this.matchesValue(this.getPath(doc, k), v)) {
        return false;
      }
    }
    return true;
  }
  checkUniqueness(candidate, ignoreIdx = -1) {
    for (const idx of this.uniqueIndexes) {
      if (idx.partial && !idx.partial(candidate)) continue;
      for (let i = 0; i < this.docs.length; i++) {
        if (i === ignoreIdx) continue;
        const other = this.docs[i];
        if (idx.partial && !idx.partial(other)) continue;
        if (idx.keys.every((k) => this.getPath(candidate, k) === this.getPath(other, k))) {
          const err = new Error(`E11000 duplicate key on ${idx.keys.join(",")}`);
          err.code = 11000;
          throw err;
        }
      }
    }
  }
  applyProjection(doc, projection) {
    const copy = this.clone(doc);
    if (!projection) return copy;
    const entries = Object.entries(projection);
    const includes = entries.filter(([k, v]) => k !== "_id" && v === 1).map(([k]) => k);
    const excludes = entries.filter(([, v]) => v === 0).map(([k]) => k);
    if (includes.length > 0) {
      const out = {};
      for (const k of includes) if (copy[k] !== undefined) out[k] = copy[k];
      if (projection._id !== 0 && copy._id !== undefined) out._id = copy._id;
      return out;
    }
    for (const k of excludes) delete copy[k];
    return copy;
  }
  applyUpdate(doc, update) {
    const next = this.clone(doc);
    if (update.$set) for (const [k, v] of Object.entries(update.$set)) this.setPath(next, k, this.clone(v));
    if (update.$unset) for (const k of Object.keys(update.$unset)) this.unsetPath(next, k);
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        this.setPath(next, k, Number(this.getPath(next, k) || 0) + Number(v));
      }
    }
    return next;
  }
  sortDocs(list, sortSpec) {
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
  async insertOne(doc) {
    const stored = this.clone(doc);
    if (stored._id === undefined) stored._id = `oid_${this.docs.length + 1}`;
    this.checkUniqueness(stored);
    this.docs.push(stored);
    return { acknowledged: true, insertedId: stored._id };
  }
  async findOne(filter = {}, opts = {}) {
    let list = this.docs.filter((d) => this.matches(d, filter));
    if (opts.sort) list = this.sortDocs(list, opts.sort);
    return list.length ? this.applyProjection(list[0], opts.projection) : null;
  }
  find(filter = {}, opts = {}) {
    let sortSpec = opts.sort || null;
    let limitVal = typeof opts.limit === "number" ? opts.limit : null;
    const projection = opts.projection;
    const cursor = {
      sort: (s) => { sortSpec = s; return cursor; },
      limit: (n) => { limitVal = n; return cursor; },
      toArray: async () => {
        let rows = this.docs.filter((d) => this.matches(d, filter));
        if (sortSpec) rows = this.sortDocs(rows, sortSpec);
        if (limitVal != null) rows = rows.slice(0, limitVal);
        return rows.map((d) => this.applyProjection(d, projection));
      },
    };
    return cursor;
  }
  async countDocuments(filter = {}) {
    return this.docs.filter((d) => this.matches(d, filter)).length;
  }
  async updateOne(filter, update, opts = {}) {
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
  async updateMany(filter, update) {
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
  async findOneAndUpdate(filter, update, opts = {}) {
    let list = this.docs.filter((d) => this.matches(d, filter));
    if (opts.sort) list = this.sortDocs(list, opts.sort);
    if (!list.length) return { value: null };
    const target = list[0];
    const idx = this.docs.indexOf(target);
    const before = this.clone(target);
    const after = this.applyUpdate(target, update);
    this.checkUniqueness(after, idx);
    this.docs[idx] = after;
    return { value: opts.returnDocument === "before" ? before : this.clone(after) };
  }
}

function valSafe(v) {
  return Array.isArray(v) ? v : [];
}

async function createM2E2eServer() {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing built PWA at ${DIST_DIR}. Run 'cd client-desk && npm run build' first.`);
  }

  const todayIst = todayInTimezone("Asia/Kolkata");
  const maturityDate = addDaysToDateStr(todayIst, 7);

  const collections = {
    firms: new StatefulCollection([{ keys: ["id"] }]),
    users: new StatefulCollection([{ keys: ["id"] }, { keys: ["username"] }]),
    sessions: new StatefulCollection([{ keys: ["id"] }]),
    auditEvents: new StatefulCollection([{ keys: ["id"] }]),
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

  // Seed ONLY synthetic firm + users + authorized Wealth portfolios (ZERO preloaded CRM clients!)
  await collections.firms.insertOne({ id: "firm_e2e_m2", name: "E2E Advisory Desk M2", status: "ACTIVE" });
  const seedUser = async (id, username, role, password) => {
    const salt = newPasswordSalt();
    await collections.users.insertOne({
      id,
      username,
      displayName: `Synthetic ${role}`,
      role,
      firmId: "firm_e2e_m2",
      active: true,
      status: "ACTIVE",
      passwordSalt: salt,
      passwordHash: hashPassword(password, salt),
    });
  };
  await seedUser("u_e2e_admin", "e2e_admin", "ADMIN", "DeskPass#2026");
  await seedUser("u_e2e_adv_desktop", "e2e_adv_desktop", "ADVISOR", "DeskPass#2026");
  await seedUser("u_e2e_adv_mobile", "e2e_adv_mobile", "ADVISOR", "DeskPass#2026");

  // Desktop synthetic Wealth client & portfolio (verified fixedIncomeTerms bond maturing in 7 days)
  await collections.clients.insertOne({
    id: "wc_e2e_desktop",
    firmId: "firm_e2e_m2",
    name: "Meera Sharma Wealth",
    email: "meera.e2e@example.com",
    phone: "+91 98200 71001",
    assignedUserIds: ["u_e2e_adv_desktop"],
  });
  await collections.portfolios.insertOne({
    id: "pf_e2e_desktop_bonds",
    firmId: "firm_e2e_m2",
    clientId: "wc_e2e_desktop",
    name: "Meera Bond Desk Portfolio",
    mandateType: "Advisory",
    custodianType: "NSDL",
    currency: "INR",
    cashBalance: "250000.00",
    dataPrivacyMode: "DATA_MINIMIZED",
    version: 1,
    updatedAt: new Date().toISOString(),
    holdings: [
      {
        id: "h_desktop_bond_1",
        assetClass: "Bonds",
        assetName: "REC 54EC Bond 2027",
        ticker: "REC54EC",
        currentValue: "1500000.00",
        fixedIncomeTerms: {
          schemaVersion: 1,
          status: "VERIFIED",
          source: "NSDL Demat Statement",
          verificationDate: todayIst,
          issueDate: "2022-01-20",
          maturityDate,
          calendarTimeZone: "Asia/Kolkata",
          couponRatePct: "5.25",
          couponFrequency: "ANNUAL",
          schedule: [],
        },
      },
    ],
  });

  // Mobile synthetic Wealth client & portfolio
  await collections.clients.insertOne({
    id: "wc_e2e_mobile",
    firmId: "firm_e2e_m2",
    name: "Kavya Nair Wealth",
    email: "kavya.e2e@example.com",
    phone: "+91 98200 71002",
    assignedUserIds: ["u_e2e_adv_mobile"],
  });
  await collections.portfolios.insertOne({
    id: "pf_e2e_mobile_bonds",
    firmId: "firm_e2e_m2",
    clientId: "wc_e2e_mobile",
    name: "Kavya Bond Mobile Portfolio",
    mandateType: "Advisory",
    custodianType: "CDSL",
    currency: "INR",
    cashBalance: "125000.00",
    dataPrivacyMode: "DATA_MINIMIZED",
    version: 1,
    updatedAt: new Date().toISOString(),
    holdings: [
      {
        id: "h_mobile_bond_1",
        assetClass: "Bonds",
        assetName: "NHAI Tax-Free Bond",
        ticker: "NHAI27",
        currentValue: "900000.00",
        fixedIncomeTerms: {
          schemaVersion: 1,
          status: "VERIFIED",
          source: "CDSL Statement",
          verificationDate: todayIst,
          issueDate: "2022-02-15",
          maturityDate,
          calendarTimeZone: "Asia/Kolkata",
          couponRatePct: "6.10",
          couponFrequency: "ANNUAL",
          schedule: [],
        },
      },
    ],
  });

  // Unlinked Wealth-only client for Crosswalk preview visibility
  await collections.clients.insertOne({
    id: "wc_e2e_unlinked",
    firmId: "firm_e2e_m2",
    name: "Unlinked Wealth Prospect",
    email: "prospect.wealth@example.com",
    assignedUserIds: ["u_e2e_admin"],
  });

  const dbManager = {
    isConnected: true,
    supportsTransactions: true,
    crmIndexesReady: true,
    db: { command: async () => ({ ok: 1 }) },
    getCollection: (name) => collections[name] || null,
  };
  const auditLogger = new AuditLogger(collections.auditEvents);
  const auditedCommit = async (mutation, describeEvent) => {
    const res = await mutation({ __e2eSession: true });
    if (res && describeEvent) {
      const ev = describeEvent(res);
      for (const item of Array.isArray(ev) ? ev : [ev]) {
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

  const tokenSecret = "e2e-m2-token-secret-32chars-minimum!";
  const refreshSecret = "e2e-m2-refresh-secret-32chars-min!";

  const app = express();
  app.use((req, _res, next) => {
    if (process.env.DEBUG_E2E) console.log(`[E2E-M2 HTTP] ${req.method} ${req.url}`);
    next();
  });
  app.use(express.json({ limit: "6mb" }));
  app.use(
    "/api/crm/v1",
    createCrmRouter({
      dbManager,
      auditedCommit,
      auditLogger,
      tokenSecret,
      refreshSecret,
      accessTtlSeconds: 900,
      refreshTtlSeconds: 86400,
      authRequired: true,
      isDbConnected: () => true,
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
      tokenSecret,
      authRequired: true,
      isDbConnected: () => true,
    }),
  );

  app.use(express.static(DIST_DIR, { index: false }));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(DIST_DIR, "index.html"));
  });

  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = server.address().port;
  return { server, baseUrl: `http://127.0.0.1:${port}`, collections, outboxWorker };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function assertNoHorizontalOverflow(page, label) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert(
    scrollWidth <= innerWidth + 1,
    `Horizontal overflow on ${label}: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`,
  );
}

async function assertZeroStorageTokens(page, label) {
  const storageDump = await page.evaluate(() => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      ls[k] = localStorage.getItem(k);
    }
    const ss = {};
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      ss[k] = sessionStorage.getItem(k);
    }
    return { ls: JSON.stringify(ls), ss: JSON.stringify(ss) };
  });
  const combined = `${storageDump.ls}\n${storageDump.ss}`;
  assert(
    !/accessToken|refreshToken|Bearer\s+eyJ|eyJ[A-Za-z0-9_-]{10,}\./i.test(combined),
    `Token found in Web Storage (${label}): ${combined}`,
  );
}

async function runAdvisorM2Walkthrough(browser, baseUrl, mode) {
  const isMobile = mode === "mobile";
  const viewport = isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const username = isMobile ? "e2e_adv_mobile" : "e2e_adv_desktop";
  const clientName = isMobile ? "Kavya Nair Mobile" : "Meera Sharma Desktop";
  const portfolioId = isMobile ? "pf_e2e_mobile_bonds" : "pf_e2e_desktop_bonds";
  const portfolioName = isMobile ? "Kavya Bond Mobile Portfolio" : "Meera Bond Desk Portfolio";
  const bondLabel = isMobile ? "NHAI Tax-Free Bond" : "REC 54EC Bond 2027";
  const expectedTaskTitle = `MATURITY in 7d: ${bondLabel}`;

  const context = await browser.newContext({ viewport });
  const page = await context.newPage();

  const pageErrors = [];
  const consoleErrors = [];
  const unexpectedHttpErrors = [];
  let isSignedIn = false;
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (!isSignedIn && text.includes("status of 401 (Unauthorized)")) return;
      consoleErrors.push(text);
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      const url = res.url();
      if (!isSignedIn && res.status() === 401 && (url.endsWith("/auth/me") || url.endsWith("/auth/refresh"))) return;
      unexpectedHttpErrors.push(`${res.status()} ${url}`);
    }
  });

  console.log(`\n--- Running Client Desk M2 Playwright walkthrough (${mode} ${viewport.width}x${viewport.height}) ---`);

  // 1. Load sign-in screen & sign in
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "AssetArray Client Desk" }).waitFor({ state: "visible", timeout: 15000 });
  await assertNoHorizontalOverflow(page, `${mode}:signin`);
  await assertZeroStorageTokens(page, `${mode}:before-signin`);

  await page.locator('input[name="username"]').fill(username);
  await page.locator('input[name="password"]').fill("DeskPass#2026");
  await page.getByRole("button", { name: "Sign in" }).click();

  await page.getByText("Welcome to your empty Client Desk").waitFor({ state: "visible" });
  isSignedIn = true;
  await assertNoHorizontalOverflow(page, `${mode}:today-empty`);
  await assertZeroStorageTokens(page, `${mode}:after-signin`);
  console.log(`  ✓ [${mode}] Signed in as ${username}; empty first-run desk verified`);

  // 2. Create CRM client
  if (isMobile) {
    await page.getByRole("button", { name: "Log interaction or add client" }).click();
    await page.getByRole("button", { name: "+ Add New Client" }).click();
  } else {
    await page.getByRole("button", { name: "+ New Client" }).first().click();
  }
  await page.getByLabel("Full Name *").fill(clientName);
  await page.getByLabel("Phone").fill(isMobile ? "+91 98200 71002" : "+91 98200 71001");
  await page.getByRole("textbox", { name: "Email" }).fill(`${mode}.m2@example.com`);
  await page.getByRole("button", { name: "Save Client" }).click();

  await page.getByRole("heading", { name: clientName }).waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:client-360`);
  console.log(`  ✓ [${mode}] Created CRM client "${clientName}"`);

  // 3. Portfolio Link tab -> Load AssetArray Candidates -> Authorize & Link Portfolio
  await page.getByRole("tab", { name: /Portfolio Link/i }).click();
  await page.getByRole("button", { name: "Load AssetArray Candidates" }).click();
  await page.getByText(portfolioName).waitFor({ state: "visible" });

  // Verify scopes SUMMARY, EVENT_DATES, MINIMAL_LABELS are checked
  for (const scope of ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"]) {
    const checkbox = page.locator("label", { hasText: scope }).locator('input[type="checkbox"]');
    assert(await checkbox.isChecked(), `Expected scope ${scope} to be checked in ${mode}`);
  }

  await page.getByLabel("Client Consent Reference *").fill(`CONSENT-${mode.toUpperCase()}-2026`);
  await page.getByRole("button", { name: "Authorize & Link Portfolio" }).click();

  // Verify ACTIVE link and Read-Only Portfolio Summary
  await page.getByText(`Portfolio ${portfolioId}`).waitFor({ state: "visible" });
  await page.getByText("1 Active Link(s)").waitFor({ state: "visible" });
  await page.getByRole("heading", { name: "Permitted Portfolio Summary (Read-Only)" }).waitFor({ state: "visible" });
  await page.getByText("Recorded Values").waitFor({ state: "visible" });
  await page.getByText("Cash Balance (Separate)").waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:portfolio-linked`);
  console.log(`  ✓ [${mode}] Authorized & linked portfolio "${portfolioId}" + verified Read-Only Summary`);

  // 4. Financial Dates tab -> verify ASSETARRAY_LINKED badge & NO manual Cancel Date button
  await page.getByRole("tab", { name: /Financial Dates/i }).click();
  await page.getByText(bondLabel).waitFor({ state: "visible" });
  await page.getByText("ASSETARRAY_LINKED").waitFor({ state: "visible" });
  await page.getByText("Managed via AssetArray / Portfolio Link revocation").waitFor({ state: "visible" });
  assert(
    (await page.getByRole("button", { name: "Cancel Date" }).count()) === 0,
    `Linked financial date must NOT expose manual Cancel Date button in ${mode}`,
  );
  await assertNoHorizontalOverflow(page, `${mode}:linked-financial-dates`);
  console.log(`  ✓ [${mode}] Verified linked financial date (ASSETARRAY_LINKED badge, read-only, no manual cancel)`);

  // 5. Resync Now
  await page.getByRole("tab", { name: /Portfolio Link/i }).click();
  await page.getByRole("button", { name: "Resync Now" }).click();
  await page.getByText(`Resynced portfolio ${portfolioId}.`).waitFor({ state: "visible" });
  console.log(`  ✓ [${mode}] Resynced portfolio link`);

  // 6. Verify Today & Calendar show generated reminder task
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Today" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Today" }).click();
  }
  await page.getByText(expectedTaskTitle).waitFor({ state: "visible" });
  await page.getByText("Financial Date", { exact: true }).first().waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:today-with-linked-task`);

  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Calendar" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Calendar" }).click();
  }
  await page.getByRole("heading", { name: "Calendar" }).waitFor({ state: "visible" });
  await page.getByText(expectedTaskTitle).first().waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:calendar-with-linked-task`);
  console.log(`  ✓ [${mode}] Verified generated reminder task in Today and Calendar`);

  // 7. Revoke Link -> verify linked tasks cancelled & REVOKED status
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Clients" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Clients" }).click();
  }
  await page.getByRole("button", { name: "Open 360" }).first().click();
  await page.getByRole("tab", { name: /Portfolio Link/i }).click();
  await page.getByRole("button", { name: "Revoke Link" }).click();
  const revokeDialog = page.getByRole("dialog", { name: "Revoke Portfolio Link" });
  await revokeDialog.waitFor({ state: "visible" });
  await revokeDialog.getByLabel("Revocation Reason (optional)").fill("Client withdrew consent");
  await revokeDialog.getByRole("button", { name: "Confirm Revoke" }).click();
  await revokeDialog.waitFor({ state: "hidden" });

  await page.getByText("REVOKED", { exact: true }).waitFor({ state: "visible" });
  await page.getByText("No Active Link").waitFor({ state: "visible" });

  // Verify Financial Dates event is now CANCELLED
  await page.getByRole("tab", { name: /Financial Dates/i }).click();
  await page.getByText("CANCELLED", { exact: true }).waitFor({ state: "visible" });

  // Verify Today queue no longer shows the cancelled linked task
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Today" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Today" }).click();
  }
  await page.getByText(expectedTaskTitle).waitFor({ state: "detached" });
  console.log(`  ✓ [${mode}] Revoked link; verified REVOKED status & cancelled linked tasks`);

  // 8. Sign out cleanly
  isSignedIn = false;
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "More" }).click();
    await page.getByRole("dialog", { name: "More Sections" }).getByRole("button", { name: "Sign Out" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Sign Out" }).click();
  }
  await page.getByRole("button", { name: "Sign in" }).waitFor({ state: "visible" });
  const postSignOutBody = await page.evaluate(() => document.body.innerText);
  assert(!postSignOutBody.includes(clientName), `Private client name still visible after sign-out in ${mode}!`);
  await assertZeroStorageTokens(page, `${mode}:after-signout`);
  console.log(`  ✓ [${mode}] Signed out cleanly; private state cleared`);

  assert(pageErrors.length === 0, `Page errors in ${mode}: ${pageErrors.join(" | ")}`);
  assert(consoleErrors.length === 0, `Console errors in ${mode}: ${consoleErrors.join(" | ")}`);
  assert(unexpectedHttpErrors.length === 0, `Unexpected HTTP >=400 errors in ${mode}: ${unexpectedHttpErrors.join(" | ")}`);

  await context.close();
}

async function runDesktopAdminCrosswalkWalkthrough(browser, baseUrl, collections) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  const pageErrors = [];
  const consoleErrors = [];
  const unexpectedHttpErrors = [];
  let isSignedIn = false;
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (!isSignedIn && text.includes("status of 401 (Unauthorized)")) return;
      consoleErrors.push(text);
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      const url = res.url();
      if (!isSignedIn && res.status() === 401 && (url.endsWith("/auth/me") || url.endsWith("/auth/refresh"))) return;
      unexpectedHttpErrors.push(`${res.status()} ${url}`);
    }
  });

  console.log("\n--- Running Desktop Admin Crosswalk Dry-Run walkthrough (1280x800) ---");

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "AssetArray Client Desk" }).waitFor({ state: "visible" });
  await page.locator('input[name="username"]').fill("e2e_admin");
  await page.locator('input[name="password"]').fill("DeskPass#2026");
  await page.getByRole("button", { name: "Sign in" }).click();

  await page.locator("aside.desk-sidebar").getByRole("button", { name: "Settings" }).waitFor({ state: "visible" });
  isSignedIn = true;
  await page.locator("aside.desk-sidebar").getByRole("button", { name: "Settings" }).click();
  await page.getByRole("heading", { name: "AssetArray Identity Crosswalk (Dry-Run)" }).waitFor({ state: "visible" });

  const beforeSnap = {
    crmClients: collections.crmClients.docs.length,
    crmPortfolioLinks: collections.crmPortfolioLinks.docs.length,
    crmFinancialEvents: collections.crmFinancialEvents.docs.length,
    crmTasks: collections.crmTasks.docs.length,
    clients: collections.clients.docs.length,
    portfolios: collections.portfolios.docs.length,
  };

  await page.getByRole("button", { name: "Run Dry-Run Preview" }).click();
  await page.getByText("dryRun: true").waitFor({ state: "visible" });
  await page.getByText("readOnly: true").waitFor({ state: "visible" });
  await page.getByText("Unlinked Wealth Prospect").waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, "desktop-admin:crosswalk");

  const afterSnap = {
    crmClients: collections.crmClients.docs.length,
    crmPortfolioLinks: collections.crmPortfolioLinks.docs.length,
    crmFinancialEvents: collections.crmFinancialEvents.docs.length,
    crmTasks: collections.crmTasks.docs.length,
    clients: collections.clients.docs.length,
    portfolios: collections.portfolios.docs.length,
  };
  assert(
    JSON.stringify(beforeSnap) === JSON.stringify(afterSnap),
    `Crosswalk dry-run mutated store! before=${JSON.stringify(beforeSnap)} after=${JSON.stringify(afterSnap)}`,
  );
  console.log("  ✓ [desktop-admin] Crosswalk Dry-Run Preview rendered dryRun/readOnly with zero writes");

  isSignedIn = false;
  await page.locator("aside.desk-sidebar").getByRole("button", { name: "Sign Out" }).click();
  await page.getByRole("button", { name: "Sign in" }).waitFor({ state: "visible" });
  await assertZeroStorageTokens(page, "desktop-admin:after-signout");

  assert(pageErrors.length === 0, `Page errors in desktop-admin: ${pageErrors.join(" | ")}`);
  assert(consoleErrors.length === 0, `Console errors in desktop-admin: ${consoleErrors.join(" | ")}`);
  assert(unexpectedHttpErrors.length === 0, `Unexpected HTTP >=400 errors in desktop-admin: ${unexpectedHttpErrors.join(" | ")}`);

  await context.close();
}

async function main() {
  const { server, baseUrl, collections } = await createM2E2eServer();
  console.log(`Client Desk M2 E2E Server listening at ${baseUrl}`);
  let browser;
  try {
    browser = await chromium.launch({
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : {}),
      headless: true,
    });
    await runAdvisorM2Walkthrough(browser, baseUrl, "desktop");
    await runAdvisorM2Walkthrough(browser, baseUrl, "mobile");
    await runDesktopAdminCrosswalkWalkthrough(browser, baseUrl, collections);
    console.log(
      "\nALL CLIENT DESK M2 E2E CHECKS PASSED (Desktop 1280x800 + Mobile 390x844 + Admin Crosswalk, 0 errors, 0 overflow).",
    );
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error("CLIENT DESK M2 E2E FAILED:", err);
  process.exit(1);
});
