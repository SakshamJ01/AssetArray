const express = require("express");
const { PERMISSIONS } = require("../auth/rbac");

function createCrmPhase3Router({
  phase3Service,
  service,
  requireCrmPermission,
  handleAsync,
}) {
  const router = express.Router();

  // 1. Team Assignment & Delegation (FR-26, UC-08)
  router.get(
    "/clients/:id/assignments",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const result = await phase3Service.getClientAssignments(req, req.params.id);
      res.json(result);
    }),
  );

  router.put(
    "/clients/:id/assignments",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const result = await phase3Service.updateClientAssignments(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  // 2. Approved Communication Templates (M3, FR-16, UC-07)
  router.get(
    "/templates",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await phase3Service.listTemplates(req, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/templates",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, "/templates", async () => ({
        statusCode: 201,
        responseBody: await phase3Service.createTemplate(req, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.patch(
    "/templates/:id",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const result = await phase3Service.updateTemplate(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/templates/:id/archive",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const result = await phase3Service.archiveTemplate(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/render-template",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await phase3Service.renderClientTemplate(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  // 3. RFC 5545 .ics Calendar Export (M3, FR-12, FR-20)
  router.get(
    "/calendar/export.ics",
    requireCrmPermission(PERMISSIONS.CRM_EXPORT),
    handleAsync(async (req, res) => {
      const exported = await phase3Service.exportCalendarIcs(req, req.query);
      res.setHeader("Content-Type", exported.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
      return res.status(200).send(exported.ics);
    }),
  );

  // 5. M4 Optional Consent-Based Redacted AI Drafting (FR-27, M4)
  router.get(
    "/ai/status",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (_req, res) => {
      const result = phase3Service.getAiStatus();
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/ai-draft",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    handleAsync(async (req, res) => {
      const result = await phase3Service.generateRedactedAiDraft(req, req.params.id, req.body);
      res.json(result);
    }),
  );

  return router;
}

module.exports = { createCrmPhase3Router };
