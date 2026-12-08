import { summarizePortfolioReview } from "../backend/portfolios/portfolioReview";

test("reconciles independent currency totals exactly and keeps cash separate", () => {
  expect(summarizePortfolioReview([
    {
      currency: "INR",
      cashBalance: "100.05",
      holdings: [
        { currentValue: "0.10", investedValue: "0" },
        { currency: "INR", currentValue: 0.2, investedValue: "0.25" },
      ],
    },
    {
      currency: "USD",
      cashBalance: 0,
      holdings: [
        { currency: "USD", currentValue: 1e-7, investedValue: 0 },
        { currency: "USD", currentValue: "-0.0000001", investedValue: 0 },
      ],
    },
  ])).toEqual({
    unknownCurrencyHoldingCount: 0,
    cashWithoutCurrency: false,
    currencies: [
      { currency: "INR", holdingCount: 2, current: "0.3", invested: "0.25", cash: "100.05" },
      { currency: "USD", holdingCount: 2, current: "0", invested: "0", cash: "0" },
    ],
  });
});

test("withholds missing and invalid amounts without inventing a currency or zero", () => {
  expect(summarizePortfolioReview([
    {
      currency: "INR",
      cashBalance: null,
      holdings: [
        { currency: "USD", currentValue: 0, investedValue: "1oops" },
        { currency: "USD", currentValue: " ", investedValue: "1" },
        { currentValue: "12000", investedValue: 0 },
      ],
    },
    { cashBalance: 4, holdings: [{ currentValue: "0", investedValue: "0" }] },
  ])).toEqual({
    unknownCurrencyHoldingCount: 2,
    cashWithoutCurrency: true,
    currencies: [
      { currency: "INR", holdingCount: 0, current: "0", invested: "0", cash: null },
      { currency: "USD", holdingCount: 2, current: null, invested: null, cash: "0" },
    ],
  });
});
