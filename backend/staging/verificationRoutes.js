const express = require("express");
const { safeEqual } = require("../auth/crypto");

const probeKeyPattern = /^[a-f0-9]{64}$/;
const probeWindowMs = 300_000;

function createStagingVerificationRouter({ key, release, getClientIp, consumeSharedRate }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!probeKeyPattern.test(key) || !safeEqual(req.get("X-AssetArray-Staging-Key"), key)) {
      return res.status(404).end();
    }
    next();
  });
  router.get("/verification", (_req, res) => res.json({ commit: release.commit }));
  router.get("/proxy/:runId", async (req, res) => {
    if (!/^[a-f0-9]{32}$/.test(req.params.runId)) return res.status(400).end();
    try {
      const rate = await consumeSharedRate({
        namespace: "staging-proxy-check", key: [req.params.runId, getClientIp(req)],
        windowMs: probeWindowMs, limit: 2,
      });
      res.set("X-AssetArray-Probe-Window-End", String(rate.windowEnd));
      if (!rate.allowed) res.set("Retry-After", String(rate.retryAfter));
      return res.status(rate.allowed ? 204 : 429).end();
    } catch {
      return res.status(503).end();
    }
  });
  return router;
}

module.exports = { createStagingVerificationRouter, probeKeyPattern };
