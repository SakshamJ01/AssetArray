import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  blockTask,
  cancelTask,
  completeTask,
  getTodayQueue,
  rescheduleTask,
  snoozeTask,
  startTask,
} from "../../api/endpoints";
import { getCachedQuery, setCachedQuery } from "../../api/queryStore";
import type { ContactChannel, CrmTask, TodayResponse } from "../../api/types";
import { InteractionLoggerModal } from "../../components/InteractionLoggerModal";
import { Badge, EmptyState, ErrorBanner, LoadingPanel, Modal } from "../../components/ui";
import { addDaysYmd, formatReadableDate, getTodayIst } from "../../utils/date";
import { evaluateHandoffAvailability, type PendingHandoff } from "../../utils/handoff";

type TodayBucket = "overdue" | "dueToday" | "snoozed" | "upcoming";

export function TodayScreen({
  defaultFollowUpDays,
  onOpenClient,
  onAddClient,
  onNotify,
  refreshSignal,
}: {
  defaultFollowUpDays: number;
  onOpenClient: (clientId: string) => void;
  onAddClient: () => void;
  onNotify: (msg: string) => void;
  refreshSignal: number;
}) {
  const today = getTodayIst();
  const [data, setData] = useState<TodayResponse | null>(() =>
    getCachedQuery<TodayResponse>(`today:${today}`) ?? null
  );
  const [bucket, setBucket] = useState<TodayBucket>("dueToday");
  const appliedDefaultBucketRef = useRef(false);
  const [loading, setLoading] = useState(!data);
  const [error, setError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  // Task command modals
  const [completeTarget, setCompleteTarget] = useState<CrmTask | null>(null);
  const [completeOutcome, setCompleteOutcome] = useState("Completed");
  const [completeNextTitle, setCompleteNextTitle] = useState("");
  const [completeNextDate, setCompleteNextDate] = useState("");

  const [snoozeTarget, setSnoozeTarget] = useState<CrmTask | null>(null);
  const [snoozeDate, setSnoozeDate] = useState(addDaysYmd(today, 1));

  const [rescheduleTarget, setRescheduleTarget] = useState<CrmTask | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState(today);

  const [reasonTarget, setReasonTarget] = useState<{
    task: CrmTask;
    mode: "BLOCK" | "CANCEL";
  } | null>(null);
  const [reasonText, setReasonText] = useState("");

  // Handoff + <30s outcome logging
  const [pendingHandoff, setPendingHandoff] = useState<PendingHandoff | null>(null);
  const [logModalTask, setLogModalTask] = useState<{
    task: CrmTask;
    channel?: ContactChannel;
    handoffNotice?: string | null;
  } | null>(null);

  const loadToday = useCallback(async () => {
    setError(null);
    try {
      const res = await getTodayQueue(today);
      setData(res);
      setCachedQuery(`today:${today}`, res);
      if (!appliedDefaultBucketRef.current) {
        appliedDefaultBucketRef.current = true;
        if (res.counts.overdue > 0 && res.counts.dueToday === 0) {
          setBucket("overdue");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Today queue.");
    } finally {
      setLoading(false);
    }
  }, [today]);

  useEffect(() => {
    void loadToday();
  }, [loadToday, refreshSignal]);

  // When adviser returns to app after launching Call or WhatsApp, open outcome logger
  // without ever auto-marking the message as sent/delivered.
  useEffect(() => {
    if (!pendingHandoff) return;

    const openReturnSheet = () => {
      if (document.visibilityState === "hidden") return;
      const allTasks = data
        ? [...data.overdue, ...data.dueToday, ...data.snoozed, ...data.upcoming]
        : [];
      const matchedTask = pendingHandoff.taskId
        ? allTasks.find((t) => t.id === pendingHandoff.taskId)
        : undefined;

      setLogModalTask({
        task: matchedTask || {
          id: pendingHandoff.taskId || "",
          firmId: "",
          clientId: pendingHandoff.clientId,
          clientDisplayName: pendingHandoff.clientDisplayName,
          title: pendingHandoff.taskTitle || "Client follow-up",
          type: "FOLLOW_UP",
          priority: "MEDIUM",
          dueDate: today,
          timezone: "Asia/Kolkata",
          status: "OPEN",
          ownerId: "",
          version: pendingHandoff.taskVersion || 1,
        },
        channel: pendingHandoff.channel,
        handoffNotice: `Returned from ${pendingHandoff.channel === "WHATSAPP" ? "WhatsApp" : "Phone"} handoff. Confirm what actually happened — nothing was auto-marked sent.`,
      });
      setPendingHandoff(null);
    };

    window.addEventListener("focus", openReturnSheet);
    document.addEventListener("visibilitychange", openReturnSheet);
    return () => {
      window.removeEventListener("focus", openReturnSheet);
      document.removeEventListener("visibilitychange", openReturnSheet);
    };
  }, [pendingHandoff, data, today]);

  function handleLaunchHandoff(task: CrmTask, channel: "CALL" | "WHATSAPP") {
    const guard = evaluateHandoffAvailability({
      phone: task.clientPhone,
      contactConsent: task.contactConsent,
      clientName: task.clientDisplayName,
    });
    if (channel === "CALL" && (!guard.canCall || !guard.callHref)) return;
    if (channel === "WHATSAPP" && (!guard.canWhatsApp || !guard.whatsAppHref)) return;

    setPendingHandoff({
      clientId: task.clientId,
      clientDisplayName: task.clientDisplayName || "Client",
      channel,
      taskId: task.id,
      taskVersion: task.version,
      taskTitle: task.title,
      openedAt: Date.now(),
    });
  }

  async function handleStart(task: CrmTask) {
    setBusyTaskId(task.id);
    setError(null);
    try {
      await startTask(task.id, task.version);
      onNotify(`Started "${task.title}"`);
      await loadToday();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start task.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function submitComplete(e: React.FormEvent) {
    e.preventDefault();
    if (!completeTarget) return;
    setBusyTaskId(completeTarget.id);
    setError(null);
    try {
      await completeTask(completeTarget.id, {
        expectedVersion: completeTarget.version,
        outcome: completeOutcome.trim() || "Completed",
        ...(completeNextTitle.trim() && completeNextDate
          ? {
              nextFollowUp: {
                title: completeNextTitle.trim(),
                dueDate: completeNextDate,
              },
            }
          : {}),
      });
      setCompleteTarget(null);
      onNotify("Task completed.");
      await loadToday();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete task.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function submitSnooze(e: React.FormEvent) {
    e.preventDefault();
    if (!snoozeTarget) return;
    setBusyTaskId(snoozeTarget.id);
    setError(null);
    try {
      await snoozeTask(snoozeTarget.id, snoozeTarget.version, snoozeDate);
      setSnoozeTarget(null);
      onNotify(`Snoozed until ${formatReadableDate(snoozeDate)}`);
      await loadToday();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not snooze task.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function submitReschedule(e: React.FormEvent) {
    e.preventDefault();
    if (!rescheduleTarget) return;
    setBusyTaskId(rescheduleTarget.id);
    setError(null);
    try {
      await rescheduleTask(rescheduleTarget.id, rescheduleTarget.version, rescheduleDate);
      setRescheduleTarget(null);
      onNotify(`Rescheduled to ${formatReadableDate(rescheduleDate)}`);
      await loadToday();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reschedule task.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function submitReasonAction(e: React.FormEvent) {
    e.preventDefault();
    if (!reasonTarget || !reasonText.trim()) return;
    setBusyTaskId(reasonTarget.task.id);
    setError(null);
    try {
      if (reasonTarget.mode === "BLOCK") {
        await blockTask(reasonTarget.task.id, reasonTarget.task.version, reasonText.trim());
        onNotify("Task marked blocked.");
      } else {
        await cancelTask(reasonTarget.task.id, reasonTarget.task.version, reasonText.trim());
        onNotify("Task cancelled.");
      }
      setReasonTarget(null);
      setReasonText("");
      await loadToday();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update task.");
    } finally {
      setBusyTaskId(null);
    }
  }

  if (loading && !data) {
    return <LoadingPanel label="Loading Today queue..." />;
  }

  const tasks = data ? data[bucket] : [];

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Today&rsquo;s Desk</h1>
          <p className="page-subtitle tabular-nums">
            {formatReadableDate(data?.date || today)} · {data?.timezone || "Asia/Kolkata"}
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void loadToday()}>
          Refresh Queue
        </button>
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void loadToday()} />}

      <div className="grid-metrics" role="tablist" aria-label="Today queue categories">
        <button
          type="button"
          role="tab"
          aria-selected={bucket === "overdue"}
          className={`metric-card ${bucket === "overdue" ? "active" : ""}`}
          onClick={() => setBucket("overdue")}
        >
          <span className="metric-label">Overdue</span>
          <span className="metric-value tabular-nums">{data?.counts.overdue ?? 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={bucket === "dueToday"}
          className={`metric-card ${bucket === "dueToday" ? "active" : ""}`}
          onClick={() => setBucket("dueToday")}
        >
          <span className="metric-label">Due Today</span>
          <span className="metric-value tabular-nums">{data?.counts.dueToday ?? 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={bucket === "snoozed"}
          className={`metric-card ${bucket === "snoozed" ? "active" : ""}`}
          onClick={() => setBucket("snoozed")}
        >
          <span className="metric-label">Snoozed</span>
          <span className="metric-value tabular-nums">{data?.counts.snoozed ?? 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={bucket === "upcoming"}
          className={`metric-card ${bucket === "upcoming" ? "active" : ""}`}
          onClick={() => setBucket("upcoming")}
        >
          <span className="metric-label">Upcoming</span>
          <span className="metric-value tabular-nums">{data?.counts.upcoming ?? 0}</span>
        </button>
      </div>

      {tasks.length === 0 ? (
        <EmptyState
          title={`No ${bucket === "dueToday" ? "tasks due today" : `${bucket} tasks`}`}
          description={
            data?.counts.openTotal === 0
              ? "Your queue is clear. Add a client or schedule a follow-up to track upcoming actions."
              : "Nothing pending in this category. Check another queue tab or log a client interaction."
          }
          action={
            data?.counts.openTotal === 0 ? (
              <button type="button" className="btn btn-primary" onClick={onAddClient}>
                + Add Client
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="stack-sm">
          {tasks.map((task) => {
            const handoff = evaluateHandoffAvailability({
              phone: task.clientPhone,
              contactConsent: task.contactConsent,
              clientName: task.clientDisplayName,
            });
            const isBusy = busyTaskId === task.id;
            return (
              <article
                key={task.id}
                className={`task-row ${bucket === "overdue" ? "task-row-overdue" : ""}`}
              >
                <div className="row-between">
                  <div>
                    <div className="row-wrap">
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{
                          padding: "4px 8px",
                          minHeight: 36,
                          border: "none",
                          background: "var(--bg-subtle)",
                        }}
                        onClick={() => onOpenClient(task.clientId)}
                      >
                        {task.clientDisplayName || "Client Profile"}
                      </button>
                      <Badge
                        tone={task.priority === "HIGH" ? "danger" : "neutral"}
                      >
                        {task.priority}
                      </Badge>
                      <Badge tone={task.status === "BLOCKED" ? "warn" : "info"}>
                        {task.status}
                      </Badge>
                      {task.sourceEventId && <Badge tone="warn">Financial Date</Badge>}
                    </div>
                    <h3 style={{ margin: "6px 0 2px", fontSize: 16 }}>{task.title}</h3>
                    <div className="tabular-nums" style={{ fontSize: 13, color: "var(--text-muted)" }}>
                      Due {formatReadableDate(task.dueDate)}
                      {task.snoozedUntil
                        ? ` · Snoozed until ${formatReadableDate(task.snoozedUntil, task.timezone || data?.timezone)}`
                        : ""}
                      {handoff.disabledReason ? ` · ${handoff.disabledReason}` : ""}
                    </div>
                  </div>
                </div>

                <div className="row-wrap">
                  {handoff.canCall && handoff.callHref ? (
                    <a
                      href={handoff.callHref}
                      className="btn btn-sm"
                      onClick={() => handleLaunchHandoff(task, "CALL")}
                    >
                      Call
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled
                      title={handoff.disabledReason || "Unavailable"}
                    >
                      Call
                    </button>
                  )}

                  {handoff.canWhatsApp && handoff.whatsAppHref ? (
                    <a
                      href={handoff.whatsAppHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm"
                      onClick={() => handleLaunchHandoff(task, "WHATSAPP")}
                    >
                      WhatsApp
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled
                      title={handoff.disabledReason || "Unavailable"}
                    >
                      WhatsApp
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={isBusy}
                    onClick={() =>
                      setLogModalTask({
                        task,
                        channel: task.preferredChannel || "CALL",
                      })
                    }
                  >
                    Log &amp; Follow-up
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    onClick={() => {
                      setCompleteTarget(task);
                      setCompleteOutcome("Completed");
                      setCompleteNextTitle("");
                      setCompleteNextDate("");
                    }}
                  >
                    Complete
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    onClick={() => {
                      setSnoozeTarget(task);
                      setSnoozeDate(addDaysYmd(today, 1));
                    }}
                  >
                    Snooze
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    onClick={() => {
                      setRescheduleTarget(task);
                      setRescheduleDate(task.dueDate || today);
                    }}
                  >
                    Reschedule
                  </button>

                  {task.status === "OPEN" && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={isBusy}
                      onClick={() => void handleStart(task)}
                    >
                      Start
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    onClick={() => {
                      setReasonTarget({ task, mode: "BLOCK" });
                      setReasonText("");
                    }}
                  >
                    Block
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={isBusy}
                    onClick={() => {
                      setReasonTarget({ task, mode: "CANCEL" });
                      setReasonText("");
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* 1-Tap Complete Modal */}
      <Modal
        open={Boolean(completeTarget)}
        title="Complete Task"
        onClose={() => setCompleteTarget(null)}
      >
        {completeTarget && (
          <form className="stack-md" onSubmit={submitComplete}>
            <p style={{ margin: 0, fontWeight: 600 }}>{completeTarget.title}</p>
            <label className="field">
              <span className="field-label">Outcome *</span>
              <input
                className="input"
                value={completeOutcome}
                onChange={(e) => setCompleteOutcome(e.target.value)}
                required
              />
            </label>
            <div className="form-grid form-grid-2">
              <label className="field">
                <span className="field-label">Optional Next Follow-up Title</span>
                <input
                  className="input"
                  value={completeNextTitle}
                  onChange={(e) => setCompleteNextTitle(e.target.value)}
                  placeholder="Leave blank for none"
                />
              </label>
              <label className="field">
                <span className="field-label">Next Follow-up Date</span>
                <input
                  type="date"
                  className="input"
                  value={completeNextDate}
                  onChange={(e) => setCompleteNextDate(e.target.value)}
                />
              </label>
            </div>
            <div className="row-between">
              <button type="button" className="btn" onClick={() => setCompleteTarget(null)}>
                Close
              </button>
              <button type="submit" className="btn btn-primary" disabled={Boolean(busyTaskId)}>
                Confirm Complete
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Snooze Modal */}
      <Modal
        open={Boolean(snoozeTarget)}
        title="Snooze Task"
        onClose={() => setSnoozeTarget(null)}
      >
        {snoozeTarget && (
          <form className="stack-md" onSubmit={submitSnooze}>
            <p style={{ margin: 0 }}>{snoozeTarget.title}</p>
            <div className="row-wrap">
              {[1, 3, 7].map((days) => (
                <button
                  key={days}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSnoozeDate(addDaysYmd(today, days))}
                >
                  +{days} day{days > 1 ? "s" : ""}
                </button>
              ))}
            </div>
            <label className="field">
              <span className="field-label">Wake up on (IST)</span>
              <input
                type="date"
                className="input"
                value={snoozeDate}
                onChange={(e) => setSnoozeDate(e.target.value)}
                required
              />
            </label>
            <div className="row-between">
              <button type="button" className="btn" onClick={() => setSnoozeTarget(null)}>
                Close
              </button>
              <button type="submit" className="btn btn-primary" disabled={Boolean(busyTaskId)}>
                Snooze Task
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Reschedule Modal */}
      <Modal
        open={Boolean(rescheduleTarget)}
        title="Reschedule Task"
        onClose={() => setRescheduleTarget(null)}
      >
        {rescheduleTarget && (
          <form className="stack-md" onSubmit={submitReschedule}>
            <p style={{ margin: 0 }}>{rescheduleTarget.title}</p>
            <label className="field">
              <span className="field-label">New Due Date (IST)</span>
              <input
                type="date"
                className="input"
                value={rescheduleDate}
                onChange={(e) => setRescheduleDate(e.target.value)}
                required
              />
            </label>
            <div className="row-between">
              <button type="button" className="btn" onClick={() => setRescheduleTarget(null)}>
                Close
              </button>
              <button type="submit" className="btn btn-primary" disabled={Boolean(busyTaskId)}>
                Save Date
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Block / Cancel Modal */}
      <Modal
        open={Boolean(reasonTarget)}
        title={reasonTarget?.mode === "BLOCK" ? "Block Task" : "Cancel Task"}
        onClose={() => setReasonTarget(null)}
      >
        {reasonTarget && (
          <form className="stack-md" onSubmit={submitReasonAction}>
            <p style={{ margin: 0 }}>{reasonTarget.task.title}</p>
            <label className="field">
              <span className="field-label">Reason *</span>
              <input
                className="input"
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                placeholder={
                  reasonTarget.mode === "BLOCK"
                    ? "e.g., Waiting for client PAN copy"
                    : "e.g., Client no longer interested"
                }
                required
              />
            </label>
            <div className="row-between">
              <button type="button" className="btn" onClick={() => setReasonTarget(null)}>
                Close
              </button>
              <button
                type="submit"
                className={reasonTarget.mode === "CANCEL" ? "btn btn-danger" : "btn btn-primary"}
                disabled={Boolean(busyTaskId)}
              >
                {reasonTarget.mode === "BLOCK" ? "Mark Blocked" : "Cancel Task"}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* <30s Outcome Logger (also triggered on return from Call / WhatsApp handoff) */}
      {logModalTask && (
        <InteractionLoggerModal
          open={Boolean(logModalTask)}
          onClose={() => setLogModalTask(null)}
          client={{
            id: logModalTask.task.clientId,
            displayName: logModalTask.task.clientDisplayName || "Client",
            preferredChannel: logModalTask.task.preferredChannel || "CALL",
          }}
          linkedTask={
            logModalTask.task.id
              ? {
                  id: logModalTask.task.id,
                  title: logModalTask.task.title,
                  version: logModalTask.task.version,
                }
              : undefined
          }
          initialChannel={logModalTask.channel}
          defaultFollowUpDays={defaultFollowUpDays}
          handoffNotice={logModalTask.handoffNotice}
          onSaved={({ summary }) => {
            onNotify(summary);
            void loadToday();
          }}
        />
      )}
    </div>
  );
}
