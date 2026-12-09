import React, { useMemo, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, ViewStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AppTheme } from "../../theme";
import { DataPoint } from "../../components/charts/PerformanceChart";
import { ScreenTransition } from "../../components/ScreenTransition";
import { formatWealthAmount } from "../../services/currency";

const PERIODS = ["1M", "3M", "YTD", "1Y"] as const;
export type TrajectoryPeriod = typeof PERIODS[number];

export interface PortfolioTrajectoryChartProps {
  theme: AppTheme;
  totalAum: number;
  dataByPeriod?: Partial<Record<TrajectoryPeriod, DataPoint[]>>;
  onViewAttribution?: () => void;
  formatCurrency?: (value: number) => string;
  unavailableReason?: string;
}

export function PortfolioTrajectoryChart({
  theme, totalAum, dataByPeriod, onViewAttribution, formatCurrency, unavailableReason,
}: PortfolioTrajectoryChartProps) {
  const colors = theme.colors;
  const [period, setPeriod] = useState<TrajectoryPeriod>("3M");
  const [selectedBar, setSelectedBar] = useState<number | null>(null);
  const series = dataByPeriod?.[period];
  const bars = useMemo(() => {
    if (!series || series.length < 2) return [];
    const count = Math.min(9, series.length);
    const points = Array.from({ length: count }, (_, i) =>
      series[Math.round(i * (series.length - 1) / (count - 1))]
    );
    const min = Math.min(...points.map(point => point.value));
    const range = Math.max(...points.map(point => point.value)) - min;
    return points.map(point => ({ ...point, height: range ? 14 + 80 * (point.value - min) / range : 60 }));
  }, [series]);

  const first = bars[0];
  const last = bars[bars.length - 1];
  const activeIndex = selectedBar ?? bars.length - 1;
  const active = bars[activeIndex] ?? last;
  const change = first?.value > 0 ? ((last.value - first.value) / first.value) * 100 : null;
  const money = formatCurrency ?? ((value: number) => formatWealthAmount(value, "INR", true));
  const gradient = `linear-gradient(150deg, ${colors.surface}, ${colors.surface} 48%, ${colors.brand}24)`;
  const heroTint = Platform.OS === "web"
    ? ({ backgroundImage: gradient } as ViewStyle)
    : { experimental_backgroundImage: gradient };

  return (
    <View style={[styles.hero, { backgroundColor: colors.surface, borderColor: colors.borderSubtle }, heroTint]}>
      <View style={styles.header}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.textPrimary }]}>Portfolio Trajectory</Text>
          <Text style={[styles.value, { color: colors.textPrimary }]}>
            {unavailableReason ? "—" : money(totalAum)}
          </Text>
          <Text style={{ color: colors.textSecondary }}>Tracked portfolio value</Text>
        </View>
        {!unavailableReason && (
          <View accessibilityLabel="Chart range" style={[styles.range, { backgroundColor: colors.surfaceMuted, borderColor: colors.borderSubtle }]}>
            {PERIODS.map(value => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: value === period }}
                key={value}
                onPress={() => { setSelectedBar(null); setPeriod(value); }}
                style={[styles.rangeButton, value === period && { backgroundColor: colors.brand }]}
              >
                <Text style={{ color: period === value ? colors.textOnBrand : colors.textSecondary, fontWeight: "700", fontSize: 11 }}>{value}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
      <ScreenTransition triggerKey={period} distance={0} duration={180} fill={false} style={styles.chart}>
        {active && !unavailableReason ? (
          <>
            <Text accessibilityLiveRegion="polite" style={[styles.readout, { color: colors.textSecondary }]}>
              {active.date} · {money(active.value)}
            </Text>
            <View style={styles.bars}>
              {bars.map((bar, index) => (
                <Pressable
                  key={index}
                  accessibilityRole="button"
                  accessibilityLabel={`${bar.date}, ${money(bar.value)}`}
                  accessibilityState={{ selected: index === activeIndex }}
                  onPress={() => setSelectedBar(index)}
                  onFocus={() => setSelectedBar(index)}
                  style={styles.barTarget}
                >
                  <View style={[styles.bar, { height: bar.height, backgroundColor: index === activeIndex ? colors.brand : colors.surfaceStrong }]} />
                </Pressable>
              ))}
            </View>
            <View style={styles.chartLabels}>
              <Text style={{ color: colors.textSecondary }}>{first.date}</Text>
              <Text style={{ color: colors.textSecondary }}>{last.date}</Text>
            </View>
            {change !== null && <Text style={{ color: change >= 0 ? colors.success : colors.danger }}>
              {change >= 0 ? "+" : ""}{change.toFixed(1)}% across recorded snapshots
            </Text>}
          </>
        ) : (
          <View style={styles.empty}>
            <Ionicons name="analytics-outline" size={24} color={colors.textSecondary} />
            <Text style={{ color: colors.textSecondary, flexShrink: 1 }}>
              {unavailableReason ?? "No recorded valuation history for this range."}
            </Text>
          </View>
        )}
      </ScreenTransition>
      {onViewAttribution && (
        <Pressable accessibilityRole="button" onPress={onViewAttribution} style={styles.attribution}>
          <Text style={{ color: colors.brand, fontWeight: "700" }}>View factor attribution</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { flexGrow: 1, borderWidth: 1, borderRadius: 12, padding: 16, gap: 12 },
  header: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  heading: { flexGrow: 1, flexShrink: 1, gap: 4, minWidth: 165 },
  title: { fontSize: 15, fontWeight: "700" },
  value: { fontSize: 29, fontWeight: "800", fontVariant: ["tabular-nums"] },
  range: { flexDirection: "row", gap: 2, padding: 2, borderRadius: 8, borderWidth: 1 },
  rangeButton: { minWidth: 41, minHeight: 40, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  chart: { flexGrow: 1, gap: 6 },
  readout: { alignSelf: "flex-end", fontVariant: ["tabular-nums"], fontSize: 12 },
  bars: { height: 96, flexDirection: "row", gap: 4 },
  barTarget: { flex: 1, alignItems: "center", justifyContent: "flex-end" },
  bar: { width: "85%", maxWidth: 36, borderTopLeftRadius: 5, borderTopRightRadius: 5 },
  chartLabels: { flexDirection: "row", justifyContent: "space-between" },
  empty: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 72 },
  attribution: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
});
