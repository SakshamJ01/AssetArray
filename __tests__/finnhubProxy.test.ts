import { createBackendMarketClient } from "../src/services/secureSync";
const { createFinnhubRouter } = require("../backend/market/finnhubRoutes");

const now = Date.parse("2026-12-08T14:00:00.000Z");
const seconds = Math.floor(now / 1000);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

async function invoke(router: any, path: string, query: Record<string, unknown> = {}) {
  const result: { status: number; body?: any; headers: Record<string, string> } = { status: 200, headers: {} };
  const route = router.stack.find((entry: any) => entry.route?.path === path);
  await route.route.stack[0].handle({ query }, {
    status(status: number) { result.status = status; return this; },
    json(body: unknown) { result.body = body; return this; },
    setHeader(name: string, value: string) { result.headers[name] = value; },
  });
  return result;
}

test("proxy uses a server-only header and verifies price currency and quote time", async () => {
  const fetcher = jest.fn(async (url: URL, _options: RequestInit) => {
    if (url.pathname.endsWith("/stock/symbol")) return json([{ symbol: "AAPL", currency: "USD" }]);
    return json({ c: 123.45, t: seconds - 30 });
  });
  const router = createFinnhubRouter({ key: "synthetic-finnhub-token", takeBudget: async () => ({ allowed: true }),
    clock: () => now, fetcher });
  const [first, second] = await Promise.all([
    invoke(router, "/quote", { symbol: "AAPL" }), invoke(router, "/quote", { symbol: "AAPL" }),
  ]);
  expect(first.body).toEqual({ symbol: "AAPL", price: 123.45, lastUpdated: now - 30000, currency: "USD", source: "FINNHUB" });
  expect(second.body).toEqual(first.body);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0][0].searchParams.get("token")).toBeNull();
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    redirect: "error", headers: { "X-Finnhub-Token": "synthetic-finnhub-token" },
  });
  expect((await invoke(router, "/quote", { symbol: "UNKNOWN" })).status).toBe(404);
  expect((await invoke(router, "/quote", { symbol: ["AAPL", "MSFT"] })).status).toBe(400);
});

test("proxy reports budget exhaustion without making a provider request", async () => {
  const fetcher = jest.fn();
  const router = createFinnhubRouter({ key: "synthetic-finnhub-token", fetcher, clock: () => now,
    takeBudget: async () => ({ allowed: false, retryAfter: 9 }) });
  const result = await invoke(router, "/quote", { symbol: "AAPL" });
  expect(result.status).toBe(429);
  expect(result.headers["Retry-After"]).toBe("9");
  expect(fetcher).not.toHaveBeenCalled();
});

test("client uses its backend access token rather than a provider credential", async () => {
  const mock = jest.spyOn(global, "fetch").mockResolvedValue(json({
    symbol: "AAPL", price: 123, currency: "USD", lastUpdated: now, source: "FINNHUB",
  }));
  try {
    const market = createBackendMarketClient({ endpoint: "https://assetarray.onrender.com", accessToken: "synthetic-session" });
    expect(await market.quote("AAPL")).toMatchObject({ symbol: "AAPL", source: "FINNHUB" });
    const [url, options] = mock.mock.calls[0];
    expect(url).toBe("https://assetarray.onrender.com/api/market/quote?symbol=AAPL");
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer synthetic-session");
    expect(new Headers(options?.headers).get("X-Finnhub-Token")).toBeNull();
  } finally {
    mock.mockRestore();
  }
});
