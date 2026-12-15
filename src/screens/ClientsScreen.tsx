import React, { useMemo } from "react";
import {
  Image,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AppTheme } from "../theme";
import {
  Category,
  CATEGORY_FILTER_OPTIONS,
  CHANNEL_OPTIONS,
  Client,
  FilterMode,
  Goal,
} from "../types/wealth";
import { AssetAllocationBar } from "../components/AssetAllocationBar";
import { StatementImportModal } from "../components/modals/StatementImportModal";
import { AccountAggregatorModal } from "../components/modals/AccountAggregatorModal";
import { ClientPortalModal } from "../components/modals/ClientPortalModal";
import type { createStatementImportClient } from "../services/secureSync";
import { Client360Workspace, MobileExecutiveBriefCard } from "../components/client360";
import { ClientIdentityReview } from "../components/ClientIdentityReview";
import type { loadServerClientIdentities } from "../services/secureSync";
import type { ClientIdentityChange } from "../services/clientIdentityReview";
import type { PortfolioDateRequest } from "../components/PortfolioDateSharing";
import type { PortfolioComparisonRequest } from "../components/PortfolioComparison";
import type { CurrencyCode } from "../services/currency";
import { currencyDisplay } from "../services/wealthHelpers";

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  const neutralized = /^(?:[\s\t\r\n]*[=+\-@]|[\t\r\n])/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export interface ClientsScreenProps {
  theme: AppTheme;
  isDesktop: boolean;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  categoryFilter: "All" | Category;
  setCategoryFilter: (category: "All" | Category) => void;
  filterMode: FilterMode;
  setFilterMode: (mode: FilterMode) => void;
  selectedClientIds: string[];
  selectAllVisibleClients: () => void;
  clearSelectedClients: () => void;
  setIsBroadcastModalOpen: (open: boolean) => void;
  filteredClients: Client[];
  identityReview?: {
    scope: string;
    clients: Client[];
    load: (signal: AbortSignal) => ReturnType<typeof loadServerClientIdentities>;
    changeLink: (signal: AbortSignal, change: ClientIdentityChange) => Promise<void>;
    requestPortfolioDates: PortfolioDateRequest;
    requestPortfolioTotals: PortfolioComparisonRequest;
  };
  selectedClientId: string | null;
  setSelectedClientId: (id: string | null) => void;
  toggleSelectedClient: (id: string) => void;
  selectedClient: Client | null;
  getClientAvatar: (client: Client) => string;
  formatReminderDate: (dateString: string) => string;
  isReminderDue: (dateString: string) => boolean;
  contactClient: (client: Client, channel: any) => void;
  isPro: boolean;
  setIsPaywallVisible: (visible: boolean) => void;
  exportClientPdfReport: (params: { client: Client; advisorName: string }) => Promise<void>;
  advisorName: string;
  openEditModal: (client: Client) => void;
  deleteClient: (client: Client) => void;
  onAddClient: () => void;
  onOpenOnboardingWizard?: () => void;
  selectedClientInsights: string[];
  selectedClientMessageDraft: string;
  selectedClientReportDraft: string;
  statementImportGateway?: ReturnType<typeof createStatementImportClient> | null;
  goals?: Goal[];
  onNavigateTab?: (tab: string, params?: any) => void;
  activeCurrency?: CurrencyCode;
  styles: any;
}

interface ClientRowItemProps {
  client: Client;
  active: boolean;
  selected: boolean;
  avatarUri: string;
  isDue: boolean;
  formattedDate: string;
  activeCurrency?: CurrencyCode;
  onToggleSelected: (id: string) => void;
  onSelectClient: (id: string) => void;
  theme: AppTheme;
  styles: any;
}

