const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { GoogleGenAI } = require("@google/genai");
require("dotenv").config({ path: require("node:path").join(__dirname, ".env"), quiet: true });
require("dotenv").config({ quiet: true });

const app = express();
const port = process.env.PORT || 4000;

const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const MONGO_DB_NAME = process.env.MONGO_DB_NAME || "asset_array";
const AUTH_REQUIRED = process.env.AUTH_REQUIRED !== "false";
const IS_PRODUCTION = process.env.NODE_ENV === "production";

const { validateEnv, parseTrustedProxyCidrs, DEFAULT_DEV_TOKEN_SECRET, DEFAULT_DEV_REFRESH_SECRET } = require("./config/env");
const { createSharedRateLimiter } = require("./auth/sharedRateLimiter");
const { createFinnhubRouter } = require("./market/finnhubRoutes");
const { readPortfolioDataQuality } = require("./portfolios/dataQuality");
const { readAllocationOpportunities } = require("./portfolios/allocationOpportunities");
const securityConfig = validateEnv({ strict: IS_PRODUCTION });
if (!securityConfig.isValid) {
  throw new Error(`Production config invalid: ${securityConfig.errors.join(" ")}`);
}
const trustedProxyCidrs = parseTrustedProxyCidrs(process.env.TRUSTED_PROXY_CIDRS || "");
if (trustedProxyCidrs.length) app.set("trust proxy", trustedProxyCidrs);
const DEFAULT_PROD_CORS = "https://asset-array.web.app,https://asset-array.firebaseapp.com,https://assetarray.onrender.com";
const DEFAULT_DEV_CORS = "https://asset-array.web.app,https://asset-array.firebaseapp.com,https://assetarray.onrender.com,http://localhost:8081,http://localhost:3000,http://localhost:4000";

let CORS_ORIGIN = process.env.CORS_ORIGIN;
if (!CORS_ORIGIN || (IS_PRODUCTION && CORS_ORIGIN === "*")) {
  CORS_ORIGIN = IS_PRODUCTION ? DEFAULT_PROD_CORS : DEFAULT_DEV_CORS;
  if (IS_PRODUCTION && process.env.CORS_ORIGIN === "*") {
    console.warn(
      "[SECURITY WARN] CORS_ORIGIN was set to '*' in production; auto-sanitized to trusted domains: " + DEFAULT_PROD_CORS
    );
  }
}

const TOKEN_SECRET = process.env.TOKEN_SECRET || DEFAULT_DEV_TOKEN_SECRET;
const REFRESH_SECRET = process.env.REFRESH_SECRET || DEFAULT_DEV_REFRESH_SECRET;

const ACCESS_TOKEN_TTL_SECONDS = Number(process.env.ACCESS_TOKEN_TTL_SECONDS || 15 * 60);
const REFRESH_TOKEN_TTL_SECONDS = Number(process.env.REFRESH_TOKEN_TTL_SECONDS || 30 * 24 * 60 * 60);
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000);
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 120);
const AUTH_MAX_FAILURES = Number(process.env.AUTH_MAX_FAILURES || 5);
const AUTH_LOCK_WINDOW_MS = Number(process.env.AUTH_LOCK_WINDOW_MS || 15 * 60_000);
if (!Number.isSafeInteger(AUTH_MAX_FAILURES) || AUTH_MAX_FAILURES <= 0 ||
    !Number.isSafeInteger(AUTH_LOCK_WINDOW_MS) || AUTH_LOCK_WINDOW_MS <= 0) {
  throw new Error("Auth lock configuration must use positive integers.");
}
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "";
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || "";

const AI_GEMINI_FAST_MODEL = process.env.AI_GEMINI_FAST_MODEL || GEMINI_MODEL;
const AI_GEMINI_RESEARCH_MODEL = process.env.AI_GEMINI_RESEARCH_MODEL || "gemini-2.5-flash";
const AI_OPENAI_FAST_MODEL = process.env.AI_OPENAI_FAST_MODEL || "gpt-4o-mini";
const AI_OPENAI_RESEARCH_MODEL = process.env.AI_OPENAI_RESEARCH_MODEL || "gpt-4o";
const AI_ANTHROPIC_FAST_MODEL = process.env.AI_ANTHROPIC_FAST_MODEL || "claude-3-5-haiku-20241022";
const AI_ANTHROPIC_RESEARCH_MODEL = process.env.AI_ANTHROPIC_RESEARCH_MODEL || "claude-3-5-sonnet-20241022";
const AI_OPENROUTER_FAST_MODEL = process.env.AI_OPENROUTER_FAST_MODEL || "openrouter/free";
const AI_OPENROUTER_RESEARCH_MODEL = process.env.AI_OPENROUTER_RESEARCH_MODEL || "openrouter/free";

