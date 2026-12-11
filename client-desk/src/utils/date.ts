export const DEFAULT_TIMEZONE = "Asia/Kolkata";

export function getTodayIst(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: DEFAULT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value || "2026";
  const month = parts.find((p) => p.type === "month")?.value || "01";
  const day = parts.find((p) => p.type === "day")?.value || "01";
  return `${year}-${month}-${day}`;
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function formatReadableDate(
  ymd?: string | null,
  timeZone: string = DEFAULT_TIMEZONE
): string {
  if (!ymd) return "—";
  const trimmed = ymd.trim();
  if (!trimmed) return "—";

  // Date-only YYYY-MM-DD strings represent calendar dates and must not shift across timezones
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const [, y, m, d] = dateOnlyMatch;
    const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    if (Number.isNaN(dt.getTime())) return ymd;
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(dt);
  }

  // ISO timestamps with time components format in Asia/Kolkata (or provided timezone)
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return ymd;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: timeZone || DEFAULT_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(dt);
}

export function formatDateTimeIst(iso?: string | null): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: DEFAULT_TIMEZONE,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(dt);
}

export function formatInrDecimal(decimalStr?: string | null): string {
  if (!decimalStr) return "—";
  const cleaned = String(decimalStr).trim();
  if (!cleaned) return "—";
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return `₹${cleaned}`;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(num);
}