const ClientRowItem = React.memo<ClientRowItemProps>(
  ({
    client,
    active,
    selected,
    avatarUri,
    isDue,
    formattedDate,
    activeCurrency = "INR",
    onToggleSelected,
    onSelectClient,
    theme,
    styles,
  }) => {
    const aum = useMemo(() => {
      return (client.portfolio || []).reduce(
        (acc, h) => acc + (parseFloat(h.currentValue) || 0),
        0
      );
    }, [client.portfolio]);

    const formattedAum = useMemo(() => {
      return currencyDisplay(String(aum), activeCurrency);
    }, [aum, activeCurrency]);

    const holdingsCount = client.portfolio?.length || 0;
    const healthScore = useMemo(() => {
      if (holdingsCount === 0) return null;
      const base = 78;
      const countBonus = Math.min(10, holdingsCount * 2);
      const duePenalty = isDue ? 14 : 0;
      return Math.min(96, Math.max(52, base + countBonus - duePenalty));
    }, [holdingsCount, isDue]);

    return (
      <View style={[styles.clientRowShell, { marginBottom: 8 }]}>
        <Pressable
          style={[styles.selectorPill, selected ? styles.selectorPillActive : null, { borderRadius: 8 }]}
          onPress={() => onToggleSelected(client.id)}
        >
          <Text
            style={[
              styles.selectorPillText,
              selected ? styles.selectorPillTextActive : null,
            ]}
          >
            {selected ? "✓" : "○"}
          </Text>
        </Pressable>
        <Pressable
          style={[
            styles.clientRow,
            active ? styles.clientRowActive : null,
            {
              borderRadius: 8,
              borderWidth: 1,
              borderColor: active ? theme.colors.brand : "rgba(255, 255, 255, 0.08)",
              backgroundColor: active ? "rgba(224, 168, 76, 0.06)" : theme.colors.surface,
              paddingVertical: 12,
              paddingHorizontal: 14,
              shadowColor: "#000",
              shadowOpacity: 0.12,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 2 },
            },
          ]}
          onPress={() => onSelectClient(client.id)}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
            <Image
              source={{ uri: avatarUri }}
              style={[styles.clientListAvatar, { borderRadius: 8, width: 36, height: 36 }]}
            />
            <View style={[styles.clientRowMain, { flex: 1, minWidth: 0 }]}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text
                  style={[styles.clientName, { flex: 1, fontSize: 14, fontWeight: "700", color: theme.colors.textPrimary, letterSpacing: -0.2 }]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {client.name}
                </Text>
                <Text style={{ flexShrink: 0, fontSize: 13, fontWeight: "800", color: theme.colors.brand, fontVariant: ["tabular-nums"], letterSpacing: -0.2 }}>
                  {formattedAum}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4, gap: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, flexWrap: "wrap" }}>
                  <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.colors.surfaceStrong, borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.08)", flexShrink: 0 }}>
                    <Text style={{ fontSize: 10, fontWeight: "700", color: theme.colors.textSecondary, letterSpacing: 0.2 }} numberOfLines={1}>
                      {client.category || "HNI"}
                    </Text>
                  </View>
                  <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.colors.surfaceStrong, borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.08)", flexShrink: 0 }}>
                    <Text style={{ fontSize: 10, fontWeight: "700", color: theme.colors.textMuted }} numberOfLines={1}>
                      {client.riskProfile || "Moderate"}
                    </Text>
                  </View>
                  <View
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: 6,
                      backgroundColor:
                        healthScore === null
                          ? theme.colors.surfaceStrong
                          : healthScore >= 75
                          ? "rgba(16, 185, 129, 0.12)"
                          : "rgba(245, 158, 11, 0.12)",
                      borderWidth: 1,
                      borderColor:
                        healthScore === null
                          ? "rgba(255, 255, 255, 0.08)"
                          : healthScore >= 75
                          ? "rgba(16, 185, 129, 0.3)"
                          : "rgba(245, 158, 11, 0.3)",
                      flexShrink: 0,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: "800",
                        color:
                          healthScore === null
                            ? theme.colors.textMuted
                            : healthScore >= 75
                            ? "#10B981"
                            : "#F59E0B",
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {healthScore === null ? "H:—" : `H:${healthScore}`}
                    </Text>
                  </View>
                </View>
                <Text style={{ fontSize: 11, color: theme.colors.textMuted, flexShrink: 0 }}>
                  Review: {formattedDate}
                </Text>
              </View>
            </View>
          </View>
          {isDue ? (
            <View style={[styles.dueBadge, { borderRadius: 6, backgroundColor: "rgba(239, 68, 68, 0.15)", borderWidth: 1, borderColor: "rgba(239, 68, 68, 0.35)", paddingHorizontal: 8, paddingVertical: 3, flexShrink: 0, marginLeft: 8 }]}>
              <Text style={[styles.dueBadgeText, { color: "#EF4444", fontWeight: "800", fontSize: 10 }]}>Due</Text>
            </View>
          ) : null}
        </Pressable>
      </View>
    );
  }
);