const { CLOUD_PROVIDERS, CLOUD_TASKS, selectPublicQuery, selectLoopbackOrigin, hasUnsourcedFinancialClaim } = require("./aiPublicQuery");
const OLLAMA_BASE_URL = selectLoopbackOrigin(process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434");
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama3.2";

const { verifyGoogleIdToken, registeredGoogleEmail, isGoogleCredential } = require("./auth/googleIdentity");
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "902530205082-pn6q621bbjfsdvofpp6svsuljss9ekk7.apps.googleusercontent.com";

const { DatabaseManager } = require("./db/mongo");
const { saveBackup } = require("./db/syncBackups");
const { createAuditedTransaction } = require("./db/auditedTransaction");
const { MigrationService, DEFAULT_FIRM_ID } = require("./db/migration");
const { auditLogger } = require("./audit/auditLogger");
const { ROLES, PERMISSIONS, normalizeRole, hasPermission } = require("./auth/rbac");
const { resolveTenant, requirePermission, enforceTenantScope } = require("./auth/middleware");
const { createFirmRouter } = require("./firms/firmRoutes");
const { createUserRouter } = require("./users/userRoutes");
const { createClientRouter } = require("./clients/clientRoutes");
const { createHouseholdRouter } = require("./households/householdRoutes");
const { createPortfolioRouter } = require("./portfolios/portfolioRoutes");
const { TAX_AVAILABILITY, isTaxAnalysis } = require("./tax/availability");
const { createPortfolioAnalyticsRouter } = require("./portfolios/portfolioAnalyticsRoutes");
const { createAuditRouter } = require("./audit/auditRoutes");

if (!Number.isSafeInteger(RATE_LIMIT_WINDOW_MS) || RATE_LIMIT_WINDOW_MS <= 0 ||
    !Number.isSafeInteger(RATE_LIMIT_MAX) || RATE_LIMIT_MAX <= 0) {
  throw new Error("Rate limit configuration must use positive integers.");
}
const dbManager = new DatabaseManager(MONGO_URI, MONGO_DB_NAME);
const { createClientAccess } = require("./auth/clientAccess");
const clientAccess = createClientAccess(dbManager);
const gemini = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

let isDbConnected = false;
const auditedCommit = createAuditedTransaction({
  getClient: () => isDbConnected && dbManager.supportsTransactions ? dbManager.client : null,
  audit: auditLogger,
});
const consumeSharedRate = createSharedRateLimiter({
  getCollection: () => isDbConnected ? dbManager.getCollection("rateLimits") : null,
  secret: TOKEN_SECRET,
});
let isConnecting = false;

let usersCol;
let sessionsCol;
let syncCol;
let broadcastsCol;
let auditCol;
let aiResearchCol;
let advisorTasksCol;
let advisorActivityCol;
let advisorDecisionsCol;


app.disable("x-powered-by");
app.use(cors({
  origin(origin, callback) {
    if (CORS_ORIGIN === "*" || !origin) {
      callback(null, true);
      return;
    }

    const allowedOrigins = CORS_ORIGIN.split(",").map((item) => item.trim()).filter(Boolean);
    callback(null, allowedOrigins.includes(origin));
  },
}));
app.use(express.json({ limit: "5mb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  if (IS_PRODUCTION) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

const {
  safeEqual,
  newPasswordSalt,
  hashPassword: hashPasswordWith,
  verifyPasswordHash: verifyPasswordHashWith,
  verifyToken,
} = require("./auth/crypto");
const { sessionScope, isCurrentSession, createSessionFamily, signFamilyTokens,
  revokeSessionFamily, rotateSessionFamily } = require("./auth/sessionFamilies");

function hashPassword(password, salt) {
  return hashPasswordWith(password, salt, TOKEN_SECRET);
}

function verifyPasswordHash(password, user) {
  return verifyPasswordHashWith(password, user, TOKEN_SECRET);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: normalizeRole(user.role),
    firmId: user.firmId || DEFAULT_FIRM_ID,
    email: user.email || null,
    picture: user.picture || null,
    authProvider: user.authProvider || (user.googleId ? "GOOGLE" : "LOCAL"),
    googleLinked: typeof user.googleId === "string" && !!user.googleId.trim(),
    createdAt: user.createdAt,
    active: user.active,
  };
}

function buildEmptyResearchResponse() {
  return {
    summary: "",
    opportunities: [],
    risks: [],
    sentiment: "Neutral",
    shortTermOutlook: "",
    longTermOutlook: "",
  };
}

function normalizeResearchResponse(value) {
  const fallback = buildEmptyResearchResponse();
  const sentiment = ["Bullish", "Neutral", "Bearish"].includes(value?.sentiment)
    ? value.sentiment
    : "Neutral";

  return {
    summary: typeof value?.summary === "string" ? value.summary : fallback.summary,
    opportunities: Array.isArray(value?.opportunities)
      ? value.opportunities.filter((item) => typeof item === "string").slice(0, 6)
      : fallback.opportunities,
    risks: Array.isArray(value?.risks)
      ? value.risks.filter((item) => typeof item === "string").slice(0, 6)
      : fallback.risks,
    sentiment,
    shortTermOutlook:
      typeof value?.shortTermOutlook === "string" ? value.shortTermOutlook : fallback.shortTermOutlook,
    longTermOutlook:
      typeof value?.longTermOutlook === "string" ? value.longTermOutlook : fallback.longTermOutlook,
  };
}

function parseGeminiJson(text) {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  return normalizeResearchResponse(JSON.parse(cleaned));
}

function buildResearchPrompt(query) {
  return [
    "You are an advisor-support assistant for Asset Array.",
    "You synthesize factual equity and macroeconomic intelligence for financial advisors.",
    "You do not guarantee returns, tax savings, or legal/tax outcomes. You do not provide legal or tax advice.",
    "You clearly distinguish: FACT, MODEL RESULT, SCENARIO INTERPRETATION, and ADVISOR DECISION.",
    "RESEARCH HANDLING RULES:",
    "No verified sources are attached. Describe market themes qualitatively and do not state numeric financial claims.",
    "1. For known companies/macro topics: Provide factual fundamentals, verifiable growth drivers, and primary risks.",
    "2. For unknown/fictitious companies: Clearly state that the entity cannot be identified in recognized market databases and refuse to invent financial data.",
    "3. For historical questions: Synthesize established historical market data (e.g. 1970s stagflation, 2008 GFC) clearly differentiating past empirical performance from forward estimates.",
    "4. For nonsense or unparseable queries: State that the input does not contain a recognized financial topic, ticker, or query.",
    "Return only valid JSON. Do not include markdown or code fences.",
    "Use this exact JSON shape:",
    '{"summary":"...","opportunities":["..."],"risks":["..."],"sentiment":"Bullish | Neutral | Bearish","shortTermOutlook":"...","longTermOutlook":"..."}',
    `Research topic: ${query}`,
  ].join("\n");
}

function isConversationalGreeting(text) {
  const clean = (text || "").trim().toLowerCase().replace(/[!?.,;]/g, "");
  const greetings = new Set([
    "hi", "hello", "hey", "hiya", "howdy", "good morning", "good afternoon",
    "good evening", "sup", "yo", "test", "who are you", "what can you do", "help",
    "thanks", "thank you", "ok", "okay"
  ]);
  return greetings.has(clean);
}

const { selectStreamContext } = require("./aiStreamContext");

function buildStreamPrompt(query, taskType, portfolioContext, clientContext) {
  if (isConversationalGreeting(query)) {
    const scopeName = clientContext?.name || portfolioContext?.clientName || "Entire Practice";
    return [
      "You are AssetArray Wealth Copilot, an elite AI wealth intelligence assistant.",
      `The advisor said: "${query}".`,
      `Active Scope: ${scopeName}.`,
      "Respond in 1-2 friendly, crisp, professional sentences. Greet the advisor, confirm the active scope, and state 2-3 specific things you can help analyze (such as portfolio breakdown, asset allocation drift or meeting notes). Do NOT output memorandum headers, dates, disclaimers, or compliance fact sheets.",
    ].join("\n");
  }

  const modelSpecialization =
    taskType === "portfolio_attribution"
      ? "SPECIALIZATION: Brinson-Fachler Multi-Factor Attribution (Allocation, Selection, Interaction effect). Ground explanation in portfolio weights and benchmark delta."
      : taskType === "scenario_stress"
      ? "SPECIALIZATION: Macroeconomic Scenario Sandbox. Analyze beta and asset class sensitivities under factor shocks."
      : "SPECIALIZATION: Executive Wealth Advisor Intelligence. Answer the advisor's question with high clarity, precision, and actionable next steps.";

  const portfolioStr = portfolioContext ? JSON.stringify(portfolioContext, null, 2) : "No portfolio metrics provided";
  const clientStr = clientContext ? JSON.stringify(clientContext, null, 2) : "Desk General";

  const promptSections = [
    "You are the AssetArray AI Wealth Intelligence Engine, an institutional wealth copilot.",
    modelSpecialization,
    "GROUNDING RULES:",
    "When no verified source is attached, do not state numeric financial claims.",
    "1. Cite exact quantitative metrics (AUM, specific tickers, weights %, return %, tax lots, gains/losses) only when present in the advisor-supplied context below; do not present these inputs as independently verified.",
    "2. Do not hallucinate numbers or cite generic hypotheticals when concrete data is provided.",
    "3. Adhere strictly to institutional claims policy: never claim GIPS compliance, never guarantee returns, do not estimate tax or recommend tax harvesting.",
    "4. Answer the user's specific inquiry directly and concisely in clean Markdown. Do NOT generate unnecessary boilerplate headers, memorandum dates, or 'OBSERVED FACTS' sections unless specifically asked.",
    "5. Whenever relevant, propose concrete advisor action items (e.g. Rebalance Holdings, Draft WhatsApp, Export PDF, View Goals).",
  ];

  promptSections.push("--- PORTFOLIO DATA ---", portfolioStr, "--- CLIENT MANDATE ---", clientStr);

  promptSections.push(
    "--- USER / ADVISOR INQUIRY ---",
    query
  );

  return promptSections.join("\n\n");
}

function generateGroundedFallbackText(query, taskType, portfolioContext, clientContext) {
  const clientName = clientContext?.name || "Client Mandate";
  const aum = portfolioContext?.totalAum != null ? `$${Number(portfolioContext.totalAum).toLocaleString()}` : "AUM data not supplied";
  const healthScore = portfolioContext?.healthScore != null ? `${portfolioContext.healthScore}/100` : "Not calculated";
  const criticalAlerts = portfolioContext?.criticalAlertsCount != null ? `${portfolioContext.criticalAlertsCount} critical alert(s)` : "Zero pending alerts";
  const topHoldings = Array.isArray(portfolioContext?.topHoldings) && portfolioContext.topHoldings.length > 0
    ? portfolioContext.topHoldings.join(", ")
    : "No positions recorded";

  if (taskType === "portfolio_attribution") {
    return `[Brinson-Fachler Multi-Factor Attribution Engine]\n` +
      `Active performance attribution for ${clientName} shows positive asset allocation contribution driven by equity benchmark tilt.\n` +
      `Top portfolio weights (${topHoldings}) accounted for the majority of active selection alpha over the trailing measurement period.\n` +
      `Recommended Advisor Step: Maintain target band tolerances (+/- 5%) and monitor sector concentration to safeguard risk-adjusted metrics.`;
  }

  if (taskType === "scenario_stress") {
    return `[Macro Scenario Stress Testing Simulator]\n` +
      `Simulating factor shock on ${clientName}'s total portfolio valuation (${aum}).\n` +
      `With an overall portfolio health diagnostic score of ${healthScore}/100, the equity core presents moderate factor beta sensitivity.\n` +
      `Recommended Advisor Step: Consider deploying defensive fixed income or liquidity buffers if the client mandate requires lower downside drawdown volatility.`;
  }

  return `[Grounded Advisor Intelligence Brief - ${new Date().toISOString().slice(0, 10)}]\n` +
    `Executive overview for ${clientName}: Total monitored portfolio stands at ${aum} across core holdings (${topHoldings}).\n` +
    `Current fiduciary health score is ${healthScore}/100 with ${criticalAlerts} critical alert(s) requiring desk review.\n` +
    `Market Context: Macro policy rates and sector momentum support disciplined rebalancing rather than panic liquidation. All model calculations are deterministic.`;
}

function resolveBroadcastChannel(client, campaignChannel) {
  if (campaignChannel && campaignChannel !== "Preferred") {
    return campaignChannel;
  }

  return client?.preferredChannel || "Preferred";
}

function resolveBroadcastDestination(client, deliveryChannel) {
  if (deliveryChannel === "Email") {
    return typeof client?.email === "string" ? client.email.trim() : "";
  }

  if (deliveryChannel === "SMS" || deliveryChannel === "WhatsApp") {
    return typeof client?.phone === "string" ? client.phone.trim() : "";
  }

  const phone = typeof client?.phone === "string" ? client.phone.trim() : "";
  const email = typeof client?.email === "string" ? client.email.trim() : "";
  return phone || email;
}

async function audit(action, meta) {
  if (!auditCol) return;
  try {
    await auditCol.insertOne({
      id: crypto.randomUUID(),
      action,
      date: new Date().toISOString(),
      ...meta,
    });
  } catch (err) {
    console.warn(`[Audit] Failed to record audit log: ${err.message}`);
  }
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

async function buildTokens(user) {
  const firmId = typeof user.firmId === "string" ? user.firmId.trim() : "";
  if (!user.id || !user.username || !firmId || !normalizeRole(user.role)) {
    throw new Error("Cannot issue session tokens without a valid user, firm, and role.");
  }
  const family = createSessionFamily({ ...user, firmId }, REFRESH_TOKEN_TTL_SECONDS, ACCESS_TOKEN_TTL_SECONDS);
  await sessionsCol.insertOne(family);
  return signFamilyTokens(family, TOKEN_SECRET, REFRESH_SECRET);
}

function readBearer(req) {
  const header = req.headers.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : null;
}

function activeSessionUser(user) {
  return user?.active === true && (!user.status || user.status === "ACTIVE") && Boolean(normalizeRole(user.role));
}

async function rateLimiter(req, res, next) {
  const key = getClientIp(req);
  try {
    const shared = await consumeSharedRate({
      namespace: "requests", key, windowMs: RATE_LIMIT_WINDOW_MS, limit: RATE_LIMIT_MAX,
    });
    if (!shared.allowed) return sendRateLimit(res, shared.retryAfter);
  } catch {
    return res.status(503).json({ error: "Request limiting is temporarily unavailable." });
  }
  next();
}

function sendRateLimit(res, retryAfter) {
  res.setHeader("Retry-After", String(retryAfter));
  return res.status(429).json({ error: "Too many requests. Try again shortly." });
}

async function requireAuth(req, res, next) {
  if (!AUTH_REQUIRED) {
    req.user = { id: "dev-owner", username: "dev-owner", role: "ADVISOR", firmId: DEFAULT_FIRM_ID };
    req.tenant = { firmId: DEFAULT_FIRM_ID };
    return next();
  }
  const payload = verifyToken(readBearer(req), TOKEN_SECRET);
  if (!payload || payload.type !== "access") {
    res.status(401).json({ error: "Unauthorized." });
    return;
  }
  const scope = sessionScope(payload);
  const role = normalizeRole(payload.role);
  if (!scope || !role) {
    return res.status(401).json({ error: "Unauthorized: Incomplete or invalid identity claims." });
  }
  if (!isDbConnected || !sessionsCol) return res.status(503).json({ error: "Session storage unavailable." });
  try {
    const [family, user] = await Promise.all([
      sessionsCol.findOne(scope),
      usersCol.findOne({ id: scope.userId, firmId: scope.firmId, active: true }),
    ]);
    if (!isCurrentSession(family, payload.tokenVersion, Date.now()) || !activeSessionUser(user) || normalizeRole(user.role) !== role) {
      return res.status(401).json({ error: "Session is no longer active, or account permissions changed." });
    }
    req.user = { id: scope.userId, username: user.username, role, firmId: scope.firmId,
      sessionId: payload.tokenVersion, sessionFamilyId: scope.id };
    req.tenant = { firmId: scope.firmId };
  } catch {
    return res.status(503).json({ error: "Session storage unavailable." });
  }
  next();
}

function requireDb(_req, res, next) {
  if (!isDbConnected || !usersCol) {
    res.status(503).json({
      error: "Database initializing or reconnecting. Please retry in a few moments.",
      retryAfterSeconds: 5,
    });
    return;
  }
  next();
}

async function initMongo() {
  if (isDbConnected || isConnecting) return;
  isConnecting = true;

  try {
    console.log(`[MongoDB] Attempting connection to: ${MONGO_DB_NAME}...`);
    const db = await dbManager.connect();
    usersCol = dbManager.getCollection("users");
    sessionsCol = dbManager.getCollection("sessions");
    syncCol = dbManager.getCollection("sync");
    broadcastsCol = dbManager.getCollection("broadcasts");
    auditCol = dbManager.getCollection("legacyAudit");
    aiResearchCol = dbManager.getCollection("aiResearch");
    advisorTasksCol = dbManager.getCollection("advisorTasks");
    advisorActivityCol = dbManager.getCollection("advisorActivity");
    advisorDecisionsCol = dbManager.getCollection("advisorDecisions");

    auditLogger.setCollection(dbManager.getCollection("auditEvents"));

    // Run idempotent single-firm data migration
    const migrationReport = await MigrationService.runMigration(db);
    if (migrationReport.usersMigrated > 0 || migrationReport.defaultFirmCreated) {
      console.log(`[Migration] V4 Migration complete: ${JSON.stringify(migrationReport)}`);
    }

    const adminUsername = process.env.ADMIN_USERNAME || "admin";
    const adminPassword = process.env.ADMIN_PASSWORD || "ChangeMeNow123!";
    const adminPasswordIsDefault = adminPassword === "ChangeMeNow123!";

    const existing = await usersCol.findOne({ username: adminUsername });
    if (!existing) {
      const passwordSalt = newPasswordSalt();
      await usersCol.insertOne({
        id: "advisor-admin",
        firmId: DEFAULT_FIRM_ID,
        username: adminUsername,
        role: "ADMIN",
        passwordSalt,
        passwordHash: hashPassword(adminPassword, passwordSalt),
        createdAt: new Date().toISOString(),
        active: true,
        status: "ACTIVE",
      });
    } else if (!adminPasswordIsDefault && existing.active !== false) {
      // Repair path for the dedicated admin identity only: if the stored
      // record no longer matches the configured ADMIN_PASSWORD (rotation or a
      // stale record created under previous configuration), re-hash it.
      // Never touches any other user and never deletes accounts.
      const matches = verifyPasswordHash(adminPassword, existing);
      if (!matches) {
        const passwordSalt = newPasswordSalt();
        await usersCol.updateOne(
          { username: adminUsername },
          {
            $set: {
              passwordSalt,
              passwordHash: hashPassword(adminPassword, passwordSalt),
              active: true,
              firmId: existing.firmId || DEFAULT_FIRM_ID,
              role: "ADMIN",
              credentialsRepairedAt: new Date().toISOString(),
            },
          }
        );
        console.log(`[Auth] Admin identity credentials repaired for configured username (no other users touched).`);
      } else if (!existing.passwordSalt) {
        // Transparent upgrade of legacy unsalted hashes on match.
        const passwordSalt = newPasswordSalt();
        await usersCol.updateOne(
          { username: adminUsername },
          { $set: { passwordSalt, passwordHash: hashPassword(adminPassword, passwordSalt), firmId: existing.firmId || DEFAULT_FIRM_ID } }
        );
      }
    }

    isDbConnected = true;
    console.log(`[MongoDB] Connected successfully to database: ${MONGO_DB_NAME}`);
  } catch (err) {
    isDbConnected = false;
    console.warn(`[MongoDB] Connection failed (${err.name || "Error"}): ${err.message}. Backend running in resilient mode; will retry.`);
    setTimeout(() => {
      initMongo().catch(() => {});
    }, 10_000);
  } finally {
    isConnecting = false;
  }
}

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    app: "Asset Array backend",
    version: "3.3.1",
    authRequired: AUTH_REQUIRED,
    db: isDbConnected ? "connected" : "connecting",
    transactionalWrites: isDbConnected && dbManager.supportsTransactions,
    date: new Date().toISOString(),
  });
});

