import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { summarizePortfolioReview } from "../../backend/portfolios/portfolioReview";
import type { PortfolioReviewCurrency } from "../../backend/portfolios/portfolioReview";
import type { ServerPortfolioComparison } from "../services/secureSync";
import type { AppTheme } from "../theme";
import type { PortfolioHolding } from "../types/wealth";

export type PortfolioComparisonRequest = (signal: AbortSignal, linkId: string) => Promise<ServerPortfolioComparison>;

function describe(row?: PortfolioReviewCurrency) {
  if (!row) return "No holdings in this currency";
  return `${row.holdingCount} holdings · Current ${row.current ?? "unknown"} · Invested ${row.invested ?? "unknown"}`;
}

function result(device?: PortfolioReviewCurrency, server?: PortfolioReviewCurrency) {
  if (!device?.holdingCount && !server?.holdingCount) return "No holdings to compare.";
  if (!device || !server || device.holdingCount !== server.holdingCount) return "Holding counts or currencies differ.";
  if (device.current === null || device.invested === null || server.current === null || server.invested === null) {
    return "Some holding values are unknown.";
  }
  return device.current === server.current && device.invested === server.invested
    ? "Holding counts and totals agree."
    : "Holding totals differ.";
}

function hasNoCurrency(holding: PortfolioHolding) {
  return holding.currency == null || typeof holding.currency === "string" && !holding.currency.trim();
}

export function PortfolioComparison({ holdings, linkId, request, theme, styles }: {
  holdings: PortfolioHolding[];
  linkId: string;
  request: PortfolioComparisonRequest;
  theme: AppTheme;
  styles: any;
}) {
  const [server, setServer] = useState<ServerPortfolioComparison | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [assumeInr, setAssumeInr] = useState(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);

  async function compare() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => controller.abort(), 20_000);
    setPending(true);
    setServer(null);
    setError("");
    try {
      const summary = await request(controller.signal, linkId);
      if (!controller.signal.aborted) setServer(summary);
    } catch (reason) {
      if (active.current === controller) {
        setError(controller.signal.aborted ? "The comparison timed out." :
          reason instanceof Error ? reason.message : "The server portfolio comparison failed.");
      }
    } finally {
      clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  const hasUnlabelled = holdings.some(hasNoCurrency);
  const device = server && summarizePortfolioReview([{
    holdings: assumeInr ? holdings.map(holding => hasNoCurrency(holding) ? { ...holding, currency: "INR" } : holding) : holdings,
  }]);
  const currencies = [...new Set([
    ...(device?.currencies.map(row => row.currency) ?? []),
    ...(server?.currencies.map(row => row.currency) ?? []),
  ])].sort();
  const primary = { color: theme.colors.textPrimary };
  const muted = { color: theme.colors.textMuted, fontSize: 13 };

  return (
    <View style={{ gap: 4 }}>
      <Pressable accessibilityRole="button" onPress={() => void compare()} disabled={pending} style={styles.linkButton}>
        <Text style={styles.linkButtonText}>{pending ? "Comparing portfolio totals…" : "Compare portfolio totals"}</Text>
      </Pressable>
      {error ? <Text accessibilityRole="alert" style={muted}>{error}</Text> : null}
      {server && device ? (
        <View accessibilityLiveRegion="polite" style={{ gap: 6 }}>
          <Text style={primary}>{server.portfolioCount} server portfolios</Text>
          <Text style={muted}>This review compares recorded holdings by currency. Separate server cash is shown below. Device holdings stay on this device.</Text>
          {hasUnlabelled ? (
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: assumeInr }}
              onPress={() => setAssumeInr(!assumeInr)} style={styles.linkButton}>
              <Text style={styles.linkButtonText}>
                {assumeInr ? "Unlabelled device holdings treated as INR for this review" : "I verified the unlabelled device holdings are in INR"}
              </Text>
            </Pressable>
          ) : null}
          {currencies.map(currency => {
            const left = device.currencies.find(row => row.currency === currency);
            const right = server.currencies.find(row => row.currency === currency);
            return (
              <View key={currency}>
                <Text style={primary}>{currency} · {result(left, right)}</Text>
                <Text style={muted}>Device · {describe(left)}</Text>
                <Text style={muted}>Server · {describe(right)}{right ? ` · Cash ${right.cash ?? "unknown"}` : ""}</Text>
              </View>
            );
          })}
          {device.unknownCurrencyHoldingCount || server.unknownCurrencyHoldingCount ? (
            <Text style={muted}>
              Holdings without a verified currency · Device {device.unknownCurrencyHoldingCount} · Server {server.unknownCurrencyHoldingCount}
            </Text>
          ) : null}
          {server.cashWithoutCurrency ? <Text style={muted}>Some server cash has no verified currency.</Text> : null}
          {!currencies.length && !device.unknownCurrencyHoldingCount && !server.unknownCurrencyHoldingCount ? (
            <Text style={muted}>No holdings recorded in either source.</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
