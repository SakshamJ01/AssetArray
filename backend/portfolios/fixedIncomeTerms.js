const COUPON_FREQUENCIES = ["ANNUAL", "SEMIANNUAL", "QUARTERLY", "MONTHLY", "IRREGULAR", "NONE"];
const COUPON_STATES = ["EXPECTED", "CONFIRMED", "CANCELLED"];
const DEFAULT_TIME_ZONE = "Asia/Kolkata";
const MAX_COUPON_DATES = 120;

function invalid(message) {
  throw Object.assign(new Error(message), { code: "INVALID_FIXED_INCOME_TERMS" });
}

function optionalText(value, label, maxLength) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > maxLength) invalid(label + " is invalid.");
  return value.trim() || null;
}

function dateOnly(value, label) {
  const day = optionalText(value, label, 10);
  if (!day) return null;
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day)) invalid(label + " must use YYYY-MM-DD.");
  const parsed = new Date(day + "T00:00:00.000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) {
    invalid(label + " must be a valid calendar date.");
  }
  return day;
}

function unknownFixedIncomeTerms() {
  return {
    schemaVersion: 1, status: "UNKNOWN", calendarTimeZone: DEFAULT_TIME_ZONE, source: null,
    verificationDate: null, issueDate: null, maturityDate: null, couponRatePct: null,
    couponFrequency: null, schedule: [],
  };
}

function normalizeFixedIncomeTerms(input) {
  if (input === undefined || input === null) return unknownFixedIncomeTerms();
  if (typeof input !== "object" || Array.isArray(input) ||
      (input.schemaVersion !== undefined && input.schemaVersion !== 1)) invalid("Fixed-income terms have an invalid format.");
  const issueDate = dateOnly(input.issueDate, "Issue date");
  const maturityDate = dateOnly(input.maturityDate, "Maturity date");
  if (issueDate && maturityDate && issueDate >= maturityDate) invalid("Maturity date must follow the issue date.");

  const couponRatePct = optionalText(input.couponRatePct, "Coupon rate", 12);
  if (couponRatePct !== null && (!/^\d{1,3}(?:\.\d{1,6})?$/.test(couponRatePct) || Number(couponRatePct) > 100)) {
    invalid("Coupon rate must be a percentage from 0 to 100 with up to six decimal places.");
  }
  const couponFrequency = input.couponFrequency ?? null;
  if (couponFrequency !== null && !COUPON_FREQUENCIES.includes(couponFrequency)) invalid("Select a valid coupon frequency.");

  const status = input.status ?? "RECORDED";
  if (!["UNKNOWN", "RECORDED", "VERIFIED"].includes(status)) invalid("Select a valid terms status.");
  const source = optionalText(input.source, "Terms source", 240);
  const verificationDate = dateOnly(input.verificationDate, "Verification date");
  const calendarTimeZone = optionalText(input.calendarTimeZone, "Calendar time zone", 80) || DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone: calendarTimeZone });
  } catch {
    invalid("Enter a valid calendar time zone.");
  }

  const rows = input.schedule === undefined ? [] : input.schedule;
  if (!Array.isArray(rows) || rows.length > MAX_COUPON_DATES) invalid("Supply up to " + MAX_COUPON_DATES + " scheduled coupons.");
  if (couponFrequency === "NONE" && (rows.length || (couponRatePct !== null && Number(couponRatePct) !== 0))) {
    invalid("A zero-coupon instrument cannot have coupon payments or a nonzero coupon rate.");
  }
  const schedule = rows.map((row, index) => {
    const label = "Coupon " + (index + 1);
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !/^[\w-]{1,80}$/.test(row.id) ||
        !COUPON_STATES.includes(row.status)) invalid(label + " has an invalid ID or status.");
    const paymentDate = dateOnly(row.paymentDate, label + " payment date");
    const recordDate = dateOnly(row.recordDate, label + " record date");
    if (!paymentDate) invalid(label + " requires a payment date.");
    if ((recordDate && recordDate > paymentDate) || (issueDate && ((recordDate ?? paymentDate) < issueDate))) {
      invalid(label + " dates must follow the issue date, and the record date cannot follow payment.");
    }
    if (row.status === "CONFIRMED" && status !== "VERIFIED") invalid(label + " requires verified terms to confirm its schedule.");
    return { id: row.id, paymentDate, recordDate, status: row.status };
  });
  if (new Set(schedule.map(row => row.id)).size !== schedule.length ||
      new Set(schedule.map(row => row.paymentDate)).size !== schedule.length) invalid("Coupon IDs and payment dates must be unique.");

  const hasTerms = Boolean(issueDate || maturityDate || couponRatePct !== null || couponFrequency || schedule.length);
  if (!hasTerms && status !== "VERIFIED") return unknownFixedIncomeTerms();
  if (!hasTerms || status === "UNKNOWN") invalid("Record at least one instrument term, or clear the terms as unknown.");
  if (!source) invalid("Enter the source of the instrument terms.");
  if (status === "VERIFIED" && !verificationDate) invalid("Enter the date the source was verified.");
  if (status === "RECORDED" && verificationDate) invalid("A verification date requires verified terms.");
  return {
    schemaVersion: 1, status, calendarTimeZone, source, verificationDate, issueDate, maturityDate,
    couponRatePct, couponFrequency, schedule: schedule.sort((a, b) => a.paymentDate.localeCompare(b.paymentDate)),
  };
}

function readFixedIncomeTerms(input) {
  try {
    return normalizeFixedIncomeTerms(input);
  } catch (error) {
    if (error.code !== "INVALID_FIXED_INCOME_TERMS") throw error;
    return unknownFixedIncomeTerms();
  }
}

module.exports = {
  COUPON_FREQUENCIES, COUPON_STATES, MAX_COUPON_DATES, normalizeFixedIncomeTerms, readFixedIncomeTerms,
};
