const { loadConfig, verifyProxySecond } = require("../scripts/verify-staging");

const env = {
  ASSETARRAY_STAGING_WEB: "https://staging-web.example.invalid",
  ASSETARRAY_STAGING_API_A: "https://staging-a.example.invalid",
  ASSETARRAY_STAGING_API_B: "https://staging-b.example.invalid",
  ASSETARRAY_STAGING_COMMIT: "a".repeat(40),
  ASSETARRAY_STAGING_PROBE_KEY: "b".repeat(64),
};

test("staging configuration requires isolated origins and a valid probe key before requests", () => {
  expect(loadConfig(env)).toMatchObject({ commit: env.ASSETARRAY_STAGING_COMMIT });
  expect(() => loadConfig({ ...env, ASSETARRAY_STAGING_WEB: "https://asset-array.web.app" })).toThrow(/isolated staging/);
  expect(() => loadConfig({ ...env, ASSETARRAY_STAGING_API_B: env.ASSETARRAY_STAGING_API_A })).toThrow(/separately addressable/);
  expect(() => loadConfig({ ...env, ASSETARRAY_STAGING_PROBE_KEY: "malformed" })).toThrow(/hexadecimal/);
});

test("a second-network check rejects an expired first-network window before making requests", async () => {
  await expect(verifyProxySecond(loadConfig(env), { runId: "f".repeat(32), windowEnd: Date.now() - 1 }))
    .rejects.toThrow(/unexpired/);
});
