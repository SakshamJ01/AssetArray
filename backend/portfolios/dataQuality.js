function validAcquisitionDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return false;
  const timestamp = Date.parse(value);
  const calendarDate = Date.parse(value.slice(0, 10));
  return Number.isFinite(timestamp) && Number.isFinite(calendarDate) &&
    new Date(calendarDate).toISOString().slice(0, 10) === value.slice(0, 10);
}

async function readPortfolioDataQuality(collection, firmId, filters = {}) {
  const cursor = collection.find({ ...filters, firmId }, {
    projection: { _id: 0, "holdings.currentValue": 1, "holdings.acquisitionDate": 1, "holdings.acquiredAt": 1 },
    maxTimeMS: 5000,
  });
  let portfolios = 0;
  let holdings = 0;
  let withAcquisitionDate = 0;
  let withCurrentValue = 0;
  try {
    for await (const portfolio of cursor) {
      portfolios++;
      if (!Array.isArray(portfolio.holdings)) continue;
      for (const holding of portfolio.holdings) {
        holdings++;
        if (validAcquisitionDate(holding?.acquisitionDate) || validAcquisitionDate(holding?.acquiredAt)) {
          withAcquisitionDate++;
        }
        if (Number.isFinite(holding?.currentValue)) withCurrentValue++;
      }
    }
  } finally {
    await cursor.close();
  }
  const percent = (count) => holdings ? Math.round((count / holdings) * 10000) / 100 : null;
  return {
    ok: true,
    status: holdings ? "AVAILABLE" : "INSUFFICIENT_DATA",
    methodologyVersion: "portfolio-field-coverage-v1",
    portfolioCount: portfolios,
    holdingCount: holdings,
    acquisitionDateCoveragePct: percent(withAcquisitionDate),
    currentValueCoveragePct: percent(withCurrentValue),
    missingAcquisitionDateCount: holdings - withAcquisitionDate,
    missingCurrentValueCount: holdings - withCurrentValue,
    asOfDate: new Date().toISOString(),
  };
}

module.exports = { readPortfolioDataQuality };
