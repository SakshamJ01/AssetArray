const { parseStatementRows, statementFingerprint } = require("../backend/v4/ingestion/statementRows");

const row = {
  ticker: "ACME", assetName: "Synthetic Equity", quantity: "0", currentValue: "12,34,567.50",
  investedValue: "1,000.10", currency: "INR", assetClass: "Stocks", acquisitionDate: "2024-02-29",
};

test("statement rows preserve zero and accept valid Indian and Western grouping", () => {
  expect(parseStatementRows([row], "INR")).toEqual({
    records: [{ ...row, quantity: 0, currentValue: 1234567.5, investedValue: 1000.1 }],
    errors: [],
  });
});

test("malformed values and dates, wrong currencies, and duplicate tickers are not accepted", () => {
  const result = parseStatementRows([
    row,
    { ...row, ticker: " acme " },
    { ...row, ticker: "NUM", currentValue: "1,2,34" },
    { ...row, ticker: "NEG", quantity: -1 },
    { ...row, ticker: "DATE", acquisitionDate: "2025-02-29" },
    { ...row, ticker: "FX", currency: "USD" },
    { ...row, ticker: "EMPTY", investedValue: "" },
    { ...row, ticker: "EXTRA", ignoredField: "Unexpected source field" },
    "not a row",
  ], "INR");
  expect(result.records).toHaveLength(1);
  expect(result.errors.map((issue: { code: string }) => issue.code)).toEqual([
    "DUPLICATE_TICKER", "INVALID_HOLDING", "INVALID_HOLDING", "INVALID_HOLDING", "INVALID_HOLDING",
    "INVALID_HOLDING", "UNMAPPED_FIELDS", "INVALID_ROW",
  ]);
});

test("fingerprint is stable under field ordering and bound to portfolio revision", () => {
  const input = { rawInput: [row], portfolioId: "portfolio-a", expectedVersion: 1, sourceType: "BROKER_CSV" };
  const reordered = Object.fromEntries(Object.entries(row).reverse());
  expect(statementFingerprint({ ...input, rawInput: [reordered] })).toBe(statementFingerprint(input));
  expect(statementFingerprint({ ...input, expectedVersion: 2 })).not.toBe(statementFingerprint(input));
});
