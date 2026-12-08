const { readPortfolioDataQuality } = require("../backend/portfolios/dataQuality");

test("portfolio quality measures actual field coverage, including zero values", async () => {
  const close = jest.fn();
  const find = jest.fn(() => ({
    close,
    async *[Symbol.asyncIterator]() {
      yield { holdings: [
        { acquiredAt: "2024-02-29", currentValue: 0 },
        { acquisitionDate: "2025-02-29", currentValue: null },
        { acquisitionDate: "2025-03-01T00:00:00.000Z", currentValue: 12 },
      ] };
    },
  }));
  expect(await readPortfolioDataQuality({ find }, "firm_a")).toMatchObject({
    status: "AVAILABLE", portfolioCount: 1, holdingCount: 3,
    acquisitionDateCoveragePct: 66.67, currentValueCoveragePct: 66.67,
  });
  expect(find).toHaveBeenCalledWith({ firmId: "firm_a" }, expect.anything());
  expect(close).toHaveBeenCalledTimes(1);
});

test("empty portfolios report unavailable coverage instead of numerical zero", async () => {
  const cursor = { close: jest.fn(), async *[Symbol.asyncIterator]() { yield { holdings: [] }; } };
  expect(await readPortfolioDataQuality({ find: () => cursor }, "empty")).toMatchObject({
    status: "INSUFFICIENT_DATA", holdingCount: 0, acquisitionDateCoveragePct: null,
    currentValueCoveragePct: null,
  });
});
