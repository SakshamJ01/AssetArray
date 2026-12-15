import React, { useState, useEffect } from "react";
import { Alert, Pressable, StyleSheet, Switch, Text, View, Platform, TextInput } from "react-native";
import { AppTheme } from "../theme";
import { radiusTokens, surfaceTokens, semanticStatusColors } from "../theme/tokens";
import { localAuth } from "../platform/auth";
import { OFFLINE_CACHE_SCOPE, scopedCacheKey } from "../services/accountCache";
import { readAndProtectWorkspaceValue, writeWorkspaceValue } from "../services/protectedWorkspace";
import { LegacyBackupRecoveryForm } from "../components/LegacyBackupRecoveryForm";
import { FirmProfile, defaultFirmProfile } from "../types/wealth";
import { GoogleSignInButton } from "../components/auth/GoogleSignInButton";

export interface SettingsScreenProps {
  theme: AppTheme;
  authState: string;
  syncState: string;
  googleLinked?: boolean;
  linkGoogle?: (idToken: string, password: string) => Promise<void>;
  isPro: boolean;
  setIsPro: (val: boolean) => void;
  setIsPaywallVisible: (val: boolean) => void;
  biometricEnabled: boolean;
  biometricAvailable?: boolean;
  scope?: string;
  toggleBiometric: (val: boolean) => Promise<void>;
  hapticsEnabled: boolean;
  toggleHaptics: (val: boolean) => Promise<void>;
  resetLock: () => Promise<void>;
  darkModeEnabled: boolean;
  toggleDarkMode: (val: boolean) => Promise<void>;
  themeMode?: "light" | "dark" | "terminal";
  onSetThemeMode?: (val: "light" | "dark" | "terminal") => void;
  setIsSyncModalOpen: (val: boolean) => void;
  syncToCloud: (passphrase: string) => Promise<void>;
  restoreFromCloud: (previous: boolean, passphrase: string) => Promise<void>;
  previewLegacyBackup: (oldPin: string, newPassphrase: string) => Promise<void>;
  clearAllLocalData: () => Promise<void>;
  requestConfirm: (confirm: {
    title: string;
    message: string;
    confirmLabel: string;
    action: () => void;
  }) => void;
  setIsBroadcastModalOpen: (val: boolean) => void;
  appVersion: string;
  openPrivacyPolicy: () => void;
  openTermsAndConditions: () => void;
  contactSupport: () => Promise<void> | void;
  reportBug: () => Promise<void> | void;
  aiProviderStatus?: Record<string, { status: string }> | null;
  finnhubConfigured?: boolean;
  styles: any;
}

interface DataSourceRow {
  provider: string;
  status: "AVAILABLE" | "CONFIGURED" | "UNAVAILABLE" | "NOT CONFIGURED" | "SYNCING" | "DELAYED" | "UNKNOWN";
  lastUpdated: string;
  coverage: string;
}

function deriveVaultStatus(syncState: string): DataSourceRow["status"] {
  const s = (syncState || "").toLowerCase();
  if (!s || s.includes("offline only") || s.includes("not connected")) return "NOT CONFIGURED";
  if (s.includes("pushing") || s.includes("pulling") || s.includes("looking for")) return "SYNCING";
  if (
    s.includes("failed") ||
    s.includes("unavailable") ||
    s.includes("could not") ||
    s.includes("required")
  ) {
    return "UNAVAILABLE";
  }
  if (s.includes("pushed") || s.includes("restored") || s.includes("auth active")) return "AVAILABLE";
  if (s.includes("configured") || s.includes("review") || s.includes("migrated") || s.includes("complete")) {
    return "CONFIGURED";
  }
  return "UNKNOWN";
}

