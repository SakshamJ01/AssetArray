import type { AiResearchResult } from "./secureSync";
import { CurrencyCode, formatWealthAmount } from "./currency";

export interface PortfolioHoldingInput {
  assetName: string;
  assetClass: string;
  ticker?: string;
  quantity?: string;
  investedValue?: string;
  currentValue?: string;
  targetWeight?: string;
}

export interface ClientInput {
  id: string;
  name: string;
  category: string;
  priority: string;
  city?: string;
  riskProfile?: string;
  allocation?: string;
  notes?: string;
  portfolio?: PortfolioHoldingInput[];
}

export interface ClientAiRecommendation {
  analysis: AiResearchResult;
  whatsappDraft: string;
  emailDraft: string;
  rebalanceActions: string[];
}

export function analyzeClientPortfolioLocally(client: ClientInput, currencyCode: CurrencyCode = "INR"): ClientAiRecommendation {
  const holdings = client.portfolio ?? [];
  const values = holdings.map(holding => {
    const value = holding.currentValue?.trim();
    return value && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  });
  const complete = values.length > 0 && values.every(value => value !== null);
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const portfolioValue = complete ? formatWealthAmount(total, currencyCode) : "Unavailable";

  return {
    analysis: {
      summary: complete
        ? "On-device review of " + holdings.length + " recorded holdings. Portfolio value is " + portfolioValue + "."
        : "On-device review. Portfolio value is unavailable until all holdings have a recorded value.",
      opportunities: [],
      risks: [],
      sentiment: "Neutral",
      shortTermOutlook: "Unavailable",
      longTermOutlook: "Unavailable",
    },
    whatsappDraft: "Hi " + client.name + ", I'd like to schedule a review of your portfolio and confirm any changes to your goals.",
    emailDraft: "Subject: Portfolio review\n\nDear " + client.name +
      ",\n\nI'd like to schedule a review of your portfolio and confirm any changes to your goals. Please let me know a convenient time.",
    rebalanceActions: [],
  };
}
