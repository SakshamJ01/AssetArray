interface ReviewHolding {
  currency?: string | null;
  currentValue?: number | string | null;
  investedValue?: number | string | null;
}

export interface PortfolioReviewCurrency {
  currency: string;
  holdingCount: number;
  current: string | null;
  invested: string | null;
  cash: string | null;
}

export interface PortfolioReviewSummary {
  unknownCurrencyHoldingCount: number;
  cashWithoutCurrency: boolean;
  currencies: PortfolioReviewCurrency[];
}

export function summarizePortfolioReview(portfolios: readonly {
  currency?: string | null;
  holdings?: readonly ReviewHolding[];
  cashBalance?: number | string | null;
}[]): PortfolioReviewSummary;
