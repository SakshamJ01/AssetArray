import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { AppTheme } from "../../theme";
import type { Client, DocumentCategory, FiduciaryDocument } from "../../types/wealth";
import { useDocumentVault } from "../../hooks/useDocumentVault";
import { MAX_VAULT_PDF_BYTES, removeVaultPdf, saveVaultPdf, vaultPdfBytes } from "../../services/documentVault";
import { exportVaultPdf, pickNativeVaultPdf } from "../../platform/storage/vaultFileTransfer";
import type { VaultPdfSelection } from "../../platform/storage/vaultFileTransfer";
import { ConfirmModal } from "./ConfirmModal";

type VaultProps = {
  visible: boolean;
  onClose: () => void;
  theme: AppTheme;
  client: Client | null;
  clients: Client[];
  scope: string;
  canWrite: boolean;
  onSelectClient: (id: string) => void;
  onOpenStatementImport: () => void;
  isDesktop: boolean;
};

const categories: Array<[DocumentCategory, string]> = [
  ["general", "General"], ["statement", "Statement"], ["legal", "Legal"], ["ips", "Investment policy"], ["tax", "Tax"],
];

export function DocumentVaultModal(props: VaultProps) {
  return props.visible ? <VaultContent key={JSON.stringify([props.scope, props.client?.id])} {...props} /> : null;
}

