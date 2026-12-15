const { randomUUID } = require("node:crypto");

const TIMEZONE_DEFAULT = "Asia/Kolkata";
const WEEKEND_SHIFT_POLICIES = ["KEEP_EXACT", "PREVIOUS_WORKING_DAY"];

const CLIENT_LIFECYCLE_STATUSES = ["LEAD", "INTERESTED", "ONBOARDING", "ACTIVE", "DORMANT", "ARCHIVED"];
const CLIENT_PRIORITIES = ["HIGH", "MEDIUM", "LOW"];
const PREFERRED_CHANNELS = ["CALL", "WHATSAPP", "EMAIL", "IN_PERSON"];

const INTERACTION_CHANNELS = ["CALL", "WHATSAPP", "EMAIL", "IN_PERSON", "VIDEO", "OTHER"];
const INTERACTION_OUTCOMES = [
  "CONNECTED",
  "NO_ANSWER",
  "CALLBACK_REQUESTED",
  "MEETING_BOOKED",
  "LEFT_MESSAGE",
  "COMPLETED",
  "FOLLOW_UP_NEEDED",
];

const TASK_STATUSES = ["OPEN", "IN_PROGRESS", "SNOOZED", "BLOCKED", "DONE", "CANCELLED"];
const PENDING_TASK_STATUSES = ["OPEN", "IN_PROGRESS", "SNOOZED", "BLOCKED"];
const TASK_PRIORITIES = ["HIGH", "MEDIUM", "LOW"];
const TASK_TYPES = [
  "FOLLOW_UP",
  "CALLBACK",
  "ONBOARDING_STEP",
  "OPPORTUNITY_FOLLOW_UP",
  "MATURITY_REMINDER",
  "MATURITY_REVIEW",
  "VERIFY_ESTIMATED_DATE",
  "REVIEW",
  "OTHER",
];

const TASK_TRANSITIONS = {
  OPEN: new Set(["IN_PROGRESS", "SNOOZED", "BLOCKED", "DONE", "CANCELLED"]),
  IN_PROGRESS: new Set(["OPEN", "SNOOZED", "BLOCKED", "DONE", "CANCELLED"]),
  SNOOZED: new Set(["OPEN", "IN_PROGRESS", "BLOCKED", "DONE", "CANCELLED"]),
  BLOCKED: new Set(["OPEN", "IN_PROGRESS", "SNOOZED", "DONE", "CANCELLED"]),
  DONE: new Set(["OPEN"]),
  CANCELLED: new Set(["OPEN"]),
};

const ONBOARDING_STAGES = ["LEAD", "INTERESTED", "DOCS_PENDING", "SUBMITTED", "ACTIVE", "REJECTED"];
const ONBOARDING_STEP_STATUSES = ["PENDING", "IN_PROGRESS", "COMPLETED", "WAIVED", "REJECTED"];
const DEFAULT_ONBOARDING_STEPS = [
  { key: "KYC_DOCS", label: "Collect KYC & identity documents", status: "PENDING" },
  { key: "RISK_PROFILE", label: "Complete suitability & risk profile", status: "PENDING" },
  { key: "MANDATE_SIGN", label: "Execute advisory mandate & consent", status: "PENDING" },
  { key: "ACCOUNT_ACTIVATION", label: "Confirm account activation", status: "PENDING" },
];

const OPPORTUNITY_STAGES = ["DISCOVERY", "DETAILS_SHARED", "IN_REVIEW", "WON", "LOST", "DEFERRED"];

const FINANCIAL_EVENT_TYPES = ["MATURITY", "RENEWAL", "COUPON_DUE", "REVIEW_DUE"];
const FINANCIAL_EVENT_STATUSES = ["CONFIRMED", "ESTIMATED", "UNKNOWN", "CANCELLED"];
const SUPPORTED_LEAD_DAYS = [0, 1, 3, 7, 14, 30, 45, 60, 90];

function newId() {
  return randomUUID();
}

