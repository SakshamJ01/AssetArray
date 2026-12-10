import React, { useEffect, useMemo, useState } from "react";
import {
  Modal,
  Platform,
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  calculateAttribution,
  STANDARD_BENCHMARKS,
  BenchmarkProfile,
} from "../services/attribution";
import { PortfolioHolding } from "../types/wealth";
import { AppTheme } from "../theme";

interface AttributionModalProps {
  visible: boolean;
  theme: AppTheme;
  holdings: PortfolioHolding[];
  portfolioName: string;
  onClose: () => void;
}

export const AttributionModal: React.FC<AttributionModalProps> = ({
  visible,
  theme,
  holdings,
  portfolioName,
  onClose,
}) => {
  const { width } = useWindowDimensions();
  const isMobile = width < 768;
  const { colors } = theme;
  const [selectedBenchmarkKey, setSelectedBenchmarkKey] =
    useState<keyof typeof STANDARD_BENCHMARKS>("BALANCED_HYBRID");

  const benchmark: BenchmarkProfile =
    STANDARD_BENCHMARKS[selectedBenchmarkKey] ||
    STANDARD_BENCHMARKS.BALANCED_HYBRID;

  const result = useMemo(
    () => calculateAttribution(holdings, benchmark, portfolioName),
    [holdings, benchmark, portfolioName]
  );

  // Honest empty gate — mirrors the engine's own zero-valuation branch so an
  // asset-free portfolio never renders a fabricated attribution table.
  const totalVal = useMemo(
    () => holdings.reduce((sum, h) => sum + (Number(h.currentValue) || 0), 0),
    [holdings]
  );
  const hasHoldings = holdings.length > 0 && totalVal > 0;

  const isAlphaPositive = result.totalActiveReturn >= 0;
  const alphaColor = isAlphaPositive ? colors.accent : colors.danger;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onClose]);

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: colors.overlay }, isMobile && { padding: 8 }]}>
        <View
          accessibilityViewIsModal
          style={[
            styles.modalContainer,
            { backgroundColor: colors.surface, borderColor: colors.border },
            isMobile && { maxWidth: "100%", maxHeight: "96%", borderRadius: 8 },
          ]}
        >
          {/* Header */}
          <View style={[styles.header, isMobile && { padding: 14 }]}>
            <View style={{ flex: 1 }}>
              <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.textPrimary }, isMobile && { fontSize: 16 }]}>
                Performance Attribution
              </Text>
              <Text style={[styles.headerSub, { color: colors.textMuted }]}>
                Brinson-Fachler Multi-Factor Model • {portfolioName}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close Performance Attribution"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Ionicons name="close-circle" size={26} color={colors.textMuted} />
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            {/* Benchmark Selector Pills */}
            <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
              Benchmark Comparison
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.benchmarkPills}
            >
              {Object.keys(STANDARD_BENCHMARKS).map((key) => {
                const b = STANDARD_BENCHMARKS[key as keyof typeof STANDARD_BENCHMARKS];
                const active = selectedBenchmarkKey === key;
                return (
                  <Pressable
                    key={key}
                    onPress={() =>
                      setSelectedBenchmarkKey(key as keyof typeof STANDARD_BENCHMARKS)
                    }
                    style={[
                      styles.pill,
                      {
                        backgroundColor: active ? colors.brand : colors.surfaceMuted,
                        borderColor: active ? colors.brand : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.pillText,
                        { color: active ? colors.textOnBrand : colors.textPrimary },
                      ]}
                    >
                      {b.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {/* Performance Summary KPI Banner */}
            {hasHoldings ? (
              <>
            <View
              style={[
                styles.kpiContainer,
                { backgroundColor: colors.backgroundMuted, borderColor: colors.border },
              ]}
            >
              <View style={styles.kpiBox}>
                <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>
                  Portfolio Return
                </Text>
                <Text style={[styles.kpiValue, { color: colors.textPrimary }]}>
                  {(result.portfolioReturn * 100).toFixed(2)}%
                </Text>
              </View>

              <View style={styles.kpiDivider} />

              <View style={styles.kpiBox}>
                <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>
                  Benchmark Return
                </Text>
                <Text style={[styles.kpiValue, { color: colors.textPrimary }]}>
                  {(result.benchmarkReturn * 100).toFixed(2)}%
                </Text>
              </View>

              <View style={styles.kpiDivider} />

              <View style={styles.kpiBox}>
                <Text style={[styles.kpiLabel, { color: colors.textMuted }]}>
                  Net Active Alpha
                </Text>
                <Text style={[styles.kpiValue, { color: alphaColor }]}>
                  {isAlphaPositive ? "+" : ""}
                  {(result.totalActiveReturn * 100).toFixed(2)}%
                </Text>
              </View>
            </View>

            {/* Plain-Language Explainability Synthesis */}
            <View
              style={[
                styles.narrativeBox,
                {
                  backgroundColor: isAlphaPositive
                    ? colors.accentSoft
                    : colors.dangerSoft,
                  borderColor: alphaColor,
                },
              ]}
            >
              <Ionicons
                name={isAlphaPositive ? "trending-up" : "alert-circle"}
                size={20}
                color={alphaColor}
                style={styles.narrativeIcon}
              />
              <Text style={[styles.narrativeText, { color: colors.textPrimary }]}>
                {result.narrativeExplanation}
              </Text>
            </View>

            {/* Factor Decomposition Waterfall Cards */}
            <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
              Active Return Factor Breakdown
            </Text>

            <View style={styles.summaryBarRow}>
              <View
                style={[
                  styles.effectCard,
                  { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.effectTitle, { color: colors.textMuted }]}>
                  Allocation Effect
                </Text>
                <Text
                  style={[
                    styles.effectVal,
                    {
                      color:
                        result.summary.allocationEffect >= 0
                          ? colors.accent
                          : colors.danger,
                    },
                  ]}
                >
                  {result.summary.allocationEffect >= 0 ? "+" : ""}
                  {(result.summary.allocationEffect * 10000).toFixed(0)} bps
                </Text>
                <Text style={[styles.effectSub, { color: colors.textMuted }]}>
                  Over/underweighting
                </Text>
              </View>

              <View
                style={[
                  styles.effectCard,
                  { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.effectTitle, { color: colors.textMuted }]}>
                  Selection Effect
                </Text>
                <Text
                  style={[
                    styles.effectVal,
                    {
                      color:
                        result.summary.selectionEffect >= 0
                          ? colors.accent
                          : colors.danger,
                    },
                  ]}
                >
                  {result.summary.selectionEffect >= 0 ? "+" : ""}
                  {(result.summary.selectionEffect * 10000).toFixed(0)} bps
                </Text>
                <Text style={[styles.effectSub, { color: colors.textMuted }]}>
                  Security alpha
                </Text>
              </View>

              <View
                style={[
                  styles.effectCard,
                  { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.effectTitle, { color: colors.textMuted }]}>
                  Interaction Effect
                </Text>
                <Text
                  style={[
                    styles.effectVal,
                    {
                      color:
                        result.summary.interactionEffect >= 0
                          ? colors.accent
                          : colors.danger,
                    },
                  ]}
                >
                  {result.summary.interactionEffect >= 0 ? "+" : ""}
                  {(result.summary.interactionEffect * 10000).toFixed(0)} bps
                </Text>
                <Text style={[styles.effectSub, { color: colors.textMuted }]}>
                  Combined synergy
                </Text>
              </View>
            </View>

            {/* Category Level Breakdown Table */}
            <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
              Asset Class Attribution Table
            </Text>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={true}
              style={{ width: "100%" }}
              contentContainerStyle={{ minWidth: isMobile ? 540 : "100%" }}
            >
              <View
                style={[
                  styles.tableContainer,
                  { backgroundColor: colors.surface, borderColor: colors.border, width: "100%" },
                ]}
              >
                <View style={[styles.tableHeader, { backgroundColor: colors.backgroundMuted }]}>
                  <Text style={[styles.thCell, { flex: 2, color: colors.textSecondary }]}>
                    Asset Class
                  </Text>
                  <Text style={[styles.thCell, { flex: 1.2, color: colors.textSecondary }]}>
                    Port / Bmk
                  </Text>
                  <Text style={[styles.thCell, { flex: 1.2, color: colors.textSecondary }]}>
                    Alloc (bps)
                  </Text>
                  <Text style={[styles.thCell, { flex: 1.2, color: colors.textSecondary }]}>
                    Select (bps)
                  </Text>
                  <Text style={[styles.thCell, { flex: 1.2, color: colors.textSecondary }]}>
                    Total (bps)
                  </Text>
                </View>

                {result.breakdown.map((row, idx) => {
                  const totalBps = Math.round(row.totalActiveContribution * 10000);
                  const allocBps = Math.round(row.allocationEffect * 10000);
                  const selectBps = Math.round(row.selectionEffect * 10000);

                  return (
                    <View
                      key={idx}
                      style={[
                        styles.tableRow,
                        {
                          borderBottomColor: colors.border,
                          backgroundColor:
                            idx % 2 === 0 ? "transparent" : colors.surfaceMuted,
                        },
                      ]}
                    >
                      <Text style={[styles.tdCell, { flex: 2, fontWeight: "600", color: colors.textPrimary }]}>
                        {row.category}
                      </Text>
                      <Text style={[styles.tdCell, { flex: 1.2, color: colors.textMuted }]}>
                        {(row.portfolioWeight * 100).toFixed(0)}% / {(row.benchmarkWeight * 100).toFixed(0)}%
                      </Text>
                      <Text
                        style={[
                          styles.tdCell,
                          {
                            flex: 1.2,
                            color: allocBps >= 0 ? colors.accent : colors.danger,
                          },
                        ]}
                      >
                        {allocBps >= 0 ? "+" : ""}
                        {allocBps}
                      </Text>
                      <Text
                        style={[
                          styles.tdCell,
                          {
                            flex: 1.2,
                            color: selectBps >= 0 ? colors.accent : colors.danger,
                          },
                        ]}
                      >
                        {selectBps >= 0 ? "+" : ""}
                        {selectBps}
                      </Text>
                      <Text
                        style={[
                          styles.tdCell,
                          {
                            flex: 1.2,
                            fontWeight: "700",
                            color: totalBps >= 0 ? colors.accent : colors.danger,
                          },
                        ]}
                      >
                        {totalBps >= 0 ? "+" : ""}
                        {totalBps}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </ScrollView>
              </>
            ) : (
              <View style={styles.emptyState}>
                <Text style={[styles.emptyStateEmblem, { color: colors.brand }]}>
                  ◎
                </Text>
                <Text
                  style={[styles.emptyStateText, { color: colors.textSecondary }]}
                >
                  This portfolio holds no assets yet. Add positions to generate a
                  Brinson-Fachler attribution against {benchmark.name}.
                </Text>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  modalContainer: {
    width: "100%",
    maxWidth: 680,
    maxHeight: "90%",
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 18,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(150, 150, 150, 0.15)",
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  headerSub: {
    fontSize: 12,
    marginTop: 2,
    fontWeight: "500",
  },
  closeBtn: {
    padding: 4,
  },
  scrollContent: {
    padding: 18,
    paddingBottom: 28,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginBottom: 8,
    marginTop: 6,
  },
  benchmarkPills: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
  },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
  },
  pillText: {
    fontSize: 12,
    fontWeight: "600",
  },
  kpiContainer: {
    flexDirection: "row",
    borderRadius: 8,
    borderWidth: 1,
    padding: 14,
    alignItems: "center",
    marginBottom: 14,
  },
  kpiBox: {
    flex: 1,
    alignItems: "center",
  },
  kpiDivider: {
    width: 1,
    height: 30,
    backgroundColor: "rgba(150, 150, 150, 0.25)",
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: "600",
    marginBottom: 4,
  },
  kpiValue: {
    fontSize: 18,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  narrativeBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  narrativeIcon: {
    marginRight: 10,
    marginTop: 2,
  },
  narrativeText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: "500",
  },
  summaryBarRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 18,
  },
  effectCard: {
    flexGrow: 1,
    flexBasis: 95,
    minWidth: 95,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
  },
  effectTitle: {
    fontSize: 11,
    fontWeight: "600",
    marginBottom: 4,
    textAlign: "center",
  },
  effectVal: {
    fontSize: 16,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    marginBottom: 2,
  },
  effectSub: {
    fontSize: 9.5,
    fontWeight: "500",
    textAlign: "center",
  },
  tableContainer: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
  tableHeader: {
    flexDirection: "row",
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  thCell: {
    fontSize: 10.5,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  tableRow: {
    flexDirection: "row",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    alignItems: "center",
  },
  tdCell: {
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 34,
    paddingHorizontal: 20,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "rgba(150, 150, 150, 0.3)",
    backgroundColor: "rgba(150, 150, 150, 0.05)",
    marginBottom: 16,
  },
  emptyStateEmblem: {
    fontSize: 34,
    marginBottom: 10,
  },
  emptyStateText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    fontWeight: "500",
  },
});
