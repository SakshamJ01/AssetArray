const express = require("express");
const { requirePermission } = require("../../auth/middleware");
const { PERMISSIONS } = require("../../auth/rbac");

function createIngestionRouter(imports) {
  const router = express.Router();

  router.post("/", requirePermission(PERMISSIONS.PORTFOLIO_WRITE), async (req, res) => {
    try {
      const { job, replayed } = await imports.stage(req.user, req.get("Idempotency-Key"), req.body || {});
      return res.status(replayed ? 200 : 201).json(job);
    } catch (error) {
      return res.status(error.status || 503).json({ error: error.status ? error.message : "Could not store the statement preview." });
    }
  });

  router.get("/:id", requirePermission(PERMISSIONS.PORTFOLIO_READ), async (req, res) => {
    try {
      const job = await imports.getJob(req.tenant.firmId, req.params.id);
      return job ? res.json(job) : res.status(404).json({ error: "Ingestion job not found." });
    } catch {
      return res.status(503).json({ error: "Ingestion storage is unavailable." });
    }
  });

  router.post("/:id/commit", requirePermission(PERMISSIONS.PORTFOLIO_WRITE), async (req, res) => {
    try {
      return res.json(await imports.apply(req.user, req.params.id));
    } catch (error) {
      return res.status(error.status || 503).json({ error: error.status ? error.message : "Could not commit the statement." });
    }
  });
  return router;
}

module.exports = { createIngestionRouter };
