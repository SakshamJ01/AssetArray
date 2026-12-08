import { previewPortfolioDates } from "../src/services/portfolioEventProjection";
import type { PortfolioHolding } from "../src/types/wealth";

const bond = {
  id: "private-holding", assetName: "Private Bond", assetClass: "Bonds", ticker: "PRIVATE",
  currentValue: "1200", investedValue: "1000",
  fixedIncomeTerms: {
    schemaVersion: 1, status: "VERIFIED", calendarTimeZone: "Asia/Kolkata", source: "Private statement",
    verificationDate: "2026-01-20", maturityDate: "2028-01-20", couponRatePct: "8",
    schedule: [
      { id: "coupon-1", paymentDate: "2027-01-20", status: "CONFIRMED" },
      { id: "coupon-2", paymentDate: "2027-07-20", status: "EXPECTED" },
    ],
  },
} as PortfolioHolding;

test("only verified maturity and individually confirmed coupon dates become shareable", () => {
  const projection = previewPortfolioDates("account-link", [bond]);
  expect(projection.map(result => result.event.kind)).toEqual(["COUPON_DUE", "MATURITY"]);
  for (const { event } of projection) {
    expect(Object.keys(event).sort()).toEqual(["dateTimezone", "eventDate", "instrumentRef", "kind", "sourceEventId", "sourceVerifiedOn"]);
    expect(event.sourceEventId).toMatch(/^[0-9a-f]{64}$/);
    expect(event.instrumentRef).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(previewPortfolioDates("account-link", [bond, bond])).toEqual([]);
  expect(previewPortfolioDates("account-link", [{ ...bond, fixedIncomeTerms: undefined }])).toEqual([]);
});

test("corrections preserve occurrence references within a link, separate links cannot correlate them", () => {
  const current = previewPortfolioDates("link-one", [bond]);
  const changed = previewPortfolioDates("link-one", [{
    ...bond, fixedIncomeTerms: { ...bond.fixedIncomeTerms!, maturityDate: "2028-02-20" },
  }]);
  expect(current[1].event.sourceEventId).toBe(changed[1].event.sourceEventId);
  expect(current[1].event.eventDate).not.toBe(changed[1].event.eventDate);
  expect(current[1].event.instrumentRef).not.toBe(previewPortfolioDates("link-two", [bond])[1].event.instrumentRef);
});
