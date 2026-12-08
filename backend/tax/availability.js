const TAX_AVAILABILITY = Object.freeze({
  status: "UNAVAILABLE",
  code: "TAX_RULESET_REVIEW_REQUIRED",
  message: "Tax estimates are unavailable pending review of the rules for the applicable period.",
  archivedMethodology: Object.freeze({
    version: "in-tax-finance-act-2024-v1.1",
    financialYear: "2025-26",
    effectiveFrom: "2025-04-01",
    effectiveTo: "2026-03-31",
  }),
});

function isTaxAnalysis(task, query) {
  return task === "tax_analytics" || task === "TAX_EXPLANATION" ||
    (typeof query === "string" && /\b(?:tax[- ]+(?:loss|harvest|saving|impact|liability|opportunit)|capital gains tax|stcg|ltcg|stcl|ltcl)/i.test(query));
}

module.exports = { TAX_AVAILABILITY, isTaxAnalysis };
