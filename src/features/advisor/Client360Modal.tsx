import React, { useEffect, useMemo, useState } from "react";
import { BackHandler, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AdvisorAction, AdvisorDecision, Client360Snapshot } from "../../types/advisor";
import { Client, Goal, PortfolioHolding } from "../../types/wealth";
import { AppTheme } from "../../theme";
import { buildClient360Snapshot } from "../../services/advisor/client360";
import { getDecisions } from "../../services/advisor/decisionJournal";
import { AnimatedPressable } from "../../components/AnimatedPressable";
import { ScreenTransition } from "../../components/ScreenTransition";

export interface Client360ModalProps {
  visible: boolean;
  clientId: string | null;
  clients: Client[];
  goals?: Goal[];
  actions?: AdvisorAction[];
  theme: AppTheme;
  contentBottomPadding?: number;
  onClose: () => void;
  onOpenPortfolio: (clientId: string) => void;
  onGenerateReport: (clientId: string) => void;
  onContactClient: (client: Client) => void;
  onOpenDecisionJournal: (clientId: string) => void;
  onOpenReview?: (action: AdvisorAction) => void;
}

const TABS = ["Portfolio", "Activity", "Decisions"] as const;
const NO_GOALS: Goal[] = [];
const NO_ACTIONS: AdvisorAction[] = [];

function amount(value: string) {
  const result = value?.trim() ? Number(value) : NaN;
  return Number.isFinite(result) ? result : null;
}

function money(value: number | null, currency: string) {
  if (value === null) return "—";
  return new Intl.NumberFormat("en-IN", {
    style: "currency", currency, maximumFractionDigits: 2,
  }).format(value);
}

function holdingCurrency(holding: PortfolioHolding) {
  const code = holding.currency?.trim().toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : "INR";
}

function dateLabel(value: string) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return value;
  return parsed.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

