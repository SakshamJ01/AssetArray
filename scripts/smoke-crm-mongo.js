const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { createServer } = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { MongoClient } = require("../backend/node_modules/mongodb");
const { todayInTimezone, addDaysToDateStr } = require("../backend/crm/crmModels");

const address = process.env.ASSETARRAY_TEST_MONGO || "127.0.0.1:27017";
const temporaryDb = "client_desk_ci_" + randomUUID().replaceAll("-", "");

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
  if (server.listening) await new Promise((resolve) => server.close(resolve));
}

async function stop(child) {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const stopped = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await stopped;
  }
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  capture(response) {
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
    for (const raw of setCookies) {
      const segments = raw.split(";").map((part) => part.trim());
      const eq = segments[0].indexOf("=");
      if (eq <= 0) continue;
      const name = segments[0].slice(0, eq).trim();
      const val = segments[0].slice(eq + 1).trim();
      let cookiePath = "/";
      let maxAge = null;
      for (const attr of segments.slice(1)) {
        const [k, ...rest] = attr.split("=");
        const key = k.trim().toLowerCase();
        const attrVal = rest.join("=").trim();
        if (key === "path" && attrVal) cookiePath = attrVal;
        if (key === "max-age") maxAge = Number(attrVal);
      }
      if (maxAge === 0 || val === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, { value: decodeURIComponent(val), path: cookiePath });
      }
    }
  }

  headerFor(urlPath) {
    const pairs = [];
    for (const [name, entry] of this.cookies.entries()) {
      if (urlPath.startsWith(entry.path)) {
        pairs.push(`${name}=${encodeURIComponent(entry.value)}`);
      }
    }
    return pairs.join("; ");
  }

  get(name) {
    return this.cookies.get(name)?.value || null;
  }
}

