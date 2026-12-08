import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AppTheme } from "../theme";
import type { Client } from "../types/wealth";
import { ClientIdentity, reviewClientIdentities } from "../services/clientIdentityReview";

const pageSize = 25;

export function ClientIdentityReview({ clients, load, theme, styles }: {
  clients: Client[];
  load: (signal: AbortSignal) => Promise<ClientIdentity[]>;
  theme: AppTheme;
  styles: any;
}) {
  const [server, setServer] = useState<ClientIdentity[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    activeRequest.current?.abort();
    activeRequest.current = null;
  }, []);

  async function review() {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20_000);
    setPending(true);
    setServer(null);
    setError("");
    setLimit(pageSize);
    try {
      const result = await load(controller.signal);
      if (!controller.signal.aborted) setServer(result);
    } catch {
      if (activeRequest.current === controller) {
        setError(controller.signal.aborted
          ? "The review request timed out. Try again."
          : "The server client list is unavailable. Check your connection or access and try again.");
      }
    } finally {
      clearTimeout(timeout);
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setPending(false);
      }
    }
  }

  const rows = server ? reviewClientIdentities(clients, server) : [];
  const issues = rows.filter(row => row.status !== "Match");
  const muted = { color: theme.colors.textMuted, fontSize: 13 };

  return (
    <View style={[styles.panel, { gap: 8 }]}>
      <Text style={styles.panelTitle}>Client identity review</Text>
      <Text style={muted}>Compare this device's roster with the server records you can access. The review matches exact client IDs and changes no records.</Text>
      <Pressable accessibilityRole="button" disabled={pending} onPress={() => void review()}
        style={[styles.linkButton, { alignSelf: "flex-start" }]}>
        <Text style={styles.linkButtonText}>{pending ? "Comparing client identities…" : "Compare client identities"}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={muted}>{error}</Text> : null}
      {server ? (
        <>
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.textPrimary }}>
            {rows.length - issues.length} matching IDs and {issues.length} IDs to review
          </Text>
          {issues.slice(0, limit).map(row => (
            <View key={row.id} style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8 }}>
              <Text style={{ color: theme.colors.textPrimary }}>{row.name || "Unnamed client"}</Text>
              <Text selectable style={muted}>{row.id || "(missing ID)"}</Text>
              <Text style={muted}>{row.status}{row.differences?.length ? " · " + row.differences.join(", ") : ""}</Text>
            </View>
          ))}
          {issues.length > limit ? (
            <Pressable accessibilityRole="button" onPress={() => setLimit(limit + pageSize)} style={styles.linkButton}>
              <Text style={styles.linkButtonText}>Show more IDs</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