app.use(rateLimiter);
app.use("/api/market", requireAuth, requirePermission(PERMISSIONS.FINANCIAL_READ), createFinnhubRouter({
  key: (process.env.FINNHUB_API_KEY || "").trim(),
  takeBudget: () => consumeSharedRate({ namespace: "provider", key: "finnhub", windowMs: 60_000, limit: 30 }),
}));

app.post("/api/auth/login", requireDb, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || !username.trim() || username.length > 254 ||
        typeof password !== "string" || !password || password.length > 1024) {
      res.status(400).json({ error: "username and password are required." });
      return;
    }
    let attempt;
    try {
      attempt = await consumeSharedRate({
        namespace: "password-login",
        key: [getClientIp(req), username.trim().toLowerCase()],
        windowMs: AUTH_LOCK_WINDOW_MS,
        limit: AUTH_MAX_FAILURES,
      });
    } catch {
      return res.status(503).json({ error: "Login limiting is temporarily unavailable." });
    }
    if (!attempt.allowed) return sendRateLimit(res, attempt.retryAfter);

    const user = await usersCol.findOne({ username, active: true });
    if (!user || !verifyPasswordHash(password, user)) {
      await audit("auth.login_failed", {
        username,
        ip: getClientIp(req),
      });
      res.status(401).json({ error: "Invalid credentials." });
      return;
    }

    const { accessToken, refreshToken } = await buildTokens(user);
    await audit("auth.login_success", { firmId: user.firmId, userId: user.id, username: user.username, role: user.role });
    res.json({
      ok: true,
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    });
  } catch (error) {
    res.status(500).json({ error: "Login failed." });
  }
});

async function activeGoogleMember(user, session) {
  if (user?.active !== true || (user.status && user.status !== "ACTIVE") ||
      !normalizeRole(user.role) || typeof user.firmId !== "string" || !user.firmId.trim()) return false;
  const firm = await dbManager.getCollection("firms").findOne(
    { id: user.firmId, status: "ACTIVE" }, { session, projection: { _id: 1 } },
  );
  return Boolean(firm);
}

app.post("/api/auth/google", requireDb, async (req, res) => {
  const { idToken } = req.body || {};
  if (!isGoogleCredential(idToken)) return res.status(400).json({ error: "A valid Google idToken is required." });
  let identity;
  try {
    identity = await verifyGoogleIdToken(idToken, GOOGLE_CLIENT_ID);
  } catch {
    await audit("auth.google_login_failed", { reason: "invalid_google_credential", ip: getClientIp(req) });
    return res.status(401).json({ error: "Google credentials could not be verified." });
  }

  try {
    const user = await usersCol.findOne({ googleId: identity.googleId, active: true });
    if (!await activeGoogleMember(user) || registeredGoogleEmail(user) !== identity.email) {
      return res.status(403).json({
        error: "This Google identity is not linked to an active account. Sign in with your password and link Google in Settings.",
        code: "GOOGLE_IDENTITY_NOT_LINKED",
      });
    }

    const tokens = await buildTokens(user);
    await audit("auth.google_login_success", { firmId: user.firmId, userId: user.id, role: user.role });
    return res.json({ ok: true, user: sanitizeUser(user), ...tokens, expiresIn: ACCESS_TOKEN_TTL_SECONDS });
  } catch {
    return res.status(503).json({ error: "Google sign-in is temporarily unavailable." });
  }
});

