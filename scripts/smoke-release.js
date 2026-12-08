const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { MongoClient } = require("../backend/node_modules/mongodb");
const { normalizeCommit } = require("../backend/releaseMetadata");
const { verifyDeployedRelease } = require("./verify-deployed-release");

const expected = normalizeCommit(process.argv[2]);
const address = process.env.ASSETARRAY_TEST_MONGO || "127.0.0.1:27017";
const dist = path.resolve(__dirname, "../dist");
const temporaryDb = "assetarray_release_" + randomUUID().replaceAll("-", "");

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

async function main() {
  assert.ok(expected, "Supply the complete expected release commit SHA.");
  assert.match(address, /^127\.0\.0\.1:\d{1,5}$/, "The smoke check requires an isolated loopback MongoDB instance.");
  const verifyMismatches = process.env.ASSETARRAY_VERIFY_NEGATIVES === "1";
  const direct = new MongoClient(`mongodb://${address}/?directConnection=true`, { serverSelectionTimeoutMS: 1000 });
  let mongo;
  let backend;
  const portReservation = createServer();
  const web = createServer((req, res) => {
    const url = req.url === "/" ? "/index.html" : req.url;
    if (url !== "/index.html" && url !== "/release.json" && !/^\/_expo\/static\/js\/web\/[A-Za-z0-9_.-]+\.js$/.test(url)) {
      return res.writeHead(404).end();
    }
    const type = url.endsWith(".json") ? "application/json" : url.endsWith(".js") ? "application/javascript" : "text/html";
    res.setHeader("content-type", type);
    fs.createReadStream(path.join(dist, url.slice(1))).on("error", () => res.writeHead(404).end()).pipe(res);
  });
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
    const backendPort = await openServer(portReservation);
    await closeServer(portReservation);
    const api = `http://127.0.0.1:${backendPort}`;
    const frontend = `http://127.0.0.1:${await openServer(web)}`;
    const secret = () => randomBytes(32).toString("hex");
    const password = secret();
    const env = {
      ...process.env, NODE_ENV: "production", AUTH_REQUIRED: "true", PORT: String(backendPort),
      MONGO_URI: mongoUri, MONGO_DB_NAME: temporaryDb, CORS_ORIGIN: frontend,
      ADMIN_USERNAME: "qa_release_advisor", ADMIN_PASSWORD: password, TOKEN_SECRET: secret(), REFRESH_SECRET: secret(),
      ASSETARRAY_RELEASE_COMMIT: expected, OPENROUTER_API_KEY: "", GEMINI_API_KEY: "", FINNHUB_API_KEY: "",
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
    async function start() {
      backend = spawn(process.execPath, [backendFile], { env, stdio: "inherit", windowsHide: true });
      await waitFor("backend readiness", async () => (await request("/api/ready")).ok);
    }
    await start();
    await verifyDeployedRelease(frontend, api, expected);
    if (verifyMismatches) {
      const otherCommit = expected === "0".repeat(40) ? "1".repeat(40) : "0".repeat(40);
      await assert.rejects(verifyDeployedRelease(frontend, api, otherCommit), /revision differs/);
    }
    assert.equal((await request("/api/v4/tasks")).status, 401);
    const loginResponse = await request("/api/auth/login", "POST", { username: env.ADMIN_USERNAME, password });
    assert.equal(loginResponse.status, 200);
    const { accessToken, user } = await loginResponse.json();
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
    const taskResponse = await request("/api/v4/tasks", "POST", { title: "Synthetic release smoke task", clientId }, accessToken);
    assert.equal(taskResponse.status, 201);
    const { taskId } = await taskResponse.json();
    assert.equal(await testDb.collection("audit_events").countDocuments({ firmId: user.firmId, action: "TASK_CREATED", entityId: taskId }), 1);
    await stop(backend);
    await start();
    const after = await request(`/api/v4/tasks/${taskId}`, "GET", undefined, accessToken);
    assert.equal(after.status, 200);
    assert.equal((await after.json()).clientId, clientId);
    const reviewAfterRestart = await request("/api/v4/clients/review/identities", "GET", undefined, accessToken);
    assert.equal(reviewAfterRestart.status, 200);
    assert.deepEqual((await reviewAfterRestart.json()).links, [link]);
    const auditVerification = await request("/api/v4/audit/verify", "GET", undefined, accessToken);
    assert.equal(auditVerification.status, 200);
    assert.equal((await auditVerification.json()).status, "VERIFIED");
    await verifyDeployedRelease(frontend, api, expected);
    console.log("Release smoke passed: web hashes, matching revision, readiness, authentication, audited task and identity link, checkpoint, and restart persistence.");
  } finally {
    await stop(backend);
    await closeServer(web);
    await closeServer(portReservation);
    if (mongo) {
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
