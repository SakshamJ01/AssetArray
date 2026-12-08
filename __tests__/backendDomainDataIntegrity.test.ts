const { ClientModel } = require("../backend/clients/clientModel");
const { PortfolioModel } = require("../backend/portfolios/portfolioModel");

describe("Backend client and portfolio data integrity", () => {
  test("does not silently assign tenantless records to the default practice", () => {
    expect(() => ClientModel.sanitize({ name: "Tenantless" })).toThrow(/explicit firmId/);
    expect(() => PortfolioModel.sanitize({ id: "tenantless", clientId: "client_test", holdings: [] })).toThrow(/explicit firmId/);
  });

  test("missing or invalid KYC and lifecycle states stay unverified and pending", () => {
    expect(ClientModel.sanitize({ name: "Synthetic Client" }, "firm_test")).toMatchObject({
      kycStatus: "PENDING",
      status: "Lead",
    });
    expect(ClientModel.sanitize({ name: "Synthetic Client", kycStatus: "NOT_A_STATE", status: "UNKNOWN" }, "firm_test"))
      .toMatchObject({ kycStatus: "PENDING", status: "Lead" });
  });

  test("public client and portfolio reads preserve original update timestamps", () => {
    const client = ClientModel.sanitize({ id: "client_test", name: "Synthetic Client", updatedAt: "2025-01-01T00:00:00.000Z" }, "firm_test");
    client.updatedAt = "2025-01-01T00:00:00.000Z";
    const portfolio = PortfolioModel.sanitize({ id: "portfolio_test", clientId: "client_test", holdings: [], updatedAt: "2025-01-02T00:00:00.000Z" }, "firm_test");
    portfolio.updatedAt = "2025-01-02T00:00:00.000Z";

    expect(ClientModel.toPublic(client).updatedAt).toBe(client.updatedAt);
    expect(PortfolioModel.toPublic(portfolio).updatedAt).toBe(portfolio.updatedAt);
  });

  test("preserves zero values and includes cash in total wealth without inflating holding P&L", () => {
    const portfolio = PortfolioModel.sanitize({
      id: "portfolio_test",
      clientId: "client_test",
      cashBalance: 250,
      holdings: [{ id: "holding_zero", quantity: 0, currentValue: 0, investedValue: 0, acquisitionDate: "2025-02-03" }],
    }, "firm_test");

    expect(portfolio.holdings[0].quantity).toBe(0);
    expect(portfolio.holdings[0].currentValue).toBe(0);
    expect(portfolio.totalValue).toBe(250);
    expect(portfolio.holdingsCurrentValue).toBe(0);
    expect(portfolio.unrealizedPnl).toBe(0);
    expect(portfolio.holdings[0].acquiredAt).toBe("2025-02-03T00:00:00.000Z");
  });

  test("unknown holding valuation remains unknown instead of becoming zero", () => {
    const portfolio = PortfolioModel.sanitize({
      id: "portfolio_test",
      clientId: "client_test",
      holdings: [{ id: "holding_unknown", quantity: 5 }],
    }, "firm_test");

    expect(portfolio.holdings[0].currentValue).toBeNull();
    expect(portfolio.holdings[0].investedValue).toBeNull();
    expect(portfolio.totalValue).toBeNull();
    expect(portfolio.investedValue).toBeNull();
    expect(portfolio.unrealizedPnl).toBeNull();
  });
});
