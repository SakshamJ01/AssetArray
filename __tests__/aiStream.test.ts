import { streamAiResponse } from "../src/services/aiStream";

describe("AI Streaming Proxy & Grounded RAG Client", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn((_url, options: any) => {
      const body = JSON.parse(options?.body || "{}");
      const clientName = body.clientContext?.name || "Client Mandate";
      const encoder = new TextEncoder();
      const chunks = [
        `data: {"token": "Executive brief for "}\n\n`,
        `data: {"token": "${clientName}. "}\n\n`,
        `data: {"token": "Equity market context. "}\n\n`,
        `data: {"token": "Attribution alpha model result. "}\n\n`,
        `data: {"done": true, "model": "gemini-2.5-flash", "groundedAt": "2026-09-05T20:00:00.000Z"}\n\n`,
      ];
      let i = 0;
      return Promise.resolve({
        ok: true,
        body: {
          getReader() {
            return {
              read() {
                if (i < chunks.length) {
                  return Promise.resolve({ done: false, value: encoder.encode(chunks[i++]) });
                }
                return Promise.resolve({ done: true, value: undefined });
              },
            };
          },
        },
      } as any);
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("answers a local greeting without treating it as a provider outage", async () => {
    const onToken = jest.fn();
    const onStateChange = jest.fn();
    await streamAiResponse({ query: "hie", onToken, onStateChange });
    const reply = onToken.mock.calls.map(([token]) => token).join("");
    expect(reply).toMatch(/^Hi!/);
    expect(reply).not.toMatch(/offline|portfolio value/i);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(onStateChange.mock.calls.map(([state]) => state)).not.toContain("UNAVAILABLE");
  });

  it("streams tokens asynchronously with typewriter behavior", async () => {
    const tokens: string[] = [];
    let completedModel = "";

    await new Promise<void>((resolve) => {
      streamAiResponse({
        query: "What factors influence equity markets?",
        publicProvider: "gemini",
        taskType: "briefing",
        context: {
          clientName: "Alpha Capital Mandate",
          totalAum: 3500000,
          healthScore: 88,
          criticalAlertsCount: 0,
        },
        onToken: (t) => {
          tokens.push(t);
        },
        onComplete: (meta) => {
          completedModel = meta.model;
          resolve();
        },
      });
    });

    expect(tokens.length).toBeGreaterThanOrEqual(4);
    const fullText = tokens.join("");
    expect(fullText).toContain("Client Mandate");
    expect(fullText).not.toContain("Alpha Capital Mandate");
    expect(completedModel).toBe("gemini-2.5-flash");
  });

  it("marks tax analytics unavailable without requesting an AI provider", async () => {
    const onToken = jest.fn();
    const onError = jest.fn();
    await streamAiResponse({
      query: "Review tax harvesting opportunities under Section 70/74",
      taskType: "tax_analytics",
      onToken,
      onError,
    });
    expect(onToken).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining("unavailable pending review"),
    }));
  });

  it("handles portfolio attribution requests with Brinson-Fachler grounding", async () => {
    const tokens: string[] = [];

    await new Promise<void>((resolve) => {
      streamAiResponse({
        query: "Explain active alpha attribution",
        publicProvider: "gemini",
        taskType: "portfolio_attribution",
        context: {
          clientName: "Siddharth Verma",
          totalAum: 1200000,
          topHoldings: ["AAPL (25%)", "NVDA (18%)"],
        },
        onToken: (t) => {
          tokens.push(t);
        },
        onComplete: () => {
          resolve();
        },
      });
    });

    const text = tokens.join("");
    expect(text).toContain("Attribution");
    expect(text).toContain("Client Mandate");
    expect(text).not.toContain("Siddharth Verma");
  });
});
