const PORTFOLIO_METRICS = ["totalAum", "healthScore", "criticalAlertsCount", "taxLossAvailable"];

function selectStreamContext(portfolio, client) {
  const portfolioContext = {};
  for (const metric of PORTFOLIO_METRICS) {
    if (Number.isFinite(portfolio?.[metric])) portfolioContext[metric] = portfolio[metric];
  }
  if (Array.isArray(portfolio?.topHoldings)) {
    portfolioContext.topHoldings = portfolio.topHoldings.slice(0, 20).filter(
      (value) => typeof value === "string" &&
        /^[A-Z0-9][A-Z0-9.&_-]{0,14}(?: \(\d{1,3}(?:\.\d{1,2})?%\))?$/.test(value)
    );
  }
  const riskProfile = typeof client?.riskProfile === "string" ? client.riskProfile.toLowerCase() : "";
  const clientContext = ["conservative", "moderate", "balanced", "growth", "aggressive"].includes(riskProfile)
    ? { riskProfile }
    : {};
  return { portfolioContext, clientContext };
}

module.exports = { selectStreamContext };