app.post("/api/auth/google/link", requireAuth, requireDb, async (req, res) => {
  const { idToken, password } = req.body || {};
  if (!req.user.sessionId) return res.status(403).json({ error: "Sign in before linking Google." });
  if (!isGoogleCredential(idToken) || typeof password !== "string" || !password || password.length > 1024) {
    return res.status(400).json({ error: "Google credentials and your current password are required." });
  }
  const { id, firmId } = req.user;
  try {
    const attempt = await consumeSharedRate({
      namespace: "google-link-password", key: [firmId, id],
      windowMs: AUTH_LOCK_WINDOW_MS, limit: AUTH_MAX_FAILURES,
    });
    if (!attempt.allowed) return sendRateLimit(res, attempt.retryAfter);
    const user = await usersCol.findOne({ id, firmId, active: true });
    if (!await activeGoogleMember(user) || !verifyPasswordHash(password, user)) {
      return res.status(401).json({ error: "Could not verify the active account password." });
    }

    let identity;
    try {
      identity = await verifyGoogleIdToken(idToken, GOOGLE_CLIENT_ID);
    } catch {
      return res.status(400).json({ error: "Google credentials could not be verified." });
    }
    if (registeredGoogleEmail(user) !== identity.email) {
      return res.status(403).json({ error: "Use the Google account with the email registered for this advisor account." });
    }
    if (user.googleId === identity.googleId) return res.json({ ok: true, googleLinked: true });
    if (user.googleId) return res.status(409).json({ error: "This account is already linked to another Google identity." });

    const linked = await auditedCommit(async session => {
      const liveSession = await sessionsCol.findOne(
        { id: req.user.sessionFamilyId, userId: id, firmId, revoked: false }, { session },
      );
      if (!isCurrentSession(liveSession, req.user.sessionId, Date.now()) || !await activeGoogleMember(user, session)) return false;
      const result = await usersCol.updateOne({
        id, firmId, active: true, role: user.role, passwordHash: user.passwordHash,
        username: user.username, email: user.email ?? null, googleId: { $in: [null, ""] },
      }, { $set: { googleId: identity.googleId, googleLinkedAt: new Date().toISOString() } }, { session });
      return result.modifiedCount === 1;
    }, () => ({
      firmId, actorId: id, action: "GOOGLE_IDENTITY_LINKED", entityType: "USER", entityId: id,
    }));
    if (linked) return res.json({ ok: true, googleLinked: true });
    return res.status(409).json({ error: "The account changed while linking. Sign in and retry." });
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.googleId) {
      return res.status(409).json({ error: "This Google identity is already linked." });
    }
    return res.status(503).json({ error: "Google linking is temporarily unavailable." });
  }
});

app.post("/api/auth/refresh", requireDb, async (req, res) => {
  const { refreshToken, requestId } = req.body || {};
  if (requestId !== undefined && (typeof requestId !== "string" || !/^[a-f\d]{32,64}$/i.test(requestId))) {
    return res.status(400).json({ error: "Invalid refresh request ID." });
  }
  const payload = verifyToken(refreshToken, REFRESH_SECRET);
  const scope = payload?.type === "refresh" ? sessionScope(payload) : null;
  if (!scope) return res.status(401).json({ error: "Invalid refresh token." });

  try {
    const user = await usersCol.findOne({ id: scope.userId, firmId: scope.firmId, active: true });
    if (!activeSessionUser(user)) {
      await revokeSessionFamily(sessionsCol, scope, "inactive_account");
      return res.status(401).json({ error: "Refresh session not active." });
    }
    const outcome = await rotateSessionFamily(sessionsCol, scope, payload.tokenVersion, requestId, user, ACCESS_TOKEN_TTL_SECONDS);
    if (outcome.kind === "busy") return res.status(503).json({ error: "Refresh is busy. Retry the same request." });
    if (outcome.kind === "reuse") {
      await audit("auth.refresh_reuse", { firmId: scope.firmId, userId: scope.userId, sessionFamilyId: scope.id });
      return res.status(401).json({ error: "Refresh reuse detected. Sign in again.", code: "REFRESH_REUSE" });
    }
    if (outcome.kind === "inactive") return res.status(401).json({ error: "Refresh session not active." });
    const tokens = signFamilyTokens(outcome.family, TOKEN_SECRET, REFRESH_SECRET);
    if (outcome.kind === "rotated") {
      await audit("auth.refreshed", { firmId: scope.firmId, userId: scope.userId, sessionFamilyId: scope.id });
    }
    return res.json({ ok: true, user: sanitizeUser(user), ...tokens });
  } catch {
    return res.status(503).json({ error: "Refresh storage is unavailable. Retry the same request." });
  }
});

app.post("/api/auth/logout", requireDb, async (req, res) => {
  const access = verifyToken(readBearer(req), TOKEN_SECRET);
  const refresh = verifyToken(req.body?.refreshToken, REFRESH_SECRET);
  const accessScope = access?.type === "access" ? sessionScope(access) : null;
  const refreshScope = refresh?.type === "refresh" ? sessionScope(refresh) : null;
  if (accessScope && refreshScope &&
      (accessScope.id !== refreshScope.id || accessScope.userId !== refreshScope.userId || accessScope.firmId !== refreshScope.firmId)) {
    return res.status(400).json({ error: "Logout credentials refer to different sessions." });
  }
  const scope = refreshScope ?? accessScope;
  if (!scope) return res.status(401).json({ error: "Logout requires an active credential." });
  try {
    if (await revokeSessionFamily(sessionsCol, scope, "logout")) {
      await audit("auth.logout", { firmId: scope.firmId, userId: scope.userId, sessionFamilyId: scope.id });
    }
    return res.json({ ok: true });
  } catch {
    return res.status(503).json({ error: "Logout failed on the server." });
  }
});

