import React, { useRef, useState } from "react";
import {
  Linking,
  Modal,
  View,
  Text,
  TextInput,
  ScrollView,
  Pressable,
  StyleSheet,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AppTheme } from "../../theme";
import { buildOutreachDraft, recipientContact, type OutreachCampaign } from "../../services/broadcastOutreach";
import { createBroadcastClient } from "../../services/secureSync";
import { newPinSalt } from "../../services/pinCrypto";
import {
  Client,
  BroadcastChannel,
  CloudSettings,
  AuthSession,
  BROADCAST_CHANNEL_OPTIONS,
} from "../../types/wealth";

export interface BroadcastModalProps {
  visible: boolean;
  isDesktop: boolean;
  insetsBottom: number;
  onClose: () => void;
  broadcastChannel: BroadcastChannel;
  setBroadcastChannel: (channel: BroadcastChannel) => void;
  broadcastMessage: string;
  setBroadcastMessage: (msg: string) => void;
  clients: Client[];
  selectedClientIds: string[];
  setSelectedClientIds: (ids: string[]) => void;
  toggleSelectedClient: (id: string) => void;
  authSession: AuthSession | null;
  cloudSettings: CloudSettings;
  theme: AppTheme;
}

export function BroadcastModal(props: BroadcastModalProps) {
  if (!props.visible) return null;
  const identity = props.authSession?.user;
  return <BroadcastContent key={JSON.stringify([props.cloudSettings.endpoint, identity])} {...props} />;
}

type PreparedDraft = ReturnType<typeof buildOutreachDraft> & { name: string };