function isValidTimezone(tz) {
  if (typeof tz !== "string" || !tz.trim() || tz.length > 80) return false;
  try {
    Intl.DateTimeFormat("en-CA", { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function isValidDateStr(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    Number.isFinite(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function todayInTimezone(timezone = TIMEZONE_DEFAULT, now = new Date()) {
  const tz = isValidTimezone(timezone) ? timezone.trim() : TIMEZONE_DEFAULT;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function addDaysToDateStr(dateStr, deltaDays) {
  if (!isValidDateStr(dateStr)) {
    throw Object.assign(new Error("Invalid YYYY-MM-DD date."), { status: 400, code: "VALIDATION_ERROR" });
  }
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function dayOfWeek(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function applyWeekendShift(dateStr, policy = "KEEP_EXACT", holidays = []) {
  if (!isValidDateStr(dateStr)) {
    throw Object.assign(new Error("Invalid YYYY-MM-DD date."), { status: 400, code: "VALIDATION_ERROR" });
  }
  if (policy !== "PREVIOUS_WORKING_DAY") {
    return dateStr;
  }
  const holidaySet = new Set(Array.isArray(holidays) ? holidays.filter(isValidDateStr) : []);
  let current = dateStr;
  for (let step = 0; step < 31; step++) {
    const dow = dayOfWeek(current);
    if (dow !== 0 && dow !== 6 && !holidaySet.has(current)) {
      return current;
    }
    current = addDaysToDateStr(current, -1);
  }
  return current;
}

function isValidDecimalMoney(value) {
  return typeof value === "string" && value.length <= 24 && /^\d+(\.\d{1,4})?$/.test(value);
}

function parseDecimalToScaledBigInt(value) {
  if (!isValidDecimalMoney(value)) {
    throw Object.assign(new Error("Amount must be a non-negative decimal string with up to 4 decimals."), {
      status: 400,
      code: "INVALID_MONEY",
    });
  }
  const [whole, frac = ""] = value.split(".");
  const paddedFrac = frac.padEnd(4, "0");
  return BigInt(whole) * 10000n + BigInt(paddedFrac);
}

function formatScaledBigInt(scaled) {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / 10000n;
  const frac = abs % 10000n;
  if (frac === 0n) return `${negative ? "-" : ""}${whole.toString()}`;
  const fracStr = frac.toString().padStart(4, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}

function sumDecimalStrings(values) {
  let total = 0n;
  for (const val of values) {
    if (val == null || val === "") continue;
    total += parseDecimalToScaledBigInt(String(val));
  }
  return formatScaledBigInt(total);
}

function normalizeName(name) {
  if (typeof name !== "string") return "";
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeEmail(email) {
  if (typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

function normalizePhone(phone) {
  if (typeof phone !== "string") return "";
  const digits = phone.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim().slice(0, 40);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 25) break;
  }
  return out;
}

function normalizeLeadDays(leadDays, fallback = [7, 1]) {
  const source = leadDays === undefined ? fallback : leadDays;
  if (!Array.isArray(source) || source.length > 10) {
    throw Object.assign(new Error("leadDays must be an array of up to 10 non-negative integer day offsets."), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  }
  const unique = [];
  const seen = new Set();
  for (const d of source) {
    if (!Number.isSafeInteger(d) || d < 0 || d > 365) {
      throw Object.assign(new Error("Each leadDays offset must be an integer between 0 and 365."), {
        status: 400,
        code: "VALIDATION_ERROR",
      });
    }
    if (!seen.has(d)) {
      seen.add(d);
      unique.push(d);
    }
  }
  return unique.sort((a, b) => b - a);
}

function canTransitionTask(fromStatus, toStatus) {
  if (!TASK_TRANSITIONS[fromStatus]) return false;
  return TASK_TRANSITIONS[fromStatus].has(toStatus);
}

function hasDemoOrTestProvenance(provenance) {
  const lower = String(provenance || "").trim().toLowerCase();
  return lower.includes("demo") || lower.includes("test");
}

function computeFinancialEventReminders({ firmId, event, settings = {}, todayStr }) {
  if (process.env.NODE_ENV === "production" && hasDemoOrTestProvenance(event.provenance)) {
    throw Object.assign(new Error("Demo or test provenance events are rejected in production."), {
      status: 422,
      code: "UNTRUSTED_PROVENANCE",
    });
  }

  const tz = event.timezone || settings.timezone || TIMEZONE_DEFAULT;
  const effectiveToday = todayStr || todayInTimezone(tz);
  const policy = WEEKEND_SHIFT_POLICIES.includes(settings.weekendShiftPolicy)
    ? settings.weekendShiftPolicy
    : "KEEP_EXACT";
  const holidays = Array.isArray(settings.holidays) ? settings.holidays : [];
  const sourceKey = event.sourceEventId || event.id;
  const linkScope = event.linkId || "manual";
  const label = event.instrumentLabel ? `: ${event.instrumentLabel}` : "";

  if (event.status === "CANCELLED" || event.status === "UNKNOWN" || event.suppressedByAdviser) {
    return [];
  }

  if (event.status === "ESTIMATED") {
    const rawVerifyDate = event.eventDate < effectiveToday
      ? effectiveToday
      : addDaysToDateStr(event.eventDate, -(Array.isArray(event.leadDays) && event.leadDays.length ? Math.max(...event.leadDays) : 7));
    const clamped = rawVerifyDate < effectiveToday ? effectiveToday : rawVerifyDate;
    const dueDate = applyWeekendShift(clamped, policy, holidays);
    return [{
      generationKey: `${firmId}:${linkScope}:${sourceKey}:verify:VERIFY_ESTIMATED_DATE`,
      offsetDays: null,
      dueDate: dueDate < effectiveToday ? effectiveToday : dueDate,
      type: "VERIFY_ESTIMATED_DATE",
      title: `Verify estimated ${event.type.toLowerCase().replace(/_/g, " ")} date${label}`,
      description: `Estimated date ${event.eventDate} requires verification before scheduling confirmed reminders.`,
      priority: "MEDIUM",
    }];
  }

  // status === "CONFIRMED"
  if (event.eventDate < effectiveToday) {
    return [{
      generationKey: `${firmId}:${linkScope}:${sourceKey}:overdue:MATURITY_REVIEW`,
      offsetDays: null,
      dueDate: effectiveToday,
      type: "MATURITY_REVIEW",
      title: `Review past-due ${event.type.toLowerCase().replace(/_/g, " ")}${label}`,
      description: `Event date ${event.eventDate} is earlier than ${effectiveToday}.`,
      priority: "HIGH",
    }];
  }

  const offsets = Array.isArray(event.leadDays) && event.leadDays.length ? event.leadDays : [7, 1];
  return offsets.map((offsetDays) => {
    const rawDue = addDaysToDateStr(event.eventDate, -offsetDays);
    const shifted = applyWeekendShift(rawDue, policy, holidays);
    const dueDate = shifted < effectiveToday ? effectiveToday : shifted;
    const taskType = "MATURITY_REMINDER";
    return {
      generationKey: `${firmId}:${linkScope}:${sourceKey}:${offsetDays}:${taskType}`,
      offsetDays,
      dueDate,
      type: taskType,
      title: `${event.type.replace(/_/g, " ")} in ${offsetDays}d${label}`,
      description: `Scheduled ${event.type.toLowerCase().replace(/_/g, " ")} on ${event.eventDate} (${offsetDays} day reminder).`,
      priority: offsetDays <= 1 ? "HIGH" : "MEDIUM",
    };
  });
}

module.exports = {
  TIMEZONE_DEFAULT,
  WEEKEND_SHIFT_POLICIES,
  CLIENT_LIFECYCLE_STATUSES,
  CLIENT_PRIORITIES,
  PREFERRED_CHANNELS,
  INTERACTION_CHANNELS,
  INTERACTION_OUTCOMES,
  TASK_STATUSES,
  PENDING_TASK_STATUSES,
  TASK_PRIORITIES,
  TASK_TYPES,
  TASK_TRANSITIONS,
  ONBOARDING_STAGES,
  ONBOARDING_STEP_STATUSES,
  DEFAULT_ONBOARDING_STEPS,
  OPPORTUNITY_STAGES,
  FINANCIAL_EVENT_TYPES,
  FINANCIAL_EVENT_STATUSES,
  SUPPORTED_LEAD_DAYS,
  newId,
  isValidTimezone,
  isValidDateStr,
  todayInTimezone,
  addDaysToDateStr,
  dayOfWeek,
  applyWeekendShift,
  isValidDecimalMoney,
  parseDecimalToScaledBigInt,
  formatScaledBigInt,
  sumDecimalStrings,
  normalizeName,
  normalizeEmail,
  normalizePhone,
  normalizeTags,
  normalizeLeadDays,
  canTransitionTask,
  hasDemoOrTestProvenance,
  computeFinancialEventReminders,
};
