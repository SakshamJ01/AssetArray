import React, { useEffect, useState } from "react";
import { logClientInteraction } from "../api/endpoints";
import { createIdempotencyKey } from "../api/client";
import type {
  ClientPriority,
  ContactChannel,
  CrmClient,
  CrmTask,
} from "../api/types";
import { addDaysYmd, getTodayIst } from "../utils/date";
import { ErrorBanner, Modal } from "./ui";

const OUTCOME_OPTIONS = [
  { value: "CONNECTED", label: "Connected" },
  { value: "NO_ANSWER", label: "No answer" },
  { value: "CALLBACK_REQUESTED", label: "Callback requested" },
  { value: "MEETING_BOOKED", label: "Meeting booked" },
  { value: "LEFT_MESSAGE", label: "Left message" },
  { value: "COMPLETED", label: "Completed" },
  { value: "FOLLOW_UP_NEEDED", label: "Follow-up needed" },
];

const CHANNELS: Array<{ value: ContactChannel; label: string }> = [
  { value: "CALL", label: "Phone Call" },
  { value: "WHATSAPP", label: "WhatsApp" },
  { value: "EMAIL", label: "Email" },
  { value: "IN_PERSON", label: "In-person" },
  { value: "OTHER", label: "Other" },
];

export interface InteractionLoggerModalProps {
  open: boolean;
  onClose: () => void;
  client: Pick<CrmClient, "id" | "displayName" | "preferredChannel">;
  linkedTask?: Pick<CrmTask, "id" | "title" | "version">;
  initialChannel?: ContactChannel;
  defaultFollowUpDays?: number;
  handoffNotice?: string | null;
  onSaved: (result: { clientId: string; summary: string }) => void;
}

export function InteractionLoggerModal({
  open,
  onClose,
  client,
  linkedTask,
  initialChannel,
  defaultFollowUpDays = 3,
  handoffNotice,
  onSaved,
}: InteractionLoggerModalProps) {
  const today = getTodayIst();
  const [channel, setChannel] = useState<ContactChannel>(
    initialChannel || client.preferredChannel || "CALL"
  );
  const [outcome, setOutcome] = useState<string>("CONNECTED");
  const [note, setNote] = useState<string>("");
  const [completeLinkedTask, setCompleteLinkedTask] = useState<boolean>(Boolean(linkedTask));
  const [scheduleFollowUp, setScheduleFollowUp] = useState<boolean>(true);
  const [followUpTitle, setFollowUpTitle] = useState<string>(
    `Follow up with ${client.displayName}`
  );
  const [followUpDate, setFollowUpDate] = useState<string>(
    addDaysYmd(today, defaultFollowUpDays)
  );
  const [followUpPriority, setFollowUpPriority] = useState<ClientPriority>("MEDIUM");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    createIdempotencyKey("interaction")
  );

  useEffect(() => {
    if (!open) return;
    setChannel(initialChannel || client.preferredChannel || "CALL");
    setOutcome("CONNECTED");
    setNote("");
    setCompleteLinkedTask(Boolean(linkedTask));
    setScheduleFollowUp(true);
    setFollowUpTitle(`Follow up with ${client.displayName}`);
    setFollowUpDate(addDaysYmd(getTodayIst(), defaultFollowUpDays));
    setFollowUpPriority("MEDIUM");
    setError(null);
    setIdempotencyKey(createIdempotencyKey("interaction"));
  }, [open, client.id, client.displayName, client.preferredChannel, initialChannel, linkedTask, defaultFollowUpDays]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) {
      setError("Please add a brief note of what happened or was promised.");
      return;
    }
    if (scheduleFollowUp && (!followUpTitle.trim() || !followUpDate)) {
      setError("Enter both a follow-up title and date, or uncheck next follow-up.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await logClientInteraction(
        client.id,
        {
          channel,
          outcome,
          note: note.trim(),
          performedAt: new Date().toISOString(),
          ...(linkedTask && completeLinkedTask
            ? {
                completeTaskId: linkedTask.id,
                expectedTaskVersion: linkedTask.version,
              }
            : {}),
          ...(scheduleFollowUp
            ? {
                nextFollowUp: {
                  title: followUpTitle.trim(),
                  dueDate: followUpDate,
                  timezone: "Asia/Kolkata",
                  priority: followUpPriority,
                  type: "FOLLOW_UP",
                },
              }
            : {}),
        },
        idempotencyKey
      );
      onSaved({
        clientId: client.id,
        summary: `Logged ${channel} (${outcome}) for ${client.displayName}`,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save interaction.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal open={open} title={`Log Interaction — ${client.displayName}`} onClose={onClose}>
      <form className="stack-md" onSubmit={handleSubmit}>
        {handoffNotice && (
          <div className="banner banner-warn" role="status">
            <span>{handoffNotice}</span>
          </div>
        )}
        {error && <ErrorBanner message={error} />}

        <div className="form-grid form-grid-2">
          <label className="field">
            <span className="field-label">Channel</span>
            <select
              className="select"
              value={channel}
              onChange={(e) => setChannel(e.target.value as ContactChannel)}
            >
              {CHANNELS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">Outcome</span>
            <select
              className="select"
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
            >
              {OUTCOME_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="field">
          <span className="field-label">Quick Note (what was discussed / promised)</span>
          <textarea
            className="textarea"
            value={note}
            maxLength={4000}
            placeholder="e.g., Shared 7.9% PSU bond options; requested callback on Friday."
            onChange={(e) => setNote(e.target.value)}
            required
          />
        </label>

        {linkedTask && (
          <label className="row-wrap" style={{ minHeight: 44 }}>
            <input
              type="checkbox"
              checked={completeLinkedTask}
              onChange={(e) => setCompleteLinkedTask(e.target.checked)}
            />
            <span>Mark task &ldquo;{linkedTask.title}&rdquo; complete</span>
          </label>
        )}

        <div className="card stack-sm" style={{ background: "var(--bg-subtle)" }}>
          <label className="row-wrap" style={{ minHeight: 44 }}>
            <input
              type="checkbox"
              checked={scheduleFollowUp}
              onChange={(e) => setScheduleFollowUp(e.target.checked)}
            />
            <strong>Schedule next follow-up</strong>
          </label>

          {scheduleFollowUp && (
            <div className="stack-sm">
              <div className="row-wrap">
                {[1, 3, 7, 14].map((d) => (
                  <button
                    key={d}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setFollowUpDate(addDaysYmd(getTodayIst(), d))}
                  >
                    +{d}d
                  </button>
                ))}
              </div>
              <div className="form-grid form-grid-2">
                <label className="field">
                  <span className="field-label">Next Action Title</span>
                  <input
                    className="input"
                    value={followUpTitle}
                    onChange={(e) => setFollowUpTitle(e.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span className="field-label">Due Date (IST)</span>
                  <input
                    type="date"
                    className="input"
                    value={followUpDate}
                    onChange={(e) => setFollowUpDate(e.target.value)}
                    required
                  />
                </label>
              </div>
              <label className="field">
                <span className="field-label">Priority</span>
                <select
                  className="select"
                  value={followUpPriority}
                  onChange={(e) => setFollowUpPriority(e.target.value as ClientPriority)}
                >
                  <option value="LOW">Low</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="HIGH">High</option>
                </select>
              </label>
            </div>
          )}
        </div>

        <div className="row-between">
          <button type="button" className="btn" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? "Saving..." : "Save Interaction"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