export function Client360Modal({
  visible, clientId, clients, goals = NO_GOALS, actions = NO_ACTIONS, theme, contentBottomPadding = 24,
  onClose, onOpenPortfolio, onGenerateReport, onContactClient, onOpenDecisionJournal, onOpenReview,
}: Client360ModalProps) {
  const client = visible ? clients.find(item => item.id === clientId) : undefined;
  const [snapshot, setSnapshot] = useState<Client360Snapshot | null>(null);
  const [decisions, setDecisions] = useState<AdvisorDecision[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [tab, setTab] = useState<typeof TABS[number]>("Portfolio");
  const { width } = useWindowDimensions();
  const wide = width >= 1120;
  const colors = theme.colors;

  useEffect(() => {
    if (!client) return;
    let active = true;
    setSnapshot(null);
    setDecisions(null);
    setLoadError(false);
    void Promise.all([buildClient360Snapshot({ client, goals, actions }), getDecisions(client.id)]).then(([data, journal]) => {
      if (!active) return;
      setSnapshot(data);
      setDecisions(journal);
    }).catch(() => {
      if (active) setLoadError(true);
    });
    return () => { active = false; };
  }, [client, goals, actions]);

  useEffect(() => {
    if (!visible) return;
    if (Platform.OS !== "web") {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => { onClose(); return true; });
      return () => subscription.remove();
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

  if (!client) return null;

  const current = snapshot?.client === client ? snapshot : null;
  const review = actions.find(action => action.clientId === client.id && action.type === "PORTFOLIO_REVIEW" &&
    (action.status === "OPEN" || action.status === "IN_PROGRESS"));
  const primary = () => {
    onClose();
    if (review && onOpenReview) onOpenReview(review);
    else onOpenPortfolio(client.id);
  };
  const secondaryActions = [
    { label: "Generate Report", run: () => onGenerateReport(client.id) },
    { label: "Contact", run: () => onContactClient(client) },
    { label: "Log Decision", run: () => onOpenDecisionJournal(client.id) },
  ];

  return (
    <ScreenTransition triggerKey={client.id}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.screen, { paddingBottom: contentBottomPadding }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to Home" onPress={onClose} style={styles.back}>
          <Ionicons name="arrow-back" size={18} color={colors.brand} />
          <Text style={[styles.label, { color: colors.textPrimary }]}>Back to Home</Text>
        </Pressable>

        <View style={[styles.panel, wide && styles.wideHero, { backgroundColor: colors.surface, borderColor: colors.borderStrong }]}>
          <View style={styles.clientIdentity}>
            <View style={[styles.monogram, { backgroundColor: colors.surfaceStrong }]}>
              <Text style={[styles.section, { color: colors.brand }]}>
                {client.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()}
              </Text>
            </View>
            <View style={styles.identityCopy}>
              <Text accessibilityRole="header" style={[styles.name, { color: colors.textPrimary }]}>{client.name}</Text>
              <Text style={{ color: colors.textSecondary }}>
                {[client.category, client.riskProfile ? `${client.riskProfile} risk` : null].filter(Boolean).join(" · ")}
              </Text>
              <Text style={{ color: colors.textSecondary }}>
                Next review · {client.reminderDate ? dateLabel(client.reminderDate) : "None scheduled"}
              </Text>
            </View>
          </View>
          <AnimatedPressable accessibilityRole="button" pressScale={0.98} pressTranslateY={0}
            pressInDuration={90} pressOutDuration={140} onPress={primary}
            style={[styles.primary, { backgroundColor: colors.brand }]}>
            <Text style={[styles.label, { color: colors.textOnBrand }]}>{review ? "Open Review" : "Review Portfolio"}</Text>
            <Ionicons name="arrow-forward" size={16} color={colors.textOnBrand} />
          </AnimatedPressable>
        </View>

        <View accessibilityRole="tablist" accessibilityLabel="Client sections"
          style={[styles.tabs, { backgroundColor: colors.surface, borderColor: colors.borderSubtle }]}>
          {TABS.map(value => (
            <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: value === tab }}
              onPress={() => setTab(value)} style={[styles.tab, value === tab && { backgroundColor: colors.brand }]}>
              <Text style={[styles.label, { color: value === tab ? colors.textOnBrand : colors.textSecondary }]}>{value}</Text>
            </Pressable>
          ))}
        </View>

        <ScreenTransition triggerKey={tab} distance={0} duration={160} fill={false} style={styles.tabContent}>
          {tab === "Portfolio" && <ClientPortfolio client={client} theme={theme} wide={wide} />}
          {tab === "Activity" && (
            <View style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.borderSubtle }]}>
              <Text accessibilityRole="header" style={[styles.section, { color: colors.textPrimary }]}>Recent activity</Text>
              {current ? (
                <>
                  <Text style={{ color: colors.textSecondary }}>
                    {current.goalsCount} active goals · {current.openTasksCount} open tasks · {current.openAlertsCount} alerts
                  </Text>
                  <Text style={{ color: colors.textSecondary }}>
                    {current.goalsOnTrack} goals on track · {current.goalsAtRisk} at risk · {current.criticalAlertsCount} critical alerts
                  </Text>
                  {client.portfolio.some(holding => amount(holding.currentValue) !== null) && (
                    <Text style={{ color: colors.textSecondary }}>
                      Health score {current.healthScore}/100 · Grade {current.healthGrade}
                    </Text>
                  )}
                  <Text style={{ color: colors.textSecondary }}>
                    Preferred contact · {current.preferredChannel}
                  </Text>
                  {current.nextAction && (
                    <View style={[styles.detailRow, { borderColor: colors.borderSubtle }]}>
                      <Text style={[styles.label, { color: colors.brand }]}>Recommended next action</Text>
                      <Text style={{ color: colors.textPrimary }}>{current.nextAction.title}</Text>
                      <Text style={{ color: colors.textSecondary }}>{current.nextAction.recommendedNextStep || current.nextAction.reason}</Text>
                    </View>
                  )}
                  {current.recentActivities.length === 0 && <Text style={{ color: colors.textSecondary }}>No recent activity recorded.</Text>}
                  {current.recentActivities.slice(0, 5).map(activity => (
                    <View key={activity.id} style={[styles.detailRow, { borderColor: colors.borderSubtle }]}>
                      <Text style={[styles.label, { color: colors.textPrimary }]}>{activity.title}</Text>
                      <Text style={{ color: colors.textSecondary }}>{activity.description} · {dateLabel(activity.timestamp)}</Text>
                    </View>
                  ))}
                </>
              ) : <Text style={{ color: colors.textSecondary }}>{loadError ? "Could not load client activity." : "Loading activity…"}</Text>}
            </View>
          )}
          {tab === "Decisions" && (
            <View style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.borderSubtle }]}>
              <Text accessibilityRole="header" style={[styles.section, { color: colors.textPrimary }]}>Decision journal</Text>
              {!decisions && <Text style={{ color: colors.textSecondary }}>{loadError ? "Could not load decisions." : "Loading decisions…"}</Text>}
              {decisions?.length === 0 && <Text style={{ color: colors.textSecondary }}>No decisions recorded for this client.</Text>}
              {decisions?.map(entry => (
                <View key={entry.id} style={[styles.detailRow, { borderColor: colors.borderSubtle }]}>
                  <Text style={[styles.label, { color: colors.textPrimary }]}>{entry.issue}</Text>
                  <Text style={{ color: colors.textSecondary }}>{entry.decision}</Text>
                  <Text style={{ color: colors.textSecondary }}>{dateLabel(entry.date)} · {entry.status.replace(/_/g, " ").toLowerCase()}</Text>
                </View>
              ))}
            </View>
          )}
        </ScreenTransition>

        <View style={styles.toolbar}>
          {secondaryActions.map(action => (
            <Pressable key={action.label} accessibilityRole="button" onPress={() => { onClose(); action.run(); }}
              style={[styles.secondary, { borderColor: colors.border, backgroundColor: colors.surface }]}>
              <Text style={[styles.label, { color: colors.textPrimary }]}>{action.label}</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </ScreenTransition>
  );
}

function ClientPortfolio({ client, theme, wide }: { client: Client; theme: AppTheme; wide: boolean }) {
  const colors = theme.colors;
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);
  const [expandedHolding, setExpandedHolding] = useState<string | null>(null);
  const [selectedAllocation, setSelectedAllocation] = useState<string | null>(null);
  const holdings = client.portfolio;
  const currencyCodes = useMemo(() => [...new Set(holdings.map(holdingCurrency))], [holdings]);
  const currency = selectedCurrency && currencyCodes.includes(selectedCurrency) ? selectedCurrency : currencyCodes[0] ?? "INR";
  const rows = holdings.filter(holding => holdingCurrency(holding) === currency);
  const values = rows.map(holding => ({ holding, value: amount(holding.currentValue), cost: amount(holding.investedValue) }));
  const valueComplete = values.length > 0 && values.every(row => row.value !== null);
  const costComplete = values.length > 0 && values.every(row => row.cost !== null);
  const total = valueComplete ? values.reduce((sum, row) => sum + (row.value ?? 0), 0) : null;
  const cost = costComplete ? values.reduce((sum, row) => sum + (row.cost ?? 0), 0) : null;
  const change = total !== null && cost !== null ? total - cost : null;

  const allocations = new Map<string, number>();
  for (const { holding, value } of values) {
    if (value !== null && value > 0) {
      allocations.set(holding.assetClass, (allocations.get(holding.assetClass) ?? 0) + value);
    }
  }
  const canChart = total !== null && total > 0 && values.every(row => (row.value ?? 0) >= 0);
  const palette = [colors.brand, colors.accent, colors.textSecondary, colors.warning, colors.danger];
  let end = 0;
  const segments = canChart ? Array.from(allocations, ([label, value], index) => {
    const percent = 100 * value / total;
    end += percent;
    return { label, value, percent, end, color: palette[index % palette.length] };
  }) : [];
  const active = segments.find(segment => segment.label === selectedAllocation);
  const stats = [
    ["Portfolio value", money(total, currency)],
    ["Cost basis", money(cost, currency)],
    ["Unrealized gain / loss", money(change, currency)],
    ["Unrealized return", change !== null && cost !== null && cost > 0 ? `${(100 * change / cost).toFixed(2)}%` : "—"],
  ];
  const panel = { backgroundColor: colors.surface, borderColor: colors.borderSubtle };

  return (
    <>
      {currencyCodes.length > 1 && <View style={styles.toolbar}>
        {currencyCodes.map(code => (
          <Pressable key={code} accessibilityRole="button" accessibilityState={{ selected: code === currency }}
            onPress={() => { setSelectedCurrency(code); setSelectedAllocation(null); setExpandedHolding(null); }}
            style={[styles.secondary, { borderColor: code === currency ? colors.brand : colors.border }]}>
            <Text style={[styles.label, { color: colors.textPrimary }]}>{code}</Text>
          </Pressable>
        ))}
      </View>}
      <View style={styles.stats}>
        {stats.map(([label, value]) => (
          <View key={label} style={[styles.stat, panel]}>
            <Text style={{ color: colors.textSecondary }}>{label}</Text>
            <Text style={[styles.figure, { color: colors.textPrimary }]}>{value}</Text>
          </View>
        ))}
      </View>
      {rows.length > 0 && <Text style={{ color: colors.textSecondary }}>Recorded holdings · valuation timestamp unavailable</Text>}
      <View style={[styles.portfolioLayout, wide && styles.portfolioWide]}>
        <View style={[styles.panel, wide && styles.allocationPanel, panel]}>
          <Text accessibilityRole="header" style={[styles.section, { color: colors.textPrimary }]}>Allocation</Text>
          {segments.length === 0 ? <Text style={{ color: colors.textSecondary }}>Allocation requires complete, positive portfolio valuations.</Text> : (
            <>
              <View accessible accessibilityLabel={active ? `${active.label}, ${active.percent.toFixed(1)} percent` : "Portfolio allocation in selected currency"} style={styles.ring}>
                {Array.from({ length: 72 }, (_, index) => {
                  const angle = index * 5;
                  const segment = segments.find(item => item.end > (index + 0.5) * 100 / 72) ?? segments[segments.length - 1];
                  return <View key={angle} style={[styles.tick, {
                    backgroundColor: segment.color,
                    opacity: active && active !== segment ? 0.25 : 1,
                    transform: [{ rotate: `${angle}deg` }, { translateY: -63 }],
                  }]} />;
                })}
                <Text style={[styles.figure, { color: colors.textPrimary }]}>{active ? `${active.percent.toFixed(1)}%` : currency}</Text>
                <Text style={{ color: colors.textSecondary }}>{active?.label ?? "Allocation"}</Text>
              </View>
              {segments.map(segment => (
                <Pressable key={segment.label} accessibilityRole="button" accessibilityState={{ selected: active === segment }}
                  onPress={() => setSelectedAllocation(active === segment ? null : segment.label)}
                  style={styles.legend}>
                  <View style={[styles.dot, { backgroundColor: segment.color }]} />
                  <Text style={[styles.identityCopy, { color: colors.textPrimary }]}>{segment.label}</Text>
                  <Text style={[styles.number, { color: colors.textSecondary }]}>{segment.percent.toFixed(1)}% · {money(segment.value, currency)}</Text>
                </Pressable>
              ))}
            </>
          )}
        </View>
        <View style={[styles.panel, wide && styles.holdingsPanel, panel]}>
          <Text accessibilityRole="header" style={[styles.section, { color: colors.textPrimary }]}>Holdings ({rows.length})</Text>
          {rows.length === 0 && <Text style={{ color: colors.textSecondary }}>No holdings recorded for this client.</Text>}
          {wide && rows.length > 0 && (
            <View style={styles.holdingRow}>
              <Text style={[styles.identityCopy, { color: colors.textSecondary }]}>Asset</Text>
              <Text style={[styles.tableColumn, { color: colors.textSecondary }]}>Value</Text>
              <Text style={[styles.tableColumn, { color: colors.textSecondary }]}>Unrealized</Text>
            </View>
          )}
          {values.map(({ holding, value, cost: holdingCost }) => {
            const gain = value !== null && holdingCost !== null ? value - holdingCost : null;
            const expanded = holding.id === expandedHolding;
            return <View key={holding.id} style={[styles.detailRow, { borderColor: colors.borderSubtle }]}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
                onPress={() => setExpandedHolding(expanded ? null : holding.id)} style={styles.holdingRow}>
                <View style={styles.identityCopy}>
                  <Text style={[styles.label, { color: colors.textPrimary }]}>{holding.assetName}</Text>
                  <Text style={{ color: colors.textSecondary }}>{[holding.ticker, holding.assetClass].filter(Boolean).join(" · ")}</Text>
                </View>
                <View style={!wide && styles.mobileValue}>
                  <Text style={[styles.number, wide && styles.tableColumn, { color: colors.textPrimary }]}>{money(value, currency)}</Text>
                  {!wide && <Text style={[styles.number, { color: gain === null ? colors.textSecondary : gain >= 0 ? colors.success : colors.danger }]}>{money(gain, currency)}</Text>}
                </View>
                {wide && <Text style={[styles.number, styles.tableColumn, { color: gain === null ? colors.textSecondary : gain >= 0 ? colors.success : colors.danger }]}>{money(gain, currency)}</Text>}
              </Pressable>
              {expanded && <Text style={{ color: colors.textSecondary }}>Cost basis {money(holdingCost, currency)} · Quantity {holding.quantity || "—"}</Text>}
            </View>;
          })}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { width: "100%", maxWidth: 1360, alignSelf: "center", padding: 16, gap: 14 },
  back: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start" },
  panel: { borderWidth: 1, borderRadius: 12, padding: 16, gap: 12, minWidth: 0 },
  wideHero: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 22 },
  clientIdentity: { flexDirection: "row", gap: 12, flexShrink: 1, alignItems: "flex-start", minWidth: 0 },
  identityCopy: { flex: 1, minWidth: 0, gap: 3 },
  monogram: { width: 48, height: 48, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 25, fontWeight: "800" },
  section: { fontSize: 19, fontWeight: "700" },
  label: { fontSize: 14, fontWeight: "700" },
  primary: { minHeight: 44, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", gap: 8, flexDirection: "row", borderRadius: 9 },
  tabs: { flexDirection: "row", padding: 3, gap: 4, borderWidth: 1, borderRadius: 11, alignSelf: "flex-start" },
  tab: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8 },
  tabContent: { gap: 12 },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stat: { flexGrow: 1, flexBasis: 145, minWidth: 0, borderWidth: 1, borderRadius: 12, padding: 11, gap: 4 },
  figure: { fontSize: 17, fontWeight: "800", fontVariant: ["tabular-nums"] },
  number: { fontVariant: ["tabular-nums"], textAlign: "right" },
  portfolioLayout: { gap: 12 },
  portfolioWide: { flexDirection: "row", alignItems: "flex-start" },
  allocationPanel: { flex: 2 },
  holdingsPanel: { flex: 3 },
  ring: { width: 156, height: 156, alignSelf: "center", alignItems: "center", justifyContent: "center" },
  tick: { position: "absolute", width: 3, height: 12, borderRadius: 2, top: 72, left: 76.5 },
  legend: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  dot: { height: 8, width: 8, borderRadius: 4 },
  detailRow: { borderTopWidth: 1, gap: 5, paddingTop: 8 },
  holdingRow: { minHeight: 45, flexDirection: "row", gap: 8, alignItems: "center" },
  tableColumn: { width: 104, textAlign: "right" },
  mobileValue: { gap: 2, alignItems: "flex-end", maxWidth: "50%" },
  toolbar: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  secondary: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderWidth: 1, borderRadius: 9 },
});
