const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { createServer, request: proxyHttpRequest } = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { MongoClient } = require("../backend/node_modules/mongodb");
const { normalizeCommit } = require("../backend/releaseMetadata");
const { verifyDeployedRelease } = require("./verify-deployed-release");
const { verifyAuth, verifyProxyFirst, verifyProxySecond } = require("./verify-staging");
const { restoreSmokeSnapshot } = require("./smoke-mongo-recovery");

const expected = normalizeCommit(process.argv[2]);
const address = process.env.ASSETARRAY_TEST_MONGO || "127.0.0.1:27017";
const dist = path.resolve(__dirname, "../dist");
const temporaryDb = "assetarray_release_" + randomUUID().replaceAll("-", "");
const recoveryDb = temporaryDb + "_recovered";

async function waitFor(description, probe) {
  for (let attempt = 0; attempt < 70; attempt++) {
    try {
      if (await probe()) return;
    } catch {}
    await delay(350);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function openServer(server) {
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  return server.address().port;
}

async function closeServer(server) {
  if (server.listening) await new Promise(resolve => server.close(resolve));
}

async function stop(child) {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const stopped = new Promise(resolve => child.once("exit", resolve));
    child.kill();
    await stopped;
  }
}

function serveWeb(directory) {
  return createServer((req, res) => {
    const url = req.url === "/" ? "/index.html" : req.url;
    if (url !== "/index.html" && url !== "/release.json" && !/^\/_expo\/static\/js\/web\/[A-Za-z0-9_.-]+\.js$/.test(url)) {
      return res.writeHead(404).end();
    }
    const type = url.endsWith(".json") ? "application/json" : url.endsWith(".js") ? "application/javascript" : "text/html";
    res.setHeader("content-type", type);
    fs.createReadStream(path.join(directory, url.slice(1))).on("error", () => res.writeHead(404).end()).pipe(res);
  });
}

async function main() {
  assert.ok(expected, "Supply the complete expected release commit SHA.");
  assert.match(address, /^127\.0\.0\.1:\d{1,5}$/, "The smoke check requires an isolated loopback MongoDB instance.");
  const verifyMismatches = process.env.ASSETARRAY_VERIFY_NEGATIVES === "1";
  const verifyRecovery = process.env.ASSETARRAY_VERIFY_RECOVERY === "1";
  const rollbackCheckout = process.env.ASSETARRAY_ROLLBACK_CHECKOUT;
  assert.ok(!rollbackCheckout || verifyRecovery, "Enable database recovery to use a rollback checkout.");
  const direct = new MongoClient(`mongodb://${address}/?directConnection=true`, { serverSelectionTimeoutMS: 1000 });
  let mongo;
  let backend;
  let secondBackend;
  let recoveredBackend;
  let rollbackWeb;
  const proxies = [];
  const portReservation = createServer();
  const web = serveWeb(dist);
  try {
    const admin = direct.db("admin");
    await waitFor("the MongoDB socket", () => direct.connect());
    const hello = await admin.command({ hello: 1 });
    if (!hello.isWritablePrimary) {
      try {
        await admin.command({ replSetInitiate: { _id: "assetarray-ci", members: [{ _id: 0, host: address }] } });
      } catch (error) {
        if (error.codeName !== "AlreadyInitialized") throw error;
      }
    }
    await waitFor("MongoDB primary election", async () => (await admin.command({ hello: 1 })).isWritablePrimary);
    const mongoUri = `mongodb://${address}/?directConnection=true`;
    mongo = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 });
    const testDb = mongo.db(temporaryDb);
    await testDb.collection("encrypted_sync_blobs").createIndex({ firmId: 1, ownerId: 1 });
    await testDb.collection("encrypted_sync_blobs").createIndex({ ownerId: 1 }, { unique: true });
    const backendPort = await openServer(portReservation);
    await closeServer(portReservation);
    const api = `http://127.0.0.1:${backendPort}`;
    const frontend = `http://127.0.0.1:${await openServer(web)}`;
    const secret = () => randomBytes(32).toString("hex");
    const password = secret();
    const stagingKey = secret();
    const env = {
      ...process.env, NODE_ENV: "production", AUTH_REQUIRED: "true", PORT: String(backendPort),
      MONGO_URI: mongoUri, MONGO_DB_NAME: temporaryDb, CORS_ORIGIN: frontend,
      ADMIN_USERNAME: "qa_release_advisor", ADMIN_PASSWORD: password, TOKEN_SECRET: secret(), REFRESH_SECRET: secret(),
      ASSETARRAY_RELEASE_COMMIT: expected, OPENROUTER_API_KEY: "", GEMINI_API_KEY: "", FINNHUB_API_KEY: "",
      ASSETARRAY_STAGING_PROBE_KEY: stagingKey, TRUSTED_PROXY_CIDRS: "127.0.0.1",
    };
    const backendFile = path.resolve(__dirname, "../backend/server.js");
    const disabledAuth = spawnSync(process.execPath, [backendFile], {
      env: { ...env, AUTH_REQUIRED: "false" }, encoding: "utf8", timeout: 5000, windowsHide: true,
    });
    assert.notEqual(disabledAuth.status, 0);
    assert.match(disabledAuth.stderr ?? "", /AUTH_REQUIRED cannot be disabled in production/);
    const request = (url, method = "GET", body, token) => fetch(api + url, {
      method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(4000),
    });
    async function start(port = backendPort, overrides = {}, file = backendFile) {
      const instance = spawn(process.execPath, [file], {
        env: { ...env, ...overrides, PORT: String(port) }, stdio: "inherit", windowsHide: true,
      });
      try {
        await waitFor("backend readiness", async () => (await fetch(`http://127.0.0.1:${port}/api/ready`)).ok);
        return instance;
      } catch (error) {
        await stop(instance);
        throw error;
      }
    }
    backend = await start();
    const syncIndexes = await testDb.collection("encrypted_sync_blobs").indexes();
    assert.ok(syncIndexes.some(index => index.name === "firmId_1_ownerId_1"));
    assert.ok(syncIndexes.some(index => index.name === "sync_unique_firm_owner" && index.unique === true));
    assert.ok(syncIndexes.some(index => index.name === "ownerId_1" && index.unique === true));
    await verifyDeployedRelease(frontend, api, expected);
    if (verifyMismatches) {
      const otherCommit = expected === "0".repeat(40) ? "1".repeat(40) : "0".repeat(40);
      await assert.rejects(verifyDeployedRelease(frontend, api, otherCommit), /revision differs/);
    }
    assert.equal((await request("/api/v4/tasks")).status, 401);
    const loginResponse = await request("/api/auth/login", "POST", { username: env.ADMIN_USERNAME, password });
    assert.equal(loginResponse.status, 200);
    const { accessToken, refreshToken, user } = await loginResponse.json();
    const client = await request("/api/v4/clients", "POST", { name: "Synthetic release smoke client" }, accessToken);
    assert.equal(client.status, 201);
    const { client: { id: clientId, version: clientVersion } } = await client.json();
    const linksPath = "/api/v4/clients/review/links";
    const identityDraft = {
      deviceClientId: "synthetic-release-device-client",
      clientId, expectedVersion: clientVersion, reviewConfirmed: true,
    };
    const linkResponse = await request(linksPath, "POST", identityDraft, accessToken);
    assert.equal(linkResponse.status, 201);
    const { link } = await linkResponse.json();
    const repeated = await request(linksPath, "POST", identityDraft, accessToken);
    assert.equal(repeated.status, 200);
    assert.deepEqual((await repeated.json()).link, link);
    const collision = await request(linksPath, "POST", {
      ...identityDraft, deviceClientId: "other-device-client",
    }, accessToken);
    assert.equal(collision.status, 409);
    assert.equal(await testDb.collection("audit_events").countDocuments({
      firmId: user.firmId, action: "CLIENT_IDENTITY_LINK_RECORDED", entityId: link.id,
    }), 1);
    const backfillPath = "/api/v4/clients/review/backfill";
    const identity = {
      deviceClientId: "release-backfill-client", name: "Synthetic backfill client",
      email: "synthetic@example.invalid", phone: null, reviewConfirmed: true,
    };
    assert.equal((await request(backfillPath, "POST", { ...identity, portfolio: [] }, accessToken)).status, 400);
    assert.equal((await request(backfillPath, "POST", { ...identity, deviceClientId: clientId }, accessToken)).status, 409);
    const backfills = await Promise.all([
      request(backfillPath, "POST", identity, accessToken), request(backfillPath, "POST", identity, accessToken),
    ]);
    assert.deepEqual(backfills.map(response => response.status).sort(), [200, 201]);
    const [{ link: migrated }, { link: duplicate }] = await Promise.all(backfills.map(response => response.json()));
    assert.deepEqual(migrated, duplicate);
    assert.equal((await request(backfillPath, "POST", { ...identity, name: "Changed source" }, accessToken)).status, 409);
    const migratedIdentity = await testDb.collection("clients").findOne({ id: migrated.clientId, firmId: user.firmId });
    assert.equal(migratedIdentity.identityImport.migrationId, migrated.id);
    assert.match(migratedIdentity.identityImport.checksum, /^[0-9a-f]{64}$/);
    assert.equal(migratedIdentity.category, undefined);
    assert.equal(migratedIdentity.portfolio, undefined);
    const migratedAuditEvents = await testDb.collection("audit_events").find({
      firmId: user.firmId, entityId: { $in: [migrated.id, migrated.clientId] },
    }).toArray();
    assert.deepEqual(migratedAuditEvents.map(event => event.action).sort(), ["CLIENT_CREATED", "CLIENT_IDENTITY_LINK_RECORDED"]);
    const datesPath = linksPath + "/" + migrated.id + "/events";
    const event = {
      status: "CONFIRMED", sharingConfirmed: true, expectedRevision: 0,
      sourceEventId: "e".repeat(64), instrumentRef: "a".repeat(64),
      kind: "MATURITY", dateTimezone: "Asia/Kolkata", eventDate: "2028-02-29", sourceVerifiedOn: "2026-01-20",
      reminderOffsets: [14, 7],
    };
    assert.equal((await request(datesPath, "POST", { ...event, balance: 1200 }, accessToken)).status, 400);
    assert.equal((await request(datesPath, "POST", { ...event, eventDate: "2027-02-29" }, accessToken)).status, 400);
    assert.equal((await request(datesPath, "POST", { ...event, reminderOffsets: [7, 7] }, accessToken)).status, 400);
    const published = await request(datesPath, "POST", event, accessToken);
    assert.equal(published.status, 201);
    const firstRevision = (await published.json()).event;
    assert.equal(firstRevision.sourceRevision, 1);
    assert.equal(firstRevision.wealthClientId, migrated.clientId);
    assert.equal(firstRevision.linkId, undefined);
    const replay = await request(datesPath, "POST", event, accessToken);
    assert.equal(replay.status, 200);
    assert.deepEqual((await replay.json()).event, firstRevision);
    const tasksPath = "/api/v4/tasks?clientId=" + migrated.clientId + "&source=PORTFOLIO_DATE";
    const listReminders = async () => {
      const response = await request(tasksPath, "GET", undefined, accessToken);
      assert.equal(response.status, 200);
      return (await response.json()).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    };
    const initialReminders = await listReminders();
    assert.deepEqual(initialReminders.map(task => task.dueAt), ["2028-02-15", "2028-02-22"]);
    assert.ok(initialReminders.every(task => task.dueTimezone === "Asia/Kolkata" && task.sourceEntityId === firstRevision.eventId));
    const queuePath = "/api/v4/tasks/portfolio-reminder-queue";
    const listQueue = async () => {
      const response = await request(queuePath, "GET", undefined, accessToken);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return (await response.json()).tasks.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    };
    assert.equal((await request(queuePath)).status, 401);
    const initialQueue = await listQueue();
    assert.deepEqual(initialQueue.map(task => task.taskId), initialReminders.map(task => task.taskId));
    assert.ok(initialQueue.every(task => task.clientName === identity.name && task.deviceClientId === identity.deviceClientId &&
      task.canComplete && task.reminderLinkId === undefined && task.instrumentRef === undefined));
    const taskPath = "/api/v4/tasks/" + initialReminders[1].taskId;
    assert.equal((await request(taskPath, "PATCH", { status: "DONE" }, accessToken)).status, 200);
    assert.equal((await request(datesPath, "POST", { ...event, eventDate: "2028-03-01" }, accessToken)).status, 409);
    const update = await request(datesPath, "POST", { ...event, eventDate: "2028-03-01", expectedRevision: 1 }, accessToken);
    assert.equal(update.status, 200);
    const secondRevision = (await update.json()).event;
    assert.equal(secondRevision.sourceRevision, 2);
    assert.equal(secondRevision.eventId, firstRevision.eventId);
    const taskResponse = await request("/api/v4/tasks", "POST", { title: "Synthetic release smoke task", clientId }, accessToken);
    assert.equal(taskResponse.status, 201);
    const { taskId } = await taskResponse.json();
    assert.equal(await testDb.collection("audit_events").countDocuments({ firmId: user.firmId, action: "TASK_CREATED", entityId: taskId }), 1);
    const secondPort = await openServer(portReservation);
    await closeServer(portReservation);
    secondBackend = await start(secondPort);
    const adminFixture = await testDb.collection("users").findOne({ id: user.id });
    const { _id, ...fixture } = adminFixture;
    const analyst = { ...fixture, id: "staging-analyst", role: "ANALYST", username: "qa_staging_analyst" };
    const otherAdmin = { ...fixture, id: "staging-other-admin", firmId: "staging-other-firm", username: "qa_staging_other" };
    await testDb.collection("users").insertMany([analyst, otherAdmin]);
    await testDb.collection("clients").updateOne({ firmId: user.firmId, id: clientId }, { $addToSet: { assignedUserIds: analyst.id } });
    async function openProxy(port, simulatedClientIp) {
      const proxy = createServer((req, res) => {
        const forwarded = [req.headers["x-forwarded-for"], simulatedClientIp].filter(Boolean).join(", ");
        const upstream = proxyHttpRequest({
          host: "127.0.0.1", port, method: req.method, path: req.url, headers: { ...req.headers, "x-forwarded-for": forwarded },
        }, incoming => {
          res.writeHead(incoming.statusCode, incoming.headers);
          incoming.pipe(res);
        });
        upstream.on("error", () => res.writeHead(502).end());
        req.pipe(upstream);
      });
      proxies.push(proxy);
      return "http://127.0.0.1:" + await openServer(proxy);
    }
    const [first, second, independent] = await Promise.all([
      openProxy(backendPort, "198.51.100.4"), openProxy(secondPort, "198.51.100.4"), openProxy(secondPort, "203.0.113.7"),
    ]);
    const staging = { first, second, web: frontend, commit: expected, key: stagingKey };
    assert.equal((await fetch(first + "/api/staging/verification")).status, 404);
    await verifyAuth(staging, {
      ASSETARRAY_STAGING_ADMIN_USERNAME: env.ADMIN_USERNAME, ASSETARRAY_STAGING_ADMIN_PASSWORD: password, ASSETARRAY_STAGING_ADMIN_FIRM: user.firmId,
      ASSETARRAY_STAGING_ANALYST_USERNAME: analyst.username, ASSETARRAY_STAGING_ANALYST_PASSWORD: password, ASSETARRAY_STAGING_ANALYST_FIRM: user.firmId,
      ASSETARRAY_STAGING_OTHER_USERNAME: otherAdmin.username, ASSETARRAY_STAGING_OTHER_PASSWORD: password, ASSETARRAY_STAGING_OTHER_FIRM: otherAdmin.firmId,
      ASSETARRAY_STAGING_TASK_ID: taskId,
    });
    const probe = await verifyProxyFirst(staging);
    await verifyProxySecond({ ...staging, second: independent }, probe);
    await assert.rejects(verifyProxySecond(staging, probe), /HTTP 429/);
    console.log("Staging verifier passed via two local backend instances and a proxy fixture for two client networks.");
    await stop(backend);
    backend = await start();
    const after = await request(`/api/v4/tasks/${taskId}`, "GET", undefined, accessToken);
    assert.equal(after.status, 200);
    assert.equal((await after.json()).clientId, clientId);
    const reviewAfterRestart = await request("/api/v4/clients/review/identities", "GET", undefined, accessToken);
    assert.equal(reviewAfterRestart.status, 200);
    const reviewLinks = (await reviewAfterRestart.json()).links;
    assert.equal(reviewLinks.length, 2);
    assert.ok(reviewLinks.some(value => value.id === link.id && value.clientId === link.clientId));
    assert.ok(reviewLinks.some(value => value.id === migrated.id && value.clientId === migrated.clientId));
    const canonical = await request("/api/v4/clients/" + migrated.clientId, "GET", undefined, accessToken);
    assert.equal(canonical.status, 200);
    const { client: publicIdentity } = await canonical.json();
    assert.equal(publicIdentity.name, identity.name);
    assert.equal(publicIdentity.identityImport, undefined);
    assert.equal(publicIdentity.status, "Lead");
    assert.equal(publicIdentity.kycStatus, "PENDING");
    assert.equal(publicIdentity.category, null);
    assert.equal(publicIdentity.riskProfileScore, null);
    const afterRestart = await request(datesPath, "GET", undefined, accessToken);
    assert.equal(afterRestart.status, 200);
    assert.deepEqual((await afterRestart.json()).events, [secondRevision]);
    const correctedReminders = await listReminders();
    assert.deepEqual(correctedReminders.map(task => [task.taskId, task.dueAt, task.status]), [
      [initialReminders[0].taskId, "2028-02-16", "OPEN"], [initialReminders[1].taskId, "2028-02-22", "DONE"],
    ]);
    const correctedQueue = await listQueue();
    assert.deepEqual(correctedQueue.map(task => [task.dueAt, task.status, task.canComplete]), [
      ["2028-02-16", "OPEN", true], ["2028-02-22", "DONE", false],
    ]);
    assert.equal((await request(linksPath + "/" + migrated.id, "DELETE", undefined, accessToken)).status, 204);
    assert.equal((await request(datesPath, "GET", undefined, accessToken)).status, 404);
    assert.equal((await request(linksPath + "/" + migrated.id + "/portfolio-comparison", "GET", undefined, accessToken)).status, 404);
    const withdrawn = await testDb.collection("portfolio_event_projections").findOne({ eventId: firstRevision.eventId, firmId: user.firmId });
    assert.equal(withdrawn.status, "CANCELLED");
    assert.equal(withdrawn.sourceRevision, 3);
    const withdrawnReminders = await listReminders();
    assert.deepEqual(withdrawnReminders.map(task => task.status), ["CANCELLED", "DONE"]);
    const withdrawnQueue = await listQueue();
    assert.deepEqual(withdrawnQueue.map(task => [task.taskId, task.deviceClientId]), [[initialReminders[1].taskId, null]]);
    assert.equal((await request("/api/v4/tasks/" + withdrawnReminders[0].taskId, "PATCH", { status: "OPEN" }, accessToken)).status, 400);
    assert.equal((await request(backfillPath, "POST", identity, accessToken)).status, 409);
    const portfolioId = "synthetic-statement-portfolio";
    const holding = {
      id: "bond-original-id", assetName: "Original bond", ticker: "BOND", assetClass: "Bonds", currency: "INR",
      quantity: 2, currentValue: 240, investedValue: 200, targetWeight: 40, acquisitionDate: "2026-01-01",
      fixedIncomeTerms: { status: "VERIFIED", source: "Synthetic terms", verificationDate: "2026-01-02", maturityDate: "2029-01-01" },
    };
    const lotHolding = { ...holding, id: "lot-id", ticker: "LOT", taxLots: [{ id: "synthetic-tax-lot", quantity: 2 }] };
    const holdings = [holding, lotHolding, { ...holding, id: "amb-a", ticker: "AMB" }, { ...holding, id: "amb-b", ticker: "AMB" }];
    const portfolios = testDb.collection("portfolios");
    await portfolios.insertOne({ firmId: user.firmId, clientId, id: portfolioId, version: 1, currency: "INR", holdings, cashBalance: 25 });
    const comparisonPath = linksPath + "/" + link.id + "/portfolio-comparison";
    assert.equal((await request(comparisonPath)).status, 401);
    const analystLogin = await request("/api/auth/login", "POST", { username: analyst.username, password });
    assert.equal(analystLogin.status, 200);
    assert.equal((await request(comparisonPath, "GET", undefined, (await analystLogin.json()).accessToken)).status, 404);
    const getComparison = async () => {
      const response = await request(comparisonPath, "GET", undefined, accessToken);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    };
    assert.deepEqual(await getComparison(), {
      portfolioCount: 1, unknownCurrencyHoldingCount: 0, cashWithoutCurrency: false,
      currencies: [{ currency: "INR", holdingCount: 4, current: "960", invested: "800", cash: "25" }],
    });
    const statementRow = {
      ticker: "BOND", assetName: "Label from statement", assetClass: "Bonds", currency: "INR",
      quantity: 3, currentValue: 360, investedValue: 300, acquisitionDate: "2026-01-01",
    };
    async function stageReplacement(jobId, rows) {
      const response = await fetch(api + "/api/v4/ingestion", {
        method: "POST", headers: {
          "content-type": "application/json", authorization: "Bearer " + accessToken, "Idempotency-Key": jobId,
        },
        body: JSON.stringify({ rawInput: rows, portfolioId, expectedVersion: 1, sourceType: "BROKER_CSV" }),
        signal: AbortSignal.timeout(4000),
      });
      assert.equal(response.status, 201);
      const review = await request("/api/v4/reconciliation?jobId=" + jobId, "GET", undefined, accessToken);
      assert.equal(review.status, 200);
      return (await review.json()).discrepancies;
    }
    const resolveHolding = (item, resolution) => request("/api/v4/reconciliation/" + encodeURIComponent(item.discrepancyId) + "/resolve",
      "POST", { resolution, note: "Compared against the synthetic statement" }, accessToken);
    const commitImport = id => request("/api/v4/ingestion/" + id + "/commit", "POST", {}, accessToken);
    const jobId = "smoke-replacement";
    const review = await stageReplacement(jobId, [statementRow, { ...statementRow, ticker: "LOT" }, { ...statementRow, ticker: "AMB" }]);
    const bySymbol = Object.fromEntries(review.map(item => [item.entity.symbol, item]));
    assert.equal(bySymbol.BOND.replaceTargetId, holding.id);
    assert.deepEqual(bySymbol.BOND.expected, { quantity: 2, currentValue: 240, investedValue: 200 });
    assert.match(bySymbol.LOT.replacementBlockedReason, /tax lots/);
    assert.match(bySymbol.AMB.replacementBlockedReason, /More than one/);
    assert.equal((await resolveHolding(bySymbol.LOT, "USE_STATEMENT_VALUES")).status, 409);
    assert.equal((await resolveHolding(bySymbol.AMB, "USE_STATEMENT_VALUES")).status, 409);
    assert.equal((await resolveHolding(bySymbol.LOT, "KEEP_EXISTING")).status, 200);
    assert.equal((await resolveHolding(bySymbol.AMB, "KEEP_EXISTING")).status, 200);
    assert.equal((await resolveHolding(bySymbol.BOND, "USE_STATEMENT_VALUES")).status, 200);
    assert.equal((await resolveHolding(bySymbol.BOND, "KEEP_EXISTING")).status, 409);
    const staleId = "smoke-stale-replacement";
    const [stale] = await stageReplacement(staleId, [statementRow]);
    assert.equal((await resolveHolding(stale, "USE_STATEMENT_VALUES")).status, 200);
    await testDb.command({ collMod: "audit_events", validator: { action: { $ne: "INGESTION_COMMITTED" } } });
    try {
      assert.equal((await commitImport(jobId)).status, 503);
      const rolledBack = await portfolios.findOne({ id: portfolioId });
      assert.equal(rolledBack.version, 1);
      assert.deepEqual(rolledBack.holdings, holdings);
    } finally {
      await testDb.command({ collMod: "audit_events", validator: {} });
    }
    const committed = await Promise.all([commitImport(jobId), commitImport(jobId)]);
    for (const response of committed) {
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.deepEqual([result.updatedCount, result.addedCount, result.skippedCount, result.committedVersion], [1, 0, 2, 2]);
    }
    assert.equal((await commitImport(staleId)).status, 409);
    const replaced = await portfolios.findOne({ id: portfolioId });
    assert.deepEqual(replaced.holdings, [
      { ...holding, quantity: 3, currentValue: 360, investedValue: 300, buyPrice: 100, currentPrice: 120 }, ...holdings.slice(1),
    ]);
    assert.equal(replaced.totalValue, 1105);
    assert.deepEqual((await getComparison()).currencies, [
      { currency: "INR", holdingCount: 4, current: "1080", invested: "900", cash: "25" },
    ]);
    assert.equal(await testDb.collection("audit_events").countDocuments({
      firmId: user.firmId, entityId: jobId, action: "INGESTION_COMMITTED",
    }), 1);
    const auditVerification = await request("/api/v4/audit/verify", "GET", undefined, accessToken);
    assert.equal(auditVerification.status, 200);
    assert.equal((await auditVerification.json()).status, "VERIFIED");
    await verifyDeployedRelease(frontend, api, expected);
    if (verifyRecovery) {
      const restored = mongo.db(recoveryDb);
      const sourceTask = await testDb.collection("workflow_tasks").findOne({ taskId });
      assert.ok(sourceTask, "The backup fixture task must exist in the source.");
      const sourceAudit = await testDb.collection("audit_events").find({ firmId: user.firmId }).sort({ sequence: 1 }).toArray();
      let subsequentTaskId;
      await stop(secondBackend);
      await stop(backend);
      await restoreSmokeSnapshot({
        source: testDb, recovered: restored, address, container: process.env.ASSETARRAY_MONGO_TOOLS_CONTAINER,
        afterSnapshot: async () => {
          backend = await start();
          const after = await request("/api/v4/tasks", "POST", { title: "Synthetic task after snapshot", clientId }, accessToken);
          assert.equal(after.status, 201);
          subsequentTaskId = (await after.json()).taskId;
          await stop(backend);
        },
      });
      assert.ok(subsequentTaskId);
      assert.ok(await testDb.collection("workflow_tasks").findOne({ taskId: subsequentTaskId }));
      assert.equal(await restored.collection("workflow_tasks").findOne({ taskId: subsequentTaskId }), null);
      assert.deepEqual(await restored.collection("workflow_tasks").findOne({ taskId }), sourceTask);
      assert.deepEqual(await restored.collection("portfolios").findOne({ id: portfolioId }), replaced);
      assert.deepEqual(await restored.collection("audit_events").find({ firmId: user.firmId }).sort({ sequence: 1 }).toArray(), sourceAudit);
      assert.ok((await restored.collection("portfolios").indexes())
        .some(index => index.unique === true && index.key.firmId === 1 && index.key.id === 1));

      // A restored session record can predate revocation. Recovery uses new signing keys and requires fresh sign-in.
      const restoredEnv = { MONGO_DB_NAME: recoveryDb, TOKEN_SECRET: secret(), REFRESH_SECRET: secret() };
      let restoredFrontend = frontend;
      let restoredFile = backendFile;
      let restoredCommit = expected;
      if (rollbackCheckout) {
        assert.ok(path.isAbsolute(rollbackCheckout), "Use an absolute path for the rollback checkout.");
        const git = args => execFileSync("git", ["-C", rollbackCheckout, ...args], { encoding: "utf8", timeout: 5000 }).trim();
        restoredCommit = normalizeCommit(git(["rev-parse", "HEAD"]));
        assert.ok(restoredCommit && restoredCommit !== expected, "Build a different verified commit for rollback.");
        assert.equal(git(["status", "--porcelain"]), "", "The rollback checkout must be clean.");
        restoredFile = path.join(rollbackCheckout, "backend", "server.js");
        rollbackWeb = serveWeb(path.join(rollbackCheckout, "dist"));
        restoredFrontend = `http://127.0.0.1:${await openServer(rollbackWeb)}`;
      }
      recoveredBackend = await start(backendPort, {
        ...restoredEnv, ASSETARRAY_RELEASE_COMMIT: restoredCommit, CORS_ORIGIN: restoredFrontend,
      }, restoredFile);
      await verifyDeployedRelease(restoredFrontend, api, restoredCommit);
      assert.equal((await request("/api/v4/tasks/" + taskId, "GET", undefined, accessToken)).status, 401);
      const oldRefresh = await request("/api/auth/refresh", "POST", { refreshToken, requestId: secret() });
      assert.equal(oldRefresh.status, 401, "A restored session must not accept the pre-recovery refresh token.");
      const newLogin = await request("/api/auth/login", "POST", { username: env.ADMIN_USERNAME, password });
      assert.equal(newLogin.status, 200);
      const restoredToken = (await newLogin.json()).accessToken;
      const readTask = await request("/api/v4/tasks/" + taskId, "GET", undefined, restoredToken);
      assert.equal(readTask.status, 200);
      assert.equal((await readTask.json()).title, "Synthetic release smoke task");
      assert.equal((await request("/api/v4/tasks/" + subsequentTaskId, "GET", undefined, restoredToken)).status, 404);
      const restoredAudit = await request("/api/v4/audit/verify", "GET", undefined, restoredToken);
      assert.equal(restoredAudit.status, 200);
      assert.equal((await restoredAudit.json()).status, "VERIFIED");
      const recoveredWrite = await request("/api/v4/tasks", "POST", { title: "Synthetic recovery write", clientId }, restoredToken);
      assert.equal(recoveredWrite.status, 201);
      const recoveredTaskId = (await recoveredWrite.json()).taskId;
      assert.equal(await testDb.collection("workflow_tasks").findOne({ taskId: recoveredTaskId }), null);
      const recoveredAudit = await request("/api/v4/audit/verify", "GET", undefined, restoredToken);
      assert.equal((await recoveredAudit.json()).status, "VERIFIED");
      console.log(`Database recovery passed for ${restoredCommit}: archived records and indexes, isolated writes, fresh sign-in, and audit continuity.`);
    }
    console.log("Release smoke passed: web hashes, matching revision, readiness, authentication, audited task, identity migration, portfolio dates, checkpoint, and restart persistence.");
  } finally {
    await stop(backend);
    await stop(secondBackend);
    await stop(recoveredBackend);
    await Promise.all(proxies.map(closeServer));
    await closeServer(web);
    if (rollbackWeb) await closeServer(rollbackWeb);
    await closeServer(portReservation);
    if (mongo) {
      if (verifyRecovery) await mongo.db(recoveryDb).dropDatabase();
      await mongo.db(temporaryDb).dropDatabase();
      await mongo.close();
    }
    await direct.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
