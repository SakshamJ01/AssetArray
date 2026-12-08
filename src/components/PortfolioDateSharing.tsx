import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AppTheme } from "../theme";
import type { PortfolioHolding } from "../types/wealth";
import { previewPortfolioDates } from "../services/portfolioEventProjection";
import type { EventSharingChange, EventSharingSnapshot } from "../services/portfolioEventProjection";

export type PortfolioDateRequest = (
  signal: AbortSignal, linkId: string, change?: EventSharingChange,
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
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  async function refresh(change?: EventSharingChange) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    setPending(true);
    setError("");
    setNotice("");
    try {
      if (change) {
        await request(controller.signal, linkId, change);
        if (controller.signal.aborted) return;
        setNotice(change.status === "CANCELLED" ? "Date sharing stopped." : "Verified date shared.");
        setCancelId(undefined);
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
        </>
      ) : null}
    </View>
  );
}
