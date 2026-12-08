import type { TaskStatus } from "../../types/v4/workflow";

export type AdvisorPortfolioReminder = {
  taskId: string;
  title: string;
  clientName: string;
  deviceClientId: string | null;
  dueAt: string;
  dueTimezone: string;
  status: TaskStatus;
  snoozedUntil: string | null;
  canComplete: boolean;
};

export type ReminderQueueTab = "ALL" | "URGENT" | "TODAY" | "UPCOMING" | "COMPLETED";

export function dateInTimezone(date: Date, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(date);
    return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
  } catch {
    return null;
  }
}

export function reminderMatchesTab(reminder: AdvisorPortfolioReminder, tab: ReminderQueueTab, today: string | null, nowMs: number) {
  if (tab === "COMPLETED") return reminder.status === "DONE";
  if (reminder.status === "DONE" || reminder.status === "CANCELLED" || tab === "URGENT") return false;
  if (tab === "ALL") return true;
  if (!today || (reminder.status === "SNOOZED" &&
      reminder.snoozedUntil && Date.parse(reminder.snoozedUntil) > nowMs)) return false;
  return tab === "TODAY" ? reminder.dueAt <= today : reminder.dueAt > today;
}
