import {
  AdvisorAction,
  AdvisorBrief,
  AdvisorOpportunity,
  GroundedMetricClaim,
} from "../../types/advisor";
import { Client } from "../../types/wealth";

export const DAILY_BRIEF_METHODOLOGY_VERSION = "daily-advisor-brief-grounding-v3.3";

export interface BriefGeneratorInput {
  actions: AdvisorAction[];
  opportunities: AdvisorOpportunity[];
  clients: Client[];
  marketQuotes?: Array<{ symbol: string; name: string; price: number; changePercent: number }>;
  asOfDate?: string;
}

/**
 * Generates the deterministic Daily AI Advisor Brief.
 * Every numeric claim is grounded in structured, deterministic input metrics.
 */
import { realTimeMarket, LiveInstrument } from "../realTimeMarket";

export function generateDailyAdvisorBrief(input: BriefGeneratorInput): AdvisorBrief {
  const asOf = input.asOfDate || new Date().toISOString();
  const dateStr = asOf.split("T")[0];

  const activeActions = input.actions.filter(
    (a) => a.status !== "DONE" && a.status !== "CANCELLED"
  );

  const openCriticalAlerts = activeActions.filter(
    (a) => a.severity === "critical" || a.priority === "URGENT"
  ).length;

  const openHighPriorityTasks = activeActions.filter(
    (a) => a.priority === "HIGH" || a.priority === "URGENT"
  ).length;

  const clientsNeedingReview = new Set(
    activeActions
      .filter((a) => a.type === "PORTFOLIO_REVIEW" || a.type === "REBALANCE_REVIEW" || a.type === "CLIENT_FOLLOWUP")
      .map((a) => a.clientId)
  ).size;

  const goalWarnings = activeActions.filter((a) => a.type === "GOAL_REVIEW").length;
  const availableOpportunities = input.opportunities.filter(o => o.type !== "TAX_HARVESTING");
  const totalClients = input.clients.length;
  const totalHoldings = input.clients.reduce(
    (sum, client) => sum + (Array.isArray(client.portfolio) ? client.portfolio.length : 0),
    0
  );
  const hasPortfolioData = totalClients > 0 && totalHoldings > 0;

  // Grounded Metric Claims for verification
  const groundedClaims: GroundedMetricClaim[] = [
    {
      sourceMetric: "advisor.openCriticalAlerts",
      value: openCriticalAlerts,
      unit: "alerts",
      asOf,
      methodologyVersion: DAILY_BRIEF_METHODOLOGY_VERSION,
    },
    {
      sourceMetric: "advisor.openHighPriorityTasks",
      value: openHighPriorityTasks,
      unit: "tasks",
      asOf,
      methodologyVersion: DAILY_BRIEF_METHODOLOGY_VERSION,
    },
    {
      sourceMetric: "advisor.clientsNeedingReview",
      value: clientsNeedingReview,
      unit: "clients",
      asOf,
      methodologyVersion: DAILY_BRIEF_METHODOLOGY_VERSION,
    },
    {
      sourceMetric: "advisor.goalWarnings",
      value: goalWarnings,
      unit: "goals",
      asOf,
      methodologyVersion: DAILY_BRIEF_METHODOLOGY_VERSION,
    },
  ];

  // Synthesize concise, actionable narrative from deterministic metrics
  let headline = "Desk Operating Normally";
  if (openCriticalAlerts > 0) {
    headline = `${openCriticalAlerts} Critical Alert${openCriticalAlerts > 1 ? "s" : ""} Require Immediate Review Today`;
  } else if (openHighPriorityTasks > 0) {
    headline = `${openHighPriorityTasks} High-Priority Mandates Scheduled For Action`;
  } else if (totalClients === 0) {
    headline = "No Client Portfolios Tracked Yet";
  } else if (totalHoldings === 0) {
    headline = "Portfolio Holdings Needed For Surveillance";
  }

  let summary: string;
  if (totalClients === 0 && activeActions.length === 0) {
    summary = `Portfolio surveillance report for ${dateStr}. No client portfolios tracked yet. Add clients and holdings to activate live portfolio monitoring.`;
  } else if (totalHoldings === 0 && openCriticalAlerts === 0 && clientsNeedingReview === 0) {
    summary = `Portfolio surveillance report for ${dateStr}. ${totalClients} client profile${totalClients === 1 ? "" : "s"} registered with 0 recorded holdings. Add holdings to evaluate portfolio boundaries and milestones.`;
  } else {
    summary = [
      `Portfolio surveillance report for ${dateStr}.`,
      openCriticalAlerts > 0
        ? `${openCriticalAlerts} critical risk ${openCriticalAlerts > 1 ? "breaches" : "breach"} detected across active client portfolios.`
        : hasPortfolioData
          ? `No critical portfolio boundary breaches detected.`
          : `No portfolio holdings recorded yet to check boundary breaches.`,
      clientsNeedingReview > 0
        ? `${clientsNeedingReview} client ${clientsNeedingReview > 1 ? "mandates require" : "mandate requires"} tactical rebalancing or scheduled review.`
        : hasPortfolioData
          ? `All client review schedules are current.`
          : `Add holdings to start scheduled portfolio reviews.`,
    ].join(" ");
  }

  const topPriorityActions = activeActions.slice(0, 3).map((a) => ({
    id: a.id,
    clientName: a.clientName,
    title: a.title,
    reason: a.reason,
    recommendedNextStep: a.recommendedNextStep || "Review portfolio metrics",
  }));

  // Fetch live ticks from realTimeMarketService if not explicitly provided
  let rawQuotes = input.marketQuotes;
  if (!rawQuotes) {
    try {
      const liveMap = realTimeMarket.getQuotes();
      rawQuotes = (Object.values(liveMap) as LiveInstrument[]).map((inst) => ({
        symbol: inst.symbol,
        name: inst.name,
        price: inst.price,
        changePercent: inst.changePercent,
      }));
    } catch {
      rawQuotes = [];
    }
  }

  const marketContext = rawQuotes.slice(0, 4).map((q) => ({
    symbol: q.symbol,
    name: q.name,
    changePct: q.changePercent,
    tone: q.changePercent > 0.3 ? ("bullish" as const) : q.changePercent < -0.3 ? ("bearish" as const) : ("neutral" as const),
  }));

  const clientTrends =
    totalClients === 0 && activeActions.length === 0
      ? [
          "No client portfolios tracked yet.",
          "Add clients, holdings, and goal milestones to evaluate funding trajectories.",
        ]
      : [
          totalClients === 0
            ? "No client portfolios tracked yet."
            : `${clientsNeedingReview} client mandate${clientsNeedingReview !== 1 ? "s" : ""} pending tactical review or rebalancing.`,
          goalWarnings > 0
            ? `${goalWarnings} milestone goal${goalWarnings !== 1 ? "s are" : " is"} currently behind scheduled funding trajectory.`
            : hasPortfolioData
              ? `All active retirement and education milestones are on track.`
              : `No portfolio holdings recorded yet to evaluate milestone funding trajectories.`,
        ];

  const risks: string[] = [];
  activeActions
    .filter((a) => a.sourceEngine === "risk" || a.sourceEngine === "health")
    .slice(0, 3)
    .forEach((a) => risks.push(`${a.clientName}: ${a.title}`));

  const opportunities: string[] = [];
  availableOpportunities.slice(0, 3).forEach((o) => opportunities.push(`${o.clientName}: ${o.title}`));

  return {
    date: dateStr,
    headline,
    summary,
    openCriticalAlerts,
    openHighPriorityTasks,
    clientsNeedingReview,
    goalWarnings,
    taxOpportunities: null,
    priorityActions: topPriorityActions,
    marketContext,
    clientTrends,
    risks,
    opportunities,
    groundedClaims,
    methodologyVersion: DAILY_BRIEF_METHODOLOGY_VERSION,
  };
}
