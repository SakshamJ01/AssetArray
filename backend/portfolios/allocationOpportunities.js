const { PortfolioModel } = require("./portfolioModel");

const DRIFT_THRESHOLD_PP = 2;
const round = (value) => Math.round(value * 100) / 100;

function assessHoldingAllocation(portfolio) {
  if (!Array.isArray(portfolio.holdings) || !portfolio.holdings.length || !portfolio.id) return null;
  const holdings = portfolio.holdings.map((holding) => ({
    id: holding?.id,
    value: holding?.currentValue,
    target: PortfolioModel.targetWeightOrNull(holding?.targetWeight),
  }));
  if (holdings.some(({ id, value, target }) =>
    typeof id !== "string" || !id || !Number.isFinite(value) || value < 0 || target === null
  )) return null;
  if (new Set(holdings.map(({ id }) => id)).size !== holdings.length) return null;
  const targetTotal = holdings.reduce((sum, { target }) => sum + target, 0);
  const currentTotal = holdings.reduce((sum, { value }) => sum + value, 0);
  if (Math.abs(targetTotal - 100) > 0.01 || !Number.isFinite(currentTotal) || currentTotal <= 0) return null;
  return holdings.flatMap(({ id, value, target }) => {
    const currentWeight = (value / currentTotal) * 100;
    const drift = currentWeight - target;
    if (Math.abs(drift) + 1e-9 < DRIFT_THRESHOLD_PP) return [];
    return [{
      id: JSON.stringify([portfolio.id, id]),
      type: "HOLDING_ALLOCATION_DRIFT",
      portfolioId: portfolio.id,
      holdingId: id,
      currentWeightPct: round(currentWeight),
      targetWeightPct: target,
      driftPercentagePoints: round(drift),
    }];
  });
}

async function readAllocationOpportunities(collection, firmId, filters = {}) {
  const cursor = collection.find({ ...filters, firmId }, {
    projection: { _id: 0, id: 1, "holdings.id": 1, "holdings.currentValue": 1, "holdings.targetWeight": 1 },
    maxTimeMS: 5000,
  });
  let evaluatedPortfolios = 0;
  let insufficientPortfolios = 0;
  let opportunityCount = 0;
  let opportunities = [];
  const compare = (a, b) => Math.abs(b.driftPercentagePoints) - Math.abs(a.driftPercentagePoints) ||
    a.id.localeCompare(b.id);
  try {
    for await (const portfolio of cursor) {
      const result = assessHoldingAllocation(portfolio);
      if (result === null) insufficientPortfolios++;
      else {
        evaluatedPortfolios++;
        opportunityCount += result.length;
        opportunities = opportunities.concat(result).sort(compare).slice(0, 100);
      }
    }
  } finally {
    await cursor.close();
  }
  return {
    ok: true,
    status: evaluatedPortfolios ? "AVAILABLE" : "INSUFFICIENT_DATA",
    methodologyVersion: "holding-allocation-drift-v1",
    basis: "Recorded holdings only; excludes separate cash balance.",
    thresholdPercentagePoints: DRIFT_THRESHOLD_PP,
    evaluatedPortfolios,
    insufficientPortfolios,
    opportunityCount,
    opportunities,
  };
}

module.exports = { assessHoldingAllocation, readAllocationOpportunities };
