import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { AppTheme } from "../theme";
import type { Client } from "../types/wealth";
import { compareIdentityFields, reviewableClients, reviewClientIdentities } from "../services/clientIdentityReview";
import type { ClientIdentitySnapshot, ClientIdentityChange } from "../services/clientIdentityReview";
import { PortfolioDateSharing } from "./PortfolioDateSharing";
import type { PortfolioDateRequest } from "./PortfolioDateSharing";
import { PortfolioComparison } from "./PortfolioComparison";
import type { PortfolioComparisonRequest } from "./PortfolioComparison";

const pageSize = 25;

export function ClientIdentityReview({ clients, load, changeLink, requestPortfolioDates, requestPortfolioTotals, theme, styles }: {
  clients: Client[];
  load: (signal: AbortSignal) => Promise<ClientIdentitySnapshot>;
  changeLink: (signal: AbortSignal, change: ClientIdentityChange) => Promise<void>;
  requestPortfolioDates: PortfolioDateRequest;
  requestPortfolioTotals: PortfolioComparisonRequest;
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
  const [backfillId, setBackfillId] = useState<string | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    activeRequest.current?.abort();
    activeRequest.current = null;
  }, []);

  async function review(change?: ClientIdentityChange) {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20_000);
    setPending(true);
    if (!change) setSnapshot(null);
    setError("");
    setStatus("");
    setLimit(pageSize);
    if (!change) setBackfillId(null);
    try {
      if (change) {
        await changeLink(controller.signal, change);
        if (controller.signal.aborted) return;
        setStatus("backfill" in change ? "Server client identity created and linked." :
          "removeLinkId" in change ? "Identity link removed." : "Reviewed identity link saved.");
        setDeviceClientId("");
        setClientId("");
        setRemoveLinkId(null);
        setBackfillId(null);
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
  const deviceById = new Map(deviceRecords.map(client => [client.id, client]));
  const serverById = new Map(server.map(client => [client.id, client]));
  const rows = snapshot ? reviewClientIdentities(clients, server) : [];
  const linkedDeviceIds = new Set(snapshot?.links.map(link => link.deviceClientId));
  const activeLinks = snapshot?.links.filter(link => link.clientId &&
    deviceById.has(link.deviceClientId)) ?? [];
  const linkedSources = new Set(activeLinks.map(link => link.deviceClientId));
  const linkedTargets = new Set(activeLinks.map(link => link.clientId));
  const issues = rows.filter(row => row.status !== "Match" &&
    !(row.status === "Device only" && linkedSources.has(row.id)) &&
    !(row.status === "Server only" && linkedTargets.has(row.id)));
  const preview = deviceRecords.find(client => client.id === backfillId);
  const eligiblePreview = preview && issues.some(row => row.status === "Device only" && row.id === preview.id) &&
    !linkedDeviceIds.has(preview.id);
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
            {rows.filter(row => row.status === "Match").length} matching IDs and {issues.length} IDs to review
          </Text>
          {issues.slice(0, limit).map(row => (
            <View key={row.id} style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8 }}>
              <Text style={{ color: theme.colors.textPrimary }}>{row.name || "Unnamed client"}</Text>
              <Text selectable style={muted}>{row.id || "(missing ID)"}</Text>
              <Text style={muted}>{row.status}{row.differences?.length ? " · " + row.differences.join(", ") : ""}</Text>
              {snapshot.canManageLinks && row.status === "Device only" && !linkedDeviceIds.has(row.id) ? (
                <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                  onPress={() => setBackfillId(row.id)}>
                  <Text style={styles.linkButtonText}>Preview server identity for {row.name || row.id}</Text>
                </Pressable>
              ) : null}
              {eligiblePreview && preview.id === row.id ? (
                <View style={{ gap: 6, paddingVertical: 8 }}>
                  <Text style={primary}>Name · {preview.name.trim() || "Required"}</Text>
                  <Text style={primary}>Email · {preview.email?.trim() || "None"}</Text>
                  <Text style={primary}>Phone · {preview.phone?.trim() || "None"}</Text>
                  <Text style={muted}>Create a server lead with pending KYC. If the client already has a server record, use a reviewed link instead.</Text>
                  {preview.name.trim() && preview.name.trim().length <= 200 &&
                      (preview.email?.trim().length ?? 0) <= 320 && (preview.phone?.trim().length ?? 0) <= 40 ? (
                    <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                      onPress={() => void review({ backfill: {
                        deviceClientId: preview.id, name: preview.name.trim(), email: preview.email?.trim() || null,
                        phone: preview.phone?.trim() || null, reviewConfirmed: true,
                      } })}>
                      <Text style={styles.linkButtonText}>Confirm and create server identity</Text>
                    </Pressable>
                  ) : <Text style={muted}>Correct the device identity fields before importing.</Text>}
                  <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                    onPress={() => setBackfillId(null)}>
                    <Text style={styles.linkButtonText}>Cancel identity preview</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
          {issues.length > limit ? (
            <Pressable accessibilityRole="button" onPress={() => setLimit(limit + pageSize)} style={styles.linkButton}>
              <Text style={styles.linkButtonText}>Show more IDs</Text>
            </Pressable>
          ) : null}
          {snapshot.links.length ? <Text style={styles.panelTitle}>Reviewed links</Text> : null}
          {snapshot.links.map(link => {
            const source = deviceById.get(link.deviceClientId);
            const target = link.clientId ? serverById.get(link.clientId) : undefined;
            const differences = source && target ? compareIdentityFields(source, target) : [];
            return (
              <View key={link.id} style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8, gap: 4 }}>
                <Text style={primary}>
                  {source?.name ?? "Device record unavailable"} → {target?.name ?? "Server client unavailable"}
                </Text>
                <Text selectable style={muted}>{link.deviceClientId} → {link.clientId ?? "Unavailable"}</Text>
                {differences.length ? <Text style={muted}>Linked identity differs · {differences.join(", ")}</Text> : null}
                {snapshot.canManageLinks ? (
                  <Pressable accessibilityRole="button" disabled={pending} style={styles.linkButton}
                    onPress={() => removeLinkId === link.id ? void review({ removeLinkId: link.id }) : setRemoveLinkId(link.id)}>
                    <Text style={styles.linkButtonText}>{removeLinkId === link.id ? "Confirm remove link and stop sharing dates" : "Remove link"}</Text>
                  </Pressable>
                ) : null}
                {source && target ? <PortfolioComparison linkId={link.id} holdings={source.portfolio ?? []}
                  request={requestPortfolioTotals} theme={theme} styles={styles} /> : null}
                {target ? <PortfolioDateSharing linkId={link.id} holdings={source?.portfolio ?? []}
                  request={requestPortfolioDates} theme={theme} styles={styles} /> : null}
              </View>
            );
          })}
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
