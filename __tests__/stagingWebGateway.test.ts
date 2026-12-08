import { googleOrigins, readStagingGateway } from "../src/services/publicWebOrigins";

const web = "https://web.staging.example.test";
const api = "https://api.staging.example.test";

test("staging requires a valid pair of isolated HTTPS origins", () => {
  expect(readStagingGateway(web, api)).toEqual({ webOrigin: web, apiOrigin: api });
  expect(() => readStagingGateway(web)).toThrow(/its own explicit HTTPS/);
  expect(() => readStagingGateway(web, "https://assetarray.onrender.com")).toThrow(/its own explicit HTTPS/);
  expect(() => readStagingGateway(web, api + "/proxy")).toThrow(/its own explicit HTTPS/);
});

test("a staging build pins both ends and refuses to send credentials to production or an alternate gateway", () => {
  const env = process.env;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  process.env = { ...env, EXPO_PUBLIC_ASSETARRAY_STAGING_WEB: web, EXPO_PUBLIC_ASSETARRAY_STAGING_API: api };
  const location = { origin: web };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location } });
  try {
    jest.isolateModules(() => {
      const { normalizeBackendEndpoint, DEFAULT_BACKEND_ENDPOINT } = require("../src/services/backendEndpoint");
      expect(DEFAULT_BACKEND_ENDPOINT).toBe(api);
      expect(normalizeBackendEndpoint(api, true)).toBe(api);
      expect(() => normalizeBackendEndpoint("https://assetarray.onrender.com", true)).toThrow(/configured web origin/);
      location.origin = "https://other-preview.example.test";
      expect(() => normalizeBackendEndpoint(api, true)).toThrow(/configured web origin/);
    });
  } finally {
    process.env = env;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("Google sign-in origins distinguish exact schemes and localhost ports and reject wildcards", () => {
  expect(googleOrigins(undefined)).toContain("https://asset-array.web.app");
  expect(googleOrigins(undefined)).not.toContain("http://localhost:39359");
  expect(googleOrigins("http://localhost:8081,*,http://app.example.test,https://other.example.test/path," + web))
    .toEqual(["http://localhost:8081", web]);
  expect(googleOrigins("")).toEqual([]);
});
