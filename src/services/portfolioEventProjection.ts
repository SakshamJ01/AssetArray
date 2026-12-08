import CryptoJS from "crypto-js";
import { readFixedIncomeTerms } from "../../backend/portfolios/fixedIncomeTerms";
import type { PortfolioHolding } from "../types/wealth";

type PortfolioEventDate = {
  sourceEventId: string;
  instrumentRef: string;
  kind: "MATURITY" | "COUPON_DUE";
  eventDate: string;
  dateTimezone: string;
  sourceVerifiedOn: string;
};

export type SharedPortfolioEvent = PortfolioEventDate & {
  eventId: string;
  status: "CONFIRMED" | "CANCELLED";
  sourceRevision: number;
  occurredAt: string;
  reminderOffsets: number[];
};

export const portfolioReminderOptions = [0, 1, 3, 7, 14, 30] as const;
export type PortfolioReminder = {
  taskId: string;
  sourceEntityId: string;
  dueAt: string;
  status: "OPEN" | "IN_PROGRESS" | "SNOOZED" | "BLOCKED" | "DONE" | "CANCELLED";
  reminderOffsetDays: number;
  canComplete: boolean;
};
export type EventSharingSnapshot = {
  events: SharedPortfolioEvent[];
  reminders: PortfolioReminder[];
  canPublish: boolean;
  canManageReminders: boolean;
};
export type EventSharingChange = (
  (PortfolioEventDate & { status: "CONFIRMED"; reminderOffsets?: number[] }) |
  { sourceEventId: string; status: "CANCELLED" }
) & { expectedRevision: number; sharingConfirmed: true };
export type PortfolioDateCommand = EventSharingChange | { completeTaskId: string };

export function previewPortfolioDates(linkId: string, holdings: readonly PortfolioHolding[]) {
  const uniqueIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const holding of holdings) {
    if (uniqueIds.has(holding.id)) duplicateIds.add(holding.id);
    uniqueIds.add(holding.id);
  }

  const result: { label: string; event: PortfolioEventDate }[] = [];
  for (const holding of holdings) {
    if (holding.assetClass !== "Bonds" || !holding.id?.trim() || duplicateIds.has(holding.id)) continue;
    const terms = readFixedIncomeTerms(holding.fixedIncomeTerms);
    if (terms.status !== "VERIFIED" || !terms.verificationDate) continue;
    const sourceVerifiedOn = terms.verificationDate;
    const instrumentRef = CryptoJS.SHA256(JSON.stringify([linkId, holding.id])).toString();
    const date = (kind: PortfolioEventDate["kind"], eventDate: string, occurrence: string) => ({
      label: holding.assetName,
      event: {
        sourceEventId: CryptoJS.SHA256(JSON.stringify([instrumentRef, kind, occurrence])).toString(),
        instrumentRef, kind, eventDate, dateTimezone: terms.calendarTimeZone,
        sourceVerifiedOn,
      },
    });
    if (terms.maturityDate) result.push(date("MATURITY", terms.maturityDate, "maturity"));
    for (const coupon of terms.schedule) {
      if (coupon.status === "CONFIRMED") result.push(date("COUPON_DUE", coupon.paymentDate, coupon.id));
    }
  }
  return result.sort((a, b) => a.event.eventDate.localeCompare(b.event.eventDate));
}