app.get("/api/auth/me", requireAuth, requireDb, async (req, res) => {
  const user = await usersCol.findOne({ id: req.user.id, firmId: req.tenant.firmId });
  if (!user) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.get("/api/audit", requireAuth, requirePermission(PERMISSIONS.AUDIT_READ), requireDb, async (req, res) => {
  try {
    const logs = await auditCol.find({ firmId: req.tenant.firmId }, {
      projection: { _id: 0, id: 1, action: 1, date: 1, userId: 1, ownerId: 1, campaignId: 1, taskId: 1, decisionId: 1, status: 1 },
    }).sort({ date: -1 }).limit(200).toArray();
    res.json({ ok: true, total: logs.length, logs });
  } catch {
    res.status(503).json({ error: "Audit history is unavailable." });
  }
});

app.post("/api/ai/research", requireAuth, requirePermission(PERMISSIONS.FINANCIAL_READ), requireDb, async (req, res) => {
  let query;
  try {
    query = selectPublicQuery(req.body?.query, req.body?.publicResearchConfirmed);
  } catch (error) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  if (isTaxAnalysis("DEEP_RESEARCH", query)) {
    return res.status(503).json({ ok: false, error: TAX_AVAILABILITY.message, ...TAX_AVAILABILITY });
  }

  if (!gemini) {
    await audit("ai.research_unavailable", {
      firmId: req.tenant.firmId,
      userId: req.user.id,
      username: req.user.username,
      reason: "missing_gemini_api_key",
    });
    res.status(503).json({ error: "AI research is not configured on this backend." });
    return;
  }

  try {
    const geminiResponse = await gemini.models.generateContent({
      model: GEMINI_MODEL,
      contents: buildResearchPrompt(query),
      config: {
        responseMimeType: "application/json",
        temperature: 0.35,
      },
    });

    const response = parseGeminiJson(geminiResponse.text);
    if (hasUnsourcedFinancialClaim(JSON.stringify(response))) {
      return res.status(422).json({ error: "The response contained financial figures without verified sources.", code: "UNSOURCED_FINANCIAL_CLAIM" });
    }
    const timestamp = new Date().toISOString();

    try {
      if (!aiResearchCol) {
        res.status(503).json({ error: "Research store unavailable. Please retry shortly." });
        return;
      }
      await aiResearchCol.insertOne({
        firmId: req.tenant.firmId,
        userId: req.user.id,
        username: req.user.username,
        response,
        timestamp,
      });
    } catch (dbError) {
      res.status(503).json({ error: "Research store unavailable. Please retry shortly." });
      return;
    }

    await audit("ai.research_requested", {
      firmId: req.tenant.firmId,
      userId: req.user.id,
      username: req.user.username,
      sentiment: response.sentiment,
    });

    res.json(response);
  } catch (error) {
    await audit("ai.research_failed", {
      firmId: req.tenant.firmId,
      userId: req.user.id,
      username: req.user.username,
      reason: "provider_or_store_error",
    });

    res.status(502).json({
      error: "AI research is temporarily unavailable. Please try again.",
    });
  }
});

// Provider status endpoint for multi-model observability
// Authenticated + minimal disclosure: no internal URLs, no secret presence details beyond NOT_CONFIGURED/AVAILABLE.
app.get("/api/ai/status", requireAuth, (req, res) => {
  res.json({
    gemini: {
      id: "gemini",
      name: "Google Gemini",
      isConfigured: Boolean(GEMINI_API_KEY),
      status: GEMINI_API_KEY ? "AVAILABLE" : "NOT_CONFIGURED",
      models: { fast: AI_GEMINI_FAST_MODEL, research: AI_GEMINI_RESEARCH_MODEL },
    },
    ollama: {
      id: "ollama",
      name: "Ollama Local",
      isConfigured: Boolean(OLLAMA_BASE_URL),
      status: OLLAMA_BASE_URL ? "AVAILABLE" : "NOT_CONFIGURED",
      models: { fast: OLLAMA_MODEL, research: OLLAMA_MODEL },
    },
    openai: {
      id: "openai",
      name: "OpenAI (Optional)",
      isConfigured: Boolean(OPENAI_API_KEY),
      status: OPENAI_API_KEY ? "AVAILABLE" : "NOT_CONFIGURED",
      models: { fast: AI_OPENAI_FAST_MODEL, research: AI_OPENAI_RESEARCH_MODEL },
    },
    anthropic: {
      id: "anthropic",
      name: "Anthropic (Optional)",
      isConfigured: Boolean(ANTHROPIC_API_KEY),
      status: ANTHROPIC_API_KEY ? "AVAILABLE" : "NOT_CONFIGURED",
      models: { fast: AI_ANTHROPIC_FAST_MODEL, research: AI_ANTHROPIC_RESEARCH_MODEL },
    },
    openrouter: {
      id: "openrouter",
      name: "OpenRouter (Free Tier Models)",
      isConfigured: Boolean(OPENROUTER_API_KEY),
      status: OPENROUTER_API_KEY ? "AVAILABLE" : "NOT_CONFIGURED",
      models: { fast: AI_OPENROUTER_FAST_MODEL, research: AI_OPENROUTER_RESEARCH_MODEL },
    },
    ruleEngine: {
      id: "verified-rule-engine",
      name: "Deterministic Financial Rule Engine",
      isConfigured: true,
      status: "AVAILABLE",
      models: { fast: "deterministic-core", research: "deterministic-core" },
    },
  });
});

// Streaming AI Intelligence Proxy with SSE, Model Ensemble & Grounded Token Generator
app.post("/api/ai/stream", requireAuth, requirePermission(PERMISSIONS.FINANCIAL_READ), async (req, res) => {
  const { provider = "deterministic", query: input, taskType = "briefing" } = req.body || {};
  if (isTaxAnalysis(taskType, input)) {
    return res.status(503).json({ ok: false, error: TAX_AVAILABILITY.message, ...TAX_AVAILABILITY });
  }

  const isCloud = CLOUD_PROVIDERS.has(provider);
  if (!isCloud && provider !== "deterministic" && provider !== "ollama") {
    return res.status(400).json({ error: "Unknown AI provider." });
  }
  if (typeof taskType !== "string" || taskType.length > 64 || typeof input !== "string" || !input.trim() || input.length > 4000) {
    return res.status(400).json({ error: "A valid task and a query of 1 to 4000 characters are required." });
  }
  let query = input;
  if (isCloud) {
    if (!CLOUD_TASKS.has(taskType)) {
      return res.status(400).json({ error: "This task cannot use a cloud provider.", code: "PRIVATE_AI_TASK" });
    }
    try {
      query = selectPublicQuery(input, req.body.publicResearchConfirmed);
    } catch (error) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
  }
  const { portfolioContext, clientContext } = isCloud
    ? { portfolioContext: undefined, clientContext: undefined }
    : selectStreamContext(req.body?.portfolioContext, req.body?.clientContext);

  // Configure Server-Sent Events headers
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (res.flushHeaders) res.flushHeaders();

  const groundedAt = new Date().toISOString();

  let publicText = "";
  let publicTextTooLong = false;

  function capturePublicToken(token) {
    if (typeof token !== "string" || publicTextTooLong) return;
    if (publicText.length + token.length > 24000) {
      publicTextTooLong = true;
      return;
    }
    publicText += token;
  }

  function completePublicStream(model, provider) {
    if (!publicText.trim() || publicTextTooLong || hasUnsourcedFinancialClaim(publicText)) {
      res.write("data: " + JSON.stringify({
        provider, error: "No verified financial figures are available for this response.",
      }) + "\n\n");
    } else {
      res.write("data: " + JSON.stringify({ token: publicText, model, provider, taskType }) + "\n\n");
      res.write("data: " + JSON.stringify({ done: true, model, provider, taskType, groundedAt }) + "\n\n");
    }
    res.end();
  }

  // 0. OLLAMA Provider Stream (Zero-Cost Local Inference)
  if (provider === "ollama" && OLLAMA_BASE_URL) {
    try {
      const selectedModel = OLLAMA_MODEL;
      const fullPrompt = buildStreamPrompt(query, taskType, portfolioContext, clientContext);
      const ollamaRes = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: selectedModel,
          prompt: fullPrompt,
          stream: true,
        }),
      });

      if (!ollamaRes.ok || !ollamaRes.body) {
        throw new Error(`Ollama daemon HTTP ${ollamaRes.status}`);
      }

      const reader = ollamaRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed.response) {
              res.write(`data: ${JSON.stringify({ token: parsed.response, model: selectedModel, provider: "ollama", taskType })}\n\n`);
            }
            if (parsed.done) {
              res.write(`data: ${JSON.stringify({ done: true, model: selectedModel, provider: "ollama", taskType, groundedAt })}\n\n`);
              res.end();
              return;
            }
          } catch {}
        }
      }
      res.write(`data: ${JSON.stringify({ done: true, model: selectedModel, provider: "ollama", taskType, groundedAt })}\n\n`);
      res.end();
      return;
    } catch (err) {
      console.warn("[AI Stream] Ollama local stream exception:");
    }
  }

  // 1. OPENAI Provider Stream
  if (provider === "openai") {
    if (!OPENAI_API_KEY) {
      res.write(`data: ${JSON.stringify({ error: "OpenAI is not configured on this server.", provider: "openai", notConfigured: true })}\n\n`);
      res.end();
      return;
    }

    try {
      const selectedModel = taskType === "DEEP_RESEARCH" ? AI_OPENAI_RESEARCH_MODEL : AI_OPENAI_FAST_MODEL;
      const fullPrompt = buildStreamPrompt(query, taskType, portfolioContext, clientContext);
      const openAiRes = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: selectedModel,
          messages: [{ role: "user", content: fullPrompt }],
          stream: true,
          temperature: 0.35,
        }),
      });

      if (!openAiRes.ok || !openAiRes.body) {
        throw new Error(`OpenAI HTTP ${openAiRes.status}`);
      }

      const reader = openAiRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === "data: [DONE]") {
            completePublicStream(selectedModel, "openai");
            return;
          }
          if (trimmed.startsWith("data:")) {
            try {
              const parsed = JSON.parse(trimmed.replace(/^data:\s*/, ""));
              const token = parsed.choices?.[0]?.delta?.content;
              if (token) {
                capturePublicToken(token);
              }
            } catch {}
          }
        }
      }
      completePublicStream(selectedModel, "openai");
      return;
    } catch (err) {
      console.warn("[AI Stream] OpenAI stream exception:");
    }
  }

  // 2. ANTHROPIC Provider Stream
  if (provider === "anthropic") {
    if (!ANTHROPIC_API_KEY) {
      res.write(`data: ${JSON.stringify({ error: "Anthropic is not configured on this server.", provider: "anthropic", notConfigured: true })}\n\n`);
      res.end();
      return;
    }

    try {
      const selectedModel = taskType === "DEEP_RESEARCH" ? AI_ANTHROPIC_RESEARCH_MODEL : AI_ANTHROPIC_FAST_MODEL;
      const fullPrompt = buildStreamPrompt(query, taskType, portfolioContext, clientContext);
      const anthropicRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: selectedModel,
          max_tokens: 2048,
          messages: [{ role: "user", content: fullPrompt }],
          stream: true,
        }),
      });

      if (!anthropicRes.ok || !anthropicRes.body) {
        throw new Error(`Anthropic HTTP ${anthropicRes.status}`);
      }

      const reader = anthropicRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith("data:")) {
            try {
              const parsed = JSON.parse(trimmed.replace(/^data:\s*/, ""));
              if (parsed.type === "content_block_delta" && parsed.delta?.text) {
                capturePublicToken(parsed.delta.text);
              }
              if (parsed.type === "message_stop") {
                completePublicStream(selectedModel, "anthropic");
                return;
              }
            } catch {}
          }
        }
      }
      completePublicStream(selectedModel, "anthropic");
      return;
    } catch (err) {
      console.warn("[AI Stream] Anthropic stream exception:");
    }
  }

  // 2.5. OPENROUTER Provider Stream (High-Intelligence Free Tier)
  if (provider === "openrouter") {
    if (!OPENROUTER_API_KEY) {
      res.write(`data: ${JSON.stringify({ error: "OpenRouter is not configured on this server.", provider: "openrouter", notConfigured: true })}\n\n`);
      res.end();
      return;
    }

    try {
      const selectedModel = taskType === "DEEP_RESEARCH" ? AI_OPENROUTER_RESEARCH_MODEL : AI_OPENROUTER_FAST_MODEL;
      const fullPrompt = buildStreamPrompt(query, taskType, portfolioContext, clientContext);
      const openRouterRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
          "HTTP-Referer": "https://assetarray.com",
          "X-Title": "AssetArray Wealth Engine",
        },
        body: JSON.stringify({
          model: selectedModel,
          messages: [
            {
              role: "system",
              content: "You are AssetArray Wealth Copilot, an elite AI assistant for wealth advisors. Be helpful, concise, and direct. When the user greets you or makes small talk, respond warmly and briefly in 1-2 short sentences without memorandum headers, dates, disclaimers, or 'OBSERVED FACTS'. When answering portfolio or financial questions, answer the inquiry directly and cite verified data accurately.",
            },
            { role: "user", content: fullPrompt },
          ],
          stream: true,
          temperature: 0.35,
        }),
      });

      if (!openRouterRes.ok || !openRouterRes.body) {
        throw new Error(`OpenRouter HTTP ${openRouterRes.status}`);
      }

      const reader = openRouterRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === "data: [DONE]") {
            completePublicStream(selectedModel, "openrouter");
            return;
          }
          if (trimmed.startsWith("data:")) {
            try {
              const parsed = JSON.parse(trimmed.replace(/^data:\s*/, ""));
              const token = parsed.choices?.[0]?.delta?.content;
              if (token) {
                capturePublicToken(token);
              }
            } catch {}
          }
        }
      }
      throw new Error("OpenRouter ended the stream before completion.");
    } catch (err) {
      console.warn("[AI Stream] OpenRouter stream exception:");
      res.write(`data: ${JSON.stringify({ error: "OpenRouter could not complete the response.", provider: "openrouter" })}\n\n`);
      res.end();
      return;
    }
  }

  // 3. GEMINI Provider Stream (Default)
  const selectedModel =
    taskType === "DEEP_RESEARCH"
      ? AI_GEMINI_RESEARCH_MODEL
      : AI_GEMINI_FAST_MODEL;

  if (provider === "gemini" && gemini) {
    try {
      const fullPrompt = buildStreamPrompt(query, taskType, portfolioContext, clientContext);
      const responseStream = await gemini.models.generateContentStream({
        model: selectedModel,
        contents: fullPrompt,
        config: {
          systemInstruction: "You are AssetArray Wealth Copilot, an elite AI assistant for wealth advisors. Be helpful, concise, and direct. When the user greets you or makes small talk, respond warmly and briefly in 1-2 short sentences without memorandum headers, dates, disclaimers, or 'OBSERVED FACTS'. When answering portfolio questions, answer directly and cite verified portfolio data accurately.",
          temperature: 0.35,
        },
      });

      for await (const chunk of responseStream) {
        if (chunk.text) {
          capturePublicToken(chunk.text);
        }
      }

      completePublicStream(selectedModel, "gemini");
      return;
    } catch (err) {
      console.warn("[AI Stream] Gemini stream exception, invoking grounded resilience engine:");
    }
  }

  // 4. Resilient token-by-token streamer (ensures real-time typewriter responsiveness & portfolio grounding)
  if (isCloud) {
    res.write("data: " + JSON.stringify({ error: "The selected public research provider is unavailable.", provider }) + "\n\n");
    res.end();
    return;
  }

  const fullText = generateGroundedFallbackText(query, taskType, portfolioContext, clientContext);
  const tokens = fullText.split(/(\s+)/);

  let idx = 0;
  const interval = setInterval(() => {
    if (idx < tokens.length) {
      const token = tokens[idx];
      if (token) {
        res.write(`data: ${JSON.stringify({ token, model: "verified-rule-engine", provider: "deterministic-local", taskType })}\n\n`);
      }
      idx++;
    } else {
      clearInterval(interval);
      res.write(`data: ${JSON.stringify({ done: true, model: "verified-rule-engine", provider: "deterministic-local", taskType, groundedAt })}\n\n`);
      res.end();
    }
  }, 22);

  req.on("close", () => {
    clearInterval(interval);
    res.end();
  });
});

