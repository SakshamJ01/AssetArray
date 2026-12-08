const { randomBytes } = require("node:crypto");
const { normalizeCommit } = require("../backend/releaseMetadata");
const { parseOrigin, verifyDeployedRelease } = require("./verify-deployed-release");

const stagingKeyHeader = "X-AssetArray-Staging-Key";
const productionOrigins = new Set([
  "https://asset-array.web.app", "https://asset-array.firebaseapp.com", "https://assetarray.onrender.com",
]);
const randomId = () => randomBytes(16).toString("hex");

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function required(env, name) {
  const value = env[name];
  check(typeof value === "string" && value.length, "Missing configuration: " + name);
  return value;
}

function loadConfig(env) {
  const web = parseOrigin(required(env, "ASSETARRAY_STAGING_WEB"));
  const first = parseOrigin(required(env, "ASSETARRAY_STAGING_API_A"));
  const second = parseOrigin(required(env, "ASSETARRAY_STAGING_API_B"));
  check(![web, first, second].some(origin => productionOrigins.has(origin)), "The verifier requires isolated staging origins.");
  check(first !== second, "Supply separately addressable backend instances.");
  const commit = normalizeCommit(required(env, "ASSETARRAY_STAGING_COMMIT"));
  const key = required(env, "ASSETARRAY_STAGING_PROBE_KEY");
  check(commit, "Supply the expected full release commit.");
  check(/^[a-f0-9]{64}$/.test(key), "The staging probe key must be 32 bytes in hexadecimal.");
  return { web, first, second, commit, key };
}

function account(env, label, role) {
  return {
    username: required(env, "ASSETARRAY_STAGING_" + label + "_USERNAME"),
    password: required(env, "ASSETARRAY_STAGING_" + label + "_PASSWORD"),
    firmId: required(env, "ASSETARRAY_STAGING_" + label + "_FIRM"),
    role,
  };
}