function isLoopbackBrowser(): boolean {
  if (typeof window === "undefined" || !window.location?.hostname) return false;
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

function buildDataSources(
  aiProviderStatus: Record<string, { status: string }> | null | undefined,
  finnhubConfigured: boolean | undefined,
  syncState: string,
  localOllamaReachable?: boolean | null
): DataSourceRow[] {
  const pick = (id: string): DataSourceRow["status"] => {
    const s = aiProviderStatus?.[id]?.status;
    if (s === "AVAILABLE" || s === "ONLINE") return "AVAILABLE";
    if (s === "NOT_CONFIGURED" || s === "OFFLINE / NOT_CONFIGURED") return "NOT CONFIGURED";
    if (s === "DEGRADED" || s === "RATE_LIMITED") return "DELAYED";
    if (id === "ollama") {
      if (aiProviderStatus) return "NOT CONFIGURED";
      if (localOllamaReachable === true) return "AVAILABLE";
      if (localOllamaReachable === false) return "UNAVAILABLE";
      return "UNKNOWN";
    }
    return aiProviderStatus ? "NOT CONFIGURED" : "UNKNOWN";
  };
  const ollamaLastUpdated = aiProviderStatus
    ? "Backend-reported state"
    : localOllamaReachable === true
    ? "Local daemon (127.0.0.1:11434)"
    : localOllamaReachable === false
    ? "Local daemon unreachable"
    : "Sign in to check";

  return [
    {
      provider: "Gemini 2.5 Flash",
      status: pick("gemini"),
      lastUpdated: aiProviderStatus ? "Backend-reported state" : "Sign in to check",
      coverage: "Global Market & Web Intelligence",
    },
    {
      provider: "Ollama (Local Engine)",
      status: pick("ollama"),
      lastUpdated: ollamaLastUpdated,
      coverage: "Air-Gapped Private Client Memos",
    },
    {
      provider: "AMFI India",
      status: "AVAILABLE",
      lastUpdated: "Daily NAV (public feed)",
      coverage: "Indian Mutual Funds & Liquid Schemes",
    },
    {
      provider: "Finnhub Market Data",
      status: finnhubConfigured ? "CONFIGURED" : "UNAVAILABLE",
      lastUpdated: finnhubConfigured ? "On-demand USD equity quotes" : "Requires backend configuration",
      coverage: "Equities, ETFs, Indices & FX",
    },
    {
      provider: "Encrypted Vault",
      status: deriveVaultStatus(syncState),
      lastUpdated: syncState || "Local device only",
      coverage: "Client Records & Private Documents",
    },
  ];
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  theme,
  authState,
  syncState,
  googleLinked,
  linkGoogle,
  isPro,
  setIsPro,
  setIsPaywallVisible,
  biometricEnabled,
  biometricAvailable,
  scope,
  toggleBiometric,
  hapticsEnabled,
  toggleHaptics,
  resetLock,
  darkModeEnabled,
  toggleDarkMode,
  themeMode,
  onSetThemeMode,
  setIsSyncModalOpen,
  syncToCloud,
  restoreFromCloud,
  previewLegacyBackup,
  clearAllLocalData,
  requestConfirm,
  setIsBroadcastModalOpen,
  appVersion,
  openPrivacyPolicy,
  openTermsAndConditions,
  contactSupport,
  reportBug,
  aiProviderStatus,
  finnhubConfigured,
  styles,
}) => {
  const [firmProfile, setFirmProfile] = useState<FirmProfile>(defaultFirmProfile);
  const [isFirmProfileSaved, setIsFirmProfileSaved] = useState(false);
  const [firmProfileError, setFirmProfileError] = useState<string | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [googleLinkOpen, setGoogleLinkOpen] = useState(false);
  const [googleLinkPassword, setGoogleLinkPassword] = useState("");
  const [googleLinkBusy, setGoogleLinkBusy] = useState(false);
  const [googleLinkError, setGoogleLinkError] = useState("");
  const [probedBiometricAvailable, setProbedBiometricAvailable] = useState(false);
  const [localOllamaReachable, setLocalOllamaReachable] = useState<boolean | null>(null);

  const resolvedScope = scope?.trim() || OFFLINE_CACHE_SCOPE;
  const firmProfileKey = scopedCacheKey("asset_array_firm_profile", resolvedScope);
  const resolvedBiometricAvailable =
    typeof biometricAvailable === "boolean" ? biometricAvailable : probedBiometricAvailable;

  async function confirmGoogleLink(idToken: string) {
    if (!linkGoogle || !googleLinkPassword || googleLinkBusy) return;
    setGoogleLinkBusy(true);
    setGoogleLinkError("");
    const password = googleLinkPassword;
    setGoogleLinkPassword("");
    try {
      await linkGoogle(idToken, password);
      setGoogleLinkOpen(false);
    } catch (error) {
      setGoogleLinkError(error instanceof Error ? error.message : "Could not link Google.");
    } finally {
      setGoogleLinkBusy(false);
    }
  }

  function useBackupPassphrase(action: (passphrase: string) => Promise<void>) {
    const passphrase = backupPassphrase;
    setBackupPassphrase("");
    void action(passphrase);
  }

  useEffect(() => {
    if (typeof biometricAvailable === "boolean") return;
    let active = true;
    void (async () => {
      try {
        const hardware = await localAuth.hasHardwareAsync().catch(() => false);
        const enrolled = await localAuth.isEnrolledAsync().catch(() => false);
        if (active) setProbedBiometricAvailable(Boolean(hardware && enrolled));
      } catch {
        if (active) setProbedBiometricAvailable(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [biometricAvailable]);

  useEffect(() => {
    if (aiProviderStatus || !isLoopbackBrowser()) {
      setLocalOllamaReachable(null);
      return;
    }
    let active = true;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), 1500);
    void fetch("http://localhost:11434/api/tags", {
      method: "GET",
      signal: controller?.signal,
    })
      .then((res) => {
        if (active) setLocalOllamaReachable(res.ok);
      })
      .catch(() => {
        if (active) setLocalOllamaReachable(false);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [aiProviderStatus]);

  useEffect(() => {
    let active = true;
    setFirmProfile(defaultFirmProfile);
    setFirmProfileError(null);
    void readAndProtectWorkspaceValue<FirmProfile>(
      firmProfileKey,
      (raw) => {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid firm profile record");
        }
        return { ...defaultFirmProfile, ...parsed };
      },
      defaultFirmProfile
    )
      .then((loaded) => {
        if (active) setFirmProfile(loaded);
      })
      .catch(() => {
        if (active) setFirmProfile(defaultFirmProfile);
      });
    return () => {
      active = false;
    };
  }, [firmProfileKey]);

  const handleSaveFirmProfile = async () => {
    setFirmProfileError(null);
    try {
      await writeWorkspaceValue(firmProfileKey, JSON.stringify(firmProfile));
      setIsFirmProfileSaved(true);
      setTimeout(() => setIsFirmProfileSaved(false), 2500);
    } catch (error) {
      setFirmProfileError(error instanceof Error ? error.message : "Could not save firm profile.");
    }
  };

  const dataSources = React.useMemo(
    () => buildDataSources(aiProviderStatus, finnhubConfigured, syncState, localOllamaReachable),
    [aiProviderStatus, finnhubConfigured, syncState, localOllamaReachable]
  );
  const getStatusBadgeStyle = (status: DataSourceRow["status"]) => {
    switch (status) {
      case "AVAILABLE":
      case "CONFIGURED":
        return {
          bg: "rgba(16, 185, 129, 0.12)",
          border: "rgba(16, 185, 129, 0.3)",
          text: semanticStatusColors.positive,
        };
      case "SYNCING":
        return {
          bg: "rgba(99, 102, 241, 0.12)",
          border: "rgba(99, 102, 241, 0.3)",
          text: semanticStatusColors.simulated,
        };
      case "DELAYED":
        return {
          bg: "rgba(245, 158, 11, 0.12)",
          border: "rgba(245, 158, 11, 0.3)",
          text: semanticStatusColors.warning,
        };
      case "UNAVAILABLE":
        return {
          bg: "rgba(239, 68, 68, 0.12)",
          border: "rgba(239, 68, 68, 0.3)",
          text: semanticStatusColors.negative,
        };
      default: // NOT CONFIGURED / UNKNOWN
        return {
          bg: "rgba(148, 163, 184, 0.12)",
          border: "rgba(148, 163, 184, 0.3)",
          text: semanticStatusColors.neutral,
        };
    }
  };

  const confirmResetLock = () => {
    const message =
      "This clears your stored desk PIN and biometric lock on this device and signs you out so you can enroll a new PIN on your next sign-in. Your encrypted cloud backup is not affected.";
    requestConfirm({
      title: "Reset Security Lock PIN",
      message,
      confirmLabel: "Reset PIN",
      action: () => void resetLock(),
    });
  };

  const confirmClearAllLocalData = () => {
    const message =
      "This permanently deletes ALL Asset Array local state on this device: clients, portfolios, goals, advisor activity/decisions, vault documents, market broadcasts and research notes, historical snapshots & AI telemetry caches, PIN/biometric lock, sign-in session, cloud settings, and appearance/haptic preferences. Your encrypted cloud backup is not affected. This cannot be undone.";
    // Alert.alert buttons are a no-op on react-native-web, so web deletes must
    // go through the app-wide in-app ConfirmModal (same pattern as deleteClient).
    if (Platform.OS === "web") {
      requestConfirm({
        title: "Clear All Local Data",
        message,
        confirmLabel: "Clear All Data",
        action: () => void clearAllLocalData(),
      });
      return;
    }
    Alert.alert("Clear All Local Data", message, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear All Data",
        style: "destructive",
        onPress: () => void clearAllLocalData(),
      },
    ]);
  };

  return (
    <View style={localStyles.screenContainer}>
      {/* 1. ACCOUNT & SYSTEM OVERVIEW */}
      <View style={localStyles.sectionPanel}>
        <View style={localStyles.headerRow}>
          <Text style={localStyles.sectionTitle}>Advisor Account & Environment</Text>
        </View>
        <Text style={localStyles.sectionSubtitle}>
          Advisor workstation configuration, multi-tenant state, and security profile.
        </Text>

        <View style={localStyles.kpiGrid}>
          <View style={localStyles.kpiItem}>
            <Text style={localStyles.kpiLabel}>AUTH STATUS</Text>
            <Text style={localStyles.kpiVal}>{authState}</Text>
          </View>
          <View style={localStyles.kpiItem}>
            <Text style={localStyles.kpiLabel}>CLOUD SYNC</Text>
            <Text style={localStyles.kpiVal}>{syncState}</Text>
          </View>
          <View style={localStyles.kpiItem}>
            <Text style={localStyles.kpiLabel}>LICENSE TIER</Text>
            <Text style={[localStyles.kpiVal, { color: isPro ? surfaceTokens.brand : "#94A3B8" }]}>
              {isPro ? "Institutional Pro" : "Standard Free"}
            </Text>
          </View>
        </View>
      </View>

      {/* 2. SECURITY & PRIVACY CONTROLS */}
      <View style={localStyles.sectionPanel}>
        <Text style={localStyles.sectionTitle}>Security & Access Governance</Text>
        <Text style={localStyles.sectionSubtitle}>
          Client-side encrypted backup boundaries and device lock controls.
        </Text>

        {Platform.OS === "web" && linkGoogle ? (
          <View style={localStyles.rowItem}>
            <View style={{ flex: 1, gap: 8 }}>
              <Text style={localStyles.rowTitle}>Google sign-in</Text>
              {googleLinked ? <Text style={localStyles.rowSubtitle}>Google identity linked</Text> : googleLinkOpen ? (
                <>
                  <Text style={localStyles.rowSubtitle}>Enter your AssetArray password, then choose the Google account with your registered email.</Text>
                  <TextInput accessibilityLabel="Current AssetArray password" secureTextEntry autoComplete="current-password"
                    value={googleLinkPassword} onChangeText={setGoogleLinkPassword} editable={!googleLinkBusy}
                    placeholder="Current AssetArray password" placeholderTextColor={theme.colors.textMuted}
                    style={{ color: theme.colors.textPrimary, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8, padding: 10 }} />
                  <GoogleSignInButton disabled={!googleLinkPassword || googleLinkBusy}
                    onSuccess={idToken => void confirmGoogleLink(idToken)} onError={setGoogleLinkError} />
                  {googleLinkError ? <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{googleLinkError}</Text> : null}
                  <Pressable accessibilityRole="button" disabled={googleLinkBusy} onPress={() => {
                    setGoogleLinkPassword("");
                    setGoogleLinkError("");
                    setGoogleLinkOpen(false);
                  }}>
                    <Text style={{ color: theme.colors.brand }}>{googleLinkBusy ? "Linking…" : "Cancel"}</Text>
                  </Pressable>
                </>
              ) : (
                <Pressable accessibilityRole="button" onPress={() => setGoogleLinkOpen(true)}>
                  <Text style={{ color: theme.colors.brand }}>Link Google account</Text>
                </Pressable>
              )}
            </View>
          </View>
        ) : null}

        <View style={localStyles.rowItem}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Text style={localStyles.rowTitle}>Biometric Authentication</Text>
            <Text style={localStyles.rowSubtitle}>
              {resolvedBiometricAvailable
                ? "Require FaceID / Fingerprint verification for portfolio and tax lot access."
                : "Unavailable on this browser/device. Use your desk PIN to unlock."}
            </Text>
          </View>
          <Switch
            accessibilityLabel="Biometric Authentication"
            value={resolvedBiometricAvailable ? biometricEnabled : false}
            disabled={!resolvedBiometricAvailable}
            onValueChange={(val) => {
              if (!resolvedBiometricAvailable) return;
              void toggleBiometric(val);
            }}
            trackColor={{ false: "#334155", true: surfaceTokens.brand }}
          />
        </View>

        <View style={localStyles.rowItem}>
          <View style={{ flex: 1 }}>
            <Text style={localStyles.rowTitle}>Haptic Feedback</Text>
            <Text style={localStyles.rowSubtitle}>Tactile confirmation on transaction rebalancing and trade execution.</Text>
          </View>
          <Switch
            value={hapticsEnabled}
            onValueChange={(val) => void toggleHaptics(val)}
            trackColor={{ false: "#334155", true: surfaceTokens.brand }}
          />
        </View>

        <Pressable accessibilityRole="button" style={localStyles.actionRowItem} onPress={confirmResetLock}>
          <View style={{ flex: 1 }}>
            <Text style={localStyles.rowTitle}>Reset Security Lock PIN</Text>
            <Text style={localStyles.rowSubtitle}>Clears stored desk PIN and biometric lock on this device after confirmation.</Text>
          </View>
          <View style={localStyles.actionBadge}>
            <Text style={localStyles.actionBadgeText}>Reset PIN</Text>
          </View>
        </Pressable>

        <Pressable
          style={localStyles.actionRowItem}
          onPress={() => confirmClearAllLocalData()}
        >
          <View style={{ flex: 1 }}>
            <Text style={localStyles.rowTitle}>Clear All Local Data</Text>
            <Text style={localStyles.rowSubtitle}>Wipe the local vault to start with a clean slate. Cloud backup stays safe.</Text>
          </View>
          <View style={localStyles.actionBadgeDanger}>
            <Text style={localStyles.actionBadgeDangerText}>Erase</Text>
          </View>
        </Pressable>
      </View>

      {/* 3. DATA SOURCES (Mandatory per Rule 68: Provider, Status, Last Updated, Coverage) */}
      <View style={localStyles.sectionPanel}>
        <View style={localStyles.headerRow}>
          <Text style={localStyles.sectionTitle}>Financial Data Providers & Telemetry</Text>
          <Text style={localStyles.timestampText}>Auto-Refreshed</Text>
        </View>
        <Text style={localStyles.sectionSubtitle}>
          Institutional market feeds, AMFI daily NAV sync, and LLM inference endpoints.
        </Text>

        <View style={localStyles.tableContainer}>
          <View style={localStyles.tableHeader}>
            <Text style={[localStyles.thCell, { flex: 2.5 }]}>PROVIDER</Text>
            <Text style={[localStyles.thCell, { flex: 2 }]}>STATUS</Text>
            <Text style={[localStyles.thCell, { flex: 2.5 }]}>LAST UPDATED</Text>
            <Text style={[localStyles.thCell, { flex: 3 }]}>COVERAGE</Text>
          </View>

          {dataSources.map((ds, i) => {
            const badge = getStatusBadgeStyle(ds.status);
            return (
              <View key={i} style={localStyles.tableRow}>
                <Text style={[localStyles.tdCell, { flex: 2.5, fontWeight: "600" }]}>{ds.provider}</Text>
                <View style={[{ flex: 2, alignItems: "flex-start" }]}>
                  <View style={[localStyles.statusPill, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                    <Text style={[localStyles.statusPillText, { color: badge.text }]}>{ds.status}</Text>
                  </View>
                </View>
                <Text style={[localStyles.tdCell, localStyles.monoText, { flex: 2.5 }]}>{ds.lastUpdated}</Text>
                <Text style={[localStyles.tdCell, { flex: 3, color: "#94A3B8" }]}>{ds.coverage}</Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* 4. APPEARANCE & WORKSPACE SHELL */}
      <View style={localStyles.sectionPanel}>
        <Text style={localStyles.sectionTitle}>Appearance & Institutional Theme</Text>
        <Text style={localStyles.sectionSubtitle}>
          Select your workstation aesthetic preset or toggle dark mode.
        </Text>
        {onSetThemeMode && (
          <View style={{ flexDirection: "row", gap: 8, marginVertical: 12, flexWrap: "wrap" }}>
            {[
              { key: "dark", label: "Executive Gold", sub: "Private Banking Obsidian" },
              { key: "terminal", label: "Terminal Aladdin", sub: "High-Density Cyber Slate" },
              { key: "light", label: "Swiss Ivory", sub: "Daylight Banking Cream" },
            ].map((t) => {
              const active = themeMode === t.key || (!themeMode && t.key === (darkModeEnabled ? "dark" : "light"));
              return (
                <Pressable
                  key={t.key}
                  onPress={() => onSetThemeMode(t.key as any)}
                  style={{
                    flex: 1,
                    minWidth: 130,
                    padding: 10,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: active ? theme.colors.brand : theme.colors.border,
                    backgroundColor: active ? theme.colors.surfaceStrong : theme.colors.surfaceMuted,
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: "700", color: active ? theme.colors.brand : theme.colors.textPrimary }}>
                    {t.label}
                  </Text>
                  <Text style={{ fontSize: 10, color: theme.colors.textSecondary, marginTop: 2 }}>
                    {t.sub}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        <View style={localStyles.rowItem}>
          <View style={{ flex: 1 }}>
            <Text style={localStyles.rowTitle}>Workstation Dark Mode</Text>
            <Text style={localStyles.rowSubtitle}>High-contrast institutional dark theme for extended trading sessions.</Text>
          </View>
          <Switch
            value={darkModeEnabled}
            onValueChange={(val) => void toggleDarkMode(val)}
            trackColor={{ false: "#334155", true: surfaceTokens.brand }}
          />
        </View>
      </View>

      {/* 5. SYNC & CLOUD VAULT */}
      <View style={localStyles.sectionPanel}>
        <Text style={localStyles.sectionTitle}>Encrypted Cloud Backup</Text>
        <Text style={localStyles.sectionSubtitle}>
          Use a separate backup passphrase of at least 16 characters. To restore an older PIN-protected backup, enter its original PIN here. Status: {syncState}
        </Text>
        <TextInput
          accessibilityLabel="Backup passphrase"
          placeholder="Backup passphrase"
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          value={backupPassphrase}
          onChangeText={setBackupPassphrase}
          style={localStyles.input}
        />
        <View style={localStyles.buttonRow}>
          <Pressable style={localStyles.btnSecondary} onPress={() => setIsSyncModalOpen(true)}>
            <Text style={localStyles.btnSecondaryText}>Configure Keys</Text>
          </Pressable>
          <Pressable style={localStyles.btnOutline} onPress={() => useBackupPassphrase(syncToCloud)}>
            <Text style={localStyles.btnOutlineText}>Push Encrypted Backup</Text>
          </Pressable>
          <Pressable style={localStyles.btnOutline} onPress={() => useBackupPassphrase((passphrase) => restoreFromCloud(false, passphrase))}>
            <Text style={localStyles.btnOutlineText}>Preview Latest Backup</Text>
          </Pressable>
          <Pressable style={localStyles.btnOutline} onPress={() => useBackupPassphrase((passphrase) => restoreFromCloud(true, passphrase))}>
            <Text style={localStyles.btnOutlineText}>Preview Previous Backup</Text>
          </Pressable>
        </View>
        <LegacyBackupRecoveryForm theme={theme} onPreview={previewLegacyBackup} />
      </View>

      {/* 6. NOTIFICATIONS & CAMPAIGNS */}
      <View style={localStyles.sectionPanel}>
        <Text style={localStyles.sectionTitle}>Client Communications & Broadcasts</Text>
        <Pressable style={localStyles.actionRowItem} onPress={() => setIsBroadcastModalOpen(true)}>
          <View style={{ flex: 1 }}>
            <Text style={localStyles.rowTitle}>Automated Client Broadcasts</Text>
            <Text style={localStyles.rowSubtitle}>Prepare individual message drafts for selected clients.</Text>
          </View>
          <View style={localStyles.actionBadge}>
            <Text style={localStyles.actionBadgeText}>Launch Hub</Text>
          </View>
        </Pressable>
      </View>

      {/* 7. FIRM IDENTITY & REGULATORY BRANDING */}
      <View style={localStyles.sectionPanel}>
        <View style={localStyles.headerRow}>
          <Text style={localStyles.sectionTitle}>Firm Identity & Regulatory Branding</Text>
          {isFirmProfileSaved && (
            <View style={[localStyles.actionBadge, { backgroundColor: "rgba(16, 185, 129, 0.15)", borderColor: "#10B981" }]}>
              <Text style={[localStyles.actionBadgeText, { color: "#10B981" }]}>✓ Saved to Vault</Text>
            </View>
          )}
        </View>
        <Text style={localStyles.sectionSubtitle}>
          Configure your advisory firm name, SEBI registration number, and custom accent branding. Automatically injected into generated PDF dossiers and client portals.
        </Text>

        <View style={localStyles.formGrid}>
          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>Firm Name</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.firmName}
              onChangeText={(text) => setFirmProfile((prev) => ({ ...prev, firmName: text }))}
              placeholder="e.g. Asset Array Wealth Management"
              placeholderTextColor="#64748B"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>SEBI Registration Number</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.sebiRegistrationNumber || firmProfile.sebiRegNo}
              onChangeText={(text) =>
                setFirmProfile((prev) => ({ ...prev, sebiRegNo: text, sebiRegistrationNumber: text }))
              }
              placeholder="e.g. INA000018924"
              placeholderTextColor="#64748B"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>AMFI / ARN Registration</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.arnNumber}
              onChangeText={(text) => setFirmProfile((prev) => ({ ...prev, arnNumber: text }))}
              placeholder="e.g. ARN-198422"
              placeholderTextColor="#64748B"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>Advisory Tagline / Mandate</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.tagline}
              onChangeText={(text) => setFirmProfile((prev) => ({ ...prev, tagline: text }))}
              placeholder="e.g. Fiduciary Multi-Asset Wealth Advisory & Family Office Desk"
              placeholderTextColor="#64748B"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>Advisor / Contact Email</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.advisorEmail || firmProfile.contactEmail}
              onChangeText={(text) =>
                setFirmProfile((prev) => ({ ...prev, contactEmail: text, advisorEmail: text }))
              }
              placeholder="e.g. wealth@assetarray.app"
              placeholderTextColor="#64748B"
              keyboardType="email-address"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>Advisor / Office Phone</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.advisorPhone || firmProfile.contactPhone}
              onChangeText={(text) =>
                setFirmProfile((prev) => ({ ...prev, contactPhone: text, advisorPhone: text }))
              }
              placeholder="e.g. +91 22 6890 4400"
              placeholderTextColor="#64748B"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>Registered Office Address</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.officeAddress || firmProfile.address || ""}
              onChangeText={(text) =>
                setFirmProfile((prev) => ({ ...prev, address: text, officeAddress: text }))
              }
              placeholder="e.g. Nariman Point, Mumbai 400021"
              placeholderTextColor="#64748B"
            />
          </View>

          <View style={localStyles.formGroup}>
            <Text style={localStyles.formLabel}>Custom Accent / Brand Color</Text>
            <TextInput
              style={localStyles.input}
              value={firmProfile.primaryBrandColor || "#E0A84C"}
              onChangeText={(text) =>
                setFirmProfile((prev) => ({ ...prev, primaryBrandColor: text }))
              }
              placeholder="e.g. #E0A84C"
              placeholderTextColor="#64748B"
            />
          </View>
        </View>

        {firmProfileError ? (
          <Text accessibilityRole="alert" style={{ color: semanticStatusColors.negative, fontSize: 11, marginTop: 4 }}>
            {firmProfileError}
          </Text>
        ) : null}

        <View style={localStyles.buttonRow}>
          <Pressable
            accessibilityRole="button"
            style={[localStyles.btnSecondary, { backgroundColor: surfaceTokens.brand, borderColor: surfaceTokens.brand }]}
            onPress={() => void handleSaveFirmProfile()}
          >
            <Text style={[localStyles.btnSecondaryText, { color: "#030712", fontWeight: "700" }]}>
              Save Regulatory Branding
            </Text>
          </Pressable>
        </View>
      </View>

      {/* 8. SUBSCRIPTION */}
      <View style={localStyles.sectionPanel}>
        <View style={localStyles.headerRow}>
          <Text style={localStyles.sectionTitle}>Subscription</Text>
        </View>
        <Text style={localStyles.sectionSubtitle}>
          RevenueCat advisor subscription tier management.
        </Text>

        <View style={localStyles.rowItem}>
          <View style={{ flex: 1 }}>
            <Text style={localStyles.rowTitle}>Active License</Text>
            <Text style={localStyles.rowSubtitle}>
              {isPro ? "Institutional Pro Advisor (Unlimited Analytics, PDF Reports & AI)" : "Free Advisor Tier (Gated Reports)"}
            </Text>
          </View>
          <Pressable style={localStyles.btnPaywall} onPress={() => setIsPaywallVisible(true)}>
            <Text style={localStyles.btnPaywallText}>Review Tiers</Text>
          </Pressable>
        </View>
      </View>

      {/* 9. ABOUT & GOVERNANCE */}
      <View style={localStyles.sectionPanel}>
        <View style={localStyles.headerRow}>
          <Text style={localStyles.sectionTitle}>About AssetArray</Text>
          <Text style={localStyles.timestampText}>v{appVersion}</Text>
        </View>
        <Text style={localStyles.sectionSubtitle}>
          Professional Financial Advisor Workstation. Return analytics are decision-support estimates based on advisor-recorded portfolio ledgers (not GIPS-verified), with local-first privacy controls.
        </Text>

        <View style={localStyles.buttonRow}>
          <Pressable style={localStyles.btnSecondary} onPress={openPrivacyPolicy}>
            <Text style={localStyles.btnSecondaryText}>Privacy Policy</Text>
          </Pressable>
          <Pressable style={localStyles.btnSecondary} onPress={openTermsAndConditions}>
            <Text style={localStyles.btnSecondaryText}>Terms & Disclosures</Text>
          </Pressable>
          <Pressable style={localStyles.btnOutline} onPress={() => void contactSupport()}>
            <Text style={localStyles.btnOutlineText}>Advisor Support</Text>
          </Pressable>
          <Pressable style={localStyles.btnOutline} onPress={() => void reportBug()}>
            <Text style={localStyles.btnOutlineText}>Report Telemetry Issue</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
};

const localStyles = StyleSheet.create({
  screenContainer: {
    gap: 12,
  },
  sectionPanel: {
    backgroundColor: surfaceTokens.surface,
    borderRadius: radiusTokens.sm, // 4
    borderWidth: 1,
    borderColor: surfaceTokens.borderDefault,
    padding: 14,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: "#F9FAFB",
  },
  sectionSubtitle: {
    fontSize: 11,
    color: "#94A3B8",
    marginTop: 2,
    marginBottom: 10,
  },
  timestampText: {
    fontSize: 11,
    color: "#64748B",
    fontVariant: ["tabular-nums"],
  },
  actionBadgeDanger: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "rgba(239, 68, 68, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.35)",
  },
  actionBadgeDangerText: {
    fontSize: 11,
    fontWeight: "700",
    color: semanticStatusColors.negative,
  },
  kpiGrid: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  kpiItem: {
    flex: 1,
    backgroundColor: surfaceTokens.surfaceMuted,
    padding: 10,
    borderRadius: radiusTokens.sm,
    borderWidth: 1,
    borderColor: surfaceTokens.borderHairline,
  },
  kpiLabel: {
    fontSize: 9,
    fontWeight: "700",
    color: "#64748B",
    letterSpacing: 0.4,
  },
  kpiVal: {
    fontSize: 12,
    fontWeight: "700",
    color: "#F9FAFB",
    marginTop: 3,
  },
  rowItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: surfaceTokens.borderHairline,
  },
  actionRowItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: surfaceTokens.borderHairline,
  },
  rowTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: "#F9FAFB",
  },
  rowSubtitle: {
    fontSize: 11,
    color: "#94A3B8",
    marginTop: 2,
  },
  actionBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "#111C2E",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
  },
  actionBadgeText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#F9FAFB",
  },
  // Data Sources Table
  tableContainer: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: surfaceTokens.borderHairline,
    overflow: "hidden",
    marginTop: 4,
  },
  tableHeader: {
    flexDirection: "row",
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: surfaceTokens.surfaceMuted,
    borderBottomWidth: 1,
    borderBottomColor: surfaceTokens.borderDefault,
  },
  thCell: {
    fontSize: 9,
    fontWeight: "700",
    color: "#94A3B8",
    letterSpacing: 0.4,
  },
  tableRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: surfaceTokens.borderHairline,
    backgroundColor: surfaceTokens.surface,
  },
  tdCell: {
    fontSize: 11,
    color: "#F9FAFB",
  },
  monoText: {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontVariant: ["tabular-nums"],
    fontSize: 10,
    color: "#CBD5E1",
  },
  statusPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  statusPillText: {
    fontSize: 9,
    fontWeight: "700",
  },
  // Buttons
  buttonRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
  },
  btnSecondary: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: "#111C2E",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.08)",
  },
  btnSecondaryText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#F9FAFB",
  },
  btnOutline: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: surfaceTokens.borderDefault,
  },
  btnOutlineText: {
    fontSize: 11,
    color: "#94A3B8",
    fontWeight: "500",
  },
  btnPaywall: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: "rgba(224, 168, 76, 0.15)",
    borderWidth: 1,
    borderColor: surfaceTokens.brand,
  },
  btnPaywallText: {
    fontSize: 11,
    fontWeight: "700",
    color: surfaceTokens.brand,
  },
  formGrid: {
    gap: 10,
    marginTop: 6,
    marginBottom: 6,
  },
  formGroup: {
    gap: 4,
  },
  formLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "#94A3B8",
  },
  input: {
    backgroundColor: surfaceTokens.surfaceMuted,
    borderWidth: 1,
    borderColor: surfaceTokens.borderDefault,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: "#F8FAFC",
    fontSize: 12,
  },
});
