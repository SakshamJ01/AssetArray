/**
 * AssetArray Client Desk — M1 End-to-End Playwright Walkthrough
 *
 * Serves the real built `client-desk/dist/` PWA over local HTTP (`127.0.0.1`)
 * and mounts the real Express `createCrmRouter` + `cookieSession` + `outboxWorker`
 * backed by a stateful Mongo-collection store seeded ONLY with synthetic firm &
 * admin/advisor users (zero demo client roster preloaded).
 *
 * Verifies full M1 user journey on BOTH Desktop (1280x800) and Mobile (390x844).
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { chromium } = require("playwright-core");

const { createCrmRouter } = require("../backend/crm/crmRoutes");
const { createOutboxWorker } = require("../backend/crm/outboxWorker");
const { hashPassword, newPasswordSalt } = require("../backend/auth/crypto");
const { AuditLogger } = require("../backend/audit/auditLogger");
const { todayInTimezone } = require("../backend/crm/crmModels");

const ROOT_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT_DIR, "client-desk", "dist");
const CHROME_PATH = process.env.CHROME_PATH || null;

// Faithful stateful collection store (same query/update semantics as Mongo)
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
        if (!Array.isArray(v) || !v.some((c) => this.matches(doc, c))) return false;
      } else if (k === "$and") {
        if (!Array.isArray(v) || !v.every((c) => this.matches(doc, c))) return false;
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

async function createE2eServer() {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing built PWA at ${DIST_DIR}. Run 'cd client-desk && npm run build' first.`);
  }

  const collections = {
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
      { keys: ["firmId", "generationKey"], partial: (d) => typeof d.generationKey === "string" },
    ]),
    crmOnboardingCases: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmOpportunities: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmFinancialEvents: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmPortfolioLinks: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmImportJobs: new StatefulCollection([{ keys: ["firmId", "id"] }]),
    crmOutboxEvents: new StatefulCollection([{ keys: ["eventId"] }]),
    crmProcessedEvents: new StatefulCollection([{ keys: ["consumerId", "eventId"] }]),
    crmIdempotency: new StatefulCollection([{ keys: ["firmId", "userId", "key", "method", "path"] }]),
  };

  // Seed ONLY synthetic firm + admin/advisor users — ZERO demo client roster preload!
  await collections.firms.insertOne({ id: "firm_e2e", name: "E2E Advisory Desk", status: "ACTIVE" });
  const seedUser = async (id, username, role, password) => {
    const salt = newPasswordSalt();
    await collections.users.insertOne({
      id,
      username,
      displayName: `Synthetic ${role}`,
      role,
      firmId: "firm_e2e",
      active: true,
      status: "ACTIVE",
      passwordSalt: salt,
      passwordHash: hashPassword(password, salt),
    });
  };
  await seedUser("u_e2e_admin", "e2e_admin", "ADMIN", "DeskPass#2026");
  await seedUser("u_e2e_adv_desktop", "e2e_adv_desktop", "ADVISOR", "DeskPass#2026");
  await seedUser("u_e2e_adv_mobile", "e2e_adv_mobile", "ADVISOR", "DeskPass#2026");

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
  const outboxWorker = createOutboxWorker({ dbManager, auditedCommit, auditLogger });

  const app = express();
  app.use((req, _res, next) => {
    if (process.env.DEBUG_E2E) console.log(`[E2E HTTP] ${req.method} ${req.url}`);
    next();
  });
  app.use(express.json({ limit: "6mb" }));
  app.use(
    "/api/crm/v1",
    createCrmRouter({
      dbManager,
      auditedCommit,
      auditLogger,
      tokenSecret: "e2e-token-secret-32chars-minimum!",
      refreshSecret: "e2e-refresh-secret-32chars-min!",
      accessTtlSeconds: 900,
      refreshTtlSeconds: 86400,
      authRequired: true,
      isDbConnected: () => true,
    })
  );

  // Serve built client-desk/dist/ static assets + SPA fallback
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
    `Horizontal overflow on ${label}: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`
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
  assert(!/accessToken|refreshToken|Bearer\s+eyJ|eyJ[A-Za-z0-9_-]{10,}\./i.test(combined), `Token found in Web Storage (${label}): ${combined}`);
}

async function runWalkthrough(browser, baseUrl, mode) {
  const isMobile = mode === "mobile";
  const viewport = isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const username = isMobile ? "e2e_adv_mobile" : "e2e_adv_desktop";
  const clientName = isMobile ? "Kavya Nair Mobile" : "Vikram Rao Desktop";
  const todayIst = todayInTimezone("Asia/Kolkata");

  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();

  const pageErrors = [];
  const consoleErrors = [];
  const unexpectedHttpErrors = [];
  let isSignedIn = false;
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (!isSignedIn && text.includes("status of 401 (Unauthorized)")) {
        return; // Expected initial unauthenticated /auth/me + /auth/refresh bootstrap probe
      }
      consoleErrors.push(text);
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      const url = res.url();
      if (!isSignedIn && res.status() === 401 && (url.endsWith("/auth/me") || url.endsWith("/auth/refresh"))) {
        return;
      }
      unexpectedHttpErrors.push(`${res.status()} ${url}`);
    }
  });

  console.log(`\n--- Running Client Desk M1 Playwright walkthrough (${mode} ${viewport.width}x${viewport.height}) ---`);

  // 1. Load sign-in screen
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "AssetArray Client Desk" }).waitFor({ state: "visible", timeout: 15000 });
  await assertNoHorizontalOverflow(page, `${mode}:signin`);
  await assertZeroStorageTokens(page, `${mode}:before-signin`);

  // 2. Sign in with synthetic adviser (cookie + CSRF session)
  await page.locator('input[name="username"]').fill(username);
  await page.locator('input[name="password"]').fill("DeskPass#2026");
  await page.getByRole("button", { name: "Sign in" }).click();

  await page.getByText("Welcome to your empty Client Desk").waitFor({ state: "visible" });
  isSignedIn = true;
  await assertNoHorizontalOverflow(page, `${mode}:today-empty`);
  await assertZeroStorageTokens(page, `${mode}:after-signin`);
  console.log(`  ✓ [${mode}] Signed in; clean empty first-run desk verified; zero tokens in Web Storage`);

  // 3. Create client
  if (isMobile) {
    await page.getByRole("button", { name: "Log interaction or add client" }).click();
    await page.getByRole("button", { name: "+ Add New Client" }).click();
  } else {
    await page.getByRole("button", { name: "+ New Client" }).first().click();
  }
  const phone = isMobile ? "+91 98200 55444" : "+91 98200 55443";
  await page.getByLabel("Full Name *").fill(clientName);
  await page.getByLabel("Phone").fill(phone);
  await page.getByRole("textbox", { name: "Email" }).fill(`${mode}@example.com`);
  await page.getByRole("button", { name: "Save Client" }).click();

  // Client 360 opens automatically
  await page.getByRole("heading", { name: clientName }).waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:client-360`);
  console.log(`  ✓ [${mode}] Created client "${clientName}" and opened Client 360`);

  // 4. Log <30s interaction + schedule follow-up due TODAY
  await page.locator("main.desk-content").getByRole("button", { name: "+ Log Interaction" }).click();
  const loggerModal = page.getByRole("dialog", { name: /Log Interaction/ });
  await loggerModal.waitFor({ state: "visible" });
  await loggerModal.locator("textarea").fill("Discussed 7.9% bond allocation; send term sheet today.");
  await loggerModal.locator('input[type="date"]').fill(todayIst);
  await loggerModal.getByRole("button", { name: "Save Interaction" }).click();
  await loggerModal.waitFor({ state: "hidden" });
  console.log(`  ✓ [${mode}] Logged <30s interaction + scheduled follow-up for ${todayIst}`);

  // 5. Navigate to Today, reload page, verify task persists in Today
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Today" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Today" }).click();
  }
  await page.getByText(`Follow up with ${clientName}`).waitFor({ state: "visible" });

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText(`Follow up with ${clientName}`).waitFor({ state: "visible", timeout: 15000 });
  await assertNoHorizontalOverflow(page, `${mode}:today-after-reload`);
  console.log(`  ✓ [${mode}] Reloaded page — cookie session + follow-up task persisted in Today`);

  // 6. Complete task
  await page.getByRole("button", { name: "Complete", exact: true }).first().click();
  const completeDialog = page.getByRole("dialog", { name: "Complete Task" });
  await completeDialog.waitFor({ state: "visible" });
  await completeDialog.getByRole("button", { name: "Confirm Complete" }).click();
  await completeDialog.waitFor({ state: "hidden" });
  await page.getByText(`Follow up with ${clientName}`).waitFor({ state: "detached" });
  console.log(`  ✓ [${mode}] Completed follow-up task from Today queue`);

  // 7. Open client -> Financial Dates tab -> create manual financial event
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Clients" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Clients" }).click();
  }
  await page.getByText(clientName).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Open 360" }).first().click();
  await page.getByRole("tab", { name: /Financial Dates/i }).click();
  await page.getByLabel("Instrument Label").fill("HDFC FD #9021");
  await page.getByLabel("Event Date (IST)").fill(todayIst);
  await page.getByRole("button", { name: "Save Financial Date" }).click();
  await page.getByText("HDFC FD #9021").waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:financial-dates`);
  console.log(`  ✓ [${mode}] Created manual financial event "HDFC FD #9021"`);

  // 8. Check Calendar
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "Calendar" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Calendar" }).click();
  }
  await page.getByRole("heading", { name: "Calendar" }).waitFor({ state: "visible" });
  await page.getByText("HDFC FD #9021").first().waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:calendar`);
  console.log(`  ✓ [${mode}] Verified financial date rendered on Calendar`);

  // 9. Check Reports & CSV Export
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Reports & Exports" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Reports" }).click();
  }
  await page.getByRole("heading", { name: "Reports & Exports" }).waitFor({ state: "visible" });
  await page.getByText("HDFC FD #9021").first().waitFor({ state: "visible" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export CLIENTS" }).click(),
  ]);
  const downloadedName = download.suggestedFilename();
  assert(downloadedName.endsWith(".csv"), `Expected .csv download, got ${downloadedName}`);
  await page.getByText(/Downloaded CLIENTS CSV/i).waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:reports`);
  console.log(`  ✓ [${mode}] Verified Reports & CSV export (${downloadedName})`);

  // 10. Check CSV Import Wizard
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "CSV Import Wizard" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Imports" }).click();
  }
  await page.getByRole("heading", { name: "CSV Import Wizard" }).waitFor({ state: "visible" });
  const csvPhone = isMobile ? "+919800011224" : "+919800011223";
  const csvSample = `displayName,phone,email,city\n"Imported ${mode}",${csvPhone},imp_${mode}@example.com,Delhi\n`;
  await page.locator("textarea").fill(csvSample);
  await page.getByRole("button", { name: "Stage & Preview" }).click();
  await page.getByText(`Imported ${mode}`).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Approve & Commit Import" }).click();
  await page.getByRole("heading", { name: "Import Completed" }).waitFor({ state: "visible" });
  await assertNoHorizontalOverflow(page, `${mode}:imports`);
  console.log(`  ✓ [${mode}] Verified CSV Import Wizard stage -> preview -> commit`);

  // 11. Sign out and verify private state cleared
  isSignedIn = false;
  if (isMobile) {
    await page.locator("nav.desk-bottom-nav").getByRole("button", { name: "More" }).click();
    await page.getByRole("dialog", { name: "More Sections" }).getByRole("button", { name: "Sign Out" }).click();
  } else {
    await page.locator("aside.desk-sidebar").getByRole("button", { name: "Sign Out" }).click();
  }
  await page.getByRole("button", { name: "Sign in" }).waitFor({ state: "visible" });
  const postSignOutBody = await page.evaluate(() => document.body.innerText);
  assert(!postSignOutBody.includes(clientName), `Private client name still visible after sign-out!`);
  await assertZeroStorageTokens(page, `${mode}:after-signout`);
  console.log(`  ✓ [${mode}] Signed out cleanly; private state cleared`);

  assert(pageErrors.length === 0, `Page errors in ${mode}: ${pageErrors.join(" | ")}`);
  assert(consoleErrors.length === 0, `Console errors in ${mode}: ${consoleErrors.join(" | ")}`);
  assert(unexpectedHttpErrors.length === 0, `Unexpected HTTP >=400 errors in ${mode}: ${unexpectedHttpErrors.join(" | ")}`);

  await context.close();
}

async function main() {
  const { server, baseUrl } = await createE2eServer();
  console.log(`Client Desk M1 E2E Server listening at ${baseUrl}`);
  let browser;
  try {
    browser = await chromium.launch({
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : {}),
      headless: true,
    });
    await runWalkthrough(browser, baseUrl, "desktop");
    await runWalkthrough(browser, baseUrl, "mobile");
    console.log("\nALL CLIENT DESK M1 E2E CHECKS PASSED (Desktop 1280x800 + Mobile 390x844, 0 errors, 0 overflow).");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error("CLIENT DESK M1 E2E FAILED:", err);
  process.exit(1);
});
