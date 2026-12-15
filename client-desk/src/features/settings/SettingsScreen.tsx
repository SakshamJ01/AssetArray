import React, { useEffect, useState } from "react";
import { updateWorkspaceSettings } from "../../api/endpoints";
import type { CrmUser, WeekendShiftPolicy, WorkspaceSettings } from "../../api/types";
import { Badge, ErrorBanner } from "../../components/ui";
import { AuditLogPanel } from "../audit/AuditLogPanel";
import { CrosswalkPreviewPanel } from "../integration/CrosswalkPreviewPanel";
import { TemplatesPanel } from "../templates/TemplatesPanel";

type SettingsTab = "workspace" | "templates" | "audit";

export function SettingsScreen({
  user,
  permissions,
  settings,
  onSettingsUpdated,
  onSignOut,
  onNotify,
}: {
  user: CrmUser;
  permissions?: string[];
  settings: WorkspaceSettings;
  onSettingsUpdated: (next: WorkspaceSettings) => void;
  onSignOut: () => void;
  onNotify: (msg: string) => void;
}) {
  const roleUpper = String(user.role || "").toUpperCase();
  const isAdmin =
    roleUpper === "ADMIN" ||
    Boolean(permissions?.some((p) => p === "crm:admin" || p === "CRM_ADMIN"));
  const canViewAudit =
    isAdmin ||
    roleUpper === "COMPLIANCE" ||
    Boolean(permissions?.some((p) => p === "audit:read" || p === "AUDIT_READ"));

  const [tab, setTab] = useState<SettingsTab>("workspace");

  const [firmName, setFirmName] = useState(settings.firmName || "");
  const [timezone, setTimezone] = useState(settings.timezone || "Asia/Kolkata");
  const [weekendShiftPolicy, setWeekendShiftPolicy] = useState<WeekendShiftPolicy>(
    settings.weekendShiftPolicy || "KEEP_EXACT"
  );
  const [defaultFollowUpDays, setDefaultFollowUpDays] = useState(
    String(settings.defaultFollowUpDays ?? 3)
  );
  const [defaultLeadDays, setDefaultLeadDays] = useState<number[]>(
    settings.defaultLeadDays || [14, 7]
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFirmName(settings.firmName || "");
    setTimezone(settings.timezone || "Asia/Kolkata");
    setWeekendShiftPolicy(settings.weekendShiftPolicy || "KEEP_EXACT");
    setDefaultFollowUpDays(String(settings.defaultFollowUpDays ?? 3));
    setDefaultLeadDays(settings.defaultLeadDays || [14, 7]);
  }, [settings]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setSaving(true);
    setError(null);
    try {
      const res = await updateWorkspaceSettings({
        firmName: firmName.trim() || settings.firmName,
        timezone,
        weekendShiftPolicy,
        defaultFollowUpDays: Math.max(1, Math.min(90, Number(defaultFollowUpDays) || 3)),
        defaultLeadDays,
        expectedVersion: settings.version,
      });
      onSettingsUpdated(res.settings);
      onNotify("Workspace settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">Workspace preferences, reminder policies, and session security</p>
        </div>
      </div>

      {error && <ErrorBanner message={error} />}

      <section className="card row-between">
        <div>
          <strong>Signed in as {user.displayName}</strong>
          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Username: {user.username} · Role: {user.role} · Firm ID: {user.firmId}
          </div>
        </div>
        <button type="button" className="btn btn-danger" onClick={onSignOut}>
          Sign Out
        </button>
      </section>

      <div className="tabs" role="tablist" aria-label="Settings sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "workspace"}
          className="tab-btn"
          onClick={() => setTab("workspace")}
        >
          Workspace &amp; Crosswalk
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "templates"}
          className="tab-btn"
          onClick={() => setTab("templates")}
        >
          Communication Templates
        </button>
        {canViewAudit && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audit"}
            className="tab-btn"
            onClick={() => setTab("audit")}
          >
            Audit Log
          </button>
        )}
      </div>

      {tab === "workspace" && (
        <>
          <form className="card stack-md" onSubmit={handleSave}>
        <div className="row-between">
          <h2 style={{ margin: 0, fontSize: 17 }}>Workspace &amp; Reminder Preferences</h2>
          <div className="row-wrap">
            {!isAdmin && <Badge tone="warn">Read-only</Badge>}
            <Badge tone="info">Client Desk</Badge>
          </div>
        </div>

        {!isAdmin && (
          <div className="banner banner-warn" role="status">
            <span>
              Workspace settings are read-only for your role ({user.role}). Only firm
              administrators can modify workspace and reminder preferences.
            </span>
          </div>
        )}

        <div className="form-grid form-grid-2">
          <label className="field">
            <span className="field-label">Firm / Desk Name</span>
            <input
              className="input"
              value={firmName}
              disabled={!isAdmin || saving}
              onChange={(e) => setFirmName(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Timezone</span>
            <select
              className="select"
              value={timezone}
              disabled={!isAdmin || saving}
              onChange={(e) => setTimezone(e.target.value)}
            >
              <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
            </select>
          </label>
        </div>

        <div className="form-grid form-grid-2">
          <label className="field">
            <span className="field-label">Weekend Reminder Policy</span>
            <select
              className="select"
              value={weekendShiftPolicy}
              disabled={!isAdmin || saving}
              onChange={(e) => setWeekendShiftPolicy(e.target.value as WeekendShiftPolicy)}
            >
              <option value="KEEP_EXACT">Keep exact calendar date</option>
              <option value="PREVIOUS_WORKING_DAY">Shift reminder to previous working day</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Default Follow-up Horizon (days)</span>
            <input
              type="number"
              min={1}
              max={90}
              className="input"
              value={defaultFollowUpDays}
              disabled={!isAdmin || saving}
              onChange={(e) => setDefaultFollowUpDays(e.target.value)}
            />
          </label>
        </div>

        <div className="row-wrap">
          <span className="field-label">Default Maturity Lead Days:</span>
          {[30, 14, 7].map((d) => (
            <label key={d} className="row-wrap" style={{ minHeight: 36 }}>
              <input
                type="checkbox"
                checked={defaultLeadDays.includes(d)}
                disabled={!isAdmin || saving}
                onChange={(e) =>
                  setDefaultLeadDays((prev) =>
                    e.target.checked ? [...prev, d].sort((a, b) => b - a) : prev.filter((x) => x !== d)
                  )
                }
              />
              <span>{d} days</span>
            </label>
          ))}
        </div>

        <button
          type="submit"
          className="btn btn-primary"
          disabled={!isAdmin || saving}
          style={{ alignSelf: "flex-start" }}
        >
          {saving ? "Saving..." : "Save Workspace Settings"}
        </button>
      </form>

          {isAdmin && <CrosswalkPreviewPanel />}
        </>
      )}

      {tab === "templates" && (
        <TemplatesPanel isAdmin={isAdmin} onNotify={onNotify} />
      )}

      {tab === "audit" && canViewAudit && <AuditLogPanel />}
    </div>
  );
}
