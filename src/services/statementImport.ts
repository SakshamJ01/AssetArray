import type { AssetClass } from "../types/wealth";
import { sanitizePii } from "./statementParser";

export const STATEMENT_ASSET_CLASSES: AssetClass[] = ["Stocks", "Bonds", "Mutual Funds", "Cash", "Alternatives"];
export const MAX_STATEMENT_LENGTH = 256_000;

export type ImportTarget = { id: string; clientId: string; clientName: string; currency: string | null; version: number };
export type StatementRow = {
  ticker: string;
  assetName: string;
  quantity: string;
  currentValue: string;
  investedValue: string;
  currency: string;
  assetClass: string;
  acquisitionDate?: string;
};
export type ImportHistory = {
  jobId: string;
  status: "FAILED" | "PENDING_REVIEW" | "COMPLETED";
  startedAt: string;
  recordCounts: { totalRaw: number; accepted: number; rejected: number; unmapped: number };
};
export type ImportPreview = ImportHistory & {
  portfolioId: string;
  expectedVersion: number;
  records: { ticker: string; assetName: string; quantity: number; currentValue: number; currency: string }[];
  errors: { line: number; code: string }[];
  addedCount?: number;
  updatedCount?: number;
  skippedCount?: number;
  committedVersion?: number;
};
export type ImportResolution = "KEEP_EXISTING" | "USE_STATEMENT_VALUES";
type HoldingValues = { quantity?: number | null; currentValue?: number | null; investedValue?: number | null };
export type ImportDiscrepancy = {
  discrepancyId: string;
  entity: { symbol: string };
  status: "OPEN" | "RESOLVED";
  expected: HoldingValues;
  observed: HoldingValues;
  resolution?: ImportResolution;
  replaceTargetId?: string;
  replacementBlockedReason?: string;
};

function readCsv(text: string) {
  const source = text.replace(/^\uFEFF/, "");
  const delimiter = source.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const flushCell = () => { row.push(cell.trim()); cell = ""; closed = false; };
  const flushRow = () => {
    flushCell();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  for (let index = 0; index < source.length; index++) {
    const value = source[index];
    if (quoted) {
      if (value === '"' && source[index + 1] === '"') { cell += '"'; index++; }
      else if (value === '"') { quoted = false; closed = true; }
      else cell += value;
    } else if (value === delimiter) flushCell();
    else if (value === "\n" || value === "\r") {
      if (value === "\r" && source[index + 1] === "\n") index++;
      flushRow();
    } else if (closed) {
      if (value !== " ") throw new Error("Unexpected text after a quoted field.");
    } else if (value === '"') {
      if (cell.trim()) throw new Error("A CSV quote appears inside an unquoted field.");
      cell = "";
      quoted = true;
    } else cell += value;
  }
  if (quoted) throw new Error("A quoted field is missing its closing quote.");
  flushRow();
  return rows;
}

function decimalProduct(quantity: string, unitPrice: string, row: number) {
  const normalize = (input: string) => {
    if (input.length > 30 || !/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/.test(input)) {
      throw new Error(`Row ${row}: quantity and unit prices must be valid nonnegative decimals.`);
    }
    const [whole, fraction = ""] = input.replace(/,/g, "").split(".");
    return { digits: BigInt(whole + fraction), scale: fraction.length };
  };
  const left = normalize(quantity);
  const right = normalize(unitPrice);
  const scale = left.scale + right.scale;
  const digits = (left.digits * right.digits).toString().padStart(scale + 1, "0");
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}

const classAliases: Record<string, AssetClass> = {
  equity: "Stocks", stocks: "Stocks", bonds: "Bonds", debt: "Bonds", fixedincome: "Bonds",
  mutualfund: "Mutual Funds", mutualfunds: "Mutual Funds", cash: "Cash", commodities: "Alternatives",
  alternatives: "Alternatives",
};

export function mapStatementCsv(text: string, target: {
  currency: string; fallbackAssetClass?: AssetClass; assumePortfolioCurrency: boolean;
}): StatementRow[] {
  if (!text.trim() || text.length > MAX_STATEMENT_LENGTH) throw new Error("Enter a CSV or TSV statement of up to 256,000 characters.");
  const [headers, ...rows] = readCsv(text);
  if (!headers || rows.length < 1 || rows.length > 500) throw new Error("A statement must contain 1 to 500 holding rows.");
  const labels = headers.map(value => value.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const col = (...aliases: string[]) => {
    const matches = labels.flatMap((value, index) => aliases.includes(value) ? [index] : []);
    if (matches.length > 1) throw new Error(`More than one column maps to ${aliases[0]}.`);
    return matches[0] ?? -1;
  };
  const ticker = col("ticker", "symbol", "isin", "scrip", "code");
  const name = col("assetname", "securityname", "instrument", "name", "companyname", "stockname", "schemename");
  const quantity = col("quantity", "qty", "units", "unitsheld", "shares", "balance");
  const current = col("currentvalue", "marketvalue", "holdingvalue", "totalcurrentvalue", "totalvalue");
  const invested = col("investedvalue", "investedamount", "invested");
  const currentPrice = col("ltp", "currentprice", "currentmarketprice", "lastprice", "currentnav", "nav");
  const buyPrice = col("avgprice", "buyprice", "avgbuyprice", "averagecost", "costbasis", "purchasenav");
  const currency = col("currency", "currencycode");
  const assetClass = col("assetclass", "securitytype", "type");
  const acquisitionDate = col("acquisitiondate", "acquiredat", "purchasedate");

  if (ticker < 0 || name < 0 || quantity < 0 || (current < 0 && currentPrice < 0) || (invested < 0 && buyPrice < 0)) {
    throw new Error("Include a ticker, security name, quantity, and both current and invested values or their unit prices.");
  }
  if (assetClass < 0 && !target.fallbackAssetClass) throw new Error("Choose an asset class for statements without an asset class column.");
  if (currency < 0 && !target.assumePortfolioCurrency) throw new Error("Confirm the statement currency before continuing.");
  return rows.map((row, index) => {
    const line = index + 2;
    if (row.length !== headers.length) throw new Error(`Row ${line} has a different number of columns from the header.`);
    const rowCurrency = currency >= 0 ? row[currency].toUpperCase() : target.currency;
    const suppliedClass = assetClass >= 0 ? row[assetClass].toLowerCase().replace(/[^a-z]/g, "") : "";
    const date = acquisitionDate >= 0 ? row[acquisitionDate] : "";
    const mappedClass = assetClass >= 0
      ? Object.hasOwn(classAliases, suppliedClass) ? classAliases[suppliedClass] : ""
      : target.fallbackAssetClass ?? "";
    return {
      ticker: sanitizePii(row[ticker]).sanitized,
      assetName: sanitizePii(row[name]).sanitized,
      quantity: row[quantity],
      currentValue: current >= 0 ? row[current] : decimalProduct(row[quantity], row[currentPrice], line),
      investedValue: invested >= 0 ? row[invested] : decimalProduct(row[quantity], row[buyPrice], line),
      currency: rowCurrency, assetClass: mappedClass,
      ...(date ? { acquisitionDate: date } : {}),
    };
  });
}
