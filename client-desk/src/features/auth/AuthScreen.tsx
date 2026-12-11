import React, { useState } from "react";
import { loginWithPassword, updateWorkspaceSettings } from "../../api/endpoints";
import type { CrmFirm, CrmUser, WorkspaceSettings } from "../../api/types";
import { ErrorBanner } from "../../components/ui";

export function SignInView({
  expiredNotice,
  onSignedIn,
}: {
  expiredNotice?: string | null;
  onSignedIn: (session: { user: CrmUser; firm: CrmFirm }) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError("Enter both username and password.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await loginWithPassword(username.trim(), password);
      if (!res.authenticated || !res.user || !res.firm) {
        setError("Authentication failed. Please verify your credentials.");
        return;
      }
      onSignedIn({ user: res.user, firm: res.firm });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to reach Client Desk server. Please retry."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-wrap">
      <section className="card auth-card stack-md" aria-label="Sign in to AssetArray Client Desk">
        <div className="desk-brand">
          <span className="desk-brand-mark" aria-hidden="true">
            AA
          </span>
          <div className="desk-brand-text">
            <h1 className="desk-brand-title" style={{ fontSize: 20 }}>
              AssetArray Client Desk
            </h1>
            <p className="desk-brand-sub">Adviser relationship &amp; follow-up workspace</p>
          </div>
        </div>

        {expiredNotice && (
          <div className="banner banner-warn" role="status">
            <span>{expiredNotice}</span>
          </div>
        )}

        {error && (
          <ErrorBanner
            message={error}
            onRetry={() => {
              if (username.trim() && password) {
                void handleSubmit({ preventDefault() {} } as React.FormEvent);
              }
            }}
          />
        )}

        <form className="stack-md" onSubmit={handleSubmit}>
          <label className="field">
            <span className="field-label">Username</span>
            <input
              className="input"
              name="username"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="adviser@firm"
              required
            />
          </label>

          <label className="field">
            <span className="field-label">Password</span>
            <input
              className="input"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? "Signing in..." : "Sign in"}
          </button>
        </form>

        <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
          Sessions use server-issued HttpOnly cookies and CSRF protection. No tokens are stored
          in browser storage.
        </p>
      </section>
    </main>
  );
}

export function FirstRunSetupCard({
  settings,
  onSettingsUpdated,
  onAddFirstClient,
  onImportCsv,
  onDismiss,
}: {
  settings: WorkspaceSettings;
  onSettingsUpdated: (s: WorkspaceSettings) => void;
  onAddFirstClient: () => void;
  onImportCsv: () => void;
  onDismiss: () => void;
}) {
  const [firmName, setFirmName] = useState(settings.firmName || "");
  const [defaultFollowUpDays, setDefaultFollowUpDays] = useState(
    String(settings.defaultFollowUpDays || 3)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSaveSetup(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await updateWorkspaceSettings({
        firmName: firmName.trim() || settings.firmName,
        defaultFollowUpDays: Math.max(1, Math.min(90, Number(defaultFollowUpDays) || 3)),
        expectedVersion: settings.version,
      });
      onSettingsUpdated(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update workspace setup.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card stack-md" aria-label="First-run workspace setup">
      <div className="row-between">
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>Welcome to your empty Client Desk</h2>
          <p style={{ margin: "4px 0 0", fontSize: 14, color: "var(--text-muted)" }}>
            Your roster starts clean with zero sample clients. Confirm your desk preferences,
            then add or import your first client.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={onDismiss}>
          Hide Setup
        </button>
      </div>

      {error && <ErrorBanner message={error} />}

      <form className="form-grid form-grid-2" onSubmit={handleSaveSetup}>
        <label className="field">
          <span className="field-label">Practice / Firm Name</span>
          <input
            className="input"
            value={firmName}
            onChange={(e) => setFirmName(e.target.value)}
            placeholder="Firm or Advisory Desk Name"
          />
        </label>
        <label className="field">
          <span className="field-label">Default Follow-up Reminder (days)</span>
          <input
            className="input"
            type="number"
            min={1}
            max={90}
            value={defaultFollowUpDays}
            onChange={(e) => setDefaultFollowUpDays(e.target.value)}
          />
        </label>
        <div className="row-wrap" style={{ gridColumn: "1 / -1" }}>
          <span className="badge">Timezone: {settings.timezone || "Asia/Kolkata"}</span>
          <button type="submit" className="btn" disabled={saving}>
            {saving ? "Saving..." : "Save Preferences"}
          </button>
          <button type="button" className="btn btn-primary" onClick={onAddFirstClient}>
            + Add First Client
          </button>
          <button type="button" className="btn" onClick={onImportCsv}>
            Import Clients CSV
          </button>
        </div>
      </form>
    </section>
  );
}
