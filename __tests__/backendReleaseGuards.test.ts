const { createExpiringBuckets, createRateLimiter } = require("../backend/auth/expiringBuckets");
const { validateEnv } = require("../backend/config/env");

test("rate buckets deny at the limit, cap new keys and recover after expiry", () => {
  let now = 100;
  const consume = createRateLimiter({ windowMs: 1000, limit: 2, capacity: 1, clock: () => now });
  expect(consume("a").allowed).toBe(true);
  expect(consume("a").allowed).toBe(true);
  expect(consume("a")).toEqual({ allowed: false, retryAfter: 1 });
  expect(consume("b").allowed).toBe(false);
  now += 1000;
  expect(consume("b").allowed).toBe(true);
});

test("login attempt buckets expire even when the threshold was never reached", () => {
  let now = 1;
  const buckets = createExpiringBuckets({ capacity: 1, sweepIntervalMs: 1, clock: () => now });
  expect(buckets.set("a", { count: 1, expiresAt: 10 })).toBe(true);
  expect(buckets.set("b", { count: 1, expiresAt: 20 })).toBe(false);
  now = 10;
  expect(buckets.get("a")).toBeUndefined();
  expect(buckets.set("b", { count: 1, expiresAt: 20 })).toBe(true);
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