function VaultContent({ onClose, theme, client, clients, scope, canWrite, onSelectClient, onOpenStatementImport, isDesktop }: VaultProps) {
  const { documents, showingSamples, loading, error, setStored, reload } = useDocumentVault(scope, client?.id);
  const [openForm, setOpenForm] = useState(false);
  const [file, setFile] = useState<VaultPdfSelection | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<DocumentCategory>("general");
  const [notes, setNotes] = useState("");
  const [filter, setFilter] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<FiduciaryDocument | null>(null);
  const [exporting, setExporting] = useState<FiduciaryDocument | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, []);
  const filtered = useMemo(() => documents.filter(record =>
    record.name.toLowerCase().includes(filter.trim().toLowerCase())), [documents, filter]);
  const web = Platform.OS === "web";
  const native = Platform.OS === "ios" || Platform.OS === "android";
  const filesSupported = web || native;
  const text = { color: theme.colors.textPrimary };
  const muted = { color: theme.colors.textSecondary };
  const input = [styles.input, text, { borderColor: theme.colors.border }];
  const action = [styles.action, { borderColor: theme.colors.border }];
  const disabled = !!error || busy || loading;

  async function save() {
    const signal = lifetime.current?.signal;
    if (!client || !file || !canWrite || disabled || !signal || signal.aborted) return;
    setBusy(true);
    setFeedback("");
    try {
      if (file.size > MAX_VAULT_PDF_BYTES) throw new Error("Choose a PDF of up to 1 MB.");
      const bytes = await file.read();
      if (signal.aborted) return;
      const result = await saveVaultPdf({
        scope, clientId: client.id, name: title || file.name, category, notes,
        bytes,
      });
      if (signal.aborted) return;
      setStored(result);
      setFile(null);
      setOpenForm(false);
      setTitle("");
      setNotes("");
      setFeedback("PDF saved on this device.");
    } catch (cause) {
      if (!signal.aborted) setFeedback(cause instanceof Error ? cause.message : "The PDF could not be saved.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function pick() {
    const signal = lifetime.current?.signal;
    if (!client || !canWrite || disabled || !signal || signal.aborted) return;
    setBusy(true);
    setFeedback("");
    try {
      const selected = await pickNativeVaultPdf(MAX_VAULT_PDF_BYTES, signal);
      if (selected && !signal.aborted) setFile(selected);
    } catch (cause) {
      if (!signal.aborted) setFeedback(cause instanceof Error ? cause.message : "The PDF could not be opened.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function download(record: FiduciaryDocument) {
    const signal = lifetime.current?.signal;
    if (disabled || !client || record.clientId !== client.id || !signal || signal.aborted) return;
    setExporting(null);
    setBusy(true);
    setFeedback("");
    try {
      await exportVaultPdf(record.name, vaultPdfBytes(record), signal);
    } catch {
      if (!signal.aborted) setFeedback("The saved PDF could not be exported.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function confirmRemove() {
    if (!removing || !client || !canWrite || disabled) return;
    const target = removing;
    setRemoving(null);
    setBusy(true);
    setFeedback("");
    void removeVaultPdf(scope, client.id, target.id)
      .then(updated => { setStored(updated); setFeedback("PDF removed from this device."); })
      .catch(() => setFeedback("The PDF could not be removed. Retry after reopening the vault."))
      .finally(() => setBusy(false));
  }

  return (
    <>
      <Modal visible transparent animationType="fade" onRequestClose={busy ? undefined : onClose}>
        <View style={styles.overlay}>
          <View style={[styles.panel, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <View style={styles.heading}>
              <Text accessibilityRole="header" style={[styles.title, text]}>Client Document Vault</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close document vault" disabled={busy} onPress={onClose} style={action}>
                <Text style={text}>Close</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.content}>
              <Text style={muted}>Vault PDFs are encrypted on this device. Keep source copies in your approved document system.</Text>
              {client ? <Text style={text}>{client.name}</Text> : null}
              {clients.length ? (
                <>
                  <TextInput accessibilityLabel="Find vault client" placeholder="Find client" placeholderTextColor={theme.colors.textSecondary}
                    style={input} value={clientFilter} onChangeText={setClientFilter} />
                  <View style={styles.row}>
                    {clients.filter(item => item.name.toLowerCase().includes(clientFilter.trim().toLowerCase())).slice(0, 12).map(item => (
                      <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: item.id === client?.id }}
                        disabled={busy} onPress={() => onSelectClient(item.id)} style={[action, item.id === client?.id && { borderColor: theme.colors.brand }]}>
                        <Text style={text}>{item.name}</Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              ) : <Text style={muted}>Add a client before opening the vault.</Text>}
              <View style={styles.row}>
                {filesSupported && canWrite && client ? (
                  <Pressable accessibilityRole="button" onPress={() => {
                    if (openForm) { setFile(null); setTitle(""); setNotes(""); }
                    setOpenForm(!openForm);
                  }} disabled={disabled} style={action}>
                    <Text style={text}>{openForm ? "Cancel PDF upload" : "Add PDF"}</Text>
                  </Pressable>
                ) : null}
                <Pressable accessibilityRole="button" disabled={busy} onPress={onOpenStatementImport} style={action}>
                  <Text style={text}>Open statement importer</Text>
                </Pressable>
              </View>
              {!filesSupported ? <Text style={muted}>This device cannot add or export PDFs.</Text> : null}
              {feedback ? <Text accessibilityRole="alert" style={text}>{feedback}</Text> : null}
              {error ? (
                <View style={styles.row}>
                  <Text accessibilityRole="alert" style={text}>{error}</Text>
                  <Pressable accessibilityRole="button" onPress={reload} style={action}><Text style={text}>Retry vault</Text></Pressable>
                </View>
              ) : null}
              {openForm && filesSupported ? (
                <View style={styles.content}>
                  <Text style={muted}>PDF only, up to 1 MB. Use the approved identity-document system for KYC files.</Text>
                  {web ? React.createElement("input", { type: "file", accept: "application/pdf,.pdf", disabled: busy, "aria-label": "Choose PDF",
                    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                      const selected = event.target.files?.[0];
                      setFile(selected ? { name: selected.name, size: selected.size,
                        read: async () => new Uint8Array(await selected.arrayBuffer()) } : null);
                    } }) : (
                    <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void pick()} style={action}>
                      <Text style={text}>{file ? "Choose a different PDF" : "Choose PDF"}</Text>
                    </Pressable>
                  )}
                  {file && native ? <Text style={muted}>{file.name}</Text> : null}
                  <TextInput accessibilityLabel="Document title" placeholder="Document title" placeholderTextColor={theme.colors.textSecondary}
                    maxLength={250} value={title} onChangeText={setTitle} style={input} />
                  <View style={styles.row}>
                    {categories.map(([value, label]) => (
                      <Pressable key={value} onPress={() => setCategory(value)} accessibilityRole="button" accessibilityState={{ selected: value === category }}
                        style={[action, value === category && { borderColor: theme.colors.brand }]}>
                        <Text style={text}>{label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextInput accessibilityLabel="Document notes" placeholder="Document notes" placeholderTextColor={theme.colors.textSecondary}
                    maxLength={2000} value={notes} onChangeText={setNotes} style={input} />
                  <Pressable accessibilityRole="button" disabled={!file || disabled} onPress={() => void save()} style={action}>
                    <Text style={text}>{busy ? "Saving…" : "Save PDF"}</Text>
                  </Pressable>
                </View>
              ) : null}
              {client && !error && !loading ? (
                <>
                  <TextInput accessibilityLabel="Filter documents" placeholder="Filter documents" placeholderTextColor={theme.colors.textSecondary}
                    style={input} value={filter} onChangeText={setFilter} />
                  {showingSamples ? <Text style={muted}>Sample records have no downloadable file.</Text> : null}
                  {!filtered.length ? <Text style={muted}>No documents found.</Text> : null}
                  {filtered.map(record => (
                    <View key={record.id} style={[styles.record, { borderColor: theme.colors.border }]}>
                      <View style={styles.details}>
                        <Text style={text}>{record.name}</Text>
                        <Text style={muted}>{showingSamples ? "Sample reference" : record.fileSizeFormatted + " · Stored on this device"}</Text>
                        {record.notes ? <Text style={muted}>{record.notes}</Text> : null}
                      </View>
                      {filesSupported && record.contentBase64 ? (
                        <>
                          <Pressable accessibilityRole="button" disabled={busy} onPress={() => web ? void download(record) : setExporting(record)} style={action}>
                            <Text style={text}>{web ? "Download PDF" : "Export PDF"}</Text>
                          </Pressable>
                          {canWrite ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => setRemoving(record)} style={action}>
                            <Text style={text}>Delete PDF</Text>
                          </Pressable> : null}
                        </>
                      ) : null}
                    </View>
                  ))}
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
      <ConfirmModal visible={removing !== null} theme={theme} isDesktop={isDesktop} title="Delete this PDF?"
        message="This removes the encrypted local copy from this device." confirmLabel="Delete"
        onCancel={() => setRemoving(null)} onConfirm={confirmRemove} />
      <ConfirmModal visible={exporting !== null} theme={theme} isDesktop={isDesktop} title="Export this PDF?"
        message="The device export sheet opens an unencrypted copy. Choose an approved destination." confirmLabel="Open export sheet"
        onCancel={() => setExporting(null)} onConfirm={() => { if (exporting) void download(exporting); }} />
    </>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", alignItems: "center", justifyContent: "center", padding: 16 },
  panel: { width: "100%", maxWidth: 780, maxHeight: "94%", borderRadius: 12, borderWidth: 1 },
  heading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: 16, gap: 8 },
  title: { fontWeight: "700", fontSize: 22 },
  content: { gap: 12, padding: 16 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  action: { borderWidth: 1, borderRadius: 8, minHeight: 38, justifyContent: "center", paddingHorizontal: 10 },
  input: { borderWidth: 1, borderRadius: 8, minHeight: 42, paddingHorizontal: 12 },
  record: { borderWidth: 1, padding: 10, borderRadius: 8, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  details: { flex: 1, minWidth: 160, gap: 4 },
});
