import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { AppTheme } from "../../theme";
import type { AssetClass } from "../../types/wealth";
import type { createStatementImportClient } from "../../services/secureSync";
import {
  mapStatementCsv, MAX_STATEMENT_LENGTH, STATEMENT_ASSET_CLASSES,
  type ImportDiscrepancy, type ImportHistory, type ImportPreview, type ImportResolution, type ImportTarget,
} from "../../services/statementImport";
import { newPinSalt } from "../../services/pinCrypto";

type StatementGateway = ReturnType<typeof createStatementImportClient>;

export interface StatementImportModalProps {
  visible: boolean;
  onClose: () => void;
  theme: AppTheme;
  // null is the Clients screen with no selected client; undefined is the portfolio selector.
  clientId?: string | null;
  gateway?: StatementGateway | null;
}

export function StatementImportModal(props: StatementImportModalProps) {
  if (!props.visible) return null;
  return <StatementImportContent {...props} />;
}

function StatementImportContent({ onClose, theme, clientId, gateway }: StatementImportModalProps) {
  const [targets, setTargets] = useState<ImportTarget[]>([]);
  const [target, setTarget] = useState<ImportTarget | null>(null);
  const [history, setHistory] = useState<ImportHistory[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [conflicts, setConflicts] = useState<ImportDiscrepancy[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [rows, setRows] = useState("");
  const [defaultClass, setDefaultClass] = useState<AssetClass>();
  const [assumeCurrency, setAssumeCurrency] = useState(false);
  const [serverHoldings, setServerHoldings] = useState<ImportPreview["records"] | null>(null);
  const [error, setError] = useState("");
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const text = { color: theme.colors.textPrimary };
  const secondary = { color: theme.colors.textSecondary };
  const input = { color: theme.colors.textPrimary, borderColor: theme.colors.border };
  const openCount = conflicts.filter(row => row.status === "OPEN").length;
  const readyToCommit = preview?.status === "PENDING_REVIEW" && !openCount && preview.expectedVersion === target?.version;

  useEffect(() => {
    setTargets([]);
    setTarget(null);
    setHistory([]);
    setPreview(null);
    setConflicts([]);
    setServerHoldings(null);
    if (!gateway || clientId === null) return;
    let active = true;
    setError("");
    setLoadingTargets(true);
    gateway.targets(clientId).then(data => { if (active) setTargets(data); })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoadingTargets(false); });
    return () => { active = false; };
  }, [gateway, clientId]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete the statement request.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function action(label: string, handler: () => void, disabled = busy) {
    return (
      <Pressable accessibilityRole="button" onPress={handler} disabled={disabled}
        style={[styles.button, { borderColor: theme.colors.border, opacity: disabled ? 0.5 : 1 }]}>
        <Text style={text}>{label}</Text>
      </Pressable>
    );
  }

  function clearPreview() {
    setPreview(null);
    setConflicts([]);
    setNotes({});
    setServerHoldings(null);
  }

  async function loadPreview(job: ImportPreview, selected: ImportTarget) {
    if (!gateway || job.portfolioId !== selected.id) throw new Error("This preview belongs to another portfolio.");
    const review = await gateway.discrepancies(job.jobId);
    setConflicts(review);
    setNotes({});
    setPreview(job);
    setServerHoldings(null);
    if (job.status === "COMPLETED") {
      setServerHoldings(await gateway.portfolioHoldings(selected.id));
    }
  }

  async function resolveConflict(item: ImportDiscrepancy, resolution: ImportResolution) {
    if (!gateway) return;
    const resolved = await gateway.resolveConflict(item.discrepancyId, notes[item.discrepancyId] ?? "", resolution);
    setConflicts(current => current.map(row => row.discrepancyId === resolved.discrepancyId ? resolved : row));
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!busy) onClose(); }}>
      <View style={styles.backdrop}>
        <View accessibilityViewIsModal style={[styles.dialog, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <View style={styles.row}>
            <Text accessibilityRole="header" style={[styles.heading, text]}>Import statement</Text>
            {action("Close", onClose, busy)}
          </View>
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={secondary}>Import holdings into a server portfolio. Review any position changes before committing.</Text>
            {!gateway ? <Text style={secondary}>Sign in and unlock the desk to import.</Text> : null}
            {clientId === null ? <Text style={secondary}>Select a client before opening statement import.</Text> : null}
            {error ? <Text accessibilityRole="alert" style={{ color: "#ce513c" }}>{error}</Text> : null}
            {gateway && clientId !== null ? (
              <>
                <Text style={[styles.label, text]}>Server portfolio</Text>
                {loadingTargets ? <Text style={secondary}>Loading server portfolios…</Text> : null}
                {!loadingTargets && !error && !targets.length
                  ? <Text style={secondary}>No linked server portfolios found. Local holdings are unaffected.</Text> : null}
                <View style={styles.wrap}>
                  {targets.map(item => (
                    <View key={item.id}>
                      {action(
                        item.clientName + " · " + item.id + " · " + (item.currency ?? "currency required") +
                          (target?.id === item.id ? " · selected" : ""),
                        () => void run(async () => {
                          setTarget(item);
                          setHistory([]);
                          setAssumeCurrency(false);
                          clearPreview();
                          setHistory(await gateway.history(item.id));
                        }),
                      )}
                    </View>
                  ))}
                </View>
              </>
            ) : null}
            {gateway && target ? (
              <>
                <Text style={secondary}>Portfolio {target.id} · Revision {target.version}</Text>
                {history.length ? (
                  <>
                    <Text style={[styles.label, text]}>Recent imports</Text>
                    <View style={styles.wrap}>
                      {history.map(job => (
                        <View key={job.jobId}>
                          {action(new Date(job.startedAt).toLocaleString() + " · " + job.status, () => void run(async () => {
                            clearPreview();
                            await loadPreview(await gateway.preview(job.jobId), target);
                          }))}
                        </View>
                      ))}
                    </View>
                  </>
                ) : null}
                {!target.currency ? <Text style={secondary}>Configure the server portfolio currency before importing.</Text> : null}
                {target.currency && !preview ? (
                  <>
                    <Text style={[styles.label, text]}>CSV or TSV statement</Text>
                    {Platform.OS === "web" ? (
                      <input
                        aria-label="Upload statement"
                        type="file"
                        accept=".csv,.tsv,.txt"
                        disabled={busy}
                        onChange={event => {
                          const file = event.currentTarget.files?.[0];
                          if (!file) return;
                          void run(async () => {
                            if (file.size > MAX_STATEMENT_LENGTH) throw new Error("Choose a statement smaller than 256 kB.");
                            setRows(await file.text());
                          });
                        }}
                      />
                    ) : null}
                    <TextInput
                      accessibilityLabel="Statement text"
                      placeholder="Paste CSV or TSV rows"
                      multiline editable={!busy}
                      style={[styles.statement, input]}
                      value={rows}
                      onChangeText={setRows}
                    />
                    <Text style={secondary}>If the statement has no asset class column, choose the class for all rows.</Text>
                    <View style={styles.wrap}>
                      {STATEMENT_ASSET_CLASSES.map(value => (
                        <View key={value}>{action(value + (value === defaultClass ? " · selected" : ""), () => setDefaultClass(value))}</View>
                      ))}
                    </View>
                    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: assumeCurrency }}
                      disabled={busy} onPress={() => setAssumeCurrency(value => !value)}>
                      <Text style={text}>{assumeCurrency ? "✓ " : "○ "}If absent, use portfolio currency ({target.currency})</Text>
                    </Pressable>
                    {action("Create preview", () => void run(async () => {
                      const mapped = mapStatementCsv(rows, {
                        currency: target.currency!, fallbackAssetClass: defaultClass, assumePortfolioCurrency: assumeCurrency,
                      });
                      const signature = JSON.stringify([target.id, target.version, mapped]);
                      if (pending.current?.signature !== signature) pending.current = { signature, key: "stmt_" + newPinSalt() };
                      await loadPreview(await gateway.createPreview(pending.current.key, target, mapped), target);
                      setRows("");
                    }), busy || !rows.trim())}
                  </>
                ) : null}
              </>
            ) : null}
            {gateway && target && preview ? (
              <>
                <Text style={[styles.label, text]}>Statement preview</Text>
                <Text style={secondary}>
                  {preview.recordCounts.accepted} validated · {preview.recordCounts.rejected} rejected · {openCount} open conflicts
                </Text>
                {preview.errors.map(issue => (
                  <Text key={issue.line} style={secondary}>Row {issue.line}: {issue.code.replace(/_/g, " ").toLowerCase()}</Text>
                ))}
                {preview.records.slice(0, 25).map(row => (
                  <Text key={row.ticker} style={text}>{row.ticker} · {row.quantity} units · {row.currency} {row.currentValue}</Text>
                ))}
                {preview.records.length > 25 ? <Text style={secondary}>Showing the first 25 validated rows.</Text> : null}
                {preview.status === "PENDING_REVIEW" && preview.expectedVersion !== target.version ? (
                  <Text style={secondary}>The portfolio changed. Create a new preview using the current revision.</Text>
                ) : null}
                {preview.status === "PENDING_REVIEW" ? conflicts.map(item => (
                  <View key={item.discrepancyId} style={[styles.conflict, { borderColor: theme.colors.border }]}>
                    <Text style={text}>{item.entity.symbol} already exists</Text>
                    <Text style={secondary}>
                      Stored · {item.expected.quantity ?? "unknown"} units · Current {item.expected.currentValue ?? "unknown"} · Invested {item.expected.investedValue ?? "unknown"}
                    </Text>
                    <Text style={secondary}>
                      Statement · {item.observed.quantity ?? "unknown"} units · Current {item.observed.currentValue ?? "unknown"} · Invested {item.observed.investedValue ?? "unknown"}
                    </Text>
                    {item.status === "RESOLVED" ? <Text style={secondary}>
                      {item.resolution === "USE_STATEMENT_VALUES" ? "Statement values selected for commit." : "Existing holding kept."}
                    </Text> : (
                      <>
                        <TextInput
                          accessibilityLabel={`Resolution note for ${item.entity.symbol}`}
                          placeholder="Reason for the resolution"
                          style={[styles.note, input]} editable={!busy} maxLength={2000}
                          value={notes[item.discrepancyId] ?? ""}
                          onChangeText={note => setNotes(current => ({ ...current, [item.discrepancyId]: note }))}
                        />
                        {item.replacementBlockedReason ? <Text style={secondary}>{item.replacementBlockedReason}</Text> : null}
                        {item.replaceTargetId ? <Text style={secondary}>Applying the statement changes quantity and values. The holding ID, dates, and investment metadata are preserved.</Text> : null}
                        <View style={styles.wrap}>
                          {action("Keep existing " + item.entity.symbol, () => void run(() => resolveConflict(item, "KEEP_EXISTING")),
                            busy || !notes[item.discrepancyId]?.trim())}
                          {item.replaceTargetId ? action("Use statement values for " + item.entity.symbol,
                            () => void run(() => resolveConflict(item, "USE_STATEMENT_VALUES")),
                            busy || !notes[item.discrepancyId]?.trim() || preview.expectedVersion !== target.version) : null}
                        </View>
                      </>
                    )}
                  </View>
                )) : null}
                {preview.status === "COMPLETED" ? (
                  <>
                    <Text style={[styles.label, text]}>Committed to server portfolio</Text>
                    <Text style={secondary}>{preview.addedCount ?? 0} holdings added · {preview.updatedCount ?? 0} updated · {preview.skippedCount ?? 0} kept · Revision {preview.committedVersion}</Text>
                    {serverHoldings ? <Text style={secondary}>Server portfolio now contains {serverHoldings.length} holdings.</Text> : null}
                    <Text style={secondary}>The desktop’s local portfolio totals are separate from these server records.</Text>
                  </>
                ) : action("Commit to server portfolio", () => void run(async () => {
                  const committed = await gateway.commit(preview.jobId);
                  setPreview(committed);
                  setServerHoldings(await gateway.portfolioHoldings(target.id));
                }), busy || !readyToCommit)}
                {action("Start another preview", () => void run(async () => {
                  const options = await gateway.targets(clientId ?? undefined);
                  const current = options.find(item => item.id === target.id);
                  setTargets(options);
                  setTarget(current ?? null);
                  clearPreview();
                  setHistory(current ? await gateway.history(current.id) : []);
                }))}
              </>
            ) : null}
            {busy ? <Text accessibilityLiveRegion="polite" style={secondary}>Working…</Text> : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.62)", justifyContent: "center", alignItems: "center", padding: 16 },
  dialog: { width: "100%", maxWidth: 790, maxHeight: "92%", padding: 16, borderRadius: 12, borderWidth: 1 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  heading: { fontSize: 20, fontWeight: "700" },
  content: { gap: 12, paddingVertical: 12 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  label: { fontWeight: "700" },
  button: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, alignSelf: "flex-start" },
  statement: { minHeight: 125, padding: 10, borderRadius: 8, borderWidth: 1, textAlignVertical: "top" },
  conflict: { gap: 8, padding: 10, borderRadius: 8, borderWidth: 1 },
  note: { padding: 8, borderRadius: 8, borderWidth: 1 },
});
