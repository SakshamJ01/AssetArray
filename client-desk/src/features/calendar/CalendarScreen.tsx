import { useCallback, useEffect, useState } from "react";
import { exportCalendarIcs, getCalendarItems } from "../../api/endpoints";
import type { CalendarItem } from "../../api/types";
import { Badge, EmptyState, ErrorBanner, LoadingPanel } from "../../components/ui";
import { addDaysYmd, formatReadableDate, getTodayIst } from "../../utils/date";
import { triggerIcsDownload } from "../../utils/handoff";

export function CalendarScreen({
  onOpenClient,
}: {
  onOpenClient: (clientId: string) => void;
}) {
  const today = getTodayIst();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(addDaysYmd(today, 30));
  const [kindFilter, setKindFilter] = useState<"ALL" | "TASK" | "EVENT">("ALL");
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleExportIcs() {
    setExporting(true);
    setError(null);
    try {
      const res = await exportCalendarIcs(from, to);
      triggerIcsDownload("client-desk-calendar.ics", res.ics);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not export .ics calendar."
      );
    } finally {
      setExporting(false);
    }
  }

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await getCalendarItems(from, to);
      setItems(res.items);
      setTimezone(res.timezone || "Asia/Kolkata");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load calendar.");
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = items.filter((item) =>
    kindFilter === "ALL" ? true : item.kind === kindFilter
  );

  // Group by YYYY-MM-DD
  const grouped = filtered.reduce<Record<string, CalendarItem[]>>((acc, item) => {
    const key = item.date;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});
  const sortedDates = Object.keys(grouped).sort();

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Calendar</h1>
          <p className="page-subtitle">
            Follow-up tasks and manual financial dates ({timezone})
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={exporting}
          onClick={() => void handleExportIcs()}
        >
          {exporting ? "Exporting .ics..." : "Export .ics"}
        </button>
      </div>

      <section className="card stack-md" aria-label="Calendar range filter">
        <div className="form-grid form-grid-2">
          <label className="field">
            <span className="field-label">From (IST)</span>
            <input
              type="date"
              className="input"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">To (IST)</span>
            <input
              type="date"
              className="input"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
        <div className="row-wrap">
          {(["ALL", "TASK", "EVENT"] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={`btn btn-sm ${kindFilter === k ? "btn-primary" : ""}`}
              onClick={() => setKindFilter(k)}
            >
              {k === "ALL" ? "All Items" : k === "TASK" ? "Tasks Only" : "Financial Dates Only"}
            </button>
          ))}
        </div>
      </section>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {loading && items.length === 0 ? (
        <LoadingPanel label="Loading calendar agenda..." />
      ) : sortedDates.length === 0 ? (
        <EmptyState
          title="No scheduled tasks or financial dates in this range"
          description="Expand the date range or add a follow-up or manual maturity date inside a client profile."
        />
      ) : (
        <div className="stack-md">
          {sortedDates.map((ymd) => (
            <section key={ymd} className="card stack-sm">
              <div className="row-between">
                <strong className="tabular-nums">{formatReadableDate(ymd)}</strong>
                <Badge>{grouped[ymd].length}</Badge>
              </div>
              {grouped[ymd].map((item) => (
                <div
                  key={`${item.kind}-${item.id}`}
                  className="row-between"
                  style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}
                >
                  <div>
                    <div className="row-wrap">
                      <Badge tone={item.kind === "EVENT" ? "warn" : "info"}>{item.kind}</Badge>
                      <strong>{item.title}</strong>
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                      {item.clientDisplayName} · {item.type} · {item.status}
                      {item.instrumentLabel ? ` · ${item.instrumentLabel}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenClient(item.clientId)}
                  >
                    Open Client
                  </button>
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
