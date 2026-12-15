import { useCallback, useEffect, useState } from "react";
import {
  fetchCurrentSession,
  getWorkspaceSettings,
  listClients,
  logoutSession,
} from "../api/endpoints";
import { clearAuthState, registerSessionExpiredHandler } from "../api/client";
import { subscribeCacheClear } from "../api/queryStore";
import type { CrmClient, CrmFirm, CrmUser, WorkspaceSettings } from "../api/types";
import { CreateClientModal } from "../components/CreateClientModal";
import { InteractionLoggerModal } from "../components/InteractionLoggerModal";
import { LoadingPanel, Modal, StatusNotice } from "../components/ui";
import { FirstRunSetupCard, SignInView } from "../features/auth/AuthScreen";
import { CalendarScreen } from "../features/calendar/CalendarScreen";
import { ClientProfileScreen } from "../features/clients/ClientProfileScreen";
import { ClientsScreen } from "../features/clients/ClientsScreen";
import { ImportsScreen } from "../features/imports/ImportsScreen";
import { OpportunitiesScreen } from "../features/opportunities/OpportunitiesScreen";
import { PipelineScreen } from "../features/pipeline/PipelineScreen";
import { ReportsScreen } from "../features/reports/ReportsScreen";
import { SettingsScreen } from "../features/settings/SettingsScreen";
import { TodayScreen } from "../features/today/TodayScreen";

type RouteId =
  | "today"
  | "clients"
  | "pipeline"
  | "calendar"
  | "opportunities"
  | "imports"
  | "reports"
  | "settings";

const DESKTOP_NAV: Array<{ id: RouteId; label: string }> = [
  { id: "today", label: "Today" },
  { id: "clients", label: "Clients" },
  { id: "pipeline", label: "Pipeline" },
  { id: "calendar", label: "Calendar" },
  { id: "opportunities", label: "Opportunities" },
  { id: "imports", label: "Imports" },
  { id: "reports", label: "Reports" },
  { id: "settings", label: "Settings" },
];

