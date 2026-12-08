import { normalizeFixedIncomeTerms, readFixedIncomeTerms } from "../backend/portfolios/fixedIncomeTerms";
import { buildHoldingDraftFromHolding, buildHoldingFromDraft } from "../src/services/wealthHelpers";
import { emptyHoldingDraft } from "../src/types/wealth";

const terms = normalizeFixedIncomeTerms({
  issueDate: "2024-02-29", maturityDate: "2028-02-29", couponRatePct: "7.125",
  calendarTimeZone: "Asia/Kolkata", source: "Issuer information memorandum p. 2",
  status: "VERIFIED", verificationDate: "2026-12-08", couponFrequency: "SEMIANNUAL",
  schedule: [{ id: "coupon-a", paymentDate: "2027-08-31", recordDate: "2027-08-28", status: "CONFIRMED" }],
});

test("bond terms remain date-only with sourced coupon entries and stable IDs through an edit", () => {
  const holding = buildHoldingFromDraft({ ...emptyHoldingDraft, assetName: "Synthetic bond", assetClass: "Bonds", fixedIncomeTerms: terms });
  const edited = buildHoldingFromDraft({ ...buildHoldingDraftFromHolding(holding), notes: "Reviewed" }, {
    ...holding, acquisitionDate: "2025-01-02", currency: "INR",
  });
  expect(edited.fixedIncomeTerms).toEqual(terms);
  expect(edited).toMatchObject({ acquisitionDate: "2025-01-02", currency: "INR" });
});

test("missing or invalid legacy terms remain unknown without inferred coupon dates", () => {
  expect(readFixedIncomeTerms()).toMatchObject({ status: "UNKNOWN", maturityDate: null, schedule: [] });
  expect(readFixedIncomeTerms({ maturityDate: "2027-02-29", source: "Legacy" })).toMatchObject({ status: "UNKNOWN", maturityDate: null });
  expect(normalizeFixedIncomeTerms({ source: "Issue document", couponRatePct: "0", couponFrequency: "NONE" }))
    .toMatchObject({ status: "RECORDED", maturityDate: null, couponRatePct: "0", schedule: [] });
});

test("unsupported dates, missing provenance and incoherent coupon schedules are rejected", () => {
  expect(() => normalizeFixedIncomeTerms({ ...terms, maturityDate: "2026-02-29" })).toThrow(/calendar date/);
  expect(() => normalizeFixedIncomeTerms({ ...terms, source: null })).toThrow(/source/);
  expect(() => normalizeFixedIncomeTerms({ ...terms, verificationDate: null })).toThrow(/verified/);
  expect(() => normalizeFixedIncomeTerms({ ...terms, calendarTimeZone: "Asia/Nowhere" })).toThrow(/time zone/);
  expect(() => normalizeFixedIncomeTerms({ ...terms, schedule: [...terms.schedule, { ...terms.schedule[0], id: "copy" }] })).toThrow(/unique/);
  expect(() => normalizeFixedIncomeTerms({ ...terms, status: "RECORDED", verificationDate: null })).toThrow(/verified terms/);
  expect(() => normalizeFixedIncomeTerms({ ...terms, couponFrequency: "NONE" })).toThrow(/zero-coupon/);
});
