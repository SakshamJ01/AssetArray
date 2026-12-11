import React, { useCallback, useEffect, useState } from "react";
import {
  archiveClient,
  cancelFinancialEvent,
  completeTask,
  createClientTask,
  createFinancialEvent,
  createOnboardingCase,
  createOpportunity,
  getClientDetail,
  getClientTimeline,
  restoreClient,
  transitionOpportunity,
  updateClient,
  updateOnboardingStep,
} from "../../api/endpoints";
import type {
  ClientDetailResponse,
  ClientPriority,
  ContactChannel,
  FinancialEventStatus,
  FinancialEventType,
  LifecycleStatus,
  OnboardingStepStatus,
  OpportunityStage,
  TimelineItem,
} from "../../api/types";
import { InteractionLoggerModal } from "../../components/InteractionLoggerModal";
import { Badge, EmptyState, ErrorBanner, LoadingPanel, Modal } from "../../components/ui";
import { PortfolioLinkPanel } from "../integration/PortfolioLinkPanel";
import { formatDateTimeIst, formatInrDecimal, formatReadableDate, getTodayIst } from "../../utils/date";
import { evaluateHandoffAvailability, type PendingHandoff } from "../../utils/handoff";

type ProfileTab =
  | "timeline"
  | "tasks"
  | "onboarding"
  | "dates"
  | "opportunities"
  | "portfolio"
  | "archive";

const LEAD_DAY_CHOICES = [30, 14, 7];

