const decimalPattern = /^([+-]?)(\d{1,18})(?:\.(\d{1,12}))?(?:e([+-]?\d{1,2}))?$/i;
const scale = 12;

function decimalUnits(value) {
  const raw = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
  const match = typeof raw === "string" && decimalPattern.exec(raw.trim());
  if (!match) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const shift = scale - fraction.length + Number(exponent);
  if (shift < 0 || shift > 30) return null;
  return BigInt(sign + whole + fraction) * 10n ** BigInt(shift);
}

function decimalText(units) {
  if (units === null) return null;
  const absolute = (units < 0n ? -units : units).toString().padStart(scale + 1, "0");
  const fraction = absolute.slice(-scale).replace(/0+$/, "");
  return (units < 0n ? "-" : "") + absolute.slice(0, -scale) + (fraction ? "." + fraction : "");
}

function addAmount(total, value) {
  const amount = decimalUnits(value);
  return total === null || amount === null ? null : total + amount;
}

function currencyCode(value) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function summarizePortfolioReview(portfolios) {
  const groups = new Map();
  const unassigned = { holdingCount: 0, current: null, invested: null, cash: null };
  function group(currency) {
    if (!currency) return unassigned;
    if (!groups.has(currency)) groups.set(currency, { holdingCount: 0, current: 0n, invested: 0n, cash: 0n });
    return groups.get(currency);
  }

  let cashWithoutCurrency = false;
  for (const portfolio of portfolios) {
    const currency = currencyCode(portfolio.currency);
    const holdings = Array.isArray(portfolio.holdings) ? portfolio.holdings : [];
    const singleCurrency = holdings.every(holding => holding?.currency == null || currencyCode(holding.currency) === currency);
    for (const holding of holdings) {
      const holdingCurrency = currencyCode(holding?.currency) ??
        (holding?.currency == null && singleCurrency ? currency : null);
      const amounts = group(holdingCurrency);
      amounts.holdingCount++;
      amounts.current = addAmount(amounts.current, holding?.currentValue);
      amounts.invested = addAmount(amounts.invested, holding?.investedValue);
    }
    if (portfolio.cashBalance !== undefined) {
      if (!currency && decimalUnits(portfolio.cashBalance) !== 0n) cashWithoutCurrency = true;
      const amounts = group(currency);
      amounts.cash = addAmount(amounts.cash, portfolio.cashBalance);
    }
  }
  return {
    unknownCurrencyHoldingCount: unassigned.holdingCount,
    cashWithoutCurrency,
    currencies: [...groups.keys()].sort().map(currency => {
      const { holdingCount, current, invested, cash } = groups.get(currency);
      return { currency, holdingCount, current: decimalText(current), invested: decimalText(invested), cash: decimalText(cash) };
    }),
  };
}

module.exports = { summarizePortfolioReview };
