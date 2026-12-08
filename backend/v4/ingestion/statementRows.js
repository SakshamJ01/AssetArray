const { createHash } = require("node:crypto");

const ASSET_CLASSES = new Set(["Stocks", "Bonds", "Mutual Funds", "Cash", "Alternatives"]);
const ROW_FIELDS = ["ticker", "assetName", "quantity", "currentValue", "investedValue", "currency", "assetClass", "acquisitionDate"];

function nonnegativeNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  // Accept an ungrouped decimal or a correctly grouped Western or Indian decimal.
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/.test(text)) return null;
  const parsed = Number(text.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function parseStatementRows(rawInput, currency) {
  const errors = [];
  const records = [];
  const tickers = new Set();
  rawInput.forEach((row, index) => {
    const line = index + 1;
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push({ line, code: "INVALID_ROW" });
      return;
    }
    if (Object.keys(row).some(field => !ROW_FIELDS.includes(field))) {
      errors.push({ line, code: "UNMAPPED_FIELDS" });
      return;
    }
    const ticker = typeof row.ticker === "string" ? row.ticker.trim().toUpperCase() : "";
    const assetName = typeof row.assetName === "string" ? row.assetName.trim() : "";
    const quantity = nonnegativeNumber(row.quantity);
    const currentValue = nonnegativeNumber(row.currentValue);
    const investedValue = nonnegativeNumber(row.investedValue);
    const date = row.acquisitionDate;
    const validDate = date == null || (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date);
    if (!/^[A-Z0-9][A-Z0-9.&_-]{0,23}$/.test(ticker) || !assetName || assetName.length > 250 ||
        quantity === null || currentValue === null || investedValue === null ||
        Math.max(quantity, currentValue, investedValue) > Number.MAX_SAFE_INTEGER ||
        row.currency !== currency || !ASSET_CLASSES.has(row.assetClass) || !validDate) {
      errors.push({ line, code: "INVALID_HOLDING" });
      return;
    }
    if (tickers.has(ticker)) {
      errors.push({ line, code: "DUPLICATE_TICKER" });
      return;
    }
    tickers.add(ticker);
    records.push({ ticker, assetName, quantity, currentValue, investedValue, currency, assetClass: row.assetClass,
      ...(date ? { acquisitionDate: date } : {}),
    });
  });
  return { records, errors };
}

function statementFingerprint({ rawInput, portfolioId, expectedVersion, sourceType }) {
  const payload = rawInput.map(row => row && typeof row === "object" && !Array.isArray(row)
    ? [ROW_FIELDS.map(field => row[field] ?? null), Object.keys(row).filter(field => !ROW_FIELDS.includes(field)).sort()]
    : row);
  return createHash("sha256").update(JSON.stringify([portfolioId, expectedVersion, sourceType, payload])).digest("hex");
}

module.exports = { parseStatementRows, statementFingerprint };
