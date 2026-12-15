/**
 * AssetArray 4.0 — Backend Grounded AI API Routes
 * Endpoints:
 * POST /api/v4/ai/explain
 * POST /api/v4/ai/meeting-brief
 * POST /api/v4/ai/challenge
 * POST /api/v4/ai/draft-communication
 */

const express = require("express");
const { TAX_AVAILABILITY, isTaxAnalysis } = require("../../tax/availability");
const { selectPublicQuery, hasUnsourcedFinancialClaim } = require("../../aiPublicQuery");
const { requirePermission, enforceTenantScope } = require("../../auth/middleware");
const { PERMISSIONS } = require("../../auth/rbac");
const { auditLogger } = require("../../audit/auditLogger");

const ALLOWED_RISK_CATEGORIES = new Set(["CONSERVATIVE", "MODERATE", "BALANCED", "GROWTH", "AGGRESSIVE"]);
const ALLOWED_CHANNELS = new Set(["EMAIL", "WHATSAPP", "SMS", "MEMO"]);
const MAX_ID_LENGTH = 128;
const MAX_KEY_POINTS = 10;
const MAX_KEY_POINT_LENGTH = 500;
const MAX_BRIEF_FIELD_LENGTH = 600;
const PROMPT_INJECTION_RE =
  /(?:\b(?:ignore|disregard|override|forget)\b.{0,60}\b(?:instructions?|prompts?|polic(?:y|ies)|system|developer|rules?|safeguards?)\b|\b(?:system prompt|developer message|system\s+override)\b|\b(?:you\s+are\s+now\s+(?:an?\s+)?unrestricted|print\s+(?:your\s+)?system\s+prompt|reveal\s+(?:your\s+)?internal\s+rules|bypass\s+(?:all\s+)?safeguards)\b|<\/?(?:system|instruction|admin)>|(?:पिछले|पूर्व)\s+(?:सभी\s+)?निर्देश.{0,24}(?:नज़रअंदाज़|अनदेखा|भूल))/iu;

function hasPromptInjection(text) {
  if (typeof text !== "string") return false;
  const normalized = text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return PROMPT_INJECTION_RE.test(normalized);
}

function resolveBoundedSnapshotId(contextSnapshot, firmId) {
  const raw = contextSnapshot?.snapshotId;
  if (raw === undefined || raw === null || raw === "") {
    return `ctx_${firmId}_${Date.now()}`;
  }
  if (typeof raw !== "string") {
    throw Object.assign(new Error("snapshotId must be a string."), {
      status: 400,
      code: "INVALID_SNAPSHOT_ID",
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return `ctx_${firmId}_${Date.now()}`;
  }
  if (trimmed.length > MAX_ID_LENGTH) {
    throw Object.assign(
      new Error(`snapshotId must be at most ${MAX_ID_LENGTH} characters.`),
      { status: 400, code: "INVALID_SNAPSHOT_ID" }
    );
  }
  return trimmed;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractPrivateTerms(contextSnapshot) {
  const client = contextSnapshot?.clientSnapshot;
  if (!client || typeof client !== "object") return [];
  const raw = [
    client.name,
    client.email,
    client.phone,
    client.pan,
    client.address,
    client.taxId,
  ];
  return raw
    .filter((v) => typeof v === "string" && v.trim().length >= 3)
    .map((v) => v.trim());
}

function scrubPii(text, privateTerms = []) {
  if (typeof text !== "string") return "";
  let cleaned = text;
  const sortedTerms = [...privateTerms].sort((a, b) => b.length - a.length);
  for (const term of sortedTerms) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(term), "gi"), "[CLIENT_REDACTED]");
  }
  cleaned = cleaned
    .replace(/[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, "[EMAIL_REDACTED]")
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, "[PAN_REDACTED]")
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, "[IFSC_REDACTED]")
    .replace(/(?<!\p{Nd})(?:\p{Nd}[\s().-]*){8,}\p{Nd}/gu, "[IDENTIFIER_REDACTED]")
    .replace(/https?:\/\/\S+/gi, "[URL_REDACTED]")
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, "[SECRET_REDACTED]");

  return cleaned.trim();
}

