import React, { useState, useEffect, useCallback } from "react";
import {
  Modal,
  Platform,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Client, PortfolioHolding } from "../../types/wealth";
import { FamilyVaultService } from "../../services/intelligence/familyVaultService";
import { NomineeRecord } from "../../types/intelligence";
import { OFFLINE_CACHE_SCOPE, scopedCacheKey } from "../../services/accountCache";
import { readWorkspaceRecords, writeWorkspaceValue } from "../../services/protectedWorkspace";

interface FamilyVaultModalProps {
  visible: boolean;
  onClose: () => void;
  client?: Client;
  clients?: Client[];
  selectedClientId?: string;
  onSelectClient?: (clientId: string) => void;
  scope?: string;
  isDark: boolean;
  colors: any;
}

interface EmergencyContactState {
  name: string;
  relationship: string;
  phone: string;
  email: string;
}

interface VaultStateRecord {
  id: string;
  nomineeOverrides: Record<string, { name: string; relationship: string; registered: boolean }>;
  emergencyContact: EmergencyContactState;
}

const EMPTY_EMERGENCY_CONTACT: EmergencyContactState = {
  name: "",
  relationship: "",
  phone: "",
  email: "",
};

export const FamilyVaultModal: React.FC<FamilyVaultModalProps> = ({
  visible,
  onClose,
  client,
  clients,
  selectedClientId,
  onSelectClient,
  scope,
  isDark,
  colors,
}) => {
  const effectiveScope = scope?.trim() || OFFLINE_CACHE_SCOPE;
  const [currentClientId, setCurrentClientId] = useState<string>(
    selectedClientId || client?.id || (clients && clients[0]?.id) || "default_cli"
  );

  useEffect(() => {
    if (selectedClientId) {
      setCurrentClientId(selectedClientId);
    } else if (client?.id) {
      setCurrentClientId(client.id);
    } else if (clients && clients[0]?.id) {
      setCurrentClientId(clients[0].id);
    }
  }, [selectedClientId, client?.id, clients]);

  useEffect(() => {
    if (!visible) return;
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof window.addEventListener !== "function") {
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [visible, onClose]);

  const activeClient = clients?.find((c) => c.id === currentClientId) || client;

  const holdings: PortfolioHolding[] = activeClient?.portfolio ?? [];

  const [nomineeOverrides, setNomineeOverrides] = useState<
    Record<string, { name: string; relationship: string; registered: boolean }>
  >({});
  const [emergencyContact, setEmergencyContact] = useState<EmergencyContactState>(
    EMPTY_EMERGENCY_CONTACT
  );
  const [playbookGenerated, setPlaybookGenerated] = useState(false);

  const vaultStorageKey = scopedCacheKey(`family_vault_${currentClientId}`, effectiveScope);

  // Clear and reload scoped vault data whenever client or scope changes
  useEffect(() => {
    let cancelled = false;
    setNomineeOverrides({});
    setEmergencyContact(EMPTY_EMERGENCY_CONTACT);
    setPlaybookGenerated(false);

    const loadVaultData = async () => {
      try {
        const records = await readWorkspaceRecords<VaultStateRecord>(vaultStorageKey);
        if (cancelled) return;
        const latest = records[0];
        if (latest?.nomineeOverrides) setNomineeOverrides(latest.nomineeOverrides);
        if (latest?.emergencyContact) setEmergencyContact(latest.emergencyContact);
      } catch (err) {
        if (!cancelled) {
          console.warn("Failed to load vault data", err);
        }
      }
    };
    void loadVaultData();
    return () => {
      cancelled = true;
    };
  }, [vaultStorageKey]);

  const saveVaultData = useCallback(
    async (
      newOverrides: Record<string, { name: string; relationship: string; registered: boolean }>,
      contact = emergencyContact
    ) => {
      try {
        const record: VaultStateRecord = {
          id: "vault_state",
          nomineeOverrides: newOverrides,
          emergencyContact: contact,
        };
        await writeWorkspaceValue(vaultStorageKey, JSON.stringify([record]));
      } catch (err) {
        console.warn("Failed to save vault data", err);
      }
    },
    [vaultStorageKey, emergencyContact]
  );

  const audit = FamilyVaultService.auditNominees(holdings, nomineeOverrides);

  const toggleNominee = (item: NomineeRecord) => {
    const next = {
      ...nomineeOverrides,
      [item.holdingId]: {
        name: item.isRegistered ? "" : emergencyContact.name,
        relationship: item.isRegistered ? "" : emergencyContact.relationship,
        registered: !item.isRegistered,
      },
    };
    setNomineeOverrides(next);
    void saveVaultData(next);
  };

  const handleExportPlaybook = () => {
    if (holdings.length === 0) return;
    const playbook = FamilyVaultService.generateEmergencyPlaybook({
      clientId: activeClient?.id || "cli_default",
      clientName: activeClient?.name || "Client Portfolio",
      emergencyContact,
      holdings,
      nominees: audit.nominees,
    });
    setPlaybookGenerated(true);
    Alert.alert(
      "🛡️ Emergency Playbook Generated",
      `Family Continuity Dossier generated for ${playbook.clientName} covering ${playbook.totalAssetsCovered} assets worth ₹${(playbook.totalEstimatedValue / 100000).toFixed(2)} Lakhs.`,
      [{ text: "OK" }]
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
        <View
          accessibilityViewIsModal={true}
          accessibilityLabel="Family Continuity Vault"
          style={[styles.modalContainer, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          {/* Header */}
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <View style={styles.headerLeft}>
              <View style={[styles.iconBadge, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="shield-checkmark" size={22} color={colors.accent} />
              </View>
              <View>
                <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
                  Family Continuity Vault
                </Text>
                <Text style={[styles.headerSubtitle, { color: colors.textMuted }]}>
                  Nominee Completeness Audit & Emergency Handover Dossier
                </Text>
              </View>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close Family Continuity Vault modal"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          {/* Client Switcher (if multiple clients available) */}
          {clients && clients.length > 1 && (
            <View style={[styles.clientSwitcherBar, { borderBottomColor: colors.border }]}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.clientSwitcherScroll}>
                {clients.map((c) => {
                  const isSelected = c.id === currentClientId;
                  return (
                    <TouchableOpacity
                      key={c.id}
                      onPress={() => {
                        setCurrentClientId(c.id);
                        onSelectClient?.(c.id);
                      }}
                      style={[
                        styles.clientChip,
                        {
                          backgroundColor: isSelected ? colors.brand : colors.surfaceMuted,
                          borderColor: isSelected ? colors.brand : colors.border,
                        },
                      ]}
                    >
                      <Ionicons
                        name="person"
                        size={12}
                        color={isSelected ? "#000000" : colors.textMuted}
                        style={{ marginRight: 4 }}
                      />
                      <Text
                        style={[
                          styles.clientChipText,
                          {
                            color: isSelected ? "#000000" : colors.textSecondary,
                            fontWeight: isSelected ? "700" : "500",
                          },
                        ]}
                      >
                        {c.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          )}

          <ScrollView style={styles.scrollBody} contentContainerStyle={styles.scrollContent}>
            {/* Score Banner */}
            <View
              style={[
                styles.scoreBanner,
                {
                  backgroundColor:
                    audit.totalAssetsAudited === 0
                      ? colors.surfaceMuted
                      : audit.completenessScore >= 80
                        ? colors.successSoft
                        : colors.warningSoft,
                  borderColor:
                    audit.totalAssetsAudited === 0
                      ? colors.border
                      : audit.completenessScore >= 80
                        ? colors.success
                        : colors.brand,
                },
              ]}
            >
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={[styles.scoreLabel, { color: colors.textPrimary }]}>
                  Nominee Completeness Health
                </Text>
                <Text style={[styles.scoreSub, { color: colors.textSecondary }]}>
                  {audit.totalAssetsAudited === 0
                    ? "No holdings recorded yet. Add client holdings to audit nominee completeness."
                    : audit.unregisteredCount === 0
                      ? "All folios have registered legal heirs."
                      : `${audit.unregisteredCount} accounts currently lack documented nominees.`}
                </Text>
              </View>
              <View
                style={[
                  styles.scoreCircle,
                  {
                    backgroundColor:
                      audit.totalAssetsAudited === 0
                        ? colors.border
                        : audit.completenessScore >= 80
                          ? colors.success
                          : colors.brand,
                  },
                ]}
              >
                <Text style={[styles.scoreNumber, { color: "#FFFFFF" }]}>
                  {audit.totalAssetsAudited === 0 ? "—" : `${audit.completenessScore}%`}
                </Text>
              </View>
            </View>

            {/* Emergency Contact Dossier Config */}
            <View style={[styles.sectionBox, { backgroundColor: colors.surfaceMuted, borderColor: colors.border }]}>
              <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                Designated Primary Legal Heir / Contact
              </Text>
              <View style={[styles.row, { gap: 10 }]}>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Name</Text>
                  <TextInput
                    style={[styles.textInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface }]}
                    value={emergencyContact.name}
                    placeholder="Legal heir full name"
                    placeholderTextColor={colors.textMuted}
                    onChangeText={(val) => {
                      const next = { ...emergencyContact, name: val };
                      setEmergencyContact(next);
                      void saveVaultData(nomineeOverrides, next);
                    }}
                  />
                </View>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Relationship</Text>
                  <TextInput
                    style={[styles.textInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface }]}
                    value={emergencyContact.relationship}
                    placeholder="e.g. Spouse / Child"
                    placeholderTextColor={colors.textMuted}
                    onChangeText={(val) => {
                      const next = { ...emergencyContact, relationship: val };
                      setEmergencyContact(next);
                      void saveVaultData(nomineeOverrides, next);
                    }}
                  />
                </View>
              </View>
              <View style={[styles.row, { gap: 10, marginTop: 8 }]}>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Emergency Phone</Text>
                  <TextInput
                    style={[styles.textInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface }]}
                    value={emergencyContact.phone}
                    placeholder="+91 ..."
                    placeholderTextColor={colors.textMuted}
                    onChangeText={(val) => {
                      const next = { ...emergencyContact, phone: val };
                      setEmergencyContact(next);
                      void saveVaultData(nomineeOverrides, next);
                    }}
                  />
                </View>
                <View style={[styles.inputGroup, { flex: 1 }]}>
                  <Text style={[styles.inputLabel, { color: colors.textMuted }]}>Secure Email</Text>
                  <TextInput
                    style={[styles.textInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface }]}
                    value={emergencyContact.email}
                    placeholder="heir@example.com"
                    placeholderTextColor={colors.textMuted}
                    onChangeText={(val) => {
                      const next = { ...emergencyContact, email: val };
                      setEmergencyContact(next);
                      void saveVaultData(nomineeOverrides, next);
                    }}
                  />
                </View>
              </View>
            </View>

            {/* Nominee Audit Items */}
            <Text style={[styles.sectionHeading, { color: colors.textPrimary }]}>
              Asset Custody & Nominee Audit Ledger ({audit.nominees.length} Assets)
            </Text>

            {audit.nominees.length === 0 ? (
              <View style={[styles.emptyCard, { backgroundColor: colors.surfaceMuted, borderColor: colors.border }]}>
                <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                  No client holdings recorded yet
                </Text>
                <Text style={[styles.emptySub, { color: colors.textMuted }]}>
                  Add portfolio holdings for this client to audit nominee registrations and generate a continuity dossier.
                </Text>
              </View>
            ) : (
            audit.nominees.map((item) => (
              <View
                key={item.id}
                style={[
                  styles.nomineeCard,
                  {
                    backgroundColor: colors.surfaceMuted,
                    borderColor: item.isRegistered ? colors.border : colors.warningSoft,
                  },
                ]}
              >
                <View style={styles.nomineeLeft}>
                  <Text style={[styles.holdingName, { color: colors.textPrimary }]}>
                    {item.holdingName}
                  </Text>
                  <Text style={[styles.folioText, { color: colors.textMuted }]}>
                    Folio: {item.accountOrFolio} • {item.custodian}
                  </Text>
                  <Text
                    style={[
                      styles.claimInfo,
                      { color: item.isRegistered ? colors.success : colors.danger },
                    ]}
                  >
                    {item.isRegistered
                      ? `✓ Nominee: ${item.nomineeName || "Registered"} (${item.nomineeRelationship || "Heir"})`
                      : "⚠️ NO NOMINEE REGISTERED - ASSET AT TRANSMISSION RISK"}
                  </Text>
                </View>

                <TouchableOpacity
                  style={[
                    styles.toggleBtn,
                    {
                      backgroundColor: item.isRegistered ? colors.surface : colors.brand,
                      borderColor: colors.border,
                      borderWidth: 1,
                    },
                  ]}
                  onPress={() => toggleNominee(item)}
                >
                  <Text
                    style={[
                      styles.toggleBtnText,
                      { color: item.isRegistered ? colors.textPrimary : "#000000" },
                    ]}
                  >
                    {item.isRegistered ? "Edit" : "+ Designate"}
                  </Text>
                </TouchableOpacity>
              </View>
            ))
            )}
          </ScrollView>

          {/* Footer Action */}
          <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.surface }]}>
            <TouchableOpacity
              disabled={holdings.length === 0}
              style={[
                styles.actionBtn,
                {
                  backgroundColor: holdings.length === 0 ? colors.surfaceMuted : colors.brand,
                  opacity: holdings.length === 0 ? 0.6 : 1,
                },
              ]}
              onPress={handleExportPlaybook}
            >
              <Ionicons
                name="document-text-outline"
                size={18}
                color={holdings.length === 0 ? colors.textMuted : "#000000"}
                style={{ marginRight: 8 }}
              />
              <Text
                style={[
                  styles.actionBtnText,
                  { color: holdings.length === 0 ? colors.textMuted : "#000000" },
                ]}
              >
                {holdings.length === 0
                  ? "Add Holdings to Generate Playbook"
                  : playbookGenerated
                    ? "Re-Generate Playbook"
                    : "1-Click Generate Family Emergency Playbook"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  modalContainer: {
    width: "100%",
    maxWidth: 780,
    maxHeight: "90%",
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  iconBadge: {
    width: 40,
    height: 40,
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  headerSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    padding: 6,
  },
  clientSwitcherBar: {
    borderBottomWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  clientSwitcherScroll: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  clientChip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  clientChipText: {
    fontSize: 12,
  },
  scrollBody: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
  },
  scoreBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  scoreLabel: {
    fontSize: 15,
    fontWeight: "700",
  },
  scoreSub: {
    fontSize: 12,
    marginTop: 4,
  },
  scoreCircle: {
    width: 52,
    height: 52,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.2)",
    justifyContent: "center",
    alignItems: "center",
  },
  scoreNumber: {
    fontSize: 16,
    fontWeight: "800",
  },
  sectionBox: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 4,
  },
  row: {
    flexDirection: "row",
  },
  inputGroup: {
    gap: 4,
  },
  inputLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  textInput: {
    height: 38,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 13,
  },
  sectionHeading: {
    fontSize: 14,
    fontWeight: "700",
  },
  nomineeCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  nomineeLeft: {
    flex: 1,
    marginRight: 10,
  },
  holdingName: {
    fontSize: 14,
    fontWeight: "600",
  },
  folioText: {
    fontSize: 11,
    marginTop: 2,
  },
  claimInfo: {
    fontSize: 12,
    marginTop: 4,
    fontWeight: "500",
  },
  toggleBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  toggleBtnText: {
    fontSize: 12,
    fontWeight: "700",
  },
  footer: {
    padding: 16,
    borderTopWidth: 1,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    height: 44,
    borderRadius: 8,
  },
  actionBtnText: {
    color: "#000000",
    fontSize: 14,
    fontWeight: "700",
  },
  emptyCard: {
    padding: 20,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: "700",
  },
  emptySub: {
    fontSize: 12,
    textAlign: "center",
    lineHeight: 18,
  },
});