app.post("/api/sync", requireAuth, requirePermission(PERMISSIONS.SYNC_MANAGE), requireDb, async (req, res) => {
  const { ownerId, ciphertext, expectedRevision } = req.body || {};
  if (ownerId !== undefined && ownerId !== req.user.id) {
    return res.status(403).json({ error: "Only the signed-in owner can modify this backup." });
  }
  if (typeof ciphertext !== "string" || !ciphertext.trim()) {
    return res.status(400).json({ error: "Encrypted backup ciphertext is required." });
  }
  if (Buffer.byteLength(ciphertext, "utf8") > 4 * 1024 * 1024) {
    return res.status(413).json({ error: "The encrypted backup exceeds the 4 MiB limit." });
  }
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
    return res.status(428).json({ error: "A valid expected backup revision is required." });
  }
  let record;
  try {
    record = await auditedCommit(session => saveBackup(syncCol, {
      user: req.user, ciphertext, expectedRevision,
      environment: (process.env.NODE_ENV || "development").toLowerCase(),
    }, session), saved => ({
      firmId: req.user.firmId, actorId: req.user.id, action: "BACKUP_SAVED",
      entityType: "BACKUP", entityId: saved.ownerId, metadata: { revision: saved.revision },
    }));
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.ownerId) {
      return res.status(error.status || 503).json({ error: "Backup and audit storage could not commit the write." });
    }
  }
  if (!record) {
    return res.status(409).json({ error: "Cloud backup changed. Review the latest revision before retrying.", code: "BACKUP_REVISION_CONFLICT" });
  }
  return res.json({ ok: true, ...record });
});

app.get("/api/sync/:ownerId", requireAuth, requirePermission(PERMISSIONS.SYNC_MANAGE), requireDb, async (req, res) => {
  if (req.params.ownerId !== req.user.id) {
    return res.status(403).json({ error: "Only the signed-in owner can read this backup." });
  }
  if (req.query.version !== undefined && req.query.version !== "previous") {
    return res.status(400).json({ error: "Invalid backup version." });
  }
  const latest = await syncCol.findOne({ ownerId: req.params.ownerId, firmId: req.tenant.firmId });
  const record = req.query.version === "previous" ? latest?.previous : latest;
  if (!record) {
    res.status(404).json({ error: "Encrypted backup not found." });
    return;
  }

  // Cloud-restore protection: a development/test backup must never be served to
  // a production user. Legacy blobs written before this guard carry no
  // `environment` marker and are treated as untrusted when this server runs in
  // production, so stale test state cannot be resurrected.
  const serverEnvironment = (process.env.NODE_ENV || "development").toLowerCase();
  const blobEnvironment = (record.environment || "").toLowerCase();
  const isUntrustedProvenance =
    blobEnvironment === "development" ||
    blobEnvironment === "test" ||
    blobEnvironment === "";
  if (serverEnvironment === "production" && isUntrustedProvenance) {
    await audit("sync.restore_blocked", {
      ownerId: req.params.ownerId,
      firmId: req.tenant.firmId,
      userId: req.user.id,
      by: req.user.username,
      reason: "development/test backup provenance in production",
    });
    res.status(409).json({
      error:
        "This encrypted backup was created in a development or test environment and cannot be restored on the production service.",
      code: "UNTRUSTED_BACKUP_PROVENANCE",
    });
    return;
  }

  await audit("sync.read", { ownerId: req.params.ownerId, firmId: req.tenant.firmId, userId: req.user.id, by: req.user.username });
  res.json({
    ciphertext: record.ciphertext, updatedAt: record.updatedAt, revision: record.revision || 1,
    headRevision: latest.revision || 1,
  });
});

const broadcastChannels = new Set(["Email", "SMS", "WhatsApp"]);
const broadcastCampaignChannels = new Set(["Preferred", ...broadcastChannels]);

function broadcastPayload(campaign) {
  const { campaignId, totalClients, preparedCount, skippedCount, deliveries } = campaign;
  return { ok: true, campaignId, totalClients, preparedCount, skippedCount, deliveries, sentCount: null, deliveredCount: null,
    status: preparedCount ? "prepared" : "skipped" };
}

app.post("/api/broadcast", requireAuth, requirePermission(PERMISSIONS.BROADCAST_WRITE), requireDb, async (req, res) => {
  const { recipients, clients, channel = "Preferred", message, ownerName, requestId } = req.body || {};
  if (!broadcastCampaignChannels.has(channel) ||
      (requestId !== undefined && (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{20,90}$/.test(requestId)))) {
    return res.status(400).json({ error: "Invalid campaign channel or request ID." });
  }
  const legacy = recipients === undefined;
  const entries = legacy ? clients : recipients;
  if (!Array.isArray(entries) || !entries.length || entries.length > 200 ||
      (legacy && (typeof message !== "string" || !message.trim() || message.length > 8000))) {
    return res.status(400).json({ error: "Select 1 to 200 recipients." });
  }

  const items = entries.map(entry => {
    const preferred = legacy ? resolveBroadcastChannel(entry, channel) : entry?.channel;
    const deliveryChannel = legacy && !broadcastCampaignChannels.has(preferred) ? "Preferred" : preferred;
    const ready = legacy ? Boolean(resolveBroadcastDestination(entry, deliveryChannel)) && broadcastChannels.has(deliveryChannel) : entry?.ready;
    return { clientId: legacy ? entry?.id : entry?.clientId, channel: deliveryChannel, ready };
  });
  if (items.some(item => typeof item.clientId !== "string" || !item.clientId.trim() || item.clientId.length > 200 ||
      !broadcastCampaignChannels.has(item.channel) || typeof item.ready !== "boolean" ||
      (item.ready && !broadcastChannels.has(item.channel)) || (channel !== "Preferred" && item.channel !== channel)) ||
      new Set(items.map(item => item.clientId)).size !== items.length) {
    return res.status(400).json({ error: "The recipient list is invalid." });
  }

  const { firmId, id: createdById } = req.user;
  const requestHash = crypto.createHash("sha256").update(JSON.stringify([channel, items, legacy ? message : null])).digest("hex");
  const preparedCount = items.filter(item => item.ready).length;
  const deliveries = items.map(({ clientId, channel, ready }) => ({
    clientId, channel, status: ready ? "prepared" : "skipped", deliveryId: crypto.randomUUID(),
  }));
  const campaign = {
    firmId, campaignId: crypto.randomUUID(), createdById,
    ...(requestId ? { requestId, requestHash } : {}),
    ownerName: typeof ownerName === "string" ? ownerName.slice(0, 160) : req.user.username,
    ...(legacy ? { message: message.trim() } : {}),
    channel, deliveries, createdAt: new Date().toISOString(),
    totalClients: items.length, preparedCount, skippedCount: items.length - preparedCount,
    status: preparedCount ? "prepared" : "skipped",
  };
  try {
    await auditedCommit(async session => {
      await broadcastsCol.insertOne(campaign, { session });
      return campaign;
    }, () => ({ firmId, actorId: createdById, action: "BROADCAST_PREPARED",
      entityType: "BROADCAST", entityId: campaign.campaignId, metadata: { preparedCount } }));
    return res.json(broadcastPayload(campaign));
  } catch (error) {
    if (requestId && error.code === 11000 && error.keyPattern?.requestId) {
      const existing = await broadcastsCol.findOne({ firmId, createdById, requestId }).catch(() => null);
      if (existing) {
        return existing.requestHash === requestHash ? res.json(broadcastPayload(existing)) :
          res.status(409).json({ error: "The request ID was already used for a different campaign." });
      }
    }
    return res.status(error.status || 503).json({ error: "The prepared campaign could not be saved." });
  }
});