export function ClientProfileScreen({
  clientId,
  defaultFollowUpDays,
  onBack,
  onNotify,
}: {
  clientId: string;
  defaultFollowUpDays: number;
  onBack: () => void;
  onNotify: (msg: string) => void;
}) {
  const [detail, setDetail] = useState<ClientDetailResponse | null>(null);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [tab, setTab] = useState<ProfileTab>("timeline");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [logOpen, setLogOpen] = useState(false);
  const [logInitialChannel, setLogInitialChannel] = useState<ContactChannel | undefined>(undefined);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<PendingHandoff | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editStage, setEditStage] = useState<LifecycleStatus>("LEAD");
  const [editPriority, setEditPriority] = useState<ClientPriority>("MEDIUM");
  const [editNotes, setEditNotes] = useState("");

  // New Task form
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState(getTodayIst());
  const [taskPriority, setTaskPriority] = useState<ClientPriority>("MEDIUM");

  // New Manual Financial Date form
  const [evType, setEvType] = useState<FinancialEventType>("MATURITY");
  const [evLabel, setEvLabel] = useState("");
  const [evDate, setEvDate] = useState(getTodayIst());
  const [evStatus, setEvStatus] = useState<FinancialEventStatus>("CONFIRMED");
  const [evLeadDays, setEvLeadDays] = useState<number[]>([14, 7]);
  const [evNote, setEvNote] = useState("");

  // New Opportunity form
  const [oppCategory, setOppCategory] = useState("Bonds");
  const [oppDesc, setOppDesc] = useState("");
  const [oppAmount, setOppAmount] = useState("");
  const [oppFollowUp, setOppFollowUp] = useState("");

  // Archive form
  const [archiveReason, setArchiveReason] = useState("");
  const [taskPolicy, setTaskPolicy] = useState<"CANCEL_OPEN" | "KEEP">("CANCEL_OPEN");

  const loadAll = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const [d, t] = await Promise.all([
        getClientDetail(clientId),
        getClientTimeline(clientId),
      ]);
      setDetail(d);
      setTimeline(t.items);
      setEditName(d.client.displayName);
      setEditPhone(d.client.phone || "");
      setEditEmail(d.client.email || "");
      setEditStage(d.client.lifecycleStatus);
      setEditPriority(d.client.priority);
      setEditNotes(d.client.notes || "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load client profile.");
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!pendingHandoff) return;
    const onFocus = () => {
      if (document.visibilityState === "hidden") return;
      setLogInitialChannel(pendingHandoff.channel);
      setHandoffNotice(
        `Returned from ${pendingHandoff.channel === "WHATSAPP" ? "WhatsApp" : "Call"} handoff. Confirm outcome below.`
      );
      setLogOpen(true);
      setPendingHandoff(null);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pendingHandoff]);

  if (loading && !detail) {
    return <LoadingPanel label="Loading Client 360 profile..." />;
  }

  if (!detail) {
    return (
      <div className="stack-md">
        <button type="button" className="btn" onClick={onBack}>
          &larr; Back to Clients
        </button>
        <ErrorBanner message={error || "Client record unavailable."} onRetry={() => void loadAll()} />
      </div>
    );
  }

  const { client } = detail;
  const handoff = evaluateHandoffAvailability({
    phone: client.phone,
    contactConsent: client.contactConsent,
    clientName: client.displayName,
  });

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await updateClient(client.id, {
        displayName: editName.trim(),
        phone: editPhone.trim(),
        email: editEmail.trim(),
        lifecycleStatus: editStage,
        priority: editPriority,
        notes: editNotes.trim(),
        expectedVersion: client.version,
      });
      setEditOpen(false);
      onNotify("Client profile updated.");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed.");
    }
  }

  async function handleAddTask(e: React.FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    try {
      await createClientTask(client.id, {
        title: taskTitle.trim(),
        dueDate: taskDue,
        priority: taskPriority,
        timezone: "Asia/Kolkata",
      });
      setTaskTitle("");
      onNotify("Follow-up task added.");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add task.");
    }
  }

  async function handleCreateFinancialEvent(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await createFinancialEvent(client.id, {
        type: evType,
        instrumentLabel: evLabel.trim() || undefined,
        eventDate: evDate,
        timezone: "Asia/Kolkata",
        leadDays: evLeadDays,
        status: evStatus,
        provenance: "MANUAL_ADVISER",
        sourceNote: evNote.trim() || undefined,
      });
      setEvLabel("");
      setEvNote("");
      onNotify(`Saved ${evType} date (${res.tasks.length} reminder task(s) created).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save financial date.");
    }
  }

  async function handleAddOpportunity(e: React.FormEvent) {
    e.preventDefault();
    try {
      await createOpportunity(client.id, {
        productCategory: oppCategory.trim(),
        description: oppDesc.trim() || undefined,
        indicatedAmount: oppAmount.trim() || undefined,
        currency: "INR",
        followUpDate: oppFollowUp || undefined,
      });
      setOppDesc("");
      setOppAmount("");
      setOppFollowUp("");
      onNotify("Opportunity recorded.");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add opportunity.");
    }
  }

  async function handleArchive(e: React.FormEvent) {
    e.preventDefault();
    if (!archiveReason.trim()) return;
    try {
      const res = await archiveClient(client.id, client.version, archiveReason.trim(), taskPolicy);
      onNotify(`Client archived (${res.cancelledTasksCount} task(s) cancelled).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not archive client.");
    }
  }

  async function handleRestore() {
    try {
      await restoreClient(client.id, client.version);
      onNotify("Client restored to active book.");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore client.");
    }
  }

  return (
    <div className="stack-lg">
      <div>
        <button type="button" className="btn btn-sm" onClick={onBack}>
          &larr; Back to Clients
        </button>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <section className="card stack-md">
        <div className="row-between">
          <div>
            <div className="row-wrap">
              <h1 className="page-title">{client.displayName}</h1>
              <Badge tone={client.archivedAt ? "warn" : "success"}>
                {client.archivedAt ? "ARCHIVED" : client.lifecycleStatus}
              </Badge>
              <Badge>{client.priority}</Badge>
            </div>
            <p className="page-subtitle">
              {client.phone || "No phone"} · {client.email || "No email"}
              {client.city ? ` · ${client.city}` : ""} · Last contact:{" "}
              {formatDateTimeIst(client.lastContactAt)}
            </p>
          </div>
          <div className="row-wrap">
            {handoff.canCall && handoff.callHref ? (
              <a
                href={handoff.callHref}
                className="btn btn-sm"
                onClick={() =>
                  setPendingHandoff({
                    clientId: client.id,
                    clientDisplayName: client.displayName,
                    channel: "CALL",
                    openedAt: Date.now(),
                  })
                }
              >
                Call
              </a>
            ) : (
              <button type="button" className="btn btn-sm" disabled title={handoff.disabledReason || ""}>
                Call
              </button>
            )}
            {handoff.canWhatsApp && handoff.whatsAppHref ? (
              <a
                href={handoff.whatsAppHref}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm"
                onClick={() =>
                  setPendingHandoff({
                    clientId: client.id,
                    clientDisplayName: client.displayName,
                    channel: "WHATSAPP",
                    openedAt: Date.now(),
                  })
                }
              >
                WhatsApp
              </a>
            ) : (
              <button type="button" className="btn btn-sm" disabled title={handoff.disabledReason || ""}>
                WhatsApp
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setLogInitialChannel(client.preferredChannel);
                setHandoffNotice(null);
                setLogOpen(true);
              }}
            >
              + Log Interaction
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setEditOpen(true)}>
              Edit
            </button>
          </div>
        </div>
        {client.notes && (
          <p style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
            <strong>Notes:</strong> {client.notes}
          </p>
        )}
      </section>

      <div className="tabs" role="tablist" aria-label="Client profile sections">
        {(
          [
            ["timeline", "Timeline"],
            ["tasks", `Tasks (${detail.openTasks.length})`],
            ["onboarding", `Onboarding (${detail.onboardingCases.length})`],
            ["dates", `Financial Dates (${detail.financialEvents.length})`],
            ["opportunities", `Opportunities (${detail.opportunities.length})`],
            ["portfolio", "Portfolio Link"],
            ["archive", "Archive / Restore"],
          ] as Array<[ProfileTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className="tab-btn"
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "timeline" && (
        <div className="stack-sm">
          {timeline.length === 0 ? (
            <EmptyState
              title="No interactions yet"
              description="Log a call, WhatsApp check-in, or meeting note in under 30 seconds."
              action={
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setLogOpen(true)}
                >
                  + Log First Interaction
                </button>
              }
            />
          ) : (
            timeline.map((item) => {
              const actorLabel = item.actorUsername || item.actorName;
              const fallbackSummary =
                item.kind === "AUDIT"
                  ? [
                      item.action ? item.action.replace(/_/g, " ") : "Audit event",
                      actorLabel ? `by ${actorLabel}` : null,
                      item.reason ? `Reason: ${item.reason}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "Recorded activity";
              return (
                <article key={item.id} className="card stack-sm">
                  <div className="row-between">
                    <div className="row-wrap">
                      <Badge tone="info">{item.channel || item.kind || "EVENT"}</Badge>
                      {item.outcome && <Badge tone="success">{item.outcome}</Badge>}
                      {item.action && <Badge>{item.action}</Badge>}
                    </div>
                    <span className="tabular-nums" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {formatDateTimeIst(
                        item.performedAt || item.timestamp || item.occurredAt || item.createdAt
                      )}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 14 }}>
                    {item.note || item.summary || fallbackSummary}
                  </p>
                </article>
              );
            })
          )}
        </div>
      )}

      {tab === "tasks" && (
        <div className="stack-md">
          <form className="card stack-sm" onSubmit={handleAddTask}>
            <strong>Add Follow-up Task</strong>
            <div className="form-grid form-grid-2">
              <input
                className="input"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="e.g., Call regarding NCD maturity"
                required
              />
              <div className="row-wrap">
                <input
                  type="date"
                  className="input"
                  style={{ flex: 1 }}
                  value={taskDue}
                  onChange={(e) => setTaskDue(e.target.value)}
                  required
                />
                <select
                  className="select"
                  style={{ width: 120 }}
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as ClientPriority)}
                >
                  <option value="LOW">Low</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="HIGH">High</option>
                </select>
                <button type="submit" className="btn btn-primary">
                  Add
                </button>
              </div>
            </div>
          </form>

          {detail.openTasks.length === 0 ? (
            <EmptyState
              title="No open tasks"
              description="Schedule a follow-up above or log an interaction."
            />
          ) : (
            detail.openTasks.map((t) => (
              <div key={t.id} className="card row-between">
                <div>
                  <strong>{t.title}</strong>
                  <div className="tabular-nums" style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    Due {formatReadableDate(t.dueDate)} · {t.status} · {t.priority}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    setError(null);
                    try {
                      await completeTask(t.id, { expectedVersion: t.version, outcome: "Completed" });
                      onNotify("Task completed.");
                      await loadAll();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : "Could not complete task.");
                    }
                  }}
                >
                  Complete
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "onboarding" && (
        <div className="stack-md">
          <div className="row-between">
            <strong>Onboarding Cases</strong>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={async () => {
                setError(null);
                try {
                  await createOnboardingCase(client.id);
                  onNotify("Onboarding checklist started.");
                  await loadAll();
                } catch (err) {
                  setError(
                    err instanceof Error ? err.message : "Could not start onboarding checklist."
                  );
                }
              }}
            >
              + Start Onboarding Checklist
            </button>
          </div>
          {detail.onboardingCases.length === 0 ? (
            <EmptyState
              title="No onboarding cases"
              description="Start an onboarding checklist to track KYC admin status and mandatory documents."
            />
          ) : (
            detail.onboardingCases.map((oc) => (
              <div key={oc.id} className="card stack-sm">
                <div className="row-between">
                  <strong>Stage: {oc.stage}</strong>
                  <Badge>{oc.kycAdminStatus || "Pending"}</Badge>
                </div>
                {oc.steps.map((step) => (
                  <div key={step.key} className="row-between" style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
                    <span>{step.label}</span>
                    <select
                      className="select"
                      style={{ width: 170 }}
                      value={step.status}
                      aria-label={`Status for ${step.label}`}
                      onChange={async (e) => {
                        setError(null);
                        try {
                          await updateOnboardingStep(oc.id, step.key, {
                            expectedVersion: oc.version,
                            status: e.target.value as OnboardingStepStatus,
                          });
                          onNotify(`Updated step ${step.label}`);
                          await loadAll();
                        } catch (err) {
                          setError(
                            err instanceof Error ? err.message : "Could not update onboarding step."
                          );
                        }
                      }}
                    >
                      <option value="PENDING">Pending</option>
                      <option value="IN_PROGRESS">In Progress</option>
                      <option value="COMPLETED">Completed</option>
                      <option value="WAIVED">Waived</option>
                      <option value="REJECTED">Rejected</option>
                    </select>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      )}

      {tab === "dates" && (
        <div className="stack-md">
          <form className="card stack-sm" onSubmit={handleCreateFinancialEvent}>
            <strong>Add Manual Financial Date</strong>
            <div className="form-grid form-grid-2">
              <label className="field">
                <span className="field-label">Type</span>
                <select
                  className="select"
                  value={evType}
                  onChange={(e) => setEvType(e.target.value as FinancialEventType)}
                >
                  <option value="MATURITY">Maturity</option>
                  <option value="RENEWAL">Renewal</option>
                  <option value="COUPON_DUE">Coupon Due</option>
                  <option value="REVIEW_DUE">Review Due</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Instrument Label</span>
                <input
                  className="input"
                  value={evLabel}
                  onChange={(e) => setEvLabel(e.target.value)}
                  placeholder="e.g., HDFC FD #4021 or REC 54EC Bond"
                />
              </label>
              <label className="field">
                <span className="field-label">Event Date (IST)</span>
                <input
                  type="date"
                  className="input"
                  value={evDate}
                  onChange={(e) => setEvDate(e.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Date Certainty</span>
                <select
                  className="select"
                  value={evStatus}
                  onChange={(e) => setEvStatus(e.target.value as FinancialEventStatus)}
                >
                  <option value="CONFIRMED">Confirmed</option>
                  <option value="ESTIMATED">Estimated</option>
                  <option value="UNKNOWN">Unknown</option>
                </select>
              </label>
            </div>
            <div className="row-wrap">
              <span className="field-label">Reminder lead days:</span>
              {LEAD_DAY_CHOICES.map((d) => (
                <label key={d} className="row-wrap" style={{ minHeight: 36 }}>
                  <input
                    type="checkbox"
                    checked={evLeadDays.includes(d)}
                    onChange={(e) =>
                      setEvLeadDays((prev) =>
                        e.target.checked ? [...prev, d].sort((a, b) => b - a) : prev.filter((x) => x !== d)
                      )
                    }
                  />
                  <span>{d}d before</span>
                </label>
              ))}
            </div>
            <label className="field">
              <span className="field-label">Source Note</span>
              <input
                className="input"
                value={evNote}
                onChange={(e) => setEvNote(e.target.value)}
                placeholder="e.g., Confirmed from client FD receipt"
              />
            </label>
            <button type="submit" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
              Save Financial Date
            </button>
          </form>

          {detail.financialEvents.length === 0 ? (
            <EmptyState
              title="No financial dates recorded"
              description="Record manual bond/FD maturities, renewals, or review dates to auto-schedule reminders."
            />
          ) : (
            detail.financialEvents.map((ev) => {
              const isLinked = ev.origin === "ASSETARRAY_LINKED";
              return (
                <div key={ev.id} className="card row-between">
                  <div className="stack-sm">
                    <div className="row-wrap">
                      <strong>{ev.instrumentLabel || ev.type}</strong>
                      <Badge tone={ev.status === "CONFIRMED" ? "success" : "warn"}>{ev.status}</Badge>
                      <Badge tone={isLinked ? "info" : "neutral"}>{ev.origin}</Badge>
                    </div>
                    <div className="tabular-nums" style={{ fontSize: 13, color: "var(--text-muted)" }}>
                      {ev.type} · {formatReadableDate(ev.eventDate)} · Lead days:{" "}
                      {(ev.leadDays || []).join(", ") || "None"}
                    </div>
                    {isLinked && (
                      <div className="tabular-nums" style={{ fontSize: 12, color: "var(--text-muted)" }}>
                        Provenance: <strong>{ev.provenance}</strong> · Source Rev:{" "}
                        <strong>v{ev.sourceRevision}</strong> · Source As-Of:{" "}
                        <strong>{formatDateTimeIst(ev.sourceAsOf)}</strong>
                      </div>
                    )}
                  </div>
                  {isLinked ? (
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      Managed via AssetArray / Portfolio Link revocation
                    </span>
                  ) : (
                    ev.status !== "CANCELLED" && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={async () => {
                          setError(null);
                          try {
                            await cancelFinancialEvent(ev.id, ev.version, "Cancelled by adviser");
                            onNotify("Financial date cancelled.");
                            await loadAll();
                          } catch (err) {
                            setError(
                              err instanceof Error ? err.message : "Could not cancel financial date."
                            );
                          }
                        }}
                      >
                        Cancel Date
                      </button>
                    )
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === "opportunities" && (
        <div className="stack-md">
          <form className="card stack-sm" onSubmit={handleAddOpportunity}>
            <strong>Add Product Opportunity</strong>
            <div className="form-grid form-grid-2">
              <input
                className="input"
                value={oppCategory}
                onChange={(e) => setOppCategory(e.target.value)}
                placeholder="Category (Bonds, FD, Mutual Funds...)"
                required
              />
              <input
                className="input"
                value={oppAmount}
                onChange={(e) => setOppAmount(e.target.value)}
                placeholder="Indicated INR amount (e.g., 500000.00)"
              />
              <input
                className="input"
                value={oppDesc}
                onChange={(e) => setOppDesc(e.target.value)}
                placeholder="Context or requirement"
              />
              <input
                type="date"
                className="input"
                value={oppFollowUp}
                onChange={(e) => setOppFollowUp(e.target.value)}
                aria-label="Follow-up date"
              />
            </div>
            <button type="submit" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
              Save Opportunity
            </button>
          </form>

          {detail.opportunities.length === 0 ? (
            <EmptyState
              title="No opportunities yet"
              description="Track product discussions and indicated amounts without altering portfolio values."
            />
          ) : (
            detail.opportunities.map((opp) => (
              <div key={opp.id} className="card row-between">
                <div>
                  <div className="row-wrap">
                    <strong>{opp.productCategory}</strong>
                    <Badge tone="info">{opp.stage}</Badge>
                    {opp.indicatedAmount && (
                      <span className="tabular-nums" style={{ fontWeight: 600 }}>
                        {formatInrDecimal(opp.indicatedAmount)} (indicative)
                      </span>
                    )}
                  </div>
                  {opp.description && (
                    <div style={{ fontSize: 13, color: "var(--text-muted)" }}>{opp.description}</div>
                  )}
                </div>
                <select
                  className="select"
                  style={{ width: 170 }}
                  aria-label={`Stage for ${opp.productCategory}`}
                  value={opp.stage}
                  onChange={async (e) => {
                    setError(null);
                    try {
                      await transitionOpportunity(opp.id, {
                        expectedVersion: opp.version,
                        stage: e.target.value as OpportunityStage,
                      });
                      onNotify("Opportunity stage updated.");
                      await loadAll();
                    } catch (err) {
                      setError(
                        err instanceof Error ? err.message : "Could not update opportunity stage."
                      );
                    }
                  }}
                >
                  <option value="DISCOVERY">Discovery</option>
                  <option value="DETAILS_SHARED">Details shared</option>
                  <option value="IN_REVIEW">In review</option>
                  <option value="WON">Won</option>
                  <option value="LOST">Lost</option>
                  <option value="DEFERRED">Deferred</option>
                </select>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "portfolio" && (
        <PortfolioLinkPanel
          client={client}
          portfolioLinks={detail.portfolioLinks || []}
          onChanged={loadAll}
          onNotify={onNotify}
        />
      )}

      {tab === "archive" && (
        <section className="card stack-md">
          {client.archivedAt ? (
            <div className="stack-sm">
              <strong>Client is Archived</strong>
              <p style={{ margin: 0, fontSize: 14, color: "var(--text-muted)" }}>
                Archived at {formatDateTimeIst(client.archivedAt)} · Reason:{" "}
                {client.archiveReason || "—"}
              </p>
              <button
                type="button"
                className="btn btn-primary"
                style={{ alignSelf: "flex-start" }}
                onClick={() => void handleRestore()}
              >
                Restore Client
              </button>
            </div>
          ) : (
            <form className="stack-sm" onSubmit={handleArchive}>
              <strong>Archive Client</strong>
              <p style={{ margin: 0, fontSize: 14, color: "var(--text-muted)" }}>
                Archiving hides the client from active queues while preserving audit and
                interaction history. Currently {detail.openTasks.length} open task(s) exist.
              </p>
              <label className="field">
                <span className="field-label">Archive Reason *</span>
                <input
                  className="input"
                  value={archiveReason}
                  onChange={(e) => setArchiveReason(e.target.value)}
                  placeholder="e.g., Relationship closed at client request"
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">Open Tasks Policy</span>
                <select
                  className="select"
                  value={taskPolicy}
                  onChange={(e) => setTaskPolicy(e.target.value as "CANCEL_OPEN" | "KEEP")}
                >
                  <option value="CANCEL_OPEN">Cancel open tasks</option>
                  <option value="KEEP">Keep open tasks</option>
                </select>
              </label>
              <button type="submit" className="btn btn-danger" style={{ alignSelf: "flex-start" }}>
                Archive Client
              </button>
            </form>
          )}
        </section>
      )}

      <InteractionLoggerModal
        open={logOpen}
        onClose={() => setLogOpen(false)}
        client={client}
        initialChannel={logInitialChannel}
        defaultFollowUpDays={defaultFollowUpDays}
        handoffNotice={handoffNotice}
        onSaved={({ summary }) => {
          onNotify(summary);
          void loadAll();
        }}
      />

      <Modal open={editOpen} title="Edit Client" onClose={() => setEditOpen(false)}>
        <form className="stack-md" onSubmit={handleSaveEdit}>
          <label className="field">
            <span className="field-label">Display Name *</span>
            <input
              className="input"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              required
            />
          </label>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Phone</span>
              <input className="input" value={editPhone} onChange={(e) => setEditPhone(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Email</span>
              <input className="input" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
            </label>
          </div>
          <div className="form-grid form-grid-2">
            <label className="field">
              <span className="field-label">Stage</span>
              <select
                className="select"
                value={editStage}
                onChange={(e) => setEditStage(e.target.value as LifecycleStatus)}
              >
                <option value="LEAD">Lead</option>
                <option value="INTERESTED">Interested</option>
                <option value="ONBOARDING">Onboarding</option>
                <option value="ACTIVE">Active</option>
                <option value="DORMANT">Dormant</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Priority</span>
              <select
                className="select"
                value={editPriority}
                onChange={(e) => setEditPriority(e.target.value as ClientPriority)}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">Notes</span>
            <textarea className="textarea" value={editNotes} onChange={(e) => setEditNotes(e.target.value)} />
          </label>
          <div className="row-between">
            <button type="button" className="btn" onClick={() => setEditOpen(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save Changes
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
