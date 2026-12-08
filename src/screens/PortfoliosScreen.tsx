import React, { useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { AppTheme } from "../theme";
import { PerformanceChart, Sparkline, HoldingsTreemap, NO_TRAJECTORY } from "../components/charts";
import { RebalanceModal } from "../components/modals/RebalanceModal";
import { StressTestModal } from "../components/modals/StressTestModal";
import { StatementImportModal } from "../components/modals/StatementImportModal";
import { AccountAggregatorModal } from "../components/modals/AccountAggregatorModal";
import { HealthScoreCard } from "../components/HealthScoreCard";
import { AttributionModal } from "../components/AttributionModal";
import { TaxHarvestStudioModal } from "../components/TaxHarvestStudioModal";
import { ScenarioSandboxModal } from "../components/ScenarioSandboxModal";
import { CommitteeMemoModal } from "../components/CommitteeMemoModal";
import { HoldingsTableWorkstation } from "../components/holdings/HoldingsTableWorkstation";
import { calculateHealthScore } from "../services/healthScore";
import { buildConsolidatedTrajectory, TrajectoryByPeriod } from "../services/portfolioTrajectory";
import { Client } from "../types/wealth";
import { SimpleHolding } from "../services/rebalancer";
import type { createStatementImportClient } from "../services/secureSync";

export interface PortfoliosScreenProps {
  theme: AppTheme;
  isDesktop?: boolean;
  onNavigateTab?: (tab: string, params?: any) => void;
  onImportHoldings?: (holdings: SimpleHolding[], mode: "merge" | "replace") => void;
  statementImportGateway?: ReturnType<typeof createStatementImportClient> | null;
  unifiedPortfolioAnalytics: {
    totalCurrent: number;
    totalInvested: number;
    totalGainLoss: number;
    holdings: any[];
    allocation: { assetClass: string; weight: number; currentValue: number; investedValue: number }[];
    riskFlags: string[];
    topPerformers: any[];
    laggards: any[];
    clientSummaries: any[];
  };
  taxReporting: {
    unrealizedGain: number;
    unrealizedLoss: number;
    taxHints: string[];
    taxSensitiveHoldings: any[];
  };
  isMarketRefreshing: boolean;
  refreshLiveMarketPrices: () => Promise<void> | void;
  marketStatus?: "LIVE" | "SIMULATED" | "OFFLINE";
  currencyDisplay: (value: string) => string;
  activeModal?: string | null;
  onCloseActiveModal?: () => void;
  styles: any;
}

export const PortfoliosScreen: React.FC<PortfoliosScreenProps> = React.memo(({
  theme,
  onNavigateTab,
  onImportHoldings,
  statementImportGateway,
  unifiedPortfolioAnalytics,
  taxReporting,
  isMarketRefreshing,
  refreshLiveMarketPrices,
  marketStatus = "OFFLINE",
  currencyDisplay,
  activeModal,
  onCloseActiveModal,
  isDesktop,
  styles,
}) => {
  const { width } = useWindowDimensions();
  const isDesktopEffective = isDesktop ?? width >= 1024;

  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isAaSyncOpen, setIsAaSyncOpen] = useState(false);
  const [isRebalanceOpen, setIsRebalanceOpen] = useState(false);
  const [isStressTestOpen, setIsStressTestOpen] = useState(false);
  const [isAttributionOpen, setIsAttributionOpen] = useState(false);
  const [isTaxStudioOpen, setIsTaxStudioOpen] = useState(false);
  const [isScenarioOpen, setIsScenarioOpen] = useState(false);
  const [isMemoOpen, setIsMemoOpen] = useState(false);
  const [activeVisualization, setActiveVisualization] = useState<"both" | "chart" | "heatmap">("both");

  React.useEffect(() => {
    if (activeModal === "rebalance") setIsRebalanceOpen(true);
    else if (activeModal === "stress") setIsStressTestOpen(true);
    else if (activeModal === "attribution") setIsAttributionOpen(true);
    else if (activeModal === "tax-harvest") setIsTaxStudioOpen(true);
    else if (activeModal === "whatif") setIsScenarioOpen(true);
    else if (activeModal === "memo") setIsMemoOpen(true);
  }, [activeModal]);

  const healthResult = React.useMemo(() => {
    return calculateHealthScore(
      unifiedPortfolioAnalytics.holdings || [],
      0,
      "unified-portfolio"
    );
  }, [unifiedPortfolioAnalytics.holdings]);

  // Synthetic aggregate context for cross-client analytics ONLY.
  // This is NOT a real client: it is flagged `isSynthetic` and is filtered out
  // of every client-roster surface by src/services/syntheticClients.ts.
  // It exists solely to give aggregate modals (e.g. the IC memo) a typed shape.
  const unifiedClient: Client = React.useMemo(() => ({
    id: "unified-discretionary",
    name: "Unified Discretionary Wealth",
    phone: "+919876543210",
    email: "fiduciary@assetarray.com",
    category: "Family Office",
    riskProfile: "Balanced Wealth",
    preferredChannel: "Email",
    watchlist: [],
    notes: "Unified cross-client portfolio mandate",
    city: "Mumbai",
    allocation: "Balanced Wealth",
    reminderDate: new Date().toISOString(),
    priority: "High",
    lastContact: new Date().toISOString(),
    updateHistory: [],
    portfolio: unifiedPortfolioAnalytics.holdings || [],
    isSynthetic: true,
  }), [unifiedPortfolioAnalytics.holdings]);

  const treemapHoldings = React.useMemo(() => {
    if (unifiedPortfolioAnalytics.holdings && unifiedPortfolioAnalytics.holdings.length > 0) {
      return unifiedPortfolioAnalytics.holdings;
    }
    return [];
  }, [unifiedPortfolioAnalytics.holdings]);

  // Consolidated trajectory is derived strictly from genuine recorded AUM
  // snapshots (valuation events + Client 360 diagnostics). No fabricated curve.
  const [trajectoryByPeriod, setTrajectoryByPeriod] = useState<TrajectoryByPeriod>(NO_TRAJECTORY);

  React.useEffect(() => {
    let cancelled = false;
    const clientIds = (unifiedPortfolioAnalytics.holdings || [])
      .map((h: any) => h?.clientId)
      .filter(Boolean) as string[];
    if (clientIds.length === 0) {
      setTrajectoryByPeriod(NO_TRAJECTORY);
      return;
    }
    buildConsolidatedTrajectory(clientIds)
      .then((trajectory) => {
        if (!cancelled) setTrajectoryByPeriod(trajectory);
      })
      .catch(() => {
        if (!cancelled) setTrajectoryByPeriod(NO_TRAJECTORY);
      });
    return () => {
      cancelled = true;
    };
  }, [unifiedPortfolioAnalytics.holdings]);

  return (
    <>
      <View style={[styles.panel, styles.analyticsPanel]}>
        <View style={styles.sectionHeaderRow}>
          <View style={styles.sectionHeaderTitle}>
            <Text style={styles.panelTitle}>Unified portfolio view & analytics</Text>
            <Text style={styles.panelSubtitle}>
              All tracked client portfolios in one place with performance, allocation,
              and risk visibility.
            </Text>
          </View>
          {isDesktopEffective ? (
            <View style={[styles.actionGroupWrap, { justifyContent: "flex-start", gap: 8 }]}>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "rgba(56, 189, 248, 0.12)",
                    borderColor: "rgba(56, 189, 248, 0.4)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsImportOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#38BDF8", fontWeight: "800" }]}>
                  📥 Import Statement
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "rgba(16, 185, 129, 0.12)",
                    borderColor: "rgba(16, 185, 129, 0.4)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsAaSyncOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#10B981", fontWeight: "800" }]}>
                  🔗 Sync via AA
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(224, 168, 76, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsRebalanceOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#E0A84C", fontWeight: "700" }]}>
                  ⚖️ Rebalance
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(239, 68, 68, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsStressTestOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#F87171", fontWeight: "700" }]}>
                  🛡️ Stress Test
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(56, 189, 248, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsAttributionOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#38BDF8", fontWeight: "700" }]}>
                  📊 Attribution
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(16, 185, 129, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsTaxStudioOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#10B981", fontWeight: "700" }]}>
                  📑 Tax Harvest
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(129, 140, 248, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsScenarioOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#818CF8", fontWeight: "700" }]}>
                  🎯 What-If
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(224, 168, 76, 0.4)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsMemoOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#E0A84C", fontWeight: "700" }]}>
                  📜 IC Memo
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.primaryButton,
                  { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8 },
                ]}
                onPress={() => void refreshLiveMarketPrices()}
                disabled={isMarketRefreshing}
              >
                <Text style={styles.primaryButtonText}>
                  {isMarketRefreshing ? "Loading quotes…" : "View USD Quotes"}
                </Text>
              </Pressable>
            </View>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ flexDirection: "row", gap: 8, paddingVertical: 4 }}
              style={{ width: "100%", marginTop: 8 }}
            >
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "rgba(56, 189, 248, 0.12)",
                    borderColor: "rgba(56, 189, 248, 0.4)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsImportOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#38BDF8", fontWeight: "800" }]}>
                  📥 Import Statement
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "rgba(16, 185, 129, 0.12)",
                    borderColor: "rgba(16, 185, 129, 0.4)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsAaSyncOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#10B981", fontWeight: "800" }]}>
                  🔗 Sync via AA
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(224, 168, 76, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsRebalanceOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#E0A84C", fontWeight: "700" }]}>
                  ⚖️ Rebalance
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(239, 68, 68, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsStressTestOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#F87171", fontWeight: "700" }]}>
                  🛡️ Stress Test
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(56, 189, 248, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsAttributionOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#38BDF8", fontWeight: "700" }]}>
                  📊 Attribution
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(16, 185, 129, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsTaxStudioOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#10B981", fontWeight: "700" }]}>
                  📑 Tax Harvest
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(129, 140, 248, 0.3)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsScenarioOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#818CF8", fontWeight: "700" }]}>
                  🎯 What-If
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.secondaryButton,
                  {
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    backgroundColor: "#111C2E",
                    borderColor: "rgba(224, 168, 76, 0.4)",
                    borderWidth: 1,
                    borderRadius: 8,
                  },
                ]}
                onPress={() => setIsMemoOpen(true)}
              >
                <Text style={[styles.secondaryButtonText, { color: "#E0A84C", fontWeight: "700" }]}>
                  📜 IC Memo
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.primaryButton,
                  { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8 },
                ]}
                onPress={() => void refreshLiveMarketPrices()}
                disabled={isMarketRefreshing}
              >
                <Text style={styles.primaryButtonText}>
                  {isMarketRefreshing ? "Loading quotes…" : "View USD Quotes"}
                </Text>
              </Pressable>
            </ScrollView>
          )}
        </View>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            rowGap: 6,
            columnGap: 12,
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor:
              marketStatus === "LIVE"
                ? "rgba(34, 197, 94, 0.08)"
                : "rgba(148, 163, 184, 0.08)",
            borderRadius: 12,
            borderWidth: 1,
            borderColor:
              marketStatus === "LIVE"
                ? "rgba(34, 197, 94, 0.28)"
                : "rgba(148, 163, 184, 0.28)",
            paddingVertical: 9,
            paddingHorizontal: 14,
            marginTop: 14,
            marginBottom: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: marketStatus === "LIVE" ? "#22c55e" : "#94a3b8",
                shadowColor: marketStatus === "LIVE" ? "#22c55e" : "#94a3b8",
                shadowRadius: 6,
                shadowOpacity: 0.8,
              }}
            />
            <Text
              style={{
                fontSize: 11,
                fontWeight: "800",
                color: marketStatus === "LIVE" ? "#22c55e" : "#94a3b8",
                letterSpacing: 0.5,
              }}
            >
              {marketStatus === "LIVE"
                ? "MARKET DATA FEED • LIVE QUOTES"
                : "MARKET DATA FEED • ON-DEMAND"}
            </Text>
          </View>
          <Text
            style={{
              fontSize: 10,
              color: theme.colors.textSecondary,
              fontWeight: "600",
              flexShrink: 1,
              flexBasis: 150,
              minWidth: 0,
            }}
          >
            {marketStatus === "LIVE"
              ? "Provider-connected live prices refresh portfolio valuations."
              : "On-demand quotes are for reference. They do not replace saved portfolio values."}
          </Text>
        </View>

        <View style={styles.analyticsSummaryRow}>
          <View style={[styles.analyticsMetricCard, styles.analyticsBlue]}>
            <Text style={styles.analyticsMetricLabel}>Current value</Text>
            <Text style={styles.analyticsMetricValue}>
              {currencyDisplay(`${unifiedPortfolioAnalytics.totalCurrent}`)}
            </Text>
          </View>
          <View style={[styles.analyticsMetricCard, styles.analyticsSlate]}>
            <Text style={styles.analyticsMetricLabel}>Invested value</Text>
            <Text style={styles.analyticsMetricValue}>
              {currencyDisplay(`${unifiedPortfolioAnalytics.totalInvested}`)}
            </Text>
          </View>
          <View
            style={[
              styles.analyticsMetricCard,
              unifiedPortfolioAnalytics.totalGainLoss >= 0
                ? styles.analyticsGreen
                : styles.analyticsRed,
            ]}
          >
            <Text style={styles.analyticsMetricLabel}>Gain / loss</Text>
            <Text style={styles.analyticsMetricValue}>
              {currencyDisplay(`${unifiedPortfolioAnalytics.totalGainLoss}`)}
            </Text>
          </View>
          <View style={[styles.analyticsMetricCard, styles.analyticsGold]}>
            <Text style={styles.analyticsMetricLabel}>Tracked holdings</Text>
            <Text style={styles.analyticsMetricValue}>
              {unifiedPortfolioAnalytics.holdings.length}
            </Text>
          </View>
        </View>

        {/* AI Portfolio Health Score Diagnostic */}
        <HealthScoreCard
          theme={theme}
          healthResult={healthResult}
          onPressDetails={() => setIsAttributionOpen(true)}
        />

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ flexDirection: "row", gap: 8, paddingRight: 4 }}
          style={{ marginVertical: 12 }}
        >
          <Pressable
            style={[
              styles.optionChip,
              activeVisualization === "both" && styles.optionChipActive,
            ]}
            onPress={() => setActiveVisualization("both")}
          >
            <Text
              style={[
                styles.optionChipText,
                activeVisualization === "both" && styles.optionChipTextActive,
              ]}
            >
              All Visualizations
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.optionChip,
              activeVisualization === "chart" && styles.optionChipActive,
            ]}
            onPress={() => setActiveVisualization("chart")}
          >
            <Text
              style={[
                styles.optionChipText,
                activeVisualization === "chart" && styles.optionChipTextActive,
              ]}
            >
              📈 Return Trajectory
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.optionChip,
              activeVisualization === "heatmap" && styles.optionChipActive,
            ]}
            onPress={() => setActiveVisualization("heatmap")}
          >
            <Text
              style={[
                styles.optionChipText,
                activeVisualization === "heatmap" && styles.optionChipTextActive,
              ]}
            >
              🗺️ Treemap Heatmap
            </Text>
          </Pressable>
        </ScrollView>

        {(activeVisualization === "both" || activeVisualization === "chart") && (
          <PerformanceChart
            theme={theme}
            title="Consolidated Portfolio Trajectory"
            subtitle="Multi-asset aggregate return curve"
            dataByPeriod={trajectoryByPeriod}
            emptyMessage="No trajectory history recorded yet. Open client portfolios (Client 360), record valuations, or import statements to build the consolidated portfolio curve from real valuation history."
          />
        )}

        {(activeVisualization === "both" || activeVisualization === "heatmap") && (
          <HoldingsTreemap
            holdings={treemapHoldings}
            theme={theme}
          />
        )}

        <View style={[styles.dualColumn, isDesktopEffective && { flexDirection: "row", alignItems: "flex-start" }]}>
          <View style={isDesktopEffective ? styles.column : { width: "100%" }}>
            <Text style={styles.sectionLabel}>Asset allocation</Text>
            {unifiedPortfolioAnalytics.allocation.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={styles.emptyTitle}>No portfolio analytics yet</Text>
                <Text style={styles.emptyText}>
                  Add holdings to client portfolios to unlock allocation analytics.
                </Text>
              </View>
            ) : (
              unifiedPortfolioAnalytics.allocation.map((item) => (
                <View key={item.assetClass} style={styles.allocationRow}>
                  <View style={styles.allocationHeader}>
                    <Text style={styles.clientName}>{item.assetClass}</Text>
                    <Text style={styles.clientMeta}>{item.weight.toFixed(1)}%</Text>
                  </View>
                  <View style={styles.allocationBarTrack}>
                    <View
                      style={[
                        styles.allocationBarFill,
                        { width: `${Math.min(item.weight, 100)}%` },
                      ]}
                    />
                  </View>
                  <Text style={styles.clientSubMeta}>
                    {currencyDisplay(`${item.currentValue}`)}
                  </Text>
                </View>
              ))
            )}
          </View>

          <View style={isDesktopEffective ? styles.column : { width: "100%" }}>
            <Text style={styles.sectionLabel}>Risk flags</Text>
            {unifiedPortfolioAnalytics.riskFlags.map((flag) => (
              <Text key={flag} style={styles.analyticsAlert}>
                {flag}
              </Text>
            ))}
          </View>
        </View>

        <View style={[styles.dualColumn, isDesktopEffective && { flexDirection: "row", alignItems: "flex-start" }]}>
          <View style={isDesktopEffective ? styles.column : { width: "100%" }}>
            <Text style={styles.sectionLabel}>Top performers</Text>
            {unifiedPortfolioAnalytics.topPerformers.length === 0 ? (
              <Text style={styles.detailBlock}>No performance data available yet.</Text>
            ) : (
              unifiedPortfolioAnalytics.topPerformers.map((item) => (
                <View
                  key={`${item.clientId}-${item.id}`}
                  style={[
                    styles.analyticsListCard,
                    {
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.clientName}>{item.assetName}</Text>
                    <Text style={styles.clientMeta}>
                      {item.clientName} | {item.assetClass}
                    </Text>
                    <Text style={styles.analyticsPositive}>
                      {item.returnPct.toFixed(1)}% | {currencyDisplay(`${item.gainLoss}`)}
                    </Text>
                  </View>
                  <Sparkline
                    data={[95, 96, 95.8, 98.2, 97.5, 100 + Math.max(1, item.returnPct)]}
                    color="#10B981"
                    width={56}
                    height={22}
                  />
                </View>
              ))
            )}
          </View>

          <View style={isDesktopEffective ? styles.column : { width: "100%" }}>
            <Text style={styles.sectionLabel}>Underperformers</Text>
            {unifiedPortfolioAnalytics.laggards.length === 0 ? (
              <Text style={styles.detailBlock}>No laggards detected yet.</Text>
            ) : (
              unifiedPortfolioAnalytics.laggards.map((item) => (
                <View
                  key={`${item.clientId}-${item.id}`}
                  style={[
                    styles.analyticsListCard,
                    {
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.clientName}>{item.assetName}</Text>
                    <Text style={styles.clientMeta}>
                      {item.clientName} | {item.assetClass}
                    </Text>
                    <Text
                      style={
                        item.gainLoss >= 0
                          ? styles.analyticsPositive
                          : styles.analyticsNegative
                      }
                    >
                      {item.returnPct.toFixed(1)}% | {currencyDisplay(`${item.gainLoss}`)}
                    </Text>
                  </View>
                  <Sparkline
                    data={[105, 103, 104, 101.5, 100.8, 100 + item.returnPct]}
                    color="#EF4444"
                    width={56}
                    height={22}
                  />
                </View>
              ))
            )}
          </View>
        </View>

        <Text style={styles.sectionLabel}>Client portfolio snapshot</Text>
        {unifiedPortfolioAnalytics.clientSummaries.length === 0 ? (
          <Text style={styles.detailBlock}>No client portfolio summaries yet.</Text>
        ) : (
          unifiedPortfolioAnalytics.clientSummaries.map((item) => (
            <View key={item.clientId} style={styles.analyticsListCard}>
              <Text style={styles.clientName}>{item.clientName}</Text>
              <Text style={styles.clientMeta}>
                {item.category} | {item.holdings} holding{item.holdings === 1 ? "" : "s"}
              </Text>
              <Text style={styles.clientSubMeta}>
                Current: {currencyDisplay(`${item.current}`)} | Invested:{" "}
                {currencyDisplay(`${item.invested}`)}
              </Text>
            </View>
          ))
        )}

        {/* Dedicated Flagship Holdings Workstation */}
        <View style={{ marginTop: 16 }}>
          <HoldingsTableWorkstation
            holdings={unifiedPortfolioAnalytics.holdings || []}
            totalValue={unifiedPortfolioAnalytics.totalCurrent}
            totalInvested={unifiedPortfolioAnalytics.totalInvested}
            theme={theme}
            portfolioName="Unified Discretionary Holdings"
            formatCurrency={(v) => currencyDisplay(`${v}`)}
            onResearchHolding={(ticker) => {
              if (onNavigateTab) {
                onNavigateTab("AI Research", { query: ticker });
              }
            }}
            onRebalanceHolding={() => {
              setIsRebalanceOpen(true);
            }}
          />
        </View>
      </View>

      {/* Tax Optimization & Reporting */}
      <View style={[styles.dualColumn, isDesktopEffective && { flexDirection: "row", alignItems: "flex-start" }]}>
        <View style={isDesktopEffective ? styles.column : { width: "100%" }}>
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>Tax optimization & reporting</Text>
            <Text style={styles.panelSubtitle}>
              Unrealized gain/loss snapshot and tax-aware review notes based on tracked holdings.
            </Text>
            <View style={styles.analyticsSummaryRow}>
              <View style={[styles.analyticsMetricCard, styles.analyticsGreen]}>
                <Text style={styles.analyticsMetricLabel}>Unrealized gains</Text>
                <Text style={styles.analyticsMetricValue}>
                  {currencyDisplay(`${taxReporting.unrealizedGain}`)}
                </Text>
              </View>
              <View style={[styles.analyticsMetricCard, styles.analyticsRed]}>
                <Text style={styles.analyticsMetricLabel}>Unrealized losses</Text>
                <Text style={styles.analyticsMetricValue}>
                  {currencyDisplay(`${Math.abs(taxReporting.unrealizedLoss)}`)}
                </Text>
              </View>
            </View>
            {taxReporting.taxHints.map((hint) => (
              <Text key={hint} style={styles.analyticsAlert}>
                {hint}
              </Text>
            ))}
            <Text style={styles.sectionLabel}>Tax-sensitive holdings</Text>
            {taxReporting.taxSensitiveHoldings.length === 0 ? (
              <Text style={styles.detailBlock}>No tax-sensitive holdings detected yet.</Text>
            ) : (
              taxReporting.taxSensitiveHoldings.map((holding) => (
                <View key={`${holding.clientId}-${holding.id}`} style={styles.analyticsListCard}>
                  <Text style={styles.clientName}>{holding.assetName}</Text>
                  <Text style={styles.clientMeta}>
                    {holding.clientName} | {holding.assetClass}
                  </Text>
                  <Text
                    style={
                      holding.gainLoss >= 0
                        ? styles.analyticsPositive
                        : styles.analyticsNegative
                    }
                  >
                    {currencyDisplay(`${holding.gainLoss}`)} | {holding.returnPct.toFixed(1)}%
                  </Text>
                </View>
              ))
            )}
          </View>
        </View>
      </View>

      <RebalanceModal
        visible={isRebalanceOpen}
        onClose={() => {
          setIsRebalanceOpen(false);
          onCloseActiveModal?.();
        }}
        holdings={unifiedPortfolioAnalytics.holdings}
        theme={theme}
        clientName="All Discretionary Portfolios"
      />

      <StressTestModal
        visible={isStressTestOpen}
        onClose={() => {
          setIsStressTestOpen(false);
          onCloseActiveModal?.();
        }}
        holdings={unifiedPortfolioAnalytics.holdings}
        theme={theme}
        clientName="All Discretionary Portfolios"
      />

      <AttributionModal
        visible={isAttributionOpen}
        onClose={() => {
          setIsAttributionOpen(false);
          onCloseActiveModal?.();
        }}
        holdings={unifiedPortfolioAnalytics.holdings}
        theme={theme}
        portfolioName="All Discretionary Portfolios"
      />

      <TaxHarvestStudioModal
        visible={isTaxStudioOpen}
        onClose={() => {
          setIsTaxStudioOpen(false);
          onCloseActiveModal?.();
        }}
        holdings={unifiedPortfolioAnalytics.holdings}
        theme={theme}
        portfolioName="All Discretionary Portfolios"
      />

      <ScenarioSandboxModal
        visible={isScenarioOpen}
        onClose={() => {
          setIsScenarioOpen(false);
          onCloseActiveModal?.();
        }}
        holdings={unifiedPortfolioAnalytics.holdings}
        theme={theme}
        portfolioName="All Discretionary Portfolios"
      />

      <CommitteeMemoModal
        visible={isMemoOpen}
        onClose={() => {
          setIsMemoOpen(false);
          onCloseActiveModal?.();
        }}
        client={unifiedClient}
        theme={theme}
      />

      <StatementImportModal
        visible={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        theme={theme}
        gateway={statementImportGateway}
      />

      <AccountAggregatorModal
        visible={isAaSyncOpen}
        onClose={() => setIsAaSyncOpen(false)}
        theme={theme}
        clientName="Unified Portfolio"
        clientId="UNIFIED-AA-01"
        onImportHoldings={onImportHoldings}
      />
    </>
  );
});

