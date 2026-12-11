import { useState } from "react";
import { getCrosswalkPreview } from "../../api/endpoints";
import type { CrosswalkPreviewResponse } from "../../api/types";
import { Badge, EmptyState, ErrorBanner } from "../../components/ui";
import { formatDateTimeIst } from "../../utils/date";

export function CrosswalkPreviewPanel() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<CrosswalkPreviewResponse | null>(null);

  async function handleRunPreview() {
    setLoading(true);
    setError(null);
    try {
      const res = await getCrosswalkPreview();
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run identity crosswalk preview.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="card stack-md" aria-label="AssetArray Identity Crosswalk Dry-Run">
      <div className="row-between">
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>AssetArray Identity Crosswalk (Dry-Run)</h2>
          <p className="page-subtitle">
            Preview candidate identity matches between Client Desk CRM and AssetArray without altering records.
          </p>
        </div>
        <div className="row-wrap">
          <Badge tone="info">Read-only dry run — zero records modified</Badge>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={loading}
            onClick={() => void handleRunPreview()}
          >
            {loading ? "Running Preview..." : "Run Dry-Run Preview"}
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {preview && (
        <div className="stack-md">
          <div className="row-wrap" style={{ fontSize: 13, color: "var(--text-muted)" }}>
            <span>Firm: {preview.firmId}</span>
            <span>· Generated: {formatDateTimeIst(preview.generatedAt)}</span>
            {preview.dryRun && <Badge tone="info">dryRun: true</Badge>}
            {preview.readOnly && <Badge tone="success">readOnly: true</Badge>}
          </div>

          <div className="grid-metrics">
            <div className="metric-card">
              <span className="metric-label">Already Linked</span>
              <span className="metric-value tabular-nums">{preview.counts.alreadyLinked}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Exact External Ref Matches</span>
              <span className="metric-value tabular-nums">{preview.counts.exactExternalRefMatches}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Contact Candidates</span>
              <span className="metric-value tabular-nums">{preview.counts.contactCandidates}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Wealth Only</span>
              <span className="metric-value tabular-nums">{preview.counts.wealthOnly}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">CRM Only</span>
              <span className="metric-value tabular-nums">{preview.counts.crmOnly}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Conflicts</span>
              <span className="metric-value tabular-nums">{preview.counts.conflicts}</span>
            </div>
          </div>

          {preview.rows.length === 0 ? (
            <EmptyState
              title="No crosswalk rows returned"
              description="No CRM or AssetArray records were matched for this firm."
            />
          ) : (
            <div className="table-wrap">
              <table className="desk-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Wealth Client</th>
                    <th>CRM Client</th>
                    <th>Portfolios</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, idx) => (
                    <tr key={`${row.category}-${row.wealthClientId || ""}-${row.crmClientId || ""}-${idx}`}>
                      <td>
                        <Badge
                          tone={
                            row.category === "CONFLICT" || row.category === "conflicts"
                              ? "danger"
                              : row.category === "ALREADY_LINKED" || row.category === "alreadyLinked"
                                ? "success"
                                : "info"
                          }
                        >
                          {row.category}
                        </Badge>
                      </td>
                      <td>
                        {row.wealthClientName || row.wealthClientId ? (
                          <div>
                            <strong>{row.wealthClientName || "—"}</strong>
                            {row.wealthClientId && (
                              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                                {row.wealthClientId}
                              </div>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {row.crmClientName || row.crmClientId ? (
                          <div>
                            <strong>{row.crmClientName || "—"}</strong>
                            {row.crmClientId && (
                              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                                {row.crmClientId}
                              </div>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="tabular-nums">
                        {row.portfolioIds && row.portfolioIds.length > 0
                          ? row.portfolioIds.join(", ")
                          : "—"}
                      </td>
                      <td>{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