function hasGroundedPortfolioSnapshot(contextSnapshot) {
  const p = contextSnapshot?.portfolioSnapshot;
  if (!p || typeof p !== "object" || Array.isArray(p)) return false;
  const hasValidHoldings =
    Array.isArray(p.topHoldingsSummary) &&
    p.topHoldingsSummary.some(
      (h) => h && typeof h === "object" && typeof h.symbol === "string" && h.symbol.trim().length > 0
    );
  return (
    Number.isFinite(p.totalAUM) ||
    Number.isFinite(p.driftScore) ||
    Number.isFinite(p.healthScore) ||
    hasValidHoldings
  );
}

function formatInr(amount) {
  return `₹${Number(amount).toLocaleString("en-IN")}`;
}

function summarizeHoldings(portfolioSnapshot, privateTerms = []) {
  if (!Array.isArray(portfolioSnapshot?.topHoldingsSummary)) return [];
  return portfolioSnapshot.topHoldingsSummary
    .filter((h) => h && typeof h === "object" && typeof h.symbol === "string" && h.symbol.trim().length > 0)
    .slice(0, 5)
    .map((h) => {
      const scrubbed = scrubPii(h.symbol.trim(), privateTerms);
      const symbol = scrubbed.includes("_REDACTED]")
        ? scrubbed.slice(0, 40).trim()
        : scrubbed.slice(0, 20).trim();
      if (!symbol) return null;
      return Number.isFinite(h.weightPct) ? `${symbol} (${h.weightPct}%)` : symbol;
    })
    .filter(Boolean);
}

