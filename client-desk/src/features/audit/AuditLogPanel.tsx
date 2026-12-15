import { useCallback, useEffect, useState } from "react";
import { listAuditLogs } from "../../api/endpoints";
import type { AuditEntityTypeFilter, AuditLogItem } from "../../api/types";
import { Badge, EmptyState, ErrorBanner, LoadingPanel } from "../../components/ui";
import { formatDateTimeIst } from "../../utils/date";

const ENTITY_TYPE_OPTIONS: Array<{ value: AuditEntityTypeFilter; label: string }> = [
  { value: "ALL", label: "All Entity Types" },
  { value: "CRM_CLIENT", label: "CRM_CLIENT" },
  { value: "CRM_TASK", label: "CRM_TASK" },
  { value: "CRM_PORTFOLIO_LINK", label: "CRM_PORTFOLIO_LINK" },
  { value: "CRM_EXPORT", label: "CRM_EXPORT" },
  { value: "SECURITY_EVENT", label: "SECURITY_EVENT" },
];

function formatMetadata(item: AuditLogItem): string {
  const parts: string[] = [];
  if (item.reason) {
    parts.push(`Reason: ${item.reason}`);
  }
  if (item.metadata && Object.keys(item.metadata).length > 0) {
    try {
      parts.push(JSON.stringify(item.metadata));
    } catch {
      parts.push("[metadata]");
    }
  }
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function AuditLogPanel({ defaultLimit = 50 }: { defaultLimit?: number }) {
  const [entityType, setEntityType] = useState<AuditEntityTypeFilter>("ALL");
  const [clientId, setClientId] = useState("");
  const [limit, setLimit] = useState(defaultLimit);
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAuditLogs({
        entityType: entityType === "ALL" ? undefined : entityType,
        clientId: clientId.trim() || undefined,
        limit,
      });
      setItems(Array.isArray(res.items) ? res.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load audit logs.");
    } finally {
      setLoading(false);
    }
  }, [clientId, entityType, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="card stack-md" aria-label="Scoped Audit Log">
      <div className="row-between">
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>Scoped Audit Log</h2>
          <p className="page-subtitle">
            Immutable firm-scoped audit trail with sensitive PII and secrets redacted.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          disabled={loading}
          onClick={() => void load()}
        >
          {loading ? "Loading..." : "Refresh Audit Log"}
        </button>
      </div>

      <div className="form-grid form-grid-2">
        <label className="field">
          <span className="field-label">Entity Type</span>
          <select
            className="select"
            aria-label="Entity Type"
            value={entityType}
            onChange={(e) => setEntityType(e.target.value as AuditEntityTypeFilter)}
          >
            {ENTITY_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <div className="form-grid form-grid-2">
          <label className="field">
            <span className="field-label">Client ID (optional)</span>
            <input
              className="input"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Filter by clientId"
            />
          </label>
          <label className="field">
            <span className="field-label">Limit</span>
            <select
              className="select"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value) || 50)}
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {loading && items.length === 0 ? (
        <LoadingPanel label="Loading scoped audit log..." />
      ) : items.length === 0 ? (
        <EmptyState
          title="No audit events match this filter"
          description="Try selecting All Entity Types or clearing the Client ID filter."
        />
      ) : (
        <div className="table-wrap">
          <table className="desk-table">
            <thead>
              <tr>
                <th>Timestamp (IST)</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Actor</th>
                <th>Redacted Metadata</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="tabular-nums">{formatDateTimeIst(item.timestamp)}</td>
                  <td>
                    <Badge tone={item.entityType === "SECURITY_EVENT" ? "warn" : "info"}>
                      {item.action}
                    </Badge>
                  </td>
                  <td>
                    <div>
                      <strong>{item.entityType}</strong>
                      {item.entityId && (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                          {item.entityId}
                        </div>
                      )}
                    </div>
                  </td>
                  <td>
                    <div>
                      <span>{item.actorUsername || item.actorId || "system"}</span>
                      {item.actorRole && (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                          {item.actorRole}
                        </div>
                      )}
                    </div>
                  </td>
                  <td style={{ fontSize: 13, color: "var(--text-secondary)", wordBreak: "break-word" }}>
                    {formatMetadata(item)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
