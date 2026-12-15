import React, { useCallback, useEffect, useState } from "react";
import {
  archiveTemplate,
  createTemplate,
  listTemplates,
  updateTemplate,
} from "../../api/endpoints";
import type { CrmTemplate, TemplateChannel } from "../../api/types";
import {
  Badge,
  EmptyState,
  ErrorBanner,
  LoadingPanel,
  StatusNotice,
} from "../../components/ui";
import { formatDateTimeIst } from "../../utils/date";

const PLACEHOLDER_TOKENS = [
  "{{clientName}}",
  "{{firmName}}",
  "{{nextDate}}",
  "{{instrumentLabel}}",
] as const;

export function TemplatesPanel({
  isAdmin,
  onNotify,
}: {
  isAdmin: boolean;
  onNotify?: (msg: string) => void;
}) {
  const [items, setItems] = useState<CrmTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  // Create / Edit form
  const [editing, setEditing] = useState<CrmTemplate | null>(null);
  const [title, setTitle] = useState("");
  const [channel, setChannel] = useState<TemplateChannel>("WHATSAPP");
  const [category, setCategory] = useState("");
  const [bodyTemplate, setBodyTemplate] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listTemplates({ includeArchived: true });
      setItems(Array.isArray(res.items) ? res.items : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load communication templates."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setEditing(null);
    setTitle("");
    setChannel("WHATSAPP");
    setCategory("");
    setBodyTemplate("");
  }

  function startEdit(tpl: CrmTemplate) {
    setEditing(tpl);
    setTitle(tpl.title);
    setChannel(tpl.channel);
    setCategory(tpl.category || "");
    setBodyTemplate(tpl.bodyTemplate);
    setNotice(null);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    if (!title.trim() || !bodyTemplate.trim()) {
      setError("Template title and body are required.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (editing) {
        await updateTemplate(editing.id, {
          expectedVersion: editing.version,
          title: title.trim(),
          channel,
          category: category.trim() || null,
          bodyTemplate: bodyTemplate.trim(),
        });
        const msg = `Updated template "${title.trim()}".`;
        setNotice(msg);
        onNotify?.(msg);
      } else {
        await createTemplate({
          title: title.trim(),
          channel,
          category: category.trim() || undefined,
          bodyTemplate: bodyTemplate.trim(),
        });
        const msg = `Created approved template "${title.trim()}".`;
        setNotice(msg);
        onNotify?.(msg);
      }
      resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save template.");
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(tpl: CrmTemplate) {
    if (!isAdmin) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await archiveTemplate(tpl.id, tpl.version);
      const msg = `Archived template "${tpl.title}".`;
      setNotice(msg);
      onNotify?.(msg);
      if (editing?.id === tpl.id) resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to archive template.");
    } finally {
      setSaving(false);
    }
  }

  const visibleItems = items.filter((t) => (showArchived ? true : !t.archivedAt));

  return (
    <section className="card stack-md" aria-label="Approved Communication Templates">
      <div className="row-between">
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>Approved Communication Templates</h2>
          <p className="page-subtitle">
            Firm-approved manual handoff templates. Supported placeholders:{" "}
            <code>{"{{clientName}}"}</code>, <code>{"{{firmName}}"}</code>,{" "}
            <code>{"{{nextDate}}"}</code>, <code>{"{{instrumentLabel}}"}</code>
          </p>
        </div>
        <div className="row-wrap">
          {!isAdmin && <Badge tone="warn">Read-only</Badge>}
          <label className="row-wrap" style={{ fontSize: 13 }}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            <span>Show archived</span>
          </label>
          <button
            type="button"
            className="btn btn-sm"
            disabled={loading}
            onClick={() => void load()}
          >
            Refresh
          </button>
        </div>
      </div>

      {!isAdmin && (
        <StatusNotice
          tone="warn"
          message="Template management is restricted to firm administrators. Advisers can preview and hand off active templates from Client 360."
        />
      )}

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && <StatusNotice message={notice} onDismiss={() => setNotice(null)} />}

      {isAdmin && (
        <form className="card stack-sm" onSubmit={handleSubmit}>
          <strong>{editing ? `Edit Template: ${editing.title}` : "Create Approved Template"}</strong>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Template Title *</span>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Maturity Check-in"
                disabled={saving}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Channel *</span>
              <select
                className="select"
                value={channel}
                onChange={(e) => setChannel(e.target.value as TemplateChannel)}
                disabled={saving}
              >
                <option value="WHATSAPP">WhatsApp</option>
                <option value="EMAIL">Email</option>
                <option value="CALL">Call Script</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">Category (optional)</span>
            <input
              className="input"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="e.g., MATURITY, ONBOARDING, FOLLOW_UP"
              disabled={saving}
            />
          </label>
          <label className="field">
            <span className="field-label">Template Body *</span>
            <textarea
              className="textarea"
              value={bodyTemplate}
              onChange={(e) => setBodyTemplate(e.target.value)}
              placeholder="Hello {{clientName}}, checking in from {{firmName}} regarding {{instrumentLabel}} due {{nextDate}}."
              disabled={saving}
              required
            />
          </label>
          <div className="row-wrap">
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Insert token:</span>
            {PLACEHOLDER_TOKENS.map((tok) => (
              <button
                key={tok}
                type="button"
                className="btn btn-sm"
                disabled={saving}
                onClick={() =>
                  setBodyTemplate((prev) => (prev ? `${prev} ${tok}` : tok))
                }
              >
                {tok}
              </button>
            ))}
          </div>
          <div className="row-wrap">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Saving..." : editing ? "Save Template Changes" : "Create Template"}
            </button>
            {editing && (
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={resetForm}
              >
                Cancel Edit
              </button>
            )}
          </div>
        </form>
      )}

      {loading && items.length === 0 ? (
        <LoadingPanel label="Loading communication templates..." />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title="No communication templates found"
          description={
            isAdmin
              ? "Create an approved template above so advisers can personalize handoffs safely."
              : "No active firm templates have been published yet."
          }
        />
      ) : (
        <div className="stack-sm">
          {visibleItems.map((tpl) => (
            <article key={tpl.id} className="task-row">
              <div className="row-between">
                <div className="row-wrap">
                  <strong>{tpl.title}</strong>
                  <Badge tone="info">{tpl.channel}</Badge>
                  {tpl.category && <Badge>{tpl.category}</Badge>}
                  {tpl.archivedAt ? (
                    <Badge tone="warn">ARCHIVED</Badge>
                  ) : (
                    <Badge tone="success">APPROVED</Badge>
                  )}
                </div>
                {isAdmin && !tpl.archivedAt && (
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={saving}
                      onClick={() => startEdit(tpl)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={saving}
                      onClick={() => void handleArchive(tpl)}
                    >
                      Archive
                    </button>
                  </div>
                )}
              </div>
              <p style={{ margin: 0, fontSize: 14, whiteSpace: "pre-wrap" }}>
                {tpl.bodyTemplate}
              </p>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                v{tpl.version} · Updated {formatDateTimeIst(tpl.updatedAt || tpl.createdAt)}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
