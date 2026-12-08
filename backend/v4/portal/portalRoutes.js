/**
 * Investor portal endpoints are quarantined until verified client identity,
 * tenant-scoped durable records, and client-safe projections are connected.
 * Returning demo figures here could present invented wealth data as real.
 */

const express = require("express");

function createPortalRouter() {
  const router = express.Router();
  const unavailable = (_req, res) => res.status(503).json({
    error: "PORTAL_UNAVAILABLE",
    message: "Investor portal data is unavailable until verified client records are connected.",
  });

  router.get("/me", unavailable);
  router.get("/portfolio", unavailable);
  router.get("/goals", unavailable);
  router.get("/reports", unavailable);
  router.get("/documents", unavailable);
  router.get("/action-items", unavailable);
  router.post("/action-items/:id/respond", unavailable);

  return router;
}

module.exports = { createPortalRouter };