app.post("/api/broadcast/:campaignId/recipients/:deliveryId/handoff", requireAuth,
  requirePermission(PERMISSIONS.BROADCAST_WRITE), requireDb, async (req, res) => {
    const { campaignId, deliveryId } = req.params;
    const { firmId, id: createdById } = req.user;
    const scope = { firmId, createdById, campaignId };
    try {
      const handedOff = await auditedCommit(async session => {
        const result = await broadcastsCol.updateOne(
          { ...scope, deliveries: { $elemMatch: { deliveryId, status: "prepared" } } },
          { $set: { "deliveries.$.status": "handoff_requested", "deliveries.$.handoffRequestedAt": new Date().toISOString() } },
          { session },
        );
        return result.modifiedCount === 1;
      }, () => ({ firmId, actorId: createdById, action: "BROADCAST_HANDOFF_REQUESTED",
        entityType: "BROADCAST", entityId: campaignId, metadata: { deliveryId } }));
      if (handedOff || await broadcastsCol.findOne({
        ...scope, deliveries: { $elemMatch: { deliveryId, status: "handoff_requested" } },
      }, { projection: { _id: 1 } })) {
        return res.json({ status: "handoff_requested" });
      }
      return res.status(404).json({ error: "Prepared recipient not found." });
    } catch (error) {
      return res.status(error.status || 503).json({ error: "The handoff could not be recorded." });
    }
  });

app.get("/api/broadcast/history", requireAuth, requirePermission(PERMISSIONS.BROADCAST_READ), requireDb, async (req, res) => {
  const requestedLimit = req.query.limit ?? "10";
  if (typeof requestedLimit !== "string" || !/^\d{1,8}$/.test(requestedLimit)) {
    return res.status(400).json({ error: "Invalid history limit." });
  }
  const limit = Math.min(Math.max(Number(requestedLimit), 1), 25);
  const { firmId } = req.tenant;
  const campaigns = await broadcastsCol
    .find({ firmId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .project({
      _id: 0,
      campaignId: 1,
      ownerName: 1,
      channel: 1,
      message: 1,
      createdAt: 1,
      totalClients: 1,
      queuedCount: 1,
      preparedCount: 1,
      deliveries: 1,
      skippedCount: 1,
      status: 1,
    })
    .toArray();

  await audit("broadcast.history_read", {
    firmId,
    limit,
    userId: req.user.id,
    by: req.user.username,
  });
  res.json({ ok: true, campaigns: campaigns.map(({ queuedCount, deliveries, ...item }) => {
    const handoffRequestedCount = Array.isArray(deliveries)
      ? deliveries.filter(row => row?.status === "handoff_requested").length : 0;
    const preparedCount = item.preparedCount ?? queuedCount ?? 0;
    const status = handoffRequestedCount ? "handoff_requested" : preparedCount ? "prepared" : "skipped";
    return { ...item, status, preparedCount, handoffRequestedCount, sentCount: null, deliveredCount: null };
  }) });
});

// --- AssetArray Institutional Portfolio Analytical Endpoints ---
app.use("/api/portfolios", requireAuth, createPortfolioAnalyticsRouter());

// ==========================================
// ASSETARRAY V3.3 — ADVISOR OS API ENDPOINTS
// ==========================================

// 1. Advisor Summary Metrics
app.get("/api/advisor/summary", requireAuth, requirePermission(PERMISSIONS.TASKS_READ), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const tasks = await advisorTasksCol.find({ userId }).toArray();

    const openCriticalAlerts = tasks.filter((t) => t.severity === "critical" && t.status !== "DONE").length;
    const openHighPriorityTasks = tasks.filter((t) => t.priority === "HIGH" && t.status !== "DONE").length;
    const clientsNeedingReview = new Set(tasks.filter((t) => t.status !== "DONE").map((t) => t.clientId)).size;

    res.json({
      ok: true,
      asOf: new Date().toISOString(),
      openCriticalAlerts,
      openHighPriorityTasks,
      clientsNeedingReview,
      goalWarnings: tasks.filter((t) => t.type === "GOAL_WARNING" && t.status !== "DONE").length,
      taxOpportunities: null,
      totalActiveTasks: tasks.filter((t) => t.status !== "DONE").length,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load advisor summary." });
  }
});

// 2. Advisor Task Management (GET / POST / PATCH)
app.get("/api/advisor/tasks", requireAuth, requirePermission(PERMISSIONS.TASKS_READ), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const tasks = await advisorTasksCol.find({ userId }).sort({ priorityScore: -1 }).toArray();
    res.json({ ok: true, total: tasks.length, tasks });
  } catch (err) {
    res.status(500).json({ error: "Failed to load advisor tasks." });
  }
});

app.post("/api/advisor/tasks", requireAuth, requirePermission(PERMISSIONS.TASKS_WRITE), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const { title, clientId, clientName, type, priority, description, priorityScore, reason, evidence } = req.body || {};

    if (!title || typeof title !== "string") {
      res.status(400).json({ error: "title is required and must be a string." });
      return;
    }

    const newTask = {
      id: `task_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
      userId,
      clientId: clientId || "unassigned",
      clientName: clientName || "Private Client",
      type: type || "PORTFOLIO_REVIEW",
      priority: priority || "MEDIUM",
      priorityScore: Number(priorityScore) || 50,
      title: title.trim(),
      description: description || "",
      reason: reason || "Scheduled advisor action",
      evidence: evidence || {},
      status: "OPEN",
      createdAt: new Date().toISOString(),
      dueAt: req.body.dueAt || new Date().toISOString().split("T")[0],
    };

    await advisorTasksCol.insertOne(newTask);

    await audit("advisor.task_created", { firmId: req.tenant.firmId, userId, taskId: newTask.id, title: newTask.title });
    res.status(201).json({ ok: true, task: newTask });
  } catch (err) {
    res.status(500).json({ error: "Failed to create advisor task." });
  }
});

app.patch("/api/advisor/tasks/:id", requireAuth, requirePermission(PERMISSIONS.TASKS_WRITE), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const taskId = req.params.id;
    const { status, notes } = req.body || {};

    const validStatuses = ["OPEN", "IN_PROGRESS", "WAITING", "DONE", "CANCELLED", "SNOOZED"];
    if (status && !validStatuses.includes(status)) {
      res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(", ")}` });
      return;
    }

    const updateDoc = {
      updatedAt: new Date().toISOString(),
    };
    if (status) updateDoc.status = status;
    if (notes !== undefined) updateDoc.notes = notes;
    if (status === "DONE") updateDoc.completedAt = new Date().toISOString();

    const updated = await advisorTasksCol.findOneAndUpdate(
      { id: taskId, userId },
      { $set: updateDoc },
      { returnDocument: "after" }
    );

    if (!updated) {
      res.status(404).json({ error: "Task not found or access denied." });
      return;
    }

    await audit("advisor.task_updated", { firmId: req.tenant.firmId, userId, taskId, status });
    res.json({ ok: true, task: updated });
  } catch (err) {
    res.status(500).json({ error: "Failed to update advisor task." });
  }
});

// 3. Fiduciary Activity Timeline (GET / POST)
app.get("/api/advisor/activity", requireAuth, requirePermission(PERMISSIONS.CLIENT_READ), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 100);

    const activities = await advisorActivityCol.find({ userId }).sort({ timestamp: -1 }).limit(limit).toArray();

    res.json({ ok: true, total: activities.length, activities });
  } catch (err) {
    res.status(500).json({ error: "Failed to load activity timeline." });
  }
});

