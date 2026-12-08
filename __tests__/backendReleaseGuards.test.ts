const { createSharedRateLimiter } = require("../backend/auth/sharedRateLimiter");
const { validateEnv } = require("../backend/config/env");

test("shared rate buckets use the same hashed key for replicas and a new key after expiry", async () => {
  let now = 100;
  const findOneAndUpdate = jest.fn().mockResolvedValueOnce({ count: 1 })
    .mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 1 });
  const setup = { getCollection: () => ({ findOneAndUpdate }), secret: "synthetic", clock: () => now };
  const input = { namespace: "requests", key: "127.0.0.1", windowMs: 1000, limit: 1 };
  expect((await createSharedRateLimiter(setup)(input)).allowed).toBe(true);
  expect(await createSharedRateLimiter(setup)(input)).toEqual({ allowed: false, retryAfter: 1 });
  expect(findOneAndUpdate.mock.calls[1][0]).toEqual(findOneAndUpdate.mock.calls[0][0]);
  expect(JSON.stringify(findOneAndUpdate.mock.calls[0][0])).not.toContain(input.key);
  now += 1000;
  expect((await createSharedRateLimiter(setup)(input)).allowed).toBe(true);
  expect(findOneAndUpdate.mock.calls[2][0]).not.toEqual(findOneAndUpdate.mock.calls[0][0]);
});

test("production requires distinct signing secrets and enabled authentication", () => {
  const saved = process.env;
  try {
    process.env = {
      ...saved, NODE_ENV: "production", AUTH_REQUIRED: "false",
      TOKEN_SECRET: "t".repeat(40), REFRESH_SECRET: "t".repeat(40),
      MONGO_URI: "mongodb://127.0.0.1:27017",
      CORS_ORIGIN: "https://example.invalid", ADMIN_PASSWORD: "synthetic-test-password",
    };
    expect(validateEnv().errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/cannot be disabled/), expect.stringMatching(/must be distinct/),
    ]));
    process.env.AUTH_REQUIRED = "true";
    process.env.REFRESH_SECRET = "r".repeat(40);
    expect(validateEnv().isValid).toBe(true);
  } finally {
    process.env = saved;
  }
});
