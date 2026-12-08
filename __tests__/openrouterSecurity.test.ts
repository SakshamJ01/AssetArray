import { OpenRouterProvider } from "../src/services/aiGateway/providers/openrouter";

describe("OpenRouter client security boundary", () => {
  const backendUrl = "https://api.example.test";

  test("streams through the backend with the app session token, never a provider key", async () => {
    const envKey = "EXPO_PUBLIC_OPENROUTER_API_KEY";
    const previousKey = process.env[envKey];
    process.env[envKey] = "synthetic-test-key";
    const encoded = new TextEncoder().encode(
      'data: {"token":"Sample response"}\n\ndata: {"done":true,"model":"openrouter/free"}\n\n'
    );
    let readCount = 0;
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      requestInit = init;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => readCount++ === 0
              ? { done: false, value: encoded }
              : { done: true, value: undefined },
          }),
        },
      } as any;
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as any;
    const onToken = jest.fn();
    const onComplete = jest.fn();
    try {
      await new OpenRouterProvider(backendUrl).streamResponse("Assess risk", "FAST_SUMMARY", {
        clientName: "Private test client",
        rawContextPrompt: "Private test record",
        macroContext: "Private macro note",
        totalAum: 10,
      }, {
        onToken,
        onComplete,
      }, { accessToken: "synthetic-session-token", publicResearchConfirmed: true });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(requestUrl).toBe(`${backendUrl}/api/ai/stream`);
      expect(requestInit?.headers).toMatchObject({ Authorization: "Bearer synthetic-session-token" });
      expect(String(requestInit?.body)).not.toContain("synthetic-test-key");
      expect(JSON.parse(String(requestInit?.body))).toEqual({
        provider: "openrouter", taskType: "FAST_SUMMARY", query: "Assess risk", publicResearchConfirmed: true,
      });
      expect(String(requestInit?.body)).not.toMatch(/Private test client|Private test record|Private macro note/);
      expect(onToken).toHaveBeenCalledWith("Sample response");
      expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ provider: "openrouter" }));
    } finally {
      global.fetch = originalFetch;
      if (previousKey === undefined) delete process.env[envKey];
      else process.env[envKey] = previousKey;
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("uses only the authenticated backend proxy even when a public key variable exists", async () => {
    const envKey = "EXPO_PUBLIC_OPENROUTER_API_KEY";
    const previousKey = process.env[envKey];
    process.env[envKey] = "synthetic-test-key";

    const encoded = new TextEncoder().encode(
      'data: {"token":"partial"}\n\n'
    );
    let readCount = 0;
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      requestInit = init;
      return {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => readCount++ === 0
            ? { done: false, value: encoded }
            : { done: true, value: undefined },
        }),
      },
      } as any;
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as any;
    const provider = new OpenRouterProvider(backendUrl);
    const onToken = jest.fn();
    const onStateChange = jest.fn();

    try {
      await expect(provider.streamResponse("hello", "FAST_SUMMARY", undefined, {
        onToken,
        onStateChange,
        onComplete: jest.fn(),
      }, { accessToken: "synthetic-session-token" })).rejects.toThrow(/completion marker/);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(requestUrl).toBe(`${backendUrl}/api/ai/stream`);
      expect(requestInit?.headers).toMatchObject({
        Authorization: "Bearer synthetic-session-token",
      });
      expect(onToken).toHaveBeenCalledWith("partial");
      expect(onStateChange).toHaveBeenLastCalledWith("FAILED", expect.stringMatching(/completion marker/));
    } finally {
      global.fetch = originalFetch;
      if (previousKey === undefined) delete process.env[envKey];
      else process.env[envKey] = previousKey;
    }
  });
});
