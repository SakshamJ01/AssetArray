/**
 * AssetArray 4.0 — Portfolio Domain Model
 * Represents accounts, demats, holdings, and tax lots belonging to a client/household.
 * Reuses and is 100% backward-compatible with existing 3.3.x holdings structures.
 */

const { readFixedIncomeTerms } = require("./fixedIncomeTerms");

class PortfolioModel {
  /**
   * Sanitizes and bounds a Portfolio entity within a Firm tenant.
   */
  static sanitize(portfolio, firmId) {
    if (!portfolio) return null;
    const resolvedFirmId = typeof firmId === "string" && firmId.trim()
      ? firmId.trim()
      : (typeof portfolio.firmId === "string" ? portfolio.firmId.trim() : "");
    if (!resolvedFirmId) throw new Error("Portfolio records require an explicit firmId.");
    const holdings = Array.isArray(portfolio.holdings) ? portfolio.holdings.map((holding) => this.sanitizeHolding(holding)) : [];
    const holdingsValueKnown = holdings.every((h) => Number.isFinite(h.currentValue));
    const investedValueKnown = holdings.every((h) => Number.isFinite(h.investedValue));
    const cashBalance = portfolio.cashBalance === undefined
      ? 0
      : this.finiteNumberOrNull(portfolio.cashBalance);
    const holdingsCurrentValue = holdingsValueKnown
      ? holdings.reduce((sum, h) => sum + h.currentValue, 0)
      : null;
    const investedValue = investedValueKnown
      ? holdings.reduce((sum, h) => sum + h.investedValue, 0)
      : null;
    const totalValue = holdingsCurrentValue !== null && cashBalance !== null
      ? holdingsCurrentValue + cashBalance
      : null;
    const unrealizedPnl = holdingsCurrentValue !== null && investedValue !== null
      ? holdingsCurrentValue - investedValue
      : null;

    return {
      id: String(portfolio.id || `port_${Date.now()}`),
      firmId: resolvedFirmId,
      clientId: typeof portfolio.clientId === "string" && portfolio.clientId.trim() ? portfolio.clientId.trim() : null,
      currency: typeof portfolio.currency === "string" && /^[A-Z]{3}$/.test(portfolio.currency) ? portfolio.currency : null,
      householdId: portfolio.householdId ? String(portfolio.householdId) : null,
      accountNumber: portfolio.accountNumber ? String(portfolio.accountNumber).trim() : null,
      custodianType: portfolio.custodianType || "DIRECT_OR_BROKER", // ZERODHA, CAMS, KFINTECH, NSDL, CDSL
      mandateType: portfolio.mandateType || "GROWTH",
      cashBalance,
      holdingsCurrentValue,
      totalValue,
      investedValue,
      unrealizedPnl,
      unrealizedPnlPct: unrealizedPnl !== null && investedValue > 0 ? (unrealizedPnl / investedValue) * 100 : null,
      holdings,
      version: Number.isInteger(portfolio.version) && portfolio.version > 0 ? portfolio.version : 1,
      createdAt: portfolio.createdAt || new Date().toISOString(),
      updatedAt: portfolio.updatedAt || new Date().toISOString(),
    };
  }

  static sanitizeHolding(h) {
    if (!h) return {};
    const finiteOrNull = this.finiteNumberOrNull;
    const curVal = finiteOrNull(h.currentValue);
    const invVal = finiteOrNull(h.investedValue);
    const quantity = finiteOrNull(h.quantity);
    const acquisitionDate = h.acquisitionDate || h.acquiredAt || null;
    const normalizedAcquisitionDate = acquisitionDate && Number.isFinite(Date.parse(acquisitionDate))
      ? new Date(acquisitionDate).toISOString()
      : null;
    return {
      id: String(h.id || `h_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`),
      assetName: String(h.assetName || "Holding").trim(),
      ticker: h.ticker ? String(h.ticker).trim().toUpperCase() : "HOLDING",
      isin: h.isin ? String(h.isin).trim().toUpperCase() : null,
      currency: typeof h.currency === "string" && /^[A-Z]{3}$/.test(h.currency) ? h.currency : null,
      assetClass: h.assetClass || "Stocks", // Stocks, Bonds, Mutual Funds, Cash, Alternatives
      category: h.category || h.assetClass || "Stocks",
      quantity,
      buyPrice: finiteOrNull(h.buyPrice),
      currentPrice: finiteOrNull(h.currentPrice) ?? (quantity !== null && quantity > 0 && curVal !== null ? curVal / quantity : null),
      investedValue: invVal,
      currentValue: curVal,
      targetWeight: this.targetWeightOrNull(h.targetWeight),
      acquisitionDate: normalizedAcquisitionDate,
      acquiredAt: normalizedAcquisitionDate,
      taxLots: Array.isArray(h.taxLots) ? h.taxLots : [],
      ...(h.assetClass === "Bonds" ? { fixedIncomeTerms: readFixedIncomeTerms(h.fixedIncomeTerms) } : {}),
    };
  }

  static finiteNumberOrNull(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  static targetWeightOrNull(value) {
    const candidate = typeof value === "string" && /^\d+(?:\.\d+)?%?$/.test(value.trim())
      ? Number(value.trim().replace(/%$/, ""))
      : value;
    return Number.isFinite(candidate) && candidate >= 0 && candidate <= 100 ? candidate : null;
  }

  static toPublic(portfolio) {
    if (!portfolio) return null;
    const safe = this.sanitize(portfolio, portfolio.firmId);
    // Reads preserve the stored revision timestamps instead of synthesizing a new one.
    safe.createdAt = portfolio.createdAt || null;
    safe.updatedAt = portfolio.updatedAt || null;
    safe.version = Number.isInteger(portfolio.version) && portfolio.version >= 0 ? portfolio.version : 0;
    return safe;
  }
}

module.exports = { PortfolioModel };