export function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [user, setUser] = useState<CrmUser | null>(null);
  const [firm, setFirm] = useState<CrmFirm | null>(null);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);
  const [expiredNotice, setExpiredNotice] = useState<string | null>(null);

  const [route, setRoute] = useState<RouteId>("today");
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [showFirstRunSetup, setShowFirstRunSetup] = useState(false);

  const [moreOpen, setMoreOpen] = useState(false);
  const [quickActionOpen, setQuickActionOpen] = useState(false);
  const [createClientOpen, setCreateClientOpen] = useState(false);

  // Quick "+ Log Interaction" picker from global shell
  const [pickClientOpen, setPickClientOpen] = useState(false);
  const [pickerClients, setPickerClients] = useState<CrmClient[]>([]);
  const [quickLogClient, setQuickLogClient] = useState<CrmClient | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const resetUiForSignOut = useCallback((reason?: string) => {
    setUser(null);
    setFirm(null);
    setSettings(null);
    setSelectedClientId(null);
    setRoute("today");
    setMoreOpen(false);
    setQuickActionOpen(false);
    setCreateClientOpen(false);
    setPickClientOpen(false);
    setQuickLogClient(null);
    setShowFirstRunSetup(false);
    if (reason) setExpiredNotice(reason);
  }, []);

  useEffect(() => {
    registerSessionExpiredHandler((reason) => {
      resetUiForSignOut(reason);
    });
    const unsub = subscribeCacheClear(() => {
      setPickerClients([]);
      setQuickLogClient(null);
    });
    return () => {
      registerSessionExpiredHandler(null);
      unsub();
    };
  }, [resetUiForSignOut]);

  const hydrateWorkspace = useCallback(async (u: CrmUser, f: CrmFirm) => {
    setUser(u);
    setFirm(f);
    setExpiredNotice(null);
    try {
      const [settingsRes, clientsRes] = await Promise.all([
        getWorkspaceSettings(),
        listClients({ limit: 1 }),
      ]);
      setSettings(settingsRes.settings);
      setShowFirstRunSetup(clientsRes.items.length === 0);
    } catch {
      setSettings({
        firmId: f.id,
        firmName: f.name,
        timezone: f.timezone || "Asia/Kolkata",
        weekendShiftPolicy: "KEEP_EXACT",
        defaultLeadDays: [14, 7],
        defaultFollowUpDays: 3,
        holidays: [],
        version: 1,
      });
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetchCurrentSession();
        if (!active) return;
        if (res.authenticated && res.user && res.firm) {
          await hydrateWorkspace(res.user, res.firm);
        }
      } catch {
        // Not signed in yet
      } finally {
        if (active) setBootstrapping(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateWorkspace]);

  async function handleSignOut() {
    try {
      await logoutSession();
    } finally {
      clearAuthState();
      resetUiForSignOut();
    }
  }

  async function openQuickInteractionPicker() {
    setQuickActionOpen(false);
    try {
      const res = await listClients({ limit: 50 });
      setPickerClients(res.items);
      if (res.items.length === 0) {
        setCreateClientOpen(true);
        setNotice("Add a client first before logging an interaction.");
        return;
      }
      setPickClientOpen(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not load clients.");
    }
  }

  function navigateTo(next: RouteId) {
    setRoute(next);
    setSelectedClientId(null);
    setMoreOpen(false);
  }

  function openClient(clientId: string) {
    setRoute("clients");
    setSelectedClientId(clientId);
    setMoreOpen(false);
  }

  if (bootstrapping) {
    return (
      <main className="auth-wrap">
        <div className="auth-card">
          <LoadingPanel label="Checking Client Desk session..." />
        </div>
      </main>
    );
  }

  if (!user || !firm) {
    return (
      <SignInView
        expiredNotice={expiredNotice}
        onSignedIn={({ user: u, firm: f }) => {
          void hydrateWorkspace(u, f);
        }}
      />
    );
  }

  const activeSettings: WorkspaceSettings = settings || {
    firmId: firm.id,
    firmName: firm.name,
    timezone: firm.timezone || "Asia/Kolkata",
    weekendShiftPolicy: "KEEP_EXACT",
    defaultLeadDays: [14, 7],
    defaultFollowUpDays: 3,
    holidays: [],
    version: 1,
  };

  return (
    <div className="desk-shell">
      <aside className="desk-sidebar" aria-label="Primary navigation">
        <div>
          <div className="desk-brand">
            <span className="desk-brand-mark" aria-hidden="true">
              AA
            </span>
            <div className="desk-brand-text">
              <p className="desk-brand-title">Client Desk</p>
              <p className="desk-brand-sub">{activeSettings.firmName}</p>
            </div>
          </div>

          <nav className="desk-nav-list">
            {DESKTOP_NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                className="desk-nav-item"
                aria-current={route === item.id ? "page" : undefined}
                onClick={() => navigateTo(item.id)}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="stack-sm">
          <div style={{ fontSize: 12, color: "var(--text-muted)", padding: "0 8px" }}>
            {user.displayName} · {user.role}
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void handleSignOut()}>
            Sign Out
          </button>
        </div>
      </aside>

      <div className="desk-main-wrap">
        <header className="desk-topbar">
          <div className="desk-brand">
            <span className="desk-brand-mark" aria-hidden="true">
              AA
            </span>
            <div className="desk-brand-text">
              <p className="desk-brand-title">AssetArray Client Desk</p>
              <p className="desk-brand-sub">{activeSettings.firmName}</p>
            </div>
          </div>
          <div className="desk-topbar-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void openQuickInteractionPicker()}
            >
              + Log Interaction
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setCreateClientOpen(true)}
            >
              + New Client
            </button>
          </div>
        </header>

        <main className="desk-content">
          {notice && (
            <div style={{ marginBottom: 14 }}>
              <StatusNotice message={notice} onDismiss={() => setNotice(null)} />
            </div>
          )}

          {route === "today" && showFirstRunSetup && (
            <div style={{ marginBottom: 18 }}>
              <FirstRunSetupCard
                settings={activeSettings}
                onSettingsUpdated={(s) => setSettings(s)}
                onAddFirstClient={() => setCreateClientOpen(true)}
                onImportCsv={() => navigateTo("imports")}
                onDismiss={() => setShowFirstRunSetup(false)}
              />
            </div>
          )}

          {route === "today" && (
            <TodayScreen
              defaultFollowUpDays={activeSettings.defaultFollowUpDays}
              onOpenClient={openClient}
              onAddClient={() => setCreateClientOpen(true)}
              onNotify={setNotice}
              refreshSignal={refreshSignal}
            />
          )}

          {route === "clients" && selectedClientId && (
            <ClientProfileScreen
              clientId={selectedClientId}
              userRole={user.role}
              defaultFollowUpDays={activeSettings.defaultFollowUpDays}
              onBack={() => setSelectedClientId(null)}
              onNotify={(msg) => {
                setNotice(msg);
                setRefreshSignal((x) => x + 1);
              }}
            />
          )}

          {route === "clients" && !selectedClientId && (
            <ClientsScreen
              onSelectClient={openClient}
              onAddClient={() => setCreateClientOpen(true)}
              onImportCsv={() => navigateTo("imports")}
              refreshSignal={refreshSignal}
            />
          )}

          {route === "pipeline" && (
            <PipelineScreen onOpenClient={openClient} onNotify={setNotice} />
          )}

          {route === "calendar" && <CalendarScreen onOpenClient={openClient} />}

          {route === "opportunities" && (
            <OpportunitiesScreen onOpenClient={openClient} onNotify={setNotice} />
          )}

          {route === "imports" && (
            <ImportsScreen
              onCompleted={() => {
                setShowFirstRunSetup(false);
                setRefreshSignal((x) => x + 1);
              }}
              onNotify={setNotice}
            />
          )}

          {route === "reports" && <ReportsScreen onNotify={setNotice} />}

          {route === "settings" && (
            <SettingsScreen
              user={user}
              settings={activeSettings}
              onSettingsUpdated={(s) => setSettings(s)}
              onSignOut={() => void handleSignOut()}
              onNotify={setNotice}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation (<768px) */}
      <nav className="desk-bottom-nav" aria-label="Mobile navigation">
        <button
          type="button"
          className="desk-bottom-btn"
          aria-current={route === "today" ? "page" : undefined}
          onClick={() => navigateTo("today")}
        >
          Today
        </button>
        <button
          type="button"
          className="desk-bottom-btn"
          aria-current={route === "clients" ? "page" : undefined}
          onClick={() => navigateTo("clients")}
        >
          Clients
        </button>
        <button
          type="button"
          className="desk-bottom-fab"
          aria-label="Log interaction or add client"
          onClick={() => setQuickActionOpen(true)}
        >
          + Log / Add
        </button>
        <button
          type="button"
          className="desk-bottom-btn"
          aria-current={route === "calendar" ? "page" : undefined}
          onClick={() => navigateTo("calendar")}
        >
          Calendar
        </button>
        <button
          type="button"
          className="desk-bottom-btn"
          aria-current={
            ["pipeline", "opportunities", "imports", "reports", "settings"].includes(route)
              ? "page"
              : undefined
          }
          onClick={() => setMoreOpen(true)}
        >
          More
        </button>
      </nav>

      {/* Mobile More Menu */}
      <Modal open={moreOpen} title="More Sections" onClose={() => setMoreOpen(false)}>
        <div className="stack-sm">
          {(
            [
              ["pipeline", "Onboarding Pipeline"],
              ["opportunities", "Opportunities"],
              ["imports", "CSV Import Wizard"],
              ["reports", "Reports & Exports"],
              ["settings", "Settings"],
            ] as Array<[RouteId, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="btn"
              style={{ justifyContent: "flex-start" }}
              onClick={() => navigateTo(id)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="btn btn-danger"
            style={{ justifyContent: "flex-start" }}
            onClick={() => void handleSignOut()}
          >
            Sign Out
          </button>
        </div>
      </Modal>

      {/* Mobile + Log / Add Action Sheet */}
      <Modal
        open={quickActionOpen}
        title="Quick Action"
        onClose={() => setQuickActionOpen(false)}
      >
        <div className="stack-sm">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void openQuickInteractionPicker()}
          >
            + Log Client Interaction (&lt;30s)
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setQuickActionOpen(false);
              setCreateClientOpen(true);
            }}
          >
            + Add New Client
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setQuickActionOpen(false);
              navigateTo("imports");
            }}
          >
            Import Clients CSV
          </button>
        </div>
      </Modal>

      {/* Global Create Client Modal */}
      <CreateClientModal
        open={createClientOpen}
        onClose={() => setCreateClientOpen(false)}
        onCreated={(c) => {
          setShowFirstRunSetup(false);
          setNotice(`Client "${c.displayName}" added.`);
          setRefreshSignal((x) => x + 1);
          openClient(c.id);
        }}
        onOpenExisting={(id) => openClient(id)}
      />

      {/* Quick Log Client Picker */}
      <Modal
        open={pickClientOpen}
        title="Select Client to Log Interaction"
        onClose={() => setPickClientOpen(false)}
      >
        <div className="stack-sm">
          {pickerClients.map((c) => (
            <button
              key={c.id}
              type="button"
              className="btn"
              style={{ justifyContent: "space-between" }}
              onClick={() => {
                setPickClientOpen(false);
                setQuickLogClient(c);
              }}
            >
              <span>{c.displayName}</span>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {c.phone || c.email || c.lifecycleStatus}
              </span>
            </button>
          ))}
        </div>
      </Modal>

      {quickLogClient && (
        <InteractionLoggerModal
          open={Boolean(quickLogClient)}
          onClose={() => setQuickLogClient(null)}
          client={quickLogClient}
          defaultFollowUpDays={activeSettings.defaultFollowUpDays}
          onSaved={({ summary }) => {
            setNotice(summary);
            setRefreshSignal((x) => x + 1);
          }}
        />
      )}
    </div>
  );
}
