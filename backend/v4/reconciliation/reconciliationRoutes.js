const express = require("express");
const { requirePermission } = require("../../auth/middleware");
const { PERMISSIONS } = require("../../auth/rbac");

function createReconciliationRouter(imports) {
  const router = express.Router();

  router.get("/", requirePermission(PERMISSIONS.PORTFOLIO_READ), async (req, res) => {
    const { jobId, status } = req.query;
    if ((status !== undefined && !["OPEN", "RESOLVED"].includes(status)) ||
        (jobId !== undefined && typeof jobId !== "string")) {
      return res.status(400).json({ error: "Invalid reconciliation filter." });
    }
    try {
      const filter = { ...(jobId ? { jobId } : {}), ...(status ? { status } : {}) };
      const discrepancies = await imports.listDiscrepancies(req.user, filter);
      return res.json({ discrepancies, count: discrepancies.length });
    } catch (error) {
      return res.status(error.status || 503).json({ error: error.status ? error.message : "Reconciliation storage is unavailable." });
    }
  });

  router.post("/:id/resolve", requirePermission(PERMISSIONS.PORTFOLIO_WRITE), async (req, res) => {
    if (req.body?.resolution !== "KEEP_EXISTING") {
      return res.status(400).json({ error: "Choose KEEP_EXISTING to skip the conflicting imported row." });
    }
    try {
      return res.json(await imports.resolve(req.user, req.params.id, req.body.note));
    } catch (error) {
      return res.status(error.status || 503).json({ error: error.status ? error.message : "Could not resolve the discrepancy." });
    }
  });
  return router;
}

module.exports = { createReconciliationRouter };