export const ClientsScreen: React.FC<ClientsScreenProps> = React.memo(({
  theme,
  isDesktop,
  searchQuery,
  setSearchQuery,
  categoryFilter,
  setCategoryFilter,

  filterMode,
  setFilterMode,
  selectedClientIds,
  selectAllVisibleClients,
  clearSelectedClients,
  setIsBroadcastModalOpen,
  filteredClients,
  identityReview,
  selectedClientId,
  setSelectedClientId,
  toggleSelectedClient,
  selectedClient,
  getClientAvatar,
  formatReminderDate,
  isReminderDue,
  contactClient,
  isPro,
  setIsPaywallVisible,
  exportClientPdfReport,
  advisorName,
  openEditModal,
  deleteClient,
  onAddClient,
  onOpenOnboardingWizard,
  selectedClientInsights,
  selectedClientMessageDraft,
  selectedClientReportDraft,
  statementImportGateway,
  goals = [],
  onNavigateTab,
  activeCurrency = "INR",
  styles,
}) => {
  const [localSearch, setLocalSearch] = React.useState(searchQuery);
  const [isFilterExpanded, setIsFilterExpanded] = React.useState(false);
  const [showImportModal, setShowImportModal] = React.useState(false);
  const [showAaModal, setShowAaModal] = React.useState(false);
  const [showPortalModal, setShowPortalModal] = React.useState(false);
  const [exportFeedback, setExportFeedback] = React.useState<{
    tone: "info" | "success";
    message: string;
  } | null>(null);

  React.useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    if (!showPortalModal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowPortalModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showPortalModal]);

  React.useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (localSearch !== searchQuery) {
        setSearchQuery(localSearch);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [localSearch, searchQuery, setSearchQuery]);

  const hasActiveFilters = categoryFilter !== "All" || filterMode !== "All";

  const exportRosterCsv = () => {
    if (!filteredClients || filteredClients.length === 0) {
      setExportFeedback({
        tone: "info",
        message: "No client records available to export.",
      });
      return;
    }

    const headers = [
      "Client ID",
      "Name",
      "Category",
      "Risk Profile",
      "Total Portfolio Value",
      "Target Allocation",
      "City",
      "Phone",
      "Email",
      "Preferred Channel",
      "Reminder Date",
      "Priority",
    ].map(escapeCsvCell);

    const rows = filteredClients.map((c) => {
      const totalVal = (c.portfolio || []).reduce((sum: number, h) => sum + (parseFloat(h.currentValue) || 0), 0);
      return [
        escapeCsvCell(c.id),
        escapeCsvCell(c.name),
        escapeCsvCell(c.category),
        escapeCsvCell(c.riskProfile),
        escapeCsvCell(totalVal),
        escapeCsvCell(c.allocation || ""),
        escapeCsvCell(c.city || ""),
        escapeCsvCell(c.phone || ""),
        escapeCsvCell(c.email || ""),
        escapeCsvCell(c.preferredChannel || "Email"),
        escapeCsvCell(c.reminderDate || ""),
        escapeCsvCell(c.priority || "Normal"),
      ].join(",");
    });

    const csvContent = [headers.join(","), ...rows].join("\n");

    if (Platform.OS === "web" && typeof document !== "undefined") {
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.setAttribute("href", url);
      link.setAttribute("download", `AssetArray_Client_Roster_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setExportFeedback({
        tone: "success",
        message: `Exported ${filteredClients.length} client record${filteredClients.length === 1 ? "" : "s"} to CSV.`,
      });
    } else {
      setExportFeedback({
        tone: "info",
        message: "CSV file download is only available on web.",
      });
    }
  };

  return (
    <>
      {/* Search and Compact Filters Bar */}
      <View style={[styles.panel, { borderRadius: 4, borderWidth: 1, padding: 12, marginBottom: 10 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <TextInput
              value={localSearch}
              onChangeText={setLocalSearch}
              placeholder={isDesktop ? "Search name, email, phone, city, risk, category..." : "Search clients..."}
              placeholderTextColor="#7f90a8"
              style={[styles.input, { borderRadius: 4, height: 42, paddingVertical: 8, marginBottom: 0 }]}
            />
          </View>
          <Pressable
            onPress={() => setIsFilterExpanded(!isFilterExpanded)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              paddingHorizontal: 12,
              height: 42,
              borderRadius: 4,
              backgroundColor: hasActiveFilters ? theme.colors.brand : theme.colors.surfaceMuted,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Ionicons
              name="filter-outline"
              size={14}
              color={hasActiveFilters ? "#050914" : theme.colors.textPrimary}
            />
            <Text
              style={{
                fontSize: 12,
                fontWeight: "700",
                color: hasActiveFilters ? "#050914" : theme.colors.textPrimary,
              }}
            >
              Filter{hasActiveFilters ? " (Active)" : ""}
            </Text>
            <Ionicons
              name={isFilterExpanded ? "chevron-up" : "chevron-down"}
              size={13}
              color={hasActiveFilters ? "#050914" : theme.colors.textMuted}
            />
          </Pressable>
        </View>

        {/* Active Filters Summary Indicators */}
        {hasActiveFilters && !isFilterExpanded && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
            <Text style={{ fontSize: 11, color: theme.colors.textMuted }}>Active filters:</Text>
            {categoryFilter !== "All" && (
              <Pressable
                onPress={() => setCategoryFilter("All")}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 4,
                  backgroundColor: theme.colors.surfaceStrong,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ fontSize: 11, color: theme.colors.textPrimary }}>Category: {categoryFilter}</Text>
                <Ionicons name="close" size={12} color={theme.colors.textMuted} />
              </Pressable>
            )}
            {filterMode !== "All" && (
              <Pressable
                onPress={() => setFilterMode("All")}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 4,
                  backgroundColor: theme.colors.surfaceStrong,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ fontSize: 11, color: theme.colors.textPrimary }}>Focus: {filterMode}</Text>
                <Ionicons name="close" size={12} color={theme.colors.textMuted} />
              </Pressable>
            )}
            <Pressable
              onPress={() => {
                setCategoryFilter("All");
                setFilterMode("All");
              }}
            >
              <Text style={{ fontSize: 11, color: theme.colors.brand, fontWeight: "600", marginLeft: 4 }}>Reset All</Text>
            </Pressable>
          </View>
        )}

        {/* Collapsible Filter Drawer */}
        {isFilterExpanded && (
          <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
            <Text style={[styles.inputLabel, { marginBottom: 6, fontSize: 10, fontWeight: "700", color: theme.colors.textMuted }]}>
              CLIENT CATEGORY
            </Text>
            <View style={[styles.optionRow, { marginBottom: 8 }]}>
              {CATEGORY_FILTER_OPTIONS.map((category) => {
                const active = categoryFilter === category;
                return (
                  <Pressable
                    key={category}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={[styles.optionChip, active ? styles.optionChipActive : null, { borderRadius: 4 }]}
                    onPress={() => setCategoryFilter(category)}
                  >
                    <Text
                      style={[
                        styles.optionChipText,
                        active ? styles.optionChipTextActive : null,
                      ]}
                    >
                      {category}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={[styles.inputLabel, { marginBottom: 6, fontSize: 10, fontWeight: "700", color: theme.colors.textMuted }]}>
              FOCUS MODE
            </Text>
            <View style={styles.optionRow}>
              {(["All", "Due", "High Priority"] as const).map((mode) => {
                const active = filterMode === mode;
                return (
                  <Pressable
                    key={mode}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={[styles.optionChip, active ? styles.optionChipActive : null, { borderRadius: 4 }]}
                    onPress={() => setFilterMode(mode)}
                  >
                    <Text
                      style={[
                        styles.optionChipText,
                        active ? styles.optionChipTextActive : null,
                      ]}
                    >
                      {mode}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
      </View>

      {/* Contextual Action Bar (Only occupies space when clients are selected) */}
      {selectedClientIds.length > 0 && (
        <View
          style={[
            styles.broadcastStrip,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.brand,
              borderWidth: 1,
              borderRadius: 4,
              paddingHorizontal: 12,
              paddingVertical: 8,
              marginBottom: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
            },
          ]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.brand }} />
            <Text style={[styles.broadcastStripText, { color: theme.colors.textPrimary, fontWeight: "700", fontSize: 12, marginBottom: 0 }]}>
              {selectedClientIds.length} client{selectedClientIds.length === 1 ? "" : "s"} selected
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Pressable
              style={[styles.linkButton, { backgroundColor: theme.colors.brand, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 4 }]}
              onPress={() => setIsBroadcastModalOpen(true)}
            >
              <Text style={[styles.linkButtonText, { color: "#050914", fontWeight: "800", fontSize: 11 }]}>
                ✉ Message
              </Text>
            </Pressable>
            <Pressable
              style={[styles.linkButton, { backgroundColor: theme.colors.surfaceMuted, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, borderWidth: 1, borderColor: theme.colors.border }]}
              onPress={selectAllVisibleClients}
            >
              <Text style={[styles.linkButtonText, { color: theme.colors.textPrimary, fontSize: 11 }]}>Select Visible</Text>
            </Pressable>
            <Pressable
              style={[styles.linkButton, { backgroundColor: theme.colors.surfaceMuted, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, borderWidth: 1, borderColor: theme.colors.border }]}
              onPress={clearSelectedClients}
            >
              <Text style={[styles.linkButtonText, { color: theme.colors.textMuted, fontSize: 11 }]}>Clear</Text>
            </Pressable>
          </View>
        </View>
      )}

      {identityReview ? (
        <ClientIdentityReview key={identityReview.scope} clients={identityReview.clients}
          load={identityReview.load} changeLink={identityReview.changeLink}
          requestPortfolioDates={identityReview.requestPortfolioDates} requestPortfolioTotals={identityReview.requestPortfolioTotals}
          theme={theme} styles={styles} />
      ) : null}

      {/* Main Dual Column: Roster & Details */}
      <View style={[styles.dualColumn, { minWidth: 0, width: "100%" }, isDesktop && { flexDirection: "row", alignItems: "flex-start" }]}>
        {/* Left Column: Client List */}
        <View style={isDesktop ? styles.column : { width: "100%" }}>
          <View style={[styles.panel, { minWidth: 0, borderRadius: 8, borderWidth: 1 }]}>
            <View style={{ minWidth: 0, marginBottom: 10, gap: 8 }}>
              <View>
                <Text style={styles.panelTitle}>Client roster</Text>
                <Text style={[styles.panelSubtitle, { marginBottom: 0 }]}>
                  {filteredClients.length} visible client{filteredClients.length === 1 ? "" : "s"} in this view.
                </Text>
              </View>
              {isDesktop ? (
                <View
                  style={{
                    flexDirection: "row",
                    width: "100%",
                    minWidth: 0,
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                    justifyContent: "flex-start",
                  }}
                >
                  <Pressable
                    style={{
                      justifyContent: "center",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 4,
                      backgroundColor: "rgba(56, 189, 248, 0.12)",
                      borderWidth: 1,
                      borderColor: "rgba(56, 189, 248, 0.4)",
                    }}
                    onPress={() => setShowImportModal(true)}
                  >
                    <Ionicons name="document-text-outline" size={14} color="#38BDF8" />
                    <Text style={{ fontSize: 12, fontWeight: "800", color: "#38BDF8" }} numberOfLines={1}>
                      Import Statement
                    </Text>
                  </Pressable>
                  <Pressable
                    style={{
                      justifyContent: "center",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 4,
                      backgroundColor: "rgba(224, 168, 76, 0.12)",
                      borderWidth: 1,
                      borderColor: "rgba(224, 168, 76, 0.4)",
                    }}
                    onPress={() => setShowAaModal(true)}
                  >
                    <Ionicons name="link-outline" size={14} color="#E0A84C" />
                    <Text style={{ fontSize: 12, fontWeight: "800", color: "#E0A84C" }} numberOfLines={1}>
                      AA Auto-Sync
                    </Text>
                  </Pressable>
                  <Pressable
                    style={{
                      justifyContent: "center",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 4,
                      backgroundColor: "rgba(16, 185, 129, 0.12)",
                      borderWidth: 1,
                      borderColor: "rgba(16, 185, 129, 0.4)",
                    }}
                    onPress={exportRosterCsv}
                  >
                    <Ionicons name="download-outline" size={14} color="#10B981" />
                    <Text style={{ fontSize: 12, fontWeight: "800", color: "#10B981" }} numberOfLines={1}>
                      Export (.csv)
                    </Text>
                  </Pressable>
                  {onOpenOnboardingWizard && (
                    <Pressable
                      testID="open-onboarding-wizard-btn"
                      style={{
                        justifyContent: "center",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderRadius: 4,
                        backgroundColor: "rgba(224, 168, 76, 0.15)",
                        borderWidth: 1,
                        borderColor: theme.colors.brand,
                      }}
                      onPress={() => void onOpenOnboardingWizard()}
                    >
                      <Ionicons name="sparkles" size={13} color={theme.colors.brand} />
                      <Text style={{ fontSize: 12, fontWeight: "800", color: theme.colors.brand }} numberOfLines={1}>
                        ⚡ 1-Click Onboard
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    style={{
                      justifyContent: "center",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 4,
                      backgroundColor: theme.colors.brand,
                    }}
                    onPress={() => void onAddClient()}
                  >
                    <Ionicons name="person-add-outline" size={14} color="#050914" />
                    <Text style={{ fontSize: 12, fontWeight: "800", color: "#050914" }} numberOfLines={1}>
                      + Client
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <View style={{ width: "100%", gap: 6, marginTop: 4 }}>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    {onOpenOnboardingWizard && (
                      <Pressable
                        testID="open-onboarding-wizard-btn"
                        style={{
                          flex: 1,
                          justifyContent: "center",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingVertical: 8,
                          paddingHorizontal: 8,
                          borderRadius: 4,
                          backgroundColor: "rgba(224, 168, 76, 0.15)",
                          borderWidth: 1,
                          borderColor: theme.colors.brand,
                        }}
                        onPress={() => void onOpenOnboardingWizard()}
                      >
                        <Ionicons name="sparkles" size={13} color={theme.colors.brand} />
                        <Text style={{ fontSize: 12, fontWeight: "800", color: theme.colors.brand }} numberOfLines={1}>
                          ⚡ 1-Click Onboard
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingVertical: 8,
                        paddingHorizontal: 8,
                        borderRadius: 4,
                        backgroundColor: theme.colors.brand,
                      }}
                      onPress={() => void onAddClient()}
                    >
                      <Ionicons name="person-add-outline" size={14} color="#050914" />
                      <Text style={{ fontSize: 12, fontWeight: "800", color: "#050914" }} numberOfLines={1}>
                        + Client
                      </Text>
                    </Pressable>
                  </View>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Pressable
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingVertical: 7,
                        paddingHorizontal: 6,
                        borderRadius: 4,
                        backgroundColor: "rgba(56, 189, 248, 0.12)",
                        borderWidth: 1,
                        borderColor: "rgba(56, 189, 248, 0.4)",
                      }}
                      onPress={() => setShowImportModal(true)}
                    >
                      <Ionicons name="document-text-outline" size={14} color="#38BDF8" />
                      <Text style={{ fontSize: 11, fontWeight: "800", color: "#38BDF8" }} numberOfLines={1}>
                        Import
                      </Text>
                    </Pressable>
                    <Pressable
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingVertical: 7,
                        paddingHorizontal: 6,
                        borderRadius: 4,
                        backgroundColor: "rgba(224, 168, 76, 0.12)",
                        borderWidth: 1,
                        borderColor: "rgba(224, 168, 76, 0.4)",
                      }}
                      onPress={() => setShowAaModal(true)}
                    >
                      <Ionicons name="link-outline" size={14} color="#E0A84C" />
                      <Text style={{ fontSize: 11, fontWeight: "800", color: "#E0A84C" }} numberOfLines={1}>
                        Account Aggregator
                      </Text>
                    </Pressable>
                    <Pressable
                      style={{
                        flex: 1,
                        justifyContent: "center",
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingVertical: 7,
                        paddingHorizontal: 6,
                        borderRadius: 4,
                        backgroundColor: "rgba(16, 185, 129, 0.12)",
                        borderWidth: 1,
                        borderColor: "rgba(16, 185, 129, 0.4)",
                      }}
                      onPress={exportRosterCsv}
                    >
                      <Ionicons name="download-outline" size={14} color="#10B981" />
                      <Text style={{ fontSize: 11, fontWeight: "800", color: "#10B981" }} numberOfLines={1}>
                        Export
                      </Text>
                    </Pressable>
                  </View>
                </View>
              )}
            </View>
            {exportFeedback ? (
              <View
                accessibilityLiveRegion="polite"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  marginBottom: 8,
                  borderRadius: 4,
                  backgroundColor:
                    exportFeedback.tone === "success"
                      ? "rgba(16, 185, 129, 0.12)"
                      : "rgba(56, 189, 248, 0.12)",
                  borderWidth: 1,
                  borderColor:
                    exportFeedback.tone === "success"
                      ? "rgba(16, 185, 129, 0.35)"
                      : "rgba(56, 189, 248, 0.35)",
                }}
              >
                <Text style={{ fontSize: 12, color: theme.colors.textPrimary, flex: 1 }}>
                  {exportFeedback.message}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Dismiss export notice"
                  onPress={() => setExportFeedback(null)}
                  hitSlop={8}
                >
                  <Ionicons name="close" size={14} color={theme.colors.textMuted} />
                </Pressable>
              </View>
            ) : null}
            {filteredClients.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={styles.emptyTitle}>No clients yet</Text>
                <Text style={styles.emptyText}>
                  Add your first client or use the 1-click wizard to ingest holdings and mandate instantly.
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 14 }}>
                  {onOpenOnboardingWizard && (
                    <Pressable
                      style={[styles.primaryButton, { backgroundColor: theme.colors.brand, borderRadius: 4, paddingHorizontal: 14 }]}
                      onPress={() => void onOpenOnboardingWizard()}
                    >
                      <Text style={[styles.primaryButtonText, { color: "#050914", fontWeight: "800" }]}>
                        ⚡ 1-Click Onboard
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    style={[styles.primaryButton, { backgroundColor: theme.colors.surfaceStrong, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 4, paddingHorizontal: 14 }]}
                    onPress={() => void onAddClient()}
                  >
                    <Text style={[styles.primaryButtonText, { color: theme.colors.textPrimary, fontWeight: "700" }]}>
                      + Manual Add
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              filteredClients.map((client) => (
                <ClientRowItem
                  key={client.id}
                  client={client}
                  active={selectedClientId === client.id}
                  selected={selectedClientIds.includes(client.id)}
                  avatarUri={getClientAvatar(client)}
                  isDue={isReminderDue(client.reminderDate)}
                  formattedDate={formatReminderDate(client.reminderDate)}
                  activeCurrency={activeCurrency}
                  onToggleSelected={toggleSelectedClient}
                  onSelectClient={setSelectedClientId}
                  theme={theme}
                  styles={styles}
                />
              ))
            )}
          </View>
        </View>

        {/* Right Column: Client 360 Workspace */}
        <View style={isDesktop ? [styles.column, { flex: 2 }] : { width: "100%" }}>
          {selectedClient ? (
            <>
              {!isDesktop && (
                <MobileExecutiveBriefCard
                  client={selectedClient}
                  theme={theme}
                  onOpenFullClient={(id) => setSelectedClientId(id)}
                  onLaunchAlgoRebalance={() => {
                    if (onNavigateTab) {
                      onNavigateTab("Portfolios", { view: "rebalance" });
                    }
                  }}
                />
              )}
              <Client360Workspace
                client={selectedClient}
                goals={goals}
                theme={theme}
                advisorName={advisorName}
                isPro={isPro}
                onNavigateTab={onNavigateTab}
                onExportReport={(cl) => {
                  if (!isPro) {
                    setIsPaywallVisible(true);
                    return;
                  }
                  void exportClientPdfReport({
                    client: cl,
                    advisorName,
                  });
                }}
                onOpenImport={() => setShowImportModal(true)}
                onOpenAaSync={() => setShowAaModal(true)}
                onOpenPortal={() => setShowPortalModal(true)}
                onEditClient={openEditModal}
                onDeleteClient={deleteClient}
                onContactClient={contactClient}
              />
            </>
          ) : (
            <View style={styles.panel}>
              <Text style={styles.panelTitle}>Client 360 Workspace</Text>
              <View style={styles.emptyState}>
                <Text style={styles.emptyTitle}>Select a client</Text>
                <Text style={styles.emptyText}>
                  Select a client from the roster to open their Client 360 workspace, portfolio holdings, change detection insights, and follow-up plans.
                </Text>
              </View>
            </View>
          )}
        </View>
      </View>

      {/* Client Insights & Report Studio */}
      <View style={[styles.dualColumn, { marginTop: 16 }, isDesktop && { flexDirection: "row", alignItems: "flex-start" }]}>
        <View style={isDesktop ? styles.column : { width: "100%" }}>
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>Client insight engine</Text>
            <Text style={styles.panelSubtitle}>
              Quick advisory insights and a personalized message draft for the selected client.
            </Text>
            {selectedClient ? (
              <>
                {selectedClientInsights.map((item) => (
                  <Text key={item} style={styles.historyItem}>
                    {item}
                  </Text>
                ))}
                <Text style={styles.sectionLabel}>Personalised client message</Text>
                <Text style={styles.historyItem}>{selectedClientMessageDraft}</Text>
              </>
            ) : (
              <View style={styles.emptyState}>
                <Text style={styles.emptyTitle}>Select a client first</Text>
                <Text style={styles.emptyText}>
                  The insight engine summarizes the selected client using profile and portfolio data.
                </Text>
              </View>
            )}
          </View>
        </View>

        <View style={isDesktop ? styles.column : { width: "100%" }}>
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>Report studio</Text>
            <Text style={styles.panelSubtitle}>
              PDF-ready report draft content that can be moved into an export workflow.
            </Text>
            {selectedClient ? (
              <Text style={styles.reportBlock}>{selectedClientReportDraft}</Text>
            ) : (
              <View style={styles.emptyState}>
                <Text style={styles.emptyTitle}>No report target selected</Text>
                <Text style={styles.emptyText}>
                  Select a client first to generate a report draft.
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>

      <StatementImportModal
        visible={showImportModal}
        onClose={() => setShowImportModal(false)}
        theme={theme}
        clientId={selectedClient?.id ?? null}
        gateway={statementImportGateway}
      />

      <AccountAggregatorModal
        visible={showAaModal}
        onClose={() => setShowAaModal(false)}
        theme={theme}
        onOpenStatementImport={() => {
          setShowAaModal(false);
          setShowImportModal(true);
        }}
      />

      <ClientPortalModal
        visible={showPortalModal}
        onClose={() => setShowPortalModal(false)}
        theme={theme}
        client={selectedClient}
        advisorName={advisorName}
      />
    </>
  );
});

