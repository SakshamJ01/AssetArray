import { normalizeBackendEndpoint, DEFAULT_BACKEND_ENDPOINT } from "../src/services/backendEndpoint";
import { fetchBackendStream } from "../src/services/aiGateway/providers/backendStream";

describe("Backend endpoint credential boundary", () => {
  test("production accepts only the approved HTTPS origin", () => {
    expect(normalizeBackendEndpoint(DEFAULT_BACKEND_ENDPOINT, true)).toBe(DEFAULT_BACKEND_ENDPOINT);
    expect(normalizeBackendEndpoint(`${DEFAULT_BACKEND_ENDPOINT}/`, true)).toBe(DEFAULT_BACKEND_ENDPOINT);
    expect(() => normalizeBackendEndpoint("http://assetarray.onrender.com", true)).toThrow(/approved AssetArray backend/);
    expect(() => normalizeBackendEndpoint("https://assetarray.onrender.com.attacker.test", true)).toThrow(/approved AssetArray backend/);
    expect(() => normalizeBackendEndpoint("https://assetarray.onrender.com/proxy", true)).toThrow(/approved AssetArray backend/);
  });

  test("rejects URL credentials, query strings, and fragments", () => {
    expect(() => normalizeBackendEndpoint("https://user:pass@assetarray.onrender.com", true)).toThrow(/cannot contain credentials/);
    expect(() => normalizeBackendEndpoint("https://assetarray.onrender.com?next=evil", true)).toThrow(/cannot contain credentials/);
    expect(() => normalizeBackendEndpoint("https://assetarray.onrender.com#token", true)).toThrow(/cannot contain credentials/);
  });

  test("development permits HTTP localhost and configured staging endpoints", () => {
    expect(normalizeBackendEndpoint("http://127.0.0.1:4000", false)).toBe("http://127.0.0.1:4000");
    expect(normalizeBackendEndpoint("https://staging.example.test/api", false)).toBe("https://staging.example.test/api");
  });

  test("AI proxy refuses an unapproved production destination before attaching a session token", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    process.env.NODE_ENV = "production";
    global.fetch = fetchMock as any;
    try {
      await expect(fetchBackendStream({
        backendUrl: DEFAULT_BACKEND_ENDPOINT,
        endpoint: "https://attacker.example.test",
        accessToken: "synthetic-session-token",
        body: { query: "synthetic" },
      })).rejects.toThrow(/approved AssetArray backend/);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      if (previousNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });
});
