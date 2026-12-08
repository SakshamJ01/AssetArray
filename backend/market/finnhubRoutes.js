const express = require("express");

const FINNHUB_ROOT = "https://finnhub.io/api/v1";
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const SYMBOL = /^[A-Z0-9][A-Z0-9.-]{0,19}$/;

async function readBoundedJson(response) {
  if (Number(response.headers.get("content-length")) > MAX_BODY_BYTES || !response.body) {
    throw new Error("Invalid provider response size.");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) throw new Error("Provider response too large.");
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function createFinnhubRouter({ key, takeBudget, fetcher = fetch, clock = Date.now }) {
  const router = express.Router();
  const ttlCache = new Map();
  const pending = new Map();

  async function request(path, query) {
    const budget = await takeBudget();
    if (!budget.allowed) throw Object.assign(new Error("Market provider rate limit reached."), {
      status: 429, retryAfter: budget.retryAfter,
    });
    const url = new URL(FINNHUB_ROOT + path);
    url.search = new URLSearchParams(query).toString();
    const response = await fetcher(url, {
      headers: { "X-Finnhub-Token": key, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 429) throw Object.assign(new Error("Market provider rate limit reached."), {
      status: 429, retryAfter: 60,
    });
    if (!response.ok) throw Object.assign(new Error("Market data is unavailable."), { status: 503 });
    return readBoundedJson(response);
  }

  async function cached(id, ttl, loader) {
    const hit = ttlCache.get(id);
    if (hit?.expiresAt > clock()) return hit.value;
    if (pending.has(id)) return pending.get(id);
    if (pending.size >= 20) throw Object.assign(new Error("Market data is busy."), { status: 503 });
    const task = Promise.resolve().then(loader).then(value => {
      ttlCache.delete(id);
      if (ttlCache.size >= 250) ttlCache.delete(ttlCache.keys().next().value);
      ttlCache.set(id, { value, expiresAt: clock() + ttl });
      return value;
    }).finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  }

  async function hasUsdListing(symbol) {
    const listings = await cached("reference:US:USD", 24 * 60 * 60_000, async () => {
      const rows = await request("/stock/symbol", { exchange: "US", currency: "USD" });
      if (!Array.isArray(rows)) throw new Error("Invalid symbol reference data.");
      return new Set(rows.filter(row => row?.currency === "USD" && SYMBOL.test(row.symbol))
        .map(row => row.symbol));
    });
    return listings.has(symbol);
  }

  function serve(loader) {
    return async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (!key) return res.status(503).json({ error: "Market data is not configured." });
      const symbol = req.query.symbol;
      if (typeof symbol !== "string" || !SYMBOL.test(symbol)) {
        return res.status(400).json({ error: "Invalid market symbol." });
      }
      try {
        const result = await loader(symbol, req.query);
        return result === null
          ? res.status(404).json({ error: "No verified market data is available for this symbol." })
          : res.json(result);
      } catch (error) {
        if (error.retryAfter) res.setHeader("Retry-After", String(error.retryAfter));
        return res.status(error.status || 503).json({ error: error.status ? error.message : "Market data is unavailable." });
      }
    };
  }

  router.get("/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ finnhubConfigured: Boolean(key) });
  });

  router.get("/quote", serve(async symbol => {
    if (!await hasUsdListing(symbol)) return null;
    return cached("quote:" + symbol, 30_000, async () => {
      const quote = await request("/quote", { symbol });
      const lastUpdated = quote?.t * 1000;
      if (!Number.isFinite(quote?.c) || quote.c <= 0 || !Number.isSafeInteger(quote?.t) ||
          lastUpdated <= 0 || lastUpdated > clock() + 60_000) return null;
      return { symbol, price: quote.c, lastUpdated, currency: "USD", source: "FINNHUB" };
    });
  }));

  router.get("/history", serve(async (symbol, query) => {
    const days = query.days === undefined ? 30 : Number(query.days);
    if (!Number.isInteger(days) || days < 1 || days > 90 || Array.isArray(query.days)) {
      throw Object.assign(new Error("History requires 1 to 90 days."), { status: 400 });
    }
    if (!await hasUsdListing(symbol)) return null;
    return cached("history:" + symbol + ":" + days, 5 * 60_000, async () => {
      const to = Math.floor(clock() / 1000);
      const from = to - days * 86400;
      const data = await request("/stock/candle", { symbol, resolution: "D", from, to });
      if (data?.s !== "ok" || !Array.isArray(data.c) || !Array.isArray(data.t)) return [];
      return data.c.slice(0, 100).flatMap((close, i) => {
        const seconds = data.t[i];
        if (!Number.isFinite(close) || close <= 0 || !Number.isSafeInteger(seconds) ||
            seconds < from || seconds > to) return [];
        const timestamp = seconds * 1000;
        const volume = data.v?.[i];
        return [{ timestamp, date: new Date(timestamp).toISOString().slice(0, 10), close,
          ...(Number.isFinite(volume) && volume >= 0 ? { volume } : {}) }];
      }).sort((a, b) => a.timestamp - b.timestamp);
    });
  }));

  return router;
}

module.exports = { createFinnhubRouter };
