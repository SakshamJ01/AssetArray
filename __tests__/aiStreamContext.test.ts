const { selectStreamContext } = require("../backend/aiStreamContext");

test("AI streaming keeps bounded portfolio fields and drops raw client records", () => {
  const result = selectStreamContext(
    {
      totalAum: 0,
      healthScore: 82,
      taxLossAvailable: Infinity,
      criticalAlertsCount: "2",
      topHoldings: ["INFY", "BRK.B", "Sensitive client note", { symbol: "AAPL" }],
      rawContextPrompt: "private record",
    },
    { name: "Synthetic Person", email: "private@example.invalid", riskProfile: "Moderate" }
  );
  expect(result).toEqual({
    portfolioContext: { totalAum: 0, healthScore: 82, topHoldings: ["INFY", "BRK.B"] },
    clientContext: { riskProfile: "moderate" },
  });
  expect(selectStreamContext(null, { riskProfile: "private free text" })).toEqual({
    portfolioContext: {}, clientContext: {},
  });
});
