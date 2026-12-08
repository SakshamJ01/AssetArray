import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { AppTheme } from "../theme";
import type { Client } from "../types/wealth";
import { reviewableClients, reviewClientIdentities } from "../services/clientIdentityReview";
import type { ClientIdentitySnapshot, ClientIdentityLinkInput } from "../services/clientIdentityReview";

const pageSize = 25;

export function ClientIdentityReview({ clients, load, changeLink, theme, styles }: {
  clients: Client[];
  load: (signal: AbortSignal) => Promise<ClientIdentitySnapshot>;
  changeLink: (signal: AbortSignal, change: ClientIdentityLinkInput | { removeLinkId: string }) => Promise<void>;
  theme: AppTheme;
  styles: any;
}) {
  const [snapshot, setSnapshot] = useState<ClientIdentitySnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [deviceClientId, setDeviceClientId] = useState("");
  const [clientId, setClientId] = useState("");
  const [removeLinkId, setRemoveLinkId] = useState<string | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    activeRequest.current?.abort();
    activeRequest.current = null;
  }, []);

  async function review(change?: ClientIdentityLinkInput | { removeLinkId: string }) {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20_000);
    setPending(true);
    if (!change) setSnapshot(null);
    setError("");
    setStatus("");
    setLimit(pageSize);
    try {
      if (change) {
        await changeLink(controller.signal, change);
        if (controller.signal.aborted) return;
        setStatus("removeLinkId" in change ? "Identity link removed." : "Reviewed identity link saved.");
        setDeviceClientId("");
        setClientId("");
        setRemoveLinkId(null);
        setSnapshot(null);
      }
      const result = await load(controller.signal);
      if (!controller.signal.aborted) setSnapshot(result);
    } catch (reason) {
      if (activeRequest.current === controller) {
        setError(controller.signal.aborted
          ? "The request timed out. Compare client identities again to check the saved links."
          : reason instanceof Error ? reason.message : "The review request failed.");
      }
    } finally {
      clearTimeout(timeout);
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setPending(false);
      }
    }
  }

  const deviceRecords = reviewableClients(clients);
  const server = snapshot?.clients ?? [];
  const rows = snapshot ? reviewClientIdentities(clients, server) : [];
  const issues = rows.filter(row => row.status !== "Match");
  const deviceOptions = deviceRecords.filter(client => client.id === deviceClientId);
  const serverOptions = server.filter(client => client.id === clientId);
  const ready = deviceOptions.length === 1 && serverOptions.length === 1 &&
    deviceClientId.trim() && clientId.trim() &&
    !snapshot?.links.some(link => link.deviceClientId === deviceClientId || link.clientId === clientId);
  const muted = { color: theme.colors.textMuted, fontSize: 13 };
  const primary = { color: theme.colors.textPrimary };

  return (
    <View style={[styles.panel, { gap: 8 }]}>
      <Text style={styles.panelTitle}>Client identity review</Text>
      <Text style={muted}>Compare this device's roster with the server records you can access. The review matches exact client IDs and changes no records.</Text>
      <Pressable accessibilityRole="button" disabled={pending} onPress={() => void review()}
        style={[styles.linkButton, { alignSelf: "flex-start" }]}>
        <Text style={styles.linkButtonText}>{pending ? "Comparing client identities…" : "Compare client identities"}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={muted}>{error}</Text> : null}
      {status ? <Text accessibilityLiveRegion="polite" style={muted}>{status}</Text> : null}
      {snapshot ? (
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
          {snapshot.links.length ? <Text style={styles.panelTitle}>Reviewed links</Text> : null}
          {snapshot.links.map(link => (
            <View key={link.id} style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8, gap: 4 }}>
              <Text style={primary}>
                {deviceRecords.find(client => client.id === link.deviceClientId)?.name ?? "Device record unavailable"} → {server.find(client => client.id === link.clientId)?.name ?? "Server client unavailable"}
              </Text>
              <Text selectable style={muted}>{link.deviceClientId} → {link.clientId ?? "Unavailable"}</Text>
              {snapshot.canManageLinks ? (
                <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                  onPress={() => removeLinkId === link.id ? void review({ removeLinkId: link.id }) : setRemoveLinkId(link.id)}>
                  <Text style={styles.linkButtonText}>{removeLinkId === link.id ? "Confirm remove link" : "Remove link"}</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {snapshot.canManageLinks && deviceRecords.length > 0 && server.length > 0 ? (
            <View style={{ gap: 8, borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8 }}>
              <Text style={styles.panelTitle}>Record a reviewed identity link</Text>
              <Text style={muted}>Verify both records belong to the same client using approved records before saving this ID pair.</Text>
              <TextInput accessibilityLabel="Device client ID" placeholder="Device client ID" placeholderTextColor={theme.colors.textMuted}
                autoCapitalize="none" autoCorrect={false} maxLength={200} editable={!pending}
                style={styles.input} value={deviceClientId} onChangeText={setDeviceClientId} />
              {deviceOptions.length === 1 ? <Text style={primary}>Device · {deviceOptions[0].name}</Text> : null}
              <TextInput accessibilityLabel="Server client ID" placeholder="Server client ID" placeholderTextColor={theme.colors.textMuted}
                autoCapitalize="none" autoCorrect={false} maxLength={200} editable={!pending}
                style={styles.input} value={clientId} onChangeText={setClientId} />
              {serverOptions.length === 1 ? <Text style={primary}>Server · {serverOptions[0].name}</Text> : null}
              {ready ? (
                <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                  onPress={() => void review({
                    deviceClientId, clientId, expectedVersion: serverOptions[0].version, reviewConfirmed: true,
                  })}>
                  <Text style={styles.linkButtonText}>Confirm same client and save link</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
