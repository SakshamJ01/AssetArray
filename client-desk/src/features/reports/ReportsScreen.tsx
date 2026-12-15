import { useCallback, useEffect, useState } from "react";
import {
  getMaturitiesReport,
  getPipelineReport,
  getWorkloadReport,
  requestCsvExport,
} from "../../api/endpoints";
import type { CrmFinancialEvent, PipelineReport, WorkloadReport } from "../../api/types";
import { Badge, ErrorBanner, LoadingPanel } from "../../components/ui";
import { formatInrDecimal, formatReadableDate } from "../../utils/date";
import { triggerCsvDownload } from "../../utils/handoff";

export function ReportsScreen({ onNotify }: { onNotify: (msg: string) => void }) {
  const [workload, setWorkload] = useState<WorkloadReport | null>(null);
  const [pipeline, setPipeline] = useState<PipelineReport | null>(null);
  const [maturities, setMaturities] = useState<CrmFinancialEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [w, p, m] = await Promise.all([
        getWorkloadReport(),
        getPipelineReport(),
        getMaturitiesReport(),
      ]);
      setWorkload(w);
      setPipeline(p);
      setMaturities(m.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load reports.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleExport(kind: "CLIENTS" | "TASKS" | "OPPORTUNITIES" | "MATURITIES") {
    setExporting(kind);
    setError(null);
    try {
      const res = await requestCsvExport(kind);
      triggerCsvDownload(res.filename || `${kind.toLowerCase()}.csv`, res.csv);
      onNotify(`Downloaded ${kind} CSV (${res.rowCount} row(s)).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not export ${kind}.`);
    } finally {
      setExporting(null);
    }
  }

  if (loading && !workload) {
    return <LoadingPanel label="Loading operational reports..." />;
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Reports &amp; Exports</h1>
          <p className="page-subtitle">
            Durable operational counts and scoped CSV exports for backup &amp; review
          </p>
        </div>
        <div className="row-wrap">
          {(["CLIENTS", "TASKS", "OPPORTUNITIES", "MATURITIES"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className="btn btn-sm"
              disabled={exporting === kind}
              onClick={() => void handleExport(kind)}
            >
              {exporting === kind ? "Exporting..." : `Export ${kind}`}
            </button>
          ))}
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {workload && (
        <section className="card stack-md" aria-label="Workload summary">
          <h2 style={{ margin: 0, fontSize: 17 }}>Workload Snapshot</h2>
          <div className="grid-metrics">
            <div className="metric-card">
              <span className="metric-label">Total Open</span>
              <span className="metric-value tabular-nums">{workload.totalOpen}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Overdue</span>
              <span className="metric-value tabular-nums">{workload.overdue}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Due Today</span>
              <span className="metric-value tabular-nums">{workload.dueToday}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Completed (7d)</span>
              <span className="metric-value tabular-nums">{workload.completedLast7Days}</span>
            </div>
          </div>
        </section>
      )}

      {pipeline && (
        <section className="card stack-md" aria-label="Pipeline breakdown">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: 17 }}>Onboarding &amp; Opportunities</h2>
            <Badge tone="info">
              Indicated Total: {formatInrDecimal(pipeline.totalIndicatedAmountInr)}
            </Badge>
          </div>
          <div className="form-grid form-grid-2">
            <div className="table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Onboarding Stage</th>
                    <th>Count</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(pipeline.onboardingByStage).length === 0 ? (
                    <tr>
                      <td colSpan={2} style={{ color: "var(--text-muted)" }}>
                        No onboarding cases yet
                      </td>
                    </tr>
                  ) : (
                    Object.entries(pipeline.onboardingByStage).map(([stage, count]) => (
                      <tr key={stage}>
                        <td>{stage}</td>
                        <td className="tabular-nums">{count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Opportunity Stage</th>
                    <th>Count</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(pipeline.opportunitiesByStage).length === 0 ? (
                    <tr>
                      <td colSpan={2} style={{ color: "var(--text-muted)" }}>
                        No opportunities yet
                      </td>
                    </tr>
                  ) : (
                    Object.entries(pipeline.opportunitiesByStage).map(([stage, count]) => (
                      <tr key={stage}>
                        <td>{stage}</td>
                        <td className="tabular-nums">{count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      <section className="card stack-sm" aria-label="Upcoming maturities and financial dates">
        <h2 style={{ margin: 0, fontSize: 17 }}>Maturities &amp; Financial Dates</h2>
        <div className="table-wrap">
          <table className="desk-table">
            <thead>
              <tr>
                <th>Date (IST)</th>
                <th>Client</th>
                <th>Type</th>
                <th>Instrument</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {maturities.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ color: "var(--text-muted)" }}>
                    No upcoming financial dates recorded
                  </td>
                </tr>
              ) : (
                maturities.map((ev) => (
                  <tr key={ev.id}>
                    <td className="tabular-nums">{formatReadableDate(ev.eventDate)}</td>
                    <td>{ev.clientDisplayName || ev.clientId}</td>
                    <td>{ev.type}</td>
                    <td>{ev.instrumentLabel || "—"}</td>
                    <td>
                      <Badge tone={ev.status === "CONFIRMED" ? "success" : "warn"}>
                        {ev.status}
                      </Badge>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