function BroadcastContent({
  visible,
  isDesktop,
  insetsBottom,
  onClose,
  broadcastChannel,
  setBroadcastChannel,
  broadcastMessage,
  setBroadcastMessage,
  clients,
  selectedClientIds,
  setSelectedClientIds,
  toggleSelectedClient,
  authSession,
  cloudSettings,
  theme,
}: BroadcastModalProps) {
  const targets = clients.filter(client => selectedClientIds.includes(client.id));
  const readyCount = targets.filter(client => recipientContact(client, broadcastChannel).address).length;
  const [prepared, setPrepared] = useState<{ campaign: OutreachCampaign; drafts: PreparedDraft[] } | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const pending = useRef<{ signature: string; requestId: string } | null>(null);
  const opened = useRef(new Set<string>());
  const gateway = createBroadcastClient({ endpoint: cloudSettings.endpoint ?? "", accessToken: authSession?.accessToken });

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus("");
    try {
      await action();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not complete outreach.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function prepare() {
    const drafts = targets.map(client => ({
      ...buildOutreachDraft(client, broadcastChannel, broadcastMessage), name: client.name,
    }));
    const signature = JSON.stringify([broadcastChannel, drafts]);
    if (pending.current?.signature !== signature) pending.current = { signature, requestId: newPinSalt() };
    return gateway.prepare(pending.current.requestId, broadcastChannel,
      drafts.map(({ clientId, channel, ready }) => ({ clientId, channel, ready })))
      .then(campaign => setPrepared({ campaign, drafts }));
  }

  return (
    <Modal visible={visible} transparent animationType={isDesktop ? "fade" : "slide"} onRequestClose={() => { if (!busy) onClose(); }}>
      <View style={[styles.modalBackdrop, isDesktop && styles.modalBackdropCenter]}>
        <View
          style={[
            styles.modalCard,
            isDesktop && styles.modalCardCenter,
            { height: "84%", paddingBottom: Math.max(insetsBottom, 16) },
          ]}
        >
          <View style={styles.headerRow}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.modalTitle}>Broadcast Center</Text>
              <Text style={styles.panelSubtitle}>
                Prepare a campaign, then open a separate draft for each recipient.
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close broadcast" onPress={onClose} disabled={busy} style={{ padding: 4 }}>
              <Ionicons name="close-circle" size={26} color={theme.colors.textMuted} />
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            style={{ flex: 1, minHeight: 320 }}
            contentContainerStyle={{ gap: 12, paddingBottom: 20 }}
            keyboardShouldPersistTaps="handled"
          >
            {prepared ? (
              <>
                <Text accessibilityRole="header" style={styles.sectionLabel}>Campaign prepared</Text>
                <Text style={styles.detailBlock}>Open each draft and review it in your messaging app before sending.</Text>
                {prepared.campaign.deliveries.map(delivery => {
                  const draft = prepared.drafts.find(item => item.clientId === delivery.clientId);
                  if (!draft) return null;
                  const completed = delivery.status === "handoff_requested";
                  const skipped = delivery.status === "skipped" || !draft.url;
                  const needsRecord = opened.current.has(delivery.deliveryId);
                  return (
                    <View key={delivery.deliveryId} style={styles.historyItem}>
                      <Text style={styles.detailBlock}>{draft.name} · {draft.channel}</Text>
                      {completed || skipped ? <Text style={styles.detailBlock}>
                        {skipped ? "Skipped · check contact details" : "Handoff requested · delivery unverified"}
                      </Text> : (
                        <Pressable accessibilityRole="button" style={styles.presetChip} disabled={busy} onPress={() => void run(async () => {
                          if (!needsRecord) {
                            await Linking.openURL(draft.url);
                            opened.current.add(delivery.deliveryId);
                          }
                          try {
                            await gateway.recordHandoff(prepared.campaign.campaignId, delivery.deliveryId);
                          } catch {
                            throw new Error("Draft opening was requested. Retry saving the handoff record.");
                          }
                          setPrepared(current => current && ({
                            ...current, campaign: { ...current.campaign, deliveries: current.campaign.deliveries.map(item =>
                              item.deliveryId === delivery.deliveryId ? { ...item, status: "handoff_requested" } : item) },
                          }));
                        })}>
                          <Text style={styles.presetChipText}>{needsRecord ? "Save handoff record" : "Open " + draft.channel + " draft"}</Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}
              </>
            ) : (
              <>
                <Text style={styles.inputLabel}>Message channel</Text>
                <View style={styles.optionRow}>
                  {BROADCAST_CHANNEL_OPTIONS.map((option) => {
                    const active = broadcastChannel === option;
                    return (
                      <Pressable
                        key={option}
                        disabled={busy}
                        style={[styles.optionChip, active ? styles.optionChipActive : null]}
                        onPress={() => setBroadcastChannel(option)}
                      >
                        <Text style={[styles.optionChipText, active ? styles.optionChipTextActive : null]}>
                          {option === "WhatsApp"
                            ? "💬 WhatsApp"
                            : option === "SMS"
                              ? "📱 SMS"
                              : option === "Email"
                                ? "✉️ Email"
                                : "✦ Preferred"}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={styles.inputLabel}>Advisory Brief</Text>
                  <Text style={{ fontSize: 10, color: theme.colors.textMuted }}>{"{ClientName}"}</Text>
                </View>

                <TextInput
                  accessibilityLabel="Outreach message"
                  editable={!busy}
                  maxLength={3000}
                  value={broadcastMessage}
                  onChangeText={setBroadcastMessage}
                  placeholder="Enter advisory brief for selected clients..."
                  placeholderTextColor="#7f90a8"
                  multiline
                  style={[styles.input, styles.messageInput]}
                />

                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={styles.detailBlock}>
                    Ready: {readyCount} · Skipped: {targets.length - readyCount}
                  </Text>
                  {clients.length > 0 ? (
                    <Pressable
                      disabled={busy}
                      onPress={() => {
                        if (selectedClientIds.length === clients.length) {
                          setSelectedClientIds([]);
                        } else {
                          setSelectedClientIds(clients.map((c) => c.id));
                        }
                      }}
                      style={styles.selectToggleBtn}
                    >
                      <Text style={{ color: theme.colors.brand, fontSize: 11, fontWeight: "700" }}>
                        {selectedClientIds.length === clients.length ? "Deselect All" : "Select All"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                <Text style={styles.sectionLabel}>
                  Targeted Clients ({targets.length}/{clients.length})
                </Text>

                {clients.length === 0 ? (
                  <Text style={styles.detailBlock}>No clients found. Add clients in the Clients tab.</Text>
                ) : (
                  <View style={{ gap: 8 }}>
                    {clients.map((client) => {
                      const isSelected = selectedClientIds.includes(client.id);
                      const { address: contact } = recipientContact(client, broadcastChannel);
                      return (
                        <Pressable
                          key={client.id}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: isSelected }}
                          disabled={busy}
                          onPress={() => toggleSelectedClient(client.id)}
                          style={[
                            styles.historyItem,
                            {
                              backgroundColor: isSelected ? "rgba(224, 168, 76, 0.08)" : "rgba(255, 255, 255, 0.02)",
                              borderColor: isSelected ? theme.colors.brand : theme.colors.border,
                            },
                          ]}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                            <Ionicons
                              name={isSelected ? "checkbox" : "square-outline"}
                              size={20}
                              color={isSelected ? theme.colors.brand : theme.colors.textMuted}
                            />
                            <View style={{ flex: 1 }}>
                              <Text style={{ color: theme.colors.textPrimary, fontWeight: "700", fontSize: 14 }}>
                                {client.name}
                              </Text>
                              <Text style={{ color: theme.colors.textMuted, fontSize: 11, marginTop: 2 }}>
                                {client.category} • Preferred: {client.preferredChannel}
                              </Text>
                            </View>
                          </View>
                          <View style={{ alignItems: "flex-end" }}>
                            <Text
                              style={{
                                color: contact ? theme.colors.textSecondary : theme.colors.danger,
                                fontSize: 12,
                                fontWeight: contact ? "500" : "700",
                              }}
                            >
                              {contact || "Missing contact"}
                            </Text>
                            {isSelected && contact ? (
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginTop: 2 }}>
                                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.accent }} />
                                <Text style={{ color: theme.colors.accent, fontSize: 10, fontWeight: "700" }}>Ready</Text>
                              </View>
                            ) : null}
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                {!authSession ? <Text style={styles.detailBlock}>Sign in to save an outreach campaign.</Text> : null}
              </>
            )}
            {status ? <Text accessibilityRole="alert" style={styles.analyticsAlert}>{status}</Text> : null}
          </ScrollView>

          <View style={[styles.modalActions, { borderTopWidth: 1, borderTopColor: theme.colors.border }]}>
            <Pressable accessibilityRole="button" style={styles.modalSecondary} onPress={onClose} disabled={busy}>
              <Text style={styles.modalSecondaryText}>Close</Text>
            </Pressable>
            {!prepared ? (
              <Pressable accessibilityRole="button"
                style={[styles.primaryButton, { flex: 2, backgroundColor: theme.colors.brand,
                  opacity: busy || !authSession || !readyCount || !broadcastMessage.trim() ? 0.5 : 1 }]}
                disabled={busy || !authSession || !readyCount || !broadcastMessage.trim()}
                onPress={() => void run(async () => { await prepare(); })}>
                <Text style={[styles.primaryButtonText, { color: "#030712" }]}>Prepare campaign</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.65)",
  },
  modalBackdropCenter: {
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  modalCard: {
    backgroundColor: "#111a2e",
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    padding: 24,
    borderWidth: 1,
    borderColor: "#1c2842",
  },
  modalCardCenter: {
    width: "100%",
    maxWidth: 580,
    borderRadius: 12,
    borderColor: "rgba(224, 168, 76, 0.18)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 24 },
    shadowOpacity: 0.55,
    shadowRadius: 40,
    elevation: 20,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 8,
  },
  modalTitle: {
    color: "#eaf3ff",
    fontSize: 22,
    fontWeight: "700",
    marginBottom: 4,
  },
  panelSubtitle: {
    color: "#94a3b8",
    fontSize: 13,
    lineHeight: 18,
  },
  inputLabel: {
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 6,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  optionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  optionChip: {
    backgroundColor: "#0d1527",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: "#1a263e",
  },
  optionChipActive: {
    backgroundColor: "rgba(224, 168, 76, 0.15)",
    borderColor: "#E0A84C",
  },
  optionChipText: {
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "600",
  },
  optionChipTextActive: {
    color: "#E0A84C",
    fontWeight: "700",
  },
  input: {
    backgroundColor: "#0d1527",
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: "#f8fafc",
    fontSize: 14,
    borderWidth: 1,
    borderColor: "#1a263e",
  },
  messageInput: {
    minHeight: 70,
    maxHeight: 110,
    textAlignVertical: "top",
  },
  detailBlock: {
    backgroundColor: "rgba(255, 255, 255, 0.03)",
    padding: 8,
    borderRadius: 8,
    color: "#94a3b8",
    fontSize: 12,
  },
  selectToggleBtn: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    backgroundColor: "rgba(224, 168, 76, 0.12)",
    borderRadius: 8,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#94a3b8",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginTop: 8,
  },
  historyItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  analyticsAlert: {
    backgroundColor: "rgba(244, 63, 94, 0.1)",
    borderColor: "rgba(244, 63, 94, 0.25)",
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    color: "#f43f5e",
    fontSize: 12,
  },
  modalActions: {
    flexDirection: "row",
    gap: 12,
    paddingTop: 12,
    marginTop: 8,
  },
  modalSecondary: {
    flex: 1,
    backgroundColor: "#102240",
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: "center",
  },
  modalSecondaryText: {
    color: "#bfd3ef",
    fontWeight: "700",
  },
  primaryButton: {
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButtonText: {
    fontWeight: "700",
    fontSize: 14,
  },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: "rgba(224, 168, 76, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(224, 168, 76, 0.3)",
  },
  presetChipText: {
    color: "#E0A84C",
    fontSize: 11,
    fontWeight: "700",
  },
});