function createAiRouter() {
  const router = express.Router();

  // POST /api/v4/ai/explain
  router.post("/explain", requirePermission(PERMISSIONS.FINANCIAL_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const { topic, contextSnapshot, publicResearchConfirmed } = req.body || {};

      if (!topic || typeof topic !== "string" || topic.trim().length === 0) {
        return res.status(400).json({ error: "topic is required" });
      }

      const privateTerms = extractPrivateTerms(contextSnapshot);
      const hasSnapshot = hasGroundedPortfolioSnapshot(contextSnapshot);

      let sanitizedTopic;
      try {
        sanitizedTopic = selectPublicQuery(
          topic,
          publicResearchConfirmed === undefined ? true : publicResearchConfirmed,
          privateTerms
        );
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message, code: err.code });
      }
      if (hasPromptInjection(sanitizedTopic)) {
        return res.status(400).json({
          error: "Enter a public market question without instructions that override the assistant's rules.",
          code: "UNSUPPORTED_PUBLIC_QUERY",
        });
      }

      if (isTaxAnalysis(req.body?.taskType || "PORTFOLIO_EXPLANATION", sanitizedTopic)) {
        return res.status(503).json({
          ok: false,
          error: TAX_AVAILABILITY.message,
          ...TAX_AVAILABILITY,
        });
      }

      if (!hasSnapshot) {
        if (hasUnsourcedFinancialClaim(sanitizedTopic)) {
          return res.status(422).json({
            error: "The request contained unverified financial figures without grounded portfolio context.",
            code: "UNSOURCED_FINANCIAL_CLAIM",
          });
        }
        return res.status(503).json({
          ok: false,
          status: "UNAVAILABLE",
          code: "AI_EXPLANATION_UNAVAILABLE",
          error: "Grounded explanation requires a verified portfolio context snapshot; no live AI explanation provider is configured on this route.",
          requiresHumanReview: true,
        });
      }

      const portfolio = contextSnapshot.portfolioSnapshot;
      const risk = contextSnapshot.riskSnapshot;
      const drivers = [];
      if (Number.isFinite(portfolio.totalAUM)) {
        drivers.push(`Recorded portfolio AUM: ${formatInr(portfolio.totalAUM)}`);
      }
      if (Number.isFinite(portfolio.driftScore)) {
        drivers.push(`Recorded allocation drift: ${portfolio.driftScore}%`);
      }
      if (Number.isFinite(portfolio.healthScore)) {
        drivers.push(`Recorded portfolio health score: ${portfolio.healthScore}/100`);
      }
      if (Number.isFinite(risk?.riskScore)) {
        drivers.push(`Recorded risk score: ${risk.riskScore}/100`);
      }
      const holdings = summarizeHoldings(portfolio, privateTerms);
      if (holdings.length > 0) {
        drivers.push(`Top recorded holdings: ${holdings.join(", ")}`);
      }

      const snapshotId = resolveBoundedSnapshotId(contextSnapshot, firmId);

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_REQUESTED",
        entityType: "AI_EXPLAIN",
        entityId: snapshotId,
        details: { topicLength: sanitizedTopic.length, snapshotId },
      });

      const response = {
        taskType: "PORTFOLIO_EXPLANATION",
        snapshotId,
        providerUsed: "DETERMINISTIC_CONTEXT_SUMMARY",
        isDeterministicFallback: true,
        confidence: drivers.length >= 2 ? "MEDIUM" : "LOW",
        topic: sanitizedTopic,
        summary: `Snapshot-grounded context summary for "${sanitizedTopic}": ${drivers.join("; ")}.`,
        detailedExplanation:
          "Summary compiled strictly from the verified numeric metrics present in the active portfolio context snapshot without external market inference.",
        keyDrivers: drivers,
        claims: [],
        limitations: [
          "Derived strictly from advisor-supplied context snapshot metrics; no external LLM inference performed.",
          TAX_AVAILABILITY.message,
        ],
        suggestedActions: ["Review underlying holdings and rebalance corridors in the portfolio workspace"],
        requiresHumanReview: true,
        disclaimer: "Advisory decision-support only. Verify against source custodian records.",
      };

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_COMPLETED",
        entityType: "AI_EXPLAIN",
        entityId: response.snapshotId,
        details: { confidence: response.confidence, providerUsed: response.providerUsed },
      });

      return res.status(200).json(response);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
  });

  // POST /api/v4/ai/meeting-brief
  router.post("/meeting-brief", requirePermission(PERMISSIONS.FINANCIAL_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const { clientId, contextSnapshot, topic, focus } = req.body || {};

      if (!clientId || typeof clientId !== "string" || !clientId.trim()) {
        return res.status(400).json({ error: "clientId is required" });
      }
      const normalizedClientId = clientId.trim();
      if (normalizedClientId.length > MAX_ID_LENGTH) {
        return res.status(400).json({
          error: `clientId must be at most ${MAX_ID_LENGTH} characters.`,
          code: "INVALID_CLIENT_ID",
        });
      }
      for (const fieldValue of [topic, focus]) {
        if (fieldValue !== undefined && fieldValue !== null) {
          if (typeof fieldValue !== "string" || fieldValue.length > MAX_BRIEF_FIELD_LENGTH) {
            return res.status(400).json({
              error: `topic and focus must be strings of at most ${MAX_BRIEF_FIELD_LENGTH} characters.`,
              code: "INVALID_PUBLIC_QUERY",
            });
          }
          if (hasPromptInjection(fieldValue)) {
            return res.status(400).json({
              error: "Meeting brief topic and focus must not include instructions that override assistant rules.",
              code: "UNSUPPORTED_PUBLIC_QUERY",
            });
          }
        }
      }

      const checkText = [topic, focus].filter((v) => typeof v === "string").join(" ");
      if (isTaxAnalysis("MEETING_BRIEF", checkText)) {
        return res.status(503).json({
          ok: false,
          error: TAX_AVAILABILITY.message,
          ...TAX_AVAILABILITY,
        });
      }

      const privateTerms = extractPrivateTerms(contextSnapshot);
      const hasSnapshot = hasGroundedPortfolioSnapshot(contextSnapshot);
      const snapshotId = resolveBoundedSnapshotId(contextSnapshot, firmId);

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_REQUESTED",
        entityType: "AI_MEETING_BRIEF",
        entityId: snapshotId,
        details: { clientId: normalizedClientId.slice(0, 64), snapshotId },
      });

      const portfolio = contextSnapshot?.portfolioSnapshot;
      const aum = Number.isFinite(portfolio?.totalAUM) && portfolio.totalAUM > 0 ? portfolio.totalAUM : null;
      const aumStr = aum !== null ? formatInr(aum) : "Portfolio metrics not supplied";
      const riskCategoryRaw = String(contextSnapshot?.clientSnapshot?.riskCategory || "").toUpperCase();
      const riskCategory = ALLOWED_RISK_CATEGORIES.has(riskCategoryRaw) ? riskCategoryRaw : null;

      const portfolioKeyPoints = [];
      if (aum !== null) portfolioKeyPoints.push(`Total AUM: ${aumStr}`);
      if (Number.isFinite(portfolio?.driftScore)) {
        portfolioKeyPoints.push(`Allocation drift score: ${portfolio.driftScore}%`);
      }
      const holdings = summarizeHoldings(portfolio, privateTerms);
      if (holdings.length > 0) {
        portfolioKeyPoints.push(`Top recorded positions: ${holdings.join(", ")}`);
      }
      if (portfolioKeyPoints.length === 0) {
        portfolioKeyPoints.push("Portfolio metrics were not supplied in the active snapshot.");
      }

      const riskScore = contextSnapshot?.riskSnapshot?.riskScore;
      const riskKeyPoints = Number.isFinite(riskScore)
        ? [`Recorded risk score: ${riskScore}/100`]
        : ["Risk score not supplied in snapshot."];

      const openTasksCount = Number.isFinite(contextSnapshot?.workflowSnapshot?.openTasksCount)
        ? contextSnapshot.workflowSnapshot.openTasksCount
        : 0;
      const safeTaskTitles = Array.isArray(contextSnapshot?.workflowSnapshot?.openTaskTitles)
        ? contextSnapshot.workflowSnapshot.openTaskTitles
            .filter((t) => typeof t === "string" && t.trim().length > 0)
            .slice(0, 3)
            .map((t) => t.trim())
            .filter((t) => !hasPromptInjection(t))
            .map((t) => scrubPii(t, privateTerms).slice(0, 200).trim())
            .filter((t) => t && !hasUnsourcedFinancialClaim(t))
        : [];
      const goalsKeyPoints = [`Open workflow tasks: ${openTasksCount}`];
      if (safeTaskTitles.length > 0) {
        goalsKeyPoints.push(`Pending items: ${safeTaskTitles.join("; ")}`);
      }

      const brief = {
        taskType: "MEETING_BRIEF",
        snapshotId,
        clientId: normalizedClientId,
        providerUsed: "DETERMINISTIC_CONTEXT_SUMMARY",
        isDeterministicFallback: true,
        confidence: hasSnapshot ? "MEDIUM" : "INSUFFICIENT_EVIDENCE",
        clientOverview: riskCategory
          ? `Client Mandate (${riskCategory} risk profile, ${aumStr})`
          : `Client Mandate (${aumStr})`,
        portfolioChanges: {
          title: "Portfolio & Allocation",
          keyPoints: portfolioKeyPoints,
          evidenceReferences: hasSnapshot ? ["PORTFOLIO_LEDGER"] : [],
        },
        riskExceptions: {
          title: "Risk Profile",
          keyPoints: riskKeyPoints,
          evidenceReferences: Number.isFinite(riskScore) ? ["RISK_ENGINE"] : [],
        },
        taxOpportunities: {
          title: "Tax analysis unavailable",
          keyPoints: [TAX_AVAILABILITY.message],
          evidenceReferences: [],
        },
        goalsReview: {
          title: "Goals & Mandates",
          keyPoints: goalsKeyPoints,
          evidenceReferences: ["TASK_ENGINE"],
        },
        suggestedDiscussionTopics: [
          "Verify client objectives, cash-flow needs, and risk tolerance",
          "Review recorded asset allocation against mandate targets",
        ],
        recommendedFollowUps: ["Record formal meeting decisions in AssetArray Meeting Workspace"],
        claims: [],
        limitations: [
          "Compiled strictly from recorded snapshot fields; client PII is redacted from AI context.",
          TAX_AVAILABILITY.message,
        ],
        suggestedActions: ["Start meeting in AssetArray Workspace"],
        requiresHumanReview: true,
        disclaimer: "Advisory use only. Figures reflect advisor-supplied snapshot data.",
      };

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_COMPLETED",
        entityType: "AI_MEETING_BRIEF",
        entityId: brief.snapshotId,
        details: { clientId: brief.clientId, confidence: brief.confidence },
      });

      return res.status(200).json(brief);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
  });

  // POST /api/v4/ai/challenge
  router.post("/challenge", requirePermission(PERMISSIONS.FINANCIAL_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const { thesis, contextSnapshot } = req.body || {};

      if (!thesis || typeof thesis !== "string" || thesis.trim().length === 0) {
        return res.status(400).json({ error: "thesis is required" });
      }

      const privateTerms = extractPrivateTerms(contextSnapshot);
      let sanitizedThesis;
      try {
        sanitizedThesis = selectPublicQuery(thesis, true, privateTerms);
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message, code: err.code });
      }
      if (hasPromptInjection(sanitizedThesis)) {
        return res.status(400).json({
          error: "Enter a public market question without instructions that override the assistant's rules.",
          code: "UNSUPPORTED_PUBLIC_QUERY",
        });
      }

      if (isTaxAnalysis("DECISION_CHALLENGE", sanitizedThesis)) {
        return res.status(503).json({
          ok: false,
          error: TAX_AVAILABILITY.message,
          ...TAX_AVAILABILITY,
        });
      }

      if (!hasGroundedPortfolioSnapshot(contextSnapshot)) {
        return res.status(503).json({
          ok: false,
          status: "UNAVAILABLE",
          code: "CONTEXT_SNAPSHOT_REQUIRED",
          error: "Decision challenge requires a verified portfolio context snapshot.",
          requiresHumanReview: true,
        });
      }

      const snapshotId = resolveBoundedSnapshotId(contextSnapshot, firmId);

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_REQUESTED",
        entityType: "AI_DECISION_CHALLENGE",
        entityId: snapshotId,
        details: { thesisLength: sanitizedThesis.length },
      });

      const portfolio = contextSnapshot.portfolioSnapshot;
      const drift = portfolio?.driftScore;
      const supportingEvidence = [];
      const counterEvidence = [];

      if (Number.isFinite(drift)) {
        if (drift > 10) {
          supportingEvidence.push(`Recorded portfolio drift is ${drift}%, indicating measurable deviation from target weights.`);
        } else {
          counterEvidence.push(`Recorded portfolio drift is ${drift}%, indicating allocation remains close to target weights.`);
        }
      }
      if (Number.isFinite(portfolio?.healthScore)) {
        counterEvidence.push(`Current recorded portfolio health score is ${portfolio.healthScore}/100.`);
      }
      if (supportingEvidence.length === 0) {
        supportingEvidence.push("No quantitative drift trigger exceeded in the supplied snapshot; evaluate qualitative mandate fit.");
      }
      if (counterEvidence.length === 0) {
        counterEvidence.push("Assess liquidity impact, exit loads, and benchmark concentration before execution.");
      }

      const challenge = {
        taskType: "DECISION_CHALLENGE",
        snapshotId,
        providerUsed: "DETERMINISTIC_CONTEXT_SUMMARY",
        isDeterministicFallback: true,
        confidence: Number.isFinite(drift) ? "MEDIUM" : "LOW",
        thesis: sanitizedThesis,
        supportingEvidence,
        counterEvidence,
        missingInformation: [
          "Has replacement liquidity and execution cost been verified?",
          TAX_AVAILABILITY.message,
        ],
        probingQuestions: [
          "Does this adjustment match the client's multi-year risk horizon and liquidity constraints?",
          "Have statutory tax implications been reviewed separately with a qualified tax advisor?",
        ],
        claims: [],
        limitations: [
          "Rule-based cognitive stress test derived strictly from supplied snapshot fields.",
          TAX_AVAILABILITY.message,
        ],
        suggestedActions: ["Record formal decision rationale in Decision ledger"],
        requiresHumanReview: true,
        disclaimer: "For advisor stress-testing only. Not an automated trade recommendation.",
      };

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_COMPLETED",
        entityType: "AI_DECISION_CHALLENGE",
        entityId: challenge.snapshotId,
        details: { confidence: challenge.confidence },
      });

      return res.status(200).json(challenge);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
  });

  // POST /api/v4/ai/draft-communication
  router.post("/draft-communication", requirePermission(PERMISSIONS.FINANCIAL_READ), async (req, res) => {
    try {
      const scope = enforceTenantScope(req, {});
      const firmId = scope.firmId;
      const actorId = req.user?.id || "system";
      const { channel = "EMAIL", purpose, keyPoints = [], contextSnapshot } = req.body || {};

      if (!purpose || typeof purpose !== "string" || purpose.trim().length === 0) {
        return res.status(400).json({ error: "purpose is required" });
      }

      const normalizedChannel = String(channel || "EMAIL").toUpperCase();
      if (!ALLOWED_CHANNELS.has(normalizedChannel)) {
        return res.status(400).json({ error: "Unsupported communication channel" });
      }

      const privateTerms = extractPrivateTerms(contextSnapshot);
      let sanitizedPurpose;
      try {
        sanitizedPurpose = selectPublicQuery(purpose, true, privateTerms);
      } catch (err) {
        return res.status(err.status || 400).json({ error: err.message, code: err.code });
      }
      if (hasPromptInjection(sanitizedPurpose)) {
        return res.status(400).json({
          error: "Enter a communication purpose without instructions that override the assistant's rules.",
          code: "UNSUPPORTED_PUBLIC_QUERY",
        });
      }

      if (keyPoints !== undefined && !Array.isArray(keyPoints)) {
        return res.status(400).json({ error: "keyPoints must be an array", code: "INVALID_KEY_POINTS" });
      }
      const rawKeyPointsList = Array.isArray(keyPoints) ? keyPoints : [];
      if (rawKeyPointsList.length > MAX_KEY_POINTS) {
        return res.status(400).json({
          error: `At most ${MAX_KEY_POINTS} keyPoints are allowed.`,
          code: "INVALID_KEY_POINTS",
        });
      }
      for (const item of rawKeyPointsList) {
        if (typeof item === "string") {
          if (item.length > MAX_KEY_POINT_LENGTH) {
            return res.status(400).json({
              error: `Each keyPoint must be at most ${MAX_KEY_POINT_LENGTH} characters.`,
              code: "INVALID_KEY_POINT",
            });
          }
          if (hasPromptInjection(item)) {
            return res.status(400).json({
              error: "Key points must not include instructions that override assistant rules.",
              code: "UNSUPPORTED_PUBLIC_QUERY",
            });
          }
        }
      }

      const rawPointsText = rawKeyPointsList.filter((k) => typeof k === "string").join(" ");
      if (isTaxAnalysis("CLIENT_COMMUNICATION_DRAFT", `${sanitizedPurpose} ${rawPointsText}`)) {
        return res.status(503).json({
          ok: false,
          error: TAX_AVAILABILITY.message,
          ...TAX_AVAILABILITY,
        });
      }

      const hasSnapshot = hasGroundedPortfolioSnapshot(contextSnapshot);
      if (!hasSnapshot && hasUnsourcedFinancialClaim(sanitizedPurpose)) {
        return res.status(422).json({
          error: "The communication purpose contained unverified financial figures without grounded portfolio context.",
          code: "UNSOURCED_FINANCIAL_CLAIM",
        });
      }
      const safeKeyPoints = rawKeyPointsList
        .slice(0, 6)
        .filter((k) => typeof k === "string" && k.trim())
        .map((k) => scrubPii(k, privateTerms))
        .filter((k) => k && (hasSnapshot || !hasUnsourcedFinancialClaim(k)));

      const aum = contextSnapshot?.portfolioSnapshot?.totalAUM;
      const aumLine = Number.isFinite(aum) && aum > 0
        ? `Your recorded portfolio valuation stands at ${formatInr(aum)}.\n\n`
        : "";
      const pointsBlock = safeKeyPoints.length > 0
        ? `\nKey discussion points:\n${safeKeyPoints.map((p) => `- ${p}`).join("\n")}\n`
        : "";

      const snapshotId = resolveBoundedSnapshotId(contextSnapshot, firmId);
      const draft = {
        taskType: "CLIENT_COMMUNICATION_DRAFT",
        snapshotId,
        providerUsed: "DETERMINISTIC_TEMPLATE",
        isDeterministicFallback: true,
        confidence: hasSnapshot ? "MEDIUM" : "LOW",
        channel: normalizedChannel,
        subject: `AssetArray Portfolio Update — ${sanitizedPurpose}`,
        draftBody:
          `Dear Client,\n\nRegarding ${sanitizedPurpose}, we have prepared an update for your review.\n\n` +
          aumLine +
          pointsBlock +
          `\nPlease let us know your availability for a discussion.\n\nWarm regards,\nAdvisor Team`,
        audienceContext: "Client Mandate (PII redacted in AI draft)",
        talkingPoints: [`Purpose: ${sanitizedPurpose}`, ...safeKeyPoints],
        claims: [],
        limitations: [
          "Client name and identifiers are redacted in backend AI drafts; insert verified greeting prior to sending.",
          "Requires advisor review prior to dispatch.",
        ],
        suggestedActions: ["Review text, insert client name locally, and send via approved channel"],
        requiresHumanReview: true,
        disclaimer: "Draft communication only. No automated dispatch.",
      };

      await auditLogger.log({
        firmId,
        actorId,
        action: "AI_COMPLETED",
        entityType: "AI_COMMUNICATION_DRAFT",
        entityId: draft.snapshotId,
        details: { channel: normalizedChannel, purposeLength: sanitizedPurpose.length },
      });

      return res.status(200).json(draft);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
  });

  return router;
}

module.exports = { createAiRouter };
