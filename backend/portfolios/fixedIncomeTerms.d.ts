export const COUPON_FREQUENCIES: readonly ["ANNUAL", "SEMIANNUAL", "QUARTERLY", "MONTHLY", "IRREGULAR", "NONE"];
export const COUPON_STATES: readonly ["EXPECTED", "CONFIRMED", "CANCELLED"];
export const MAX_COUPON_DATES: number;

export type CouponFrequency = typeof COUPON_FREQUENCIES[number];
export type CouponStatus = typeof COUPON_STATES[number];

export interface ScheduledCoupon {
  id: string;
  paymentDate: string;
  recordDate: string | null;
  status: CouponStatus;
}

export interface FixedIncomeTerms {
  schemaVersion: 1;
  status: "UNKNOWN" | "RECORDED" | "VERIFIED";
  calendarTimeZone: string;
  source: string | null;
  verificationDate: string | null;
  issueDate: string | null;
  maturityDate: string | null;
  couponRatePct: string | null;
  couponFrequency: CouponFrequency | null;
  schedule: ScheduledCoupon[];
}

export function normalizeFixedIncomeTerms(input?: unknown): FixedIncomeTerms;
export function readFixedIncomeTerms(input?: unknown): FixedIncomeTerms;