async function send(origin, path, { method = "GET", headers, token, body } = {}) {
  return fetch(new URL(path, origin), {
    method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000),
    headers: {
      ...headers,
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function expectStatus(promise, expected, step) {
  const response = await promise;
  check(response.status === expected, `${step} returned HTTP ${response.status}; expected ${expected}.`);
  return response;
}

async function confirmStaging(instance, config) {
  const headers = { [stagingKeyHeader]: config.key };
  const response = await expectStatus(send(instance, "/api/staging/verification", { headers }), 200, "Staging key check");
  check((await response.json()).commit === config.commit, "The staging endpoint does not match the requested release.");
}

async function verifyAuth(config, env) {
  const ops = account(env, "ADMIN", "ADMIN");
  const analyst = account(env, "ANALYST", "ANALYST");
  const other = account(env, "OTHER", "ADMIN");
  const taskId = required(env, "ASSETARRAY_STAGING_TASK_ID");
  check(ops.firmId === analyst.firmId && ops.firmId !== other.firmId, "The fixtures must cover two distinct firms.");
  check(new Set([ops.username, analyst.username, other.username]).size === 3, "The verification accounts must be distinct.");
  const taskPath = "/api/v4/tasks/" + encodeURIComponent(taskId);
  await Promise.all([confirmStaging(config.first, config), confirmStaging(config.second, config)]);
  const hosted = [config.web, config.first, config.second].some(origin => origin.startsWith("https:"));
  const verifierOptions = hosted ? { stagingPrimaryOrigin: config.first } : undefined;
  await Promise.all([config.first, config.second].map(api => verifyDeployedRelease(config.web, api, config.commit, verifierOptions)));

  for (const api of [config.first, config.second]) {
    const known = await expectStatus(send(api, "/api/auth/login", { method: "OPTIONS", headers: {
      Origin: config.web, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type",
    } }), 204, "Staging sign-in preflight");
    check(known.headers.get("Access-Control-Allow-Origin") === config.web, "The staging frontend is missing from the CORS allow-list.");
    const forbidden = await send(api, "/api/auth/login", { method: "OPTIONS", headers: {
      Origin: "https://unapproved-origin.invalid", "Access-Control-Request-Method": "POST",
    } });
    check(!forbidden.headers.has("Access-Control-Allow-Origin"), "An unapproved origin received CORS access.");
  }

  const sessions = [];
  async function login(api, fixture) {
    const response = await expectStatus(send(api, "/api/auth/login", {
      method: "POST", body: { username: fixture.username, password: fixture.password },
    }), 200, "Fixture sign-in");
    const session = await response.json();
    if (typeof session.refreshToken === "string") sessions.push(session);
    check(session.user?.firmId === fixture.firmId && session.user?.role === fixture.role &&
      typeof session.accessToken === "string" && typeof session.refreshToken === "string", "Fixture sign-in returned the wrong tenant, role, or session.");
    return session;
  }
  const refresh = (api, token, requestId) =>
    send(api, "/api/auth/refresh", { method: "POST", body: { refreshToken: token, requestId } });
  const logout = (api, session) => send(api, "/api/auth/logout", {
    method: "POST", token: session.accessToken, body: { refreshToken: session.refreshToken },
  });
  const profile = (api, token) => send(api, "/api/auth/me", { token });
  try {
    await expectStatus(profile(config.first), 401, "Unauthenticated profile");
    const session = await login(config.first, ops);
    const viewer = await login(config.second, analyst);
    const differentFirm = await login(config.first, other);
    await expectStatus(send(config.second, taskPath, { token: session.accessToken }), 200, "Own firm task read");
    await expectStatus(send(config.first, taskPath, { token: viewer.accessToken }), 200, "Assigned analyst task read");
    await expectStatus(send(config.second, taskPath, { token: viewer.accessToken, method: "PATCH", body: { title: "" } }), 403,
      "Analyst task write denial");
    await expectStatus(send(config.second, taskPath, { token: differentFirm.accessToken }), 404, "Other firm task denial");

    const refreshId = randomId();
    const refreshed = await expectStatus(refresh(config.first, session.refreshToken, refreshId), 200, "Session refresh");
    const next = await refreshed.json();
    check(typeof next.accessToken === "string" && typeof next.refreshToken === "string" &&
      next.accessToken !== session.accessToken && next.refreshToken !== session.refreshToken, "Refresh did not rotate both tokens.");
    const replay = await expectStatus(refresh(config.second, session.refreshToken, refreshId), 200, "Lost-response retry on the second instance");
    const replayed = await replay.json();
    check(replayed.accessToken === next.accessToken && replayed.refreshToken === next.refreshToken, "The retry returned different tokens.");
    await expectStatus(profile(config.second, session.accessToken), 401, "Prior access token denial");
    await expectStatus(profile(config.second, next.accessToken), 200, "Refreshed session on the second instance");
    const independent = await login(config.second, ops);
    const reused = await expectStatus(refresh(config.second, session.refreshToken, randomId()), 401, "Independent stale refresh denial");
    check((await reused.json()).code === "REFRESH_REUSE", "Independent refresh reuse was not recorded.");
    await expectStatus(profile(config.first, next.accessToken), 401, "Reused session family revoked");
    await expectStatus(profile(config.first, independent.accessToken), 200, "Independent sign-in still active");
    await expectStatus(logout(config.first, independent), 200, "Cross-instance logout");
    await expectStatus(profile(config.second, independent.accessToken), 401, "Logged-out access token denial");
    await expectStatus(refresh(config.second, independent.refreshToken, randomId()), 401, "Logged-out refresh token denial");
    return { commit: config.commit, checks: ["cors", "fixture-roles", "tenant-isolation", "rotation", "replay", "reuse", "logout"] };
  } finally {
    await Promise.allSettled(sessions.map(session => logout(config.first, session)));
  }
}

async function proxyRequest(config, origin, runId, expected, options) {
  const response = await expectStatus(send(origin, "/api/staging/proxy/" + runId, { headers: {
    [stagingKeyHeader]: config.key,
    ...(options?.forwarded ? { "X-Forwarded-For": "192.0.2.200" } : {}),
  } }), expected, "Staging proxy quota probe");
  const windowEnd = Number(response.headers.get("X-AssetArray-Probe-Window-End"));
  check(Number.isSafeInteger(windowEnd) && windowEnd > Date.now(), "The staging probe expired or returned an invalid window.");
  if (expected === 429) {
    const retryAfter = Number(response.headers.get("Retry-After"));
    check(Number.isSafeInteger(retryAfter) && retryAfter > 0 && retryAfter <= 300, "The rate response is missing a usable Retry-After.");
  }
  return windowEnd;
}

async function verifyProxyFirst(config) {
  await Promise.all([confirmStaging(config.first, config), confirmStaging(config.second, config)]);
  const runId = randomId();
  const first = await proxyRequest(config, config.first, runId, 204);
  const second = await proxyRequest(config, config.second, runId, 204);
  const denied = await proxyRequest(config, config.second, runId, 429, { forwarded: true });
  check(first === second && second === denied, "The quota check crossed windows. Retry with a fresh run.");
  return { runId, windowEnd: denied };
}

async function verifyProxySecond(config, { runId, windowEnd }) {
  check(/^[a-f0-9]{32}$/.test(runId) && Number.isSafeInteger(windowEnd) && windowEnd > Date.now(),
    "Use the first network's unexpired run ID and window end.");
  await confirmStaging(config.second, config);
  const observed = await proxyRequest(config, config.second, runId, 204);
  check(observed === windowEnd, "The second network must probe within the first network's quota window.");
  return { runId, windowEnd, checks: ["independent-network-quota"] };
}

if (require.main === module) {
  async function main() {
    const [mode, runId, windowEnd] = process.argv.slice(2);
    check(["auth", "proxy-first", "proxy-second"].includes(mode), "Choose auth, proxy-first, or proxy-second.");
    const config = loadConfig(process.env);
    const result = mode === "auth" ? await verifyAuth(config, process.env) :
      mode === "proxy-first" ? await verifyProxyFirst(config) :
        await verifyProxySecond(config, { runId, windowEnd: Number(windowEnd) });
    console.log(JSON.stringify(result));
  }
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { loadConfig, verifyAuth, verifyProxyFirst, verifyProxySecond };
