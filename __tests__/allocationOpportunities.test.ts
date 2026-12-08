const { assessHoldingAllocation, readAllocationOpportunities } = require("../backend/portfolios/allocationOpportunities");
const { PortfolioModel } = require("../backend/portfolios/portfolioModel");

test("saved holding targets produce signed drift against the recorded holdings total", () => {
  const portfolio = PortfolioModel.sanitize({
    id: "portfolio_a", cashBalance: 1000,
    holdings: [
      { id: "a", currentValue: 80, targetWeight: "60%" },
      { id: "b", currentValue: 20, targetWeight: 40 },
      { id: "c", currentValue: 0, targetWeight: 0 },
    ],
  }, "firm_a");
  expect(assessHoldingAllocation(portfolio)).toMatchObject([
    { holdingId: "a", currentWeightPct: 80, targetWeightPct: 60, driftPercentagePoints: 20 },
    { holdingId: "b", currentWeightPct: 20, targetWeightPct: 40, driftPercentagePoints: -20 },
  ]);
});

test("partial targets and missing valuations cannot generate allocation advice", () => {
  const portfolio = { id: "p", holdings: [{ id: "a", currentValue: 10, targetWeight: 40 }] };
  expect(assessHoldingAllocation(portfolio)).toBeNull();
  expect(assessHoldingAllocation({ ...portfolio, holdings: [{ id: "a", currentValue: null, targetWeight: 100 }] })).toBeNull();
  expect(assessHoldingAllocation({ ...portfolio, holdings: [{ id: "a", currentValue: 10, targetWeight: 100 }] })).toEqual([]);
});

test("opportunity scans use the firm filter and identify incomplete portfolios", async () => {
  const close = jest.fn();
  const find = jest.fn(() => ({
    close, async *[Symbol.asyncIterator]() { yield { id: "p", holdings: [] }; },
  }));
  expect(await readAllocationOpportunities({ find }, "firm_a")).toMatchObject({
    status: "INSUFFICIENT_DATA", evaluatedPortfolios: 0, insufficientPortfolios: 1, opportunities: [],
  });
  expect(find).toHaveBeenCalledWith({ firmId: "firm_a" }, expect.anything());
  expect(close).toHaveBeenCalled();
});