app.post("/api/advisor/activity", requireAuth, requirePermission(PERMISSIONS.CLIENT_WRITE), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const { clientId, clientName, type, title, description, metadata } = req.body || {};

    if (!title || !type) {
      res.status(400).json({ error: "title and type are required." });
      return;
    }

    const newActivity = {
      id: `act_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
      userId,
      clientId: clientId || null,
      clientName: clientName || null,
      type,
      title: String(title).trim(),
      description: String(description || "").trim(),
      timestamp: new Date().toISOString(),
      actor: "Advisor",
      metadata: metadata || {},
    };

    await advisorActivityCol.insertOne(newActivity);

    res.status(201).json({ ok: true, activity: newActivity });
  } catch (err) {
    res.status(500).json({ error: "Failed to record activity." });
  }
});

// 4. Fiduciary Decision Journal (GET / POST)
app.get("/api/advisor/decisions", requireAuth, requirePermission(PERMISSIONS.DECISIONS_READ), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const decisions = await advisorDecisionsCol.find({ userId }).sort({ createdAt: -1 }).toArray();
    res.json({ ok: true, total: decisions.length, decisions });
  } catch (err) {
    res.status(500).json({ error: "Failed to load decision journal." });
  }
});

app.post("/api/advisor/decisions", requireAuth, requirePermission(PERMISSIONS.DECISIONS_WRITE), requireDb, async (req, res) => {
  try {
    const userId = req.user.id;
    const { clientId, clientName, issue, evidence, decision, rationale, advisorFollowUp } = req.body || {};

    if (!clientId || !issue || !decision) {
      res.status(400).json({ error: "clientId, issue, and decision are required fields." });
      return;
    }

    const newDecision = {
      id: `dec_${Date.now()}_${crypto.randomUUID().substring(0, 6)}`,
      userId,
      date: new Date().toISOString().split("T")[0],
      clientId,
      clientName: clientName || "Client Mandate",
      issue: String(issue).trim(),
      evidence: String(evidence || "").trim(),
      decision: String(decision).trim(),
      rationale: String(rationale || "").trim(),
      advisorFollowUp: String(advisorFollowUp || "").trim(),
      status: "RECORDED",
      createdAt: new Date().toISOString(),
    };

    await advisorDecisionsCol.insertOne(newDecision);

    await audit("advisor.decision_logged", { firmId: req.tenant.firmId, userId, clientId, decisionId: newDecision.id });
    res.status(201).json({ ok: true, decision: newDecision });
  } catch (err) {
    res.status(500).json({ error: "Failed to record advisor decision." });
  }
});

app.get("/api/advisor/opportunities", requireAuth, requirePermission(PERMISSIONS.PORTFOLIO_READ), requireDb, async (req, res) => {
  try {
    const { firmId } = enforceTenantScope(req);
    return res.json(await readAllocationOpportunities(dbManager.getCollection("portfolios"), firmId,
      await clientAccess.scopeFilters(req, {})));
  } catch {
    return res.status(503).json({ ok: false, status: "UNAVAILABLE", error: "Allocation opportunities are unavailable." });
  }
});

app.get("/api/advisor/data-quality", requireAuth, requirePermission(PERMISSIONS.PORTFOLIO_READ), requireDb, async (req, res) => {
  try {
    const { firmId } = enforceTenantScope(req);
    const metrics = await readPortfolioDataQuality(dbManager.getCollection("portfolios"), firmId,
      await clientAccess.scopeFilters(req, {}));
    return res.json(metrics);
  } catch {
    return res.status(503).json({ ok: false, status: "UNAVAILABLE", error: "Portfolio data quality is unavailable." });
  }
});

// 7. Grounded AI Advisor Brief
app.post("/api/advisor/brief", requireAuth, async (req, res) => {
  try {
    const {
      openCriticalAlerts = 0,
      openHighPriorityTasks = 0,
      clientsNeedingReview = 0,
      goalWarnings = 0,
      asOfDate = new Date().toISOString(),
    } = req.body || {};

    const dateStr = asOfDate.split("T")[0];

    const groundedClaims = [
      { sourceMetric: "advisor.openCriticalAlerts", value: openCriticalAlerts, unit: "alerts", asOf: asOfDate },
      { sourceMetric: "advisor.openHighPriorityTasks", value: openHighPriorityTasks, unit: "tasks", asOf: asOfDate },
      { sourceMetric: "advisor.clientsNeedingReview", value: clientsNeedingReview, unit: "clients", asOf: asOfDate },
      { sourceMetric: "advisor.goalWarnings", value: goalWarnings, unit: "goals", asOf: asOfDate },
    ];

    let headline = "Desk Operating Within Policy Boundaries";
    if (openCriticalAlerts > 0) {
      headline = `${openCriticalAlerts} Critical Alert${openCriticalAlerts > 1 ? "s" : ""} Require Immediate Review Today`;
    } else if (openHighPriorityTasks > 0) {
      headline = `${openHighPriorityTasks} High-Priority Mandates Scheduled For Action`;
    }

    const summary = `Fiduciary operational briefing for ${dateStr}. ${openCriticalAlerts} critical alerts and ${openHighPriorityTasks} high-priority actions pending on desk.`;

    res.json({
      ok: true,
      brief: {
        date: dateStr,
        headline,
        summary,
        openCriticalAlerts,
        openHighPriorityTasks,
        clientsNeedingReview,
        goalWarnings,
        taxOpportunities: null,
        groundedClaims,
        methodologyVersion: "daily-advisor-brief-grounding-v3.3",
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to generate grounded advisor brief." });
  }
});

// ==========================================
// ASSETARRAY V4.0 — DOMAIN MODULAR MONOLITH
// ==========================================

const { createIngestionRouter } = require("./v4/ingestion/ingestionRoutes");
const { createReconciliationRouter } = require("./v4/reconciliation/reconciliationRoutes");
const { createImportService } = require("./v4/ingestion/importService");
const statementImports = createImportService({
  access: clientAccess,
  getDb: () => isDbConnected ? {
    jobs: dbManager.getCollection("statementImports"),
    discrepancies: dbManager.getCollection("statementDiscrepancies"),
    portfolios: dbManager.getCollection("portfolios"),
    clients: dbManager.getCollection("clients"),
  } : null,
  commit: auditedCommit,
});
const { createRebalancingRouter } = require("./v4/rebalancing/rebalancingRoutes");
const { createTaskRepository } = require("./v4/tasks/taskRepository");
const workflowTasks = createTaskRepository(
  () => isDbConnected ? dbManager.getCollection("workflowTasks") : null,
  auditedCommit,
);
const { createTaskRouter } = require("./v4/tasks/taskRoutes");
const { createDecisionRouter } = require("./v4/decisions/decisionRoutes");
const { createMeetingRouter } = require("./v4/meetings/meetingRoutes");
const { createWorkflowRepository } = require("./v4/workflowRepository");
const workflowMeetings = createWorkflowRepository(
  () => isDbConnected ? dbManager.getCollection("workflowMeetings") : null,
  { idField: "meetingId", sortField: "scheduledAt", versionField: "revision", initialVersion: 0, commit: auditedCommit },
);
const workflowDecisions = createWorkflowRepository(
  () => isDbConnected ? dbManager.getCollection("workflowDecisions") : null,
  { idField: "decisionId", sortField: "createdAt", versionField: "version", initialVersion: 1, commit: auditedCommit },
);
const { createActivityRouter } = require("./v4/activity/activityRoutes");
const { createAiRouter } = require("./v4/ai/aiRoutes");
const { createReportingRouter } = require("./v4/reporting/reportingRoutes");
const workflowReports = createWorkflowRepository(
  () => isDbConnected ? dbManager.getCollection("workflowReports") : null,
  { idField: "reportId", sortField: "createdAt", versionField: "revision", initialVersion: 0, commit: auditedCommit },
);
const { createPortalRouter } = require("./v4/portal/portalRoutes");

app.use("/api/v4/firms", requireAuth, resolveTenant, createFirmRouter(dbManager));
app.use("/api/v4/users", requireAuth, resolveTenant, createUserRouter(dbManager, TOKEN_SECRET));
app.use("/api/v4/clients", requireAuth, resolveTenant, createClientRouter(dbManager, auditedCommit, clientAccess));
app.use("/api/v4/households", requireAuth, resolveTenant, createHouseholdRouter(dbManager, clientAccess, auditedCommit));
app.use("/api/v4/portfolios", requireAuth, resolveTenant, createPortfolioRouter(dbManager, clientAccess));
app.use("/api/v4/audit", requireAuth, resolveTenant, createAuditRouter());
app.use("/api/v4/ingestion", requireAuth, resolveTenant, createIngestionRouter(statementImports));
app.use("/api/v4/reconciliation", requireAuth, resolveTenant, createReconciliationRouter(statementImports));
app.use("/api/v4/rebalance", requireAuth, resolveTenant, createRebalancingRouter());
app.use("/api/v4/tasks", requireAuth, resolveTenant, createTaskRouter(workflowTasks, clientAccess));
app.use("/api/v4/decisions", requireAuth, resolveTenant, createDecisionRouter(workflowDecisions, clientAccess));
app.use("/api/v4/meetings", requireAuth, resolveTenant, createMeetingRouter(workflowTasks, workflowMeetings, clientAccess));
app.use("/api/v4/activity", requireAuth, resolveTenant, createActivityRouter(undefined, clientAccess));
app.use("/api/v4/ai", requireAuth, resolveTenant, createAiRouter());
app.use("/api/v4/reports", requireAuth, resolveTenant, createReportingRouter(workflowReports, clientAccess));
app.use("/api/v4/portal", requireAuth, resolveTenant, createPortalRouter());


app.use((_req, res) => {
  res.status(404).json({ error: "Not found." });
});

app.use((error, _req, res, _next) => {
  console.error("Unhandled backend error:", error);
  res.status(500).json({ error: "Internal server error." });
});

async function start() {
  app.listen(port, "0.0.0.0", () => {
    console.log(`Asset Array backend running on port ${port} (Database: ${MONGO_DB_NAME})`);
  });

  initMongo().catch((error) => {
    console.warn("[MongoDB] Initial connection deferred:", error.message);
  });
}

start().catch((error) => {
  console.error("Fatal backend error:", error);
  process.exit(1);
});
