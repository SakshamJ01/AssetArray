import { dateInTimezone, reminderMatchesTab } from "../src/services/advisor/portfolioReminderQueue";
import type { AdvisorPortfolioReminder } from "../src/services/advisor/portfolioReminderQueue";

const task: AdvisorPortfolioReminder = {
  taskId: "generated-task", title: "Follow up on bond maturity", clientName: "Synthetic client",
  deviceClientId: null, dueAt: "2028-02-29", dueTimezone: "Asia/Kolkata",
  status: "OPEN", snoozedUntil: null, canComplete: true,
};

test("Today includes overdue reminders using the event calendar date across UTC midnight", () => {
  const now = new Date("2028-02-28T20:00:00Z");
  const india = dateInTimezone(now, "Asia/Kolkata");
  const california = dateInTimezone(now, "America/Los_Angeles");
  expect(india).toBe("2028-02-29");
  expect(california).toBe("2028-02-28");
  expect(reminderMatchesTab(task, "TODAY", india, now.getTime())).toBe(true);
  expect(reminderMatchesTab({ ...task, dueAt: "2028-02-27" }, "TODAY", india, now.getTime())).toBe(true);
  expect(reminderMatchesTab({ ...task, dueTimezone: "America/Los_Angeles" }, "UPCOMING", california, now.getTime())).toBe(true);
  expect(dateInTimezone(now, "invalid")).toBeNull();
});

test("completed and actively snoozed reminders have distinct queue visibility", () => {
  const now = Date.parse("2028-02-29T10:00:00Z");
  const today = "2028-02-29";
  expect(reminderMatchesTab({ ...task, status: "DONE" }, "COMPLETED", today, now)).toBe(true);
  expect(reminderMatchesTab({ ...task, status: "DONE" }, "TODAY", today, now)).toBe(false);
  expect(reminderMatchesTab({ ...task, status: "CANCELLED" }, "ALL", today, now)).toBe(false);
  const snoozed = { ...task, status: "SNOOZED" as const, snoozedUntil: "2028-02-29T11:00:00Z" };
  expect(reminderMatchesTab(snoozed, "ALL", today, now)).toBe(true);
  expect(reminderMatchesTab(snoozed, "TODAY", today, now)).toBe(false);
  expect(reminderMatchesTab(snoozed, "TODAY", today, Date.parse(snoozed.snoozedUntil))).toBe(true);
});