async function main() {
  assert.match(address, /^127\.0\.0\.1:\d{1,5}$/, "The CRM smoke check requires an isolated loopback MongoDB instance.");

  const direct = new MongoClient(`mongodb://${address}/?directConnection=true`, { serverSelectionTimeoutMS: 1000 });
  const portReservation = createServer();
  let mongo;
  let backend;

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
    await mongo.connect();
    const testDb = mongo.db(temporaryDb);

    const backendPort = await openServer(portReservation);
    await closeServer(portReservation);
    const api = `http://127.0.0.1:${backendPort}`;

    const secret = () => randomBytes(32).toString("hex");
    const password = secret();
    const env = {
      ...process.env,
      NODE_ENV: "production",
      AUTH_REQUIRED: "true",
      PORT: String(backendPort),
      MONGO_URI: mongoUri,
      MONGO_DB_NAME: temporaryDb,
      CORS_ORIGIN: "http://127.0.0.1:5173",
      ADMIN_USERNAME: "qa_crm_advisor",
      ADMIN_PASSWORD: password,
      TOKEN_SECRET: secret(),
      REFRESH_SECRET: secret(),
      AI_DRAFTING_ENABLED: "false",
      OPENROUTER_API_KEY: "",
      GEMINI_API_KEY: "",
      FINNHUB_API_KEY: "",
    };

    const backendFile = path.resolve(__dirname, "../backend/server.js");
    async function startBackend() {
      const instance = spawn(process.execPath, [backendFile], {
        env,
        stdio: "inherit",
        windowsHide: true,
      });
      try {
        await waitFor("CRM backend readiness", async () => {
          const res = await fetch(`${api}/api/crm/v1/health/ready`, { signal: AbortSignal.timeout(2000) });
          return res.status === 200;
        });
        return instance;
      } catch (error) {
        await stop(instance);
        throw error;
      }
    }

    backend = await startBackend();

    // 1. Verify CRM health endpoints
    const liveRes = await fetch(`${api}/api/crm/v1/health/live`, { signal: AbortSignal.timeout(4000) });
    assert.equal(liveRes.status, 200);
    const liveBody = await liveRes.json();
    assert.equal(liveBody.status, "ok");

    const readyRes = await fetch(`${api}/api/crm/v1/health/ready`, { signal: AbortSignal.timeout(4000) });
    assert.equal(readyRes.status, 200);
    const readyBody = await readyRes.json();
    assert.deepEqual(readyBody, {
      ready: true,
      db: "connected",
      transactionalWrites: true,
      crmIndexesReady: true,
    });

    // 2. Verify DatabaseManager CRM indexes
    const [taskIndexes, linkIndexes, idemIndexes, assignmentIndexes] = await Promise.all([
      testDb.collection("crm_tasks").indexes(),
      testDb.collection("crm_portfolio_links").indexes(),
      testDb.collection("crm_idempotency").indexes(),
      testDb.collection("crm_client_assignments").indexes(),
    ]);

    assert.ok(
      taskIndexes.some(
        (idx) =>
          idx.name === "firmId_1_generationKey_1" &&
          idx.unique === true &&
          idx.partialFilterExpression?.generationKey?.$type === "string",
      ),
      "Expected partial unique index firmId_1_generationKey_1 on crm_tasks.",
    );

    assert.ok(
      linkIndexes.some(
        (idx) =>
          idx.unique === true &&
          idx.key?.firmId === 1 &&
          idx.key?.crmClientId === 1 &&
          idx.key?.portfolioId === 1 &&
          Array.isArray(idx.partialFilterExpression?.status?.$in),
      ),
      "Expected partial unique index on crm_portfolio_links.",
    );

    assert.ok(
      idemIndexes.some((idx) => idx.key?.expiresAt === 1 && idx.expireAfterSeconds === 0),
      "Expected TTL expiresAt index on crm_idempotency.",
    );

    assert.ok(
      assignmentIndexes.some((idx) => idx.unique === true && idx.key?.firmId === 1 && idx.key?.id === 1) &&
        assignmentIndexes.some(
          (idx) => idx.unique === true && idx.key?.firmId === 1 && idx.key?.userId === 1 && idx.key?.clientId === 1,
        ),
      "Expected unique indexes on crm_client_assignments.",
    );

    // 3. HTTP flows using cookie auth + CSRF
    const jar = new CookieJar();
    const request = async (urlPath, { method = "GET", body, csrf = true, headers = {} } = {}) => {
      const reqHeaders = { ...headers };
      const cookieHeader = jar.headerFor(urlPath);
      if (cookieHeader) {
        reqHeaders.cookie = cookieHeader;
      }
      if (body !== undefined) {
        reqHeaders["content-type"] = "application/json";
      }
      if (csrf && ["POST", "PATCH", "PUT", "DELETE"].includes(method.toUpperCase())) {
        const csrfToken = jar.get("aa_desk_csrf");
        if (csrfToken) {
          reqHeaders["x-csrf-token"] = csrfToken;
        }
      }
      const res = await fetch(api + urlPath, {
        method,
        headers: reqHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      jar.capture(res);
      return res;
    };

    // Unauthenticated request must be rejected
    assert.equal((await fetch(`${api}/api/crm/v1/today`, { signal: AbortSignal.timeout(4000) })).status, 401);

    // Login
    const loginRes = await request("/api/crm/v1/auth/session", {
      method: "POST",
      csrf: false,
      body: { username: env.ADMIN_USERNAME, password },
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.authenticated, true);
    assert.ok(jar.get("aa_desk_access"), "Expected aa_desk_access cookie to be set.");
    assert.ok(jar.get("aa_desk_csrf"), "Expected aa_desk_csrf cookie to be set.");
    assert.equal(jar.get("aa_desk_csrf"), loginBody.csrfToken);

    const meRes = await request("/api/crm/v1/auth/me");
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.authenticated, true);
    const timezone = meBody.firm?.timezone || "Asia/Kolkata";
    const todayStr = todayInTimezone(timezone);
    const eventDateStr = addDaysToDateStr(todayStr, 5);

    // CSRF rejection check when X-CSRF-Token is omitted with cookie auth
    const missingCsrfRes = await request("/api/crm/v1/clients", {
      method: "POST",
      csrf: false,
      body: { displayName: "Should fail CSRF" },
    });
    assert.equal(missingCsrfRes.status, 403);
    assert.equal((await missingCsrfRes.json()).code, "CSRF_INVALID");

    // Create client
    const rawPhone = "+91 98765 43210";
    const rawEmail = "smoke.client@example.invalid";
    const rawClientNotes = "Confidential client onboarding note";
    const createClientRes = await request("/api/crm/v1/clients", {
      method: "POST",
      body: {
        displayName: "Aarav Smoke Client",
        phone: rawPhone,
        email: rawEmail,
        city: "Mumbai",
        preferredChannel: "WHATSAPP",
        contactConsent: true,
        notes: rawClientNotes,
      },
    });
    assert.equal(createClientRes.status, 201);
    const { client } = await createClientRes.json();
    assert.ok(client?.id);
    assert.equal(client.displayName, "Aarav Smoke Client");

    // Log interaction + atomic follow-up task
    const rawInteractionNote = "Discussed bond rollover; call back on 9876543210";
    const interactionRes = await request(`/api/crm/v1/clients/${client.id}/interactions`, {
      method: "POST",
      body: {
        channel: "CALL",
        outcome: "CONNECTED",
        note: rawInteractionNote,
        nextFollowUp: {
          title: "Send rollover proposal",
          dueDate: todayStr,
          priority: "HIGH",
          type: "FOLLOW_UP",
        },
      },
    });
    assert.equal(interactionRes.status, 201);
    const interactionBody = await interactionRes.json();
    assert.ok(interactionBody.interaction?.id);
    assert.ok(interactionBody.nextTask?.id);
    const followUpTaskId = interactionBody.nextTask.id;

    // Verify /api/crm/v1/today
    const todayRes = await request(`/api/crm/v1/today?date=${todayStr}`);
    assert.equal(todayRes.status, 200);
    const todayBody = await todayRes.json();
    assert.ok(
      todayBody.dueToday.some((task) => task.id === followUpTaskId && task.clientId === client.id),
      "Expected atomic follow-up task in /api/crm/v1/today dueToday list.",
    );

    // Create manual financial event
    const eventRes = await request(`/api/crm/v1/clients/${client.id}/financial-events`, {
      method: "POST",
      body: {
        type: "MATURITY",
        instrumentLabel: "HDFC Corporate Bond 2028",
        eventDate: eventDateStr,
        leadDays: [7, 1],
        status: "CONFIRMED",
        provenance: "ADVISER_MANUAL",
        sourceNote: "Verified against issuer schedule",
      },
    });
    assert.equal(eventRes.status, 201);
    const eventBody = await eventRes.json();
    assert.ok(eventBody.event?.id);
    assert.equal(eventBody.event.origin, "MANUAL");
    assert.equal(eventBody.tasks.length, 2);
    const createdEventId = eventBody.event.id;

    // Verify /api/crm/v1/calendar/export.ics
    const icsRes = await request(`/api/crm/v1/calendar/export.ics?from=${todayStr}&to=${addDaysToDateStr(todayStr, 30)}`);
    assert.equal(icsRes.status, 200);
    assert.match(icsRes.headers.get("content-type") || "", /^text\/calendar/i);
    const icsText = await icsRes.text();
    assert.ok(icsText.includes("BEGIN:VCALENDAR"), "Expected BEGIN:VCALENDAR in .ics export.");
    assert.ok(icsText.includes("BEGIN:VEVENT"), "Expected BEGIN:VEVENT in .ics export.");
    assert.ok(icsText.includes("END:VCALENDAR"), "Expected END:VCALENDAR in .ics export.");
    assert.ok(icsText.includes("HDFC Corporate Bond 2028"), "Expected financial event label in .ics export.");

    // Create template & render (handoffOnly, autoSent: false)
    const templateRes = await request("/api/crm/v1/templates", {
      method: "POST",
      body: {
        title: "Maturity Check-In",
        channel: "WHATSAPP",
        category: "MATURITY",
        bodyTemplate: "Hello {{clientName}}, your {{instrumentLabel}} is scheduled for {{nextDate}} — {{firmName}}.",
      },
    });
    assert.equal(templateRes.status, 201);
    const { template } = await templateRes.json();
    assert.ok(template?.id);

    const renderRes = await request(`/api/crm/v1/clients/${client.id}/render-template`, {
      method: "POST",
      body: {
        templateId: template.id,
        nextDate: eventDateStr,
        instrumentLabel: "HDFC Corporate Bond 2028",
      },
    });
    assert.equal(renderRes.status, 200);
    const renderBody = await renderRes.json();
    assert.equal(renderBody.handoffOnly, true);
    assert.equal(renderBody.autoSent, false);
    assert.ok(renderBody.renderedText.includes("Aarav Smoke Client"));
    assert.ok(renderBody.renderedText.includes("HDFC Corporate Bond 2028"));
    assert.ok(renderBody.renderedText.includes(eventDateStr));

    // Verify GET /api/crm/v1/audit?clientId=... redacts note/phone/email
    const auditRes = await request(`/api/crm/v1/audit?clientId=${encodeURIComponent(client.id)}`);
    assert.equal(auditRes.status, 200);
    const auditBody = await auditRes.json();
    assert.ok(Array.isArray(auditBody.items) && auditBody.items.length >= 3);
    const clientCreatedAudit = auditBody.items.find((ev) => ev.action === "CRM_CLIENT_CREATED");
    const interactionAudit = auditBody.items.find((ev) => ev.action === "CRM_INTERACTION_LOGGED");
    assert.ok(clientCreatedAudit, "Expected CRM_CLIENT_CREATED audit record.");
    assert.ok(interactionAudit, "Expected CRM_INTERACTION_LOGGED audit record.");
    for (const item of auditBody.items) {
      for (const container of [item.beforeSnapshot, item.afterSnapshot, item.metadata]) {
        if (!container || typeof container !== "object") continue;
        for (const sensitiveKey of ["note", "notes", "phone", "email"]) {
          if (container[sensitiveKey] !== undefined && container[sensitiveKey] !== null && container[sensitiveKey] !== "") {
            assert.equal(container[sensitiveKey], "[REDACTED]");
          }
        }
      }
    }
    const serializedAudit = JSON.stringify(auditBody);
    assert.ok(!serializedAudit.includes(rawPhone), "Raw phone must not appear in audit response.");
    assert.ok(!serializedAudit.includes(rawEmail), "Raw email must not appear in audit response.");
    assert.ok(!serializedAudit.includes(rawClientNotes), "Raw client notes must not appear in audit response.");
    assert.ok(!serializedAudit.includes(rawInteractionNote), "Raw interaction note must not appear in audit response.");

    // Verify AI drafting disabled returns 503 AI_DRAFTING_UNAVAILABLE
    const aiDraftRes = await request(`/api/crm/v1/clients/${client.id}/ai-draft`, {
      method: "POST",
      body: {
        consentConfirmed: true,
        purpose: "FOLLOW_UP",
        channel: "WHATSAPP",
      },
    });
    assert.equal(aiDraftRes.status, 503);
    const aiDraftBody = await aiDraftRes.json();
    assert.equal(aiDraftBody.code, "AI_DRAFTING_UNAVAILABLE");

    // Verify Idempotency-Key replay (201 then 200/201 same id) and conflict (409)
    const idemKey = `crm-smoke-task-${randomUUID()}`;
    const taskPayload = {
      title: "Idempotent smoke task",
      dueDate: todayStr,
      priority: "MEDIUM",
      type: "FOLLOW_UP",
    };
    const firstTaskRes = await request(`/api/crm/v1/clients/${client.id}/tasks`, {
      method: "POST",
      headers: { "Idempotency-Key": idemKey },
      body: taskPayload,
    });
    assert.equal(firstTaskRes.status, 201);
    const firstTaskBody = await firstTaskRes.json();
    const idemTaskId = firstTaskBody.task?.id;
    assert.ok(idemTaskId);

    const replayTaskRes = await request(`/api/crm/v1/clients/${client.id}/tasks`, {
      method: "POST",
      headers: { "Idempotency-Key": idemKey },
      body: taskPayload,
    });
    assert.ok([200, 201].includes(replayTaskRes.status), `Expected 200 or 201 on idempotent replay, got ${replayTaskRes.status}`);
    const replayTaskBody = await replayTaskRes.json();
    assert.equal(replayTaskBody.task?.id, idemTaskId);

    const conflictTaskRes = await request(`/api/crm/v1/clients/${client.id}/tasks`, {
      method: "POST",
      headers: { "Idempotency-Key": idemKey },
      body: { ...taskPayload, title: "Modified payload triggers conflict" },
    });
    assert.equal(conflictTaskRes.status, 409);
    const conflictTaskBody = await conflictTaskRes.json();
    assert.equal(conflictTaskBody.code, "IDEMPOTENCY_CONFLICT");

    // 4. Restart backend/server.js against the SAME temporary DB and verify persistence
    await stop(backend);
    backend = await startBackend();

    const detailAfterRestartRes = await request(`/api/crm/v1/clients/${client.id}`);
    assert.equal(detailAfterRestartRes.status, 200);
    const detailAfterRestart = await detailAfterRestartRes.json();
    assert.equal(detailAfterRestart.client.id, client.id);
    assert.equal(detailAfterRestart.client.displayName, "Aarav Smoke Client");
    assert.ok(
      detailAfterRestart.openTasks.some((t) => t.id === followUpTaskId) &&
        detailAfterRestart.openTasks.some((t) => t.id === idemTaskId),
      "Expected tasks to survive backend restart.",
    );
    assert.ok(
      detailAfterRestart.financialEvents.some((ev) => ev.id === createdEventId),
      "Expected financial event to survive backend restart.",
    );

    const todayAfterRestartRes = await request(`/api/crm/v1/today?date=${todayStr}`);
    assert.equal(todayAfterRestartRes.status, 200);
    const todayAfterRestart = await todayAfterRestartRes.json();
    assert.ok(
      todayAfterRestart.dueToday.some((t) => t.id === followUpTaskId) &&
        todayAfterRestart.dueToday.some((t) => t.id === idemTaskId),
      "Expected tasks to remain in /api/crm/v1/today after restart.",
    );

    console.log(
      "CRM MongoDB replica-set smoke passed: readiness, indexes, cookie+CSRF auth, interactions, tasks, financial events, .ics export, template handoff, audit PII redaction, AI policy gate, idempotency, and restart persistence.",
    );
  } finally {
    await stop(backend);
    await closeServer(portReservation);
    if (mongo) {
      await mongo.db(temporaryDb).dropDatabase();
      await mongo.close();
    }
    await direct.close();
  }
}

main().catch((error) => {
  console.error(error?.stack || error?.message || error);
  process.exitCode = 1;
});
