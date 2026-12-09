import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AppTheme } from "../theme";
import { CurrencyCode, CURRENCY_REGISTRY } from "../services/currency";

export interface LiveMarketTickerProps {
  theme: AppTheme;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  activeCurrency?: CurrencyCode;
  onCycleCurrency?: () => void;
}

export function LiveMarketTicker({
  theme, onRefresh, isRefreshing, activeCurrency = "INR", onCycleCurrency,
}: LiveMarketTickerProps) {
  const colors = theme.colors;
  return (
    <View style={[styles.bar, { backgroundColor: colors.surface, borderColor: colors.borderSubtle }]}>
      <Pressable accessibilityRole="button" disabled={!onRefresh || isRefreshing} onPress={onRefresh} style={styles.control}>
        <Ionicons name="analytics-outline" size={16} color={colors.brand} />
        <Text style={{ color: colors.textPrimary }}>{isRefreshing ? "Fetching quotes…" : "Reference quotes"}</Text>
      </Pressable>
      {onCycleCurrency && (
        <Pressable accessibilityRole="button" accessibilityLabel={`Currency ${activeCurrency}. Switch currency`}
          onPress={onCycleCurrency} style={styles.control}>
          <Text style={{ color: colors.textSecondary }}>{CURRENCY_REGISTRY[activeCurrency].symbol} {activeCurrency}</Text>
          <Ionicons name="chevron-down" size={14} color={colors.textSecondary} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 12,
    borderBottomWidth: 1,
  },
  control: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
});
