const express = require("express");
const { PERMISSIONS } = require("../auth/rbac");

function createCrmIntegrationRouter({
  integrationService,
  service,
  requireCrmPermission,
  handleAsync,
}) {
  const router = express.Router();

  router.get(
    "/clients/:id/link-candidates",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    requireCrmPermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const result = await integrationService.listLinkCandidates(req, req.params.id, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/clients/:id/portfolio-links",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    requireCrmPermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/clients/${req.params.id}/portfolio-links`, async () => ({
        statusCode: 201,
        responseBody: await integrationService.createPortfolioLink(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.get(
    "/portfolio-links/:id",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    requireCrmPermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const result = await integrationService.getPortfolioLink(req, req.params.id);
      res.json(result);
    }),
  );

  router.post(
    "/portfolio-links/:id/revoke",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/portfolio-links/${req.params.id}/revoke`, async () => ({
        statusCode: 200,
        responseBody: await integrationService.revokePortfolioLink(req, req.params.id, req.body),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.get(
    "/clients/:id/portfolio-summary",
    requireCrmPermission(PERMISSIONS.CLIENT_READ),
    requireCrmPermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const result = await integrationService.getClientPortfolioSummary(req, req.params.id, req.query);
      res.json(result);
    }),
  );

  router.post(
    "/portfolio-links/:id/resync",
    requireCrmPermission(PERMISSIONS.CLIENT_WRITE),
    requireCrmPermission(PERMISSIONS.PORTFOLIO_READ),
    handleAsync(async (req, res) => {
      const out = await service.runIdempotent(req, `/portfolio-links/${req.params.id}/resync`, async () => ({
        statusCode: 200,
        responseBody: await integrationService.resyncPortfolioLink(req, req.params.id),
      }));
      res.status(out.statusCode).json(out.responseBody);
    }),
  );

  router.get(
    "/migration/crosswalk-preview",
    requireCrmPermission(PERMISSIONS.CRM_ADMIN),
    handleAsync(async (req, res) => {
      const result = await integrationService.getCrosswalkPreview(req);
      res.json(result);
    }),
  );

  return router;
}

module.exports = { createCrmIntegrationRouter };
