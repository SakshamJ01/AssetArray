import { useCallback, useEffect, useState } from "react";
import { listClients } from "../../api/endpoints";
import { getCachedQuery, setCachedQuery } from "../../api/queryStore";
import type { ClientPriority, CrmClient, LifecycleStatus } from "../../api/types";
import { Badge, EmptyState, ErrorBanner, LoadingPanel } from "../../components/ui";
import { formatDateTimeIst, formatReadableDate } from "../../utils/date";

export function ClientsScreen({
  onSelectClient,
  onAddClient,
  onImportCsv,
  refreshSignal,
}: {
  onSelectClient: (clientId: string) => void;
  onAddClient: () => void;
  onImportCsv: () => void;
  refreshSignal: number;
}) {
  const [q, setQ] = useState("");
  const [stage, setStage] = useState<LifecycleStatus | "">("");
  const [priority, setPriority] = useState<ClientPriority | "">("");
  const [includeArchived, setIncludeArchived] = useState(false);

  const cacheKey = `clients:${q}:${stage}:${priority}:${includeArchived}`;
  const [items, setItems] = useState<CrmClient[]>(() => getCachedQuery<CrmClient[]>(cacheKey) || []);
  const [loading, setLoading] = useState(items.length === 0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await listClients({
        q: q.trim() || undefined,
        stage: stage || undefined,
        priority: priority || undefined,
        includeArchived,
        limit: 50,
      });
      setItems(res.items);
      setCachedQuery(cacheKey, res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load clients.");
    } finally {
      setLoading(false);
    }
  }, [q, stage, priority, includeArchived, cacheKey]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 150);
    return () => clearTimeout(timer);
  }, [load, refreshSignal]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Clients</h1>
          <p className="page-subtitle">Search contacts, filter stages, and open Client 360 profiles</p>
        </div>
        <div className="row-wrap">
          <button type="button" className="btn" onClick={onImportCsv}>
            Import CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={onAddClient}>
            + New Client
          </button>
        </div>
      </div>

      <section className="card stack-md" aria-label="Client search and filters">
        <div className="form-grid form-grid-2">
          <label className="field">
            <span className="field-label">Search name, phone, email, or tag</span>
            <input
              className="input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search clients..."
            />
          </label>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Stage</span>
              <select
                className="select"
                value={stage}
                onChange={(e) => setStage(e.target.value as LifecycleStatus | "")}
              >
                <option value="">All stages</option>
                <option value="LEAD">Lead</option>
                <option value="INTERESTED">Interested</option>
                <option value="ONBOARDING">Onboarding</option>
                <option value="ACTIVE">Active</option>
                <option value="DORMANT">Dormant</option>
                <option value="ARCHIVED">Archived</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Priority</span>
              <select
                className="select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as ClientPriority | "")}
              >
                <option value="">All priorities</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            </label>
          </div>
        </div>
        <label className="row-wrap" style={{ minHeight: 36 }}>
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
          />
          <span style={{ fontSize: 14 }}>Include archived clients</span>
        </label>
      </section>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {loading && items.length === 0 ? (
        <LoadingPanel label="Loading client directory..." />
      ) : items.length === 0 ? (
        <EmptyState
          title={q || stage || priority ? "No matching clients" : "Your client directory is empty"}
          description={
            q || stage || priority
              ? "Try clearing search terms or filters."
              : "Add your first client manually or import an existing spreadsheet via CSV."
          }
          action={
            <div className="row-wrap" style={{ justifyContent: "center" }}>
              <button type="button" className="btn btn-primary" onClick={onAddClient}>
                + Add Client
              </button>
              <button type="button" className="btn" onClick={onImportCsv}>
                Import CSV
              </button>
            </div>
          }
        />
      ) : (
        <div className="stack-sm">
          {items.map((client) => (
            <article key={client.id} className="card row-between">
              <div className="stack-sm" style={{ minWidth: 0 }}>
                <div className="row-wrap">
                  <strong style={{ fontSize: 16 }}>{client.displayName}</strong>
                  <Badge tone={client.archivedAt ? "warn" : "success"}>
                    {client.archivedAt ? "ARCHIVED" : client.lifecycleStatus}
                  </Badge>
                  <Badge tone={client.priority === "HIGH" ? "danger" : "neutral"}>
                    {client.priority}
                  </Badge>
                </div>
                <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                  {client.phone || "No phone"} · {client.email || "No email"}
                  {client.city ? ` · ${client.city}` : ""}
                </div>
                <div className="tabular-nums" style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                  Last contact: {formatDateTimeIst(client.lastContactAt)} · Next follow-up:{" "}
                  {formatReadableDate(client.nextFollowUpDate)}
                </div>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => onSelectClient(client.id)}
              >
                Open 360
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
