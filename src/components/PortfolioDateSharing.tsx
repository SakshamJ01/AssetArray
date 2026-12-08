import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AppTheme } from "../theme";
import type { PortfolioHolding } from "../types/wealth";
import { portfolioReminderOptions, previewPortfolioDates } from "../services/portfolioEventProjection";
import type { PortfolioDateCommand, EventSharingSnapshot } from "../services/portfolioEventProjection";

export type PortfolioDateRequest = (
  signal: AbortSignal, linkId: string, change?: PortfolioDateCommand,
) => Promise<EventSharingSnapshot | void>;

function dateLabel(kind: "MATURITY" | "COUPON_DUE") {
  return kind === "MATURITY" ? "Maturity" : "Coupon payment";
}

export function PortfolioDateSharing({ linkId, holdings, request, theme, styles }: {
  linkId: string;
  holdings: readonly PortfolioHolding[];
  request: PortfolioDateRequest;
  theme: AppTheme;
  styles: any;
}) {
  const [snapshot, setSnapshot] = useState<EventSharingSnapshot>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cancelId, setCancelId] = useState<string>();
  const [reminderDraft, setReminderDraft] = useState<{ eventId: string; offsets: number[] }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  async function refresh(change?: PortfolioDateCommand) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    setPending(true);
    setError("");
    setNotice("");
    if (!change) setReminderDraft(undefined);
    try {
      if (change) {
        await request(controller.signal, linkId, change);
        if (controller.signal.aborted) return;
        setNotice("completeTaskId" in change ? "Reminder marked complete." :
          change.status === "CANCELLED" ? "Date sharing stopped." :
          change.reminderOffsets !== undefined ? "Reminder settings saved." : "Verified date shared.");
        setCancelId(undefined);
        setReminderDraft(undefined);
      }
      const next = await request(controller.signal, linkId);
      if (!controller.signal.aborted && next) setSnapshot(next);
    } catch (reason) {
      if (active.current === controller) {
        setError(controller.signal.aborted ? "Request timed out. Refresh shared dates before retrying." :
          reason instanceof Error ? reason.message : "Shared dates are unavailable.");
      }
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  const candidates = snapshot ? previewPortfolioDates(linkId, holdings) : [];
  const published = new Map(snapshot?.events.map(event => [event.sourceEventId, event]));
  const labels = new Map(candidates.map(candidate => [candidate.event.sourceEventId, candidate.label]));
  const sourceEvents = new Map(snapshot?.events.map(event => [event.eventId, event]));
  const muted = { color: theme.colors.textMuted, fontSize: 13 };
  const primary = { color: theme.colors.textPrimary };

  return (
    <View style={{ gap: 6, paddingVertical: 8 }}>
      <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton} onPress={() => void refresh()}>
        <Text style={styles.linkButtonText}>{pending ? "Checking shared dates…" : snapshot ? "Refresh shared dates" : "Review portfolio dates"}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={muted}>{error}</Text> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text> : null}
      {snapshot ? (
        <>
          <Text style={muted}>Confirm each date to share its type, calendar date, time zone, verification date, and opaque reference with the linked client record.</Text>
          {!candidates.length ? <Text style={muted}>This device has no verified maturity or confirmed coupon dates for this client.</Text> : null}
          {snapshot.canPublish ? candidates.map(({ label, event }) => {
            const existing = published.get(event.sourceEventId);
            const unchanged = existing?.status === "CONFIRMED" && existing.eventDate === event.eventDate &&
              existing.dateTimezone === event.dateTimezone && existing.sourceVerifiedOn === event.sourceVerifiedOn;
            if (unchanged) return null;
            return (
              <View key={event.sourceEventId} style={{ paddingVertical: 4 }}>
                <Text style={primary}>{label} · {dateLabel(event.kind)}</Text>
                <Text style={muted}>{event.eventDate} · {event.dateTimezone}</Text>
                <Text style={muted}>Verified on {event.sourceVerifiedOn}</Text>
                <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                  onPress={() => void refresh({
                    ...event, status: "CONFIRMED", expectedRevision: existing?.sourceRevision ?? 0, sharingConfirmed: true,
                  })}>
                  <Text style={styles.linkButtonText}>Confirm sharing {event.eventDate}</Text>
                </Pressable>
              </View>
            );
          }) : null}
          {snapshot.events.filter(event => event.status === "CONFIRMED").map(event => (
            <View key={event.sourceEventId} style={{ paddingVertical: 4 }}>
              <Text style={primary}>Shared {dateLabel(event.kind).toLowerCase()} · {event.eventDate}</Text>
              <Text style={muted}>{event.dateTimezone} · Verified on {event.sourceVerifiedOn}</Text>
              <Text style={muted}>Last shared {event.occurredAt.slice(0, 10)} UTC</Text>
              <Text style={muted}>{labels.get(event.sourceEventId) ?? "The verified date is no longer available on this device."}</Text>
              {snapshot.canPublish && snapshot.canManageReminders ? (
                reminderDraft?.eventId === event.eventId ? (
                  <View style={{ gap: 4, paddingVertical: 6 }}>
                    <Text style={muted}>Choose when follow-up tasks are due in the event’s calendar time zone.</Text>
                    {portfolioReminderOptions.map(offset => {
                      const checked = reminderDraft.offsets.includes(offset);
                      const label = offset === 0 ? "On the event date" : `${offset} day${offset === 1 ? "" : "s"} before`;
                      return (
                        <Pressable key={offset} accessibilityRole="checkbox" accessibilityState={{ checked, disabled: pending }}
                          accessibilityLabel={label} disabled={pending} style={styles.linkButton} onPress={() => setReminderDraft({
                            eventId: event.eventId,
                            offsets: checked ? reminderDraft.offsets.filter(value => value !== offset) : [...reminderDraft.offsets, offset],
                          })}>
                          <Text style={styles.linkButtonText}>{checked ? "☑ " : "☐ "}{label}</Text>
                        </Pressable>
                      );
                    })}
                    <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                      onPress={() => void refresh({
                        sourceEventId: event.sourceEventId, instrumentRef: event.instrumentRef, kind: event.kind,
                        eventDate: event.eventDate, dateTimezone: event.dateTimezone, sourceVerifiedOn: event.sourceVerifiedOn,
                        status: "CONFIRMED", expectedRevision: event.sourceRevision, sharingConfirmed: true,
                        reminderOffsets: reminderDraft.offsets,
                      })}>
                      <Text style={styles.linkButtonText}>Save reminder settings</Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                      onPress={() => setReminderDraft(undefined)}>
                      <Text style={styles.linkButtonText}>Cancel reminder edits</Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                    onPress={() => setReminderDraft({ eventId: event.eventId, offsets: event.reminderOffsets })}>
                    <Text style={styles.linkButtonText}>Set reminders for {event.eventDate}</Text>
                  </Pressable>
                )
              ) : null}
              {snapshot.canPublish ? (
                <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                  onPress={() => cancelId === event.sourceEventId ? void refresh({
                    sourceEventId: event.sourceEventId, expectedRevision: event.sourceRevision,
                    status: "CANCELLED", sharingConfirmed: true,
                  }) : setCancelId(event.sourceEventId)}>
                  <Text style={styles.linkButtonText}>{cancelId === event.sourceEventId ? "Confirm stop sharing" : "Stop sharing this date"}</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {snapshot.reminders.length ? <Text style={primary}>Portfolio reminders</Text> : null}
          {snapshot.reminders.map(task => {
            const event = sourceEvents.get(task.sourceEntityId);
            return (
              <View key={task.taskId} style={{ gap: 4 }}>
                <Text style={primary}>{event ? dateLabel(event.kind) : "Portfolio follow-up"} · Due {task.dueAt}</Text>
                <Text style={muted}>{task.status === "DONE" ? "Completed" : task.status.replace("_", " ").toLowerCase()}</Text>
                {task.canComplete ? (
                  <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                    onPress={() => void refresh({ completeTaskId: task.taskId })}>
                    <Text style={styles.linkButtonText}>Complete reminder due {task.dueAt}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </>
      ) : null}
    </View>
  );
}
