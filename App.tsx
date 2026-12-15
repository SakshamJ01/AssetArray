import { readDeskLock, removeDeskLock, saveDeskLock } from "./src/services/deskLockStorage";
import { createDeskPinVerifier, deskPinStorageKey, matchesDeskPin, UnreadableDeskLockError, type DeskPinVerifier } from "./src/services/deskPin";
import { recoverInterruptedRestore, saveWithRestoreJournal } from "./src/services/restoreJournal";
import { createBackupManifest, readBackupManifest } from "./src/services/backupManifest";
import { accountCacheScope, OFFLINE_CACHE_SCOPE, scopedCacheKey } from "./src/services/accountCache";
import {
  isProtectedWorkspaceValue, readAndProtectWorkspaceValue, readWorkspaceRecords, unwrapWorkspaceValue,
  wrapWorkspaceValue, writeWorkspaceValue,
} from "./src/services/protectedWorkspace";
import "react-native-get-random-values";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Image,
  Linking,
  Modal,
  Pressable,

  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
  Platform,
} from "react-native";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import * as Font from "expo-font";
import { Ionicons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";

if (Platform.OS === "web" && typeof document !== "undefined") {
  const fontStyleId = "expo-vector-icons-web-fonts";
  if (!document.getElementById(fontStyleId)) {
    const iconFontStyles = `
      @font-face {
        font-family: 'Ionicons';
        src: url('https://cdn.jsdelivr.net/npm/@expo/vector-icons@15.0.3/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf') format('truetype');
      }
      @font-face {
        font-family: 'Feather';
        src: url('https://cdn.jsdelivr.net/npm/@expo/vector-icons@15.0.3/build/vendor/react-native-vector-icons/Fonts/Feather.ttf') format('truetype');
      }
      @font-face {
        font-family: 'MaterialIcons';
        src: url('https://cdn.jsdelivr.net/npm/@expo/vector-icons@15.0.3/build/vendor/react-native-vector-icons/Fonts/MaterialIcons.ttf') format('truetype');
      }
    `;
    const style = document.createElement("style");
    style.id = fontStyleId;
    style.type = "text/css";
    style.appendChild(document.createTextNode(iconFontStyles));
    document.head.appendChild(style);
  }
}
import { BottomTabBar } from "./src/components/BottomTabBar";
import { DesktopSidebar } from "./src/components/DesktopSidebar";
import { AppShell } from "./src/components/layout";
import { AiWealthCopilot } from "./src/components/AiWealthCopilot";
import { AdvisorCommandCenter } from "./src/features/advisor";
import { AdvisorMessagesScreen } from "./src/screens/workspace/AdvisorMessagesScreen";
import { setHapticsEnabled, triggerSuccessHaptic } from "./src/services/haptics";
import { DEFAULT_BACKEND_ENDPOINT, normalizeBackendEndpoint } from "./src/services/backendEndpoint";
import { AppModalsHost } from "./src/components/modals/AppModalsHost";
import { ClientOnboardingWizardModal } from "./src/components/modals/ClientOnboardingWizardModal";
import { StatementImportModal } from "./src/components/modals/StatementImportModal";
import {
  AiResearchResult,
  AuthUser,
  decryptPayload,
  encryptPayload,
  AiProviderState,
  getAdvisorProfile,
  createBackendMarketClient,
  createStatementImportClient,
  loadServerClientIdentities,
  changeClientIdentityLink,
  requestPortfolioEventSharing,
  requestAdvisorPortfolioReminders,
  requestScheduledMeetings,
  requestPortfolioComparison,
  createLegacyBackupClient,
  getAiProviderStatus,
  loginAdvisor,
  loginWithGoogle,
  linkGoogleIdentity,
  logoutAdvisor,
  pullPayload,
  pushPayload,
  requestAiResearch,
  refreshAdvisorToken,
} from "./src/services/secureSync";
import {
  buildOwnerId,
  isPinLocked,
  recordPinFailure,
  clearPinFailures,
  pinLockDelayMs,
} from "./src/services/pinCrypto";
import { prepareLegacyBackup } from "./src/services/legacyBackupMigration";
import { LegacyBackupRecoveryForm } from "./src/components/LegacyBackupRecoveryForm";
import { GoogleSignInButton } from "./src/components/auth/GoogleSignInButton";
import { buildAppTheme, styles, ThemeMode } from "./src/theme";
import { SyncBadge } from "./src/components/SyncBadge";
import { analyzeClientPortfolioLocally, ClientAiRecommendation } from "./src/services/aiAdvisor";
import { selectPublicQuery } from "./backend/aiPublicQuery";
import { getOnlineStatus, useNetworkStatus } from "./src/services/network";
import { exportClientPdfReport } from "./src/services/pdfReport";
import { initializeRevenueCat, checkProStatus, getOfferings, purchasePackage, restorePurchases } from "./src/services/revenueCat";
import { PaywallScreen } from "./src/screens/PaywallScreen";
import {
  ClientsScreen,
  PortfoliosScreen,
  ToolsScreen,
  WorkspaceScreen,
  SettingsScreen,
  AiResearchScreen,
} from "./src/screens";
import { PortfolioManagerSection } from "./src/components/PortfolioManagerSection";
import { getClientAvatar } from "./src/services/avatars";
import { AssetAllocationBar } from "./src/components/AssetAllocationBar";
import { storageService } from "./src/platform/storage";
import { snapshotStore } from "./src/services/clientInsights";
import { aiTelemetry } from "./src/services/aiGateway/telemetry";
import { clearIngestionMemory } from "./src/services/v4/ingestion/ingestionPipeline";
import { clearReconciliationMemory } from "./src/services/v4/reconciliation/reconciliationEngine";
import { localAuth } from "./src/platform/auth";
import { BillingPackage } from "./src/platform/billing";
import { GlobalStyleInjector } from "./src/components/GlobalStyleInjector";
import { LiveMarketTicker } from "./src/components/LiveMarketTicker";
import { GlobalStatusBar } from "./src/components/GlobalStatusBar";
import { ScreenTransition } from "./src/components/ScreenTransition";
import { dataQualityEngine, DataQualitySummary } from "./src/services/dataQuality";
import { CurrencyCode, CURRENCY_REGISTRY, loadCurrencyPreference, saveCurrencyPreference } from "./src/services/currency";
import {
  calculateCashFlow,
  calculateGoalPlanner,
  calculateRetirement,
  calculateSip,
} from "./src/services/calculators";
import { VISIBLE_TABS, MOBILE_TABS } from "./src/navigation/tabs";
import {
  Channel,
  Category,
  Priority,
  FilterMode,
  BroadcastChannel,
  CashFlowFrequency,
  CashFlowMode,
  SipFrequency,
  CalculatorTab,
  AppTab,
  AboutSheet,
  GoalType,
  GoalPriority,
  Goal,
  GoalDraft,
  AdvisorMessage,
  AdvisorMessageDraft,
  VaultDocument,
  VaultDocumentDraft,
  ConnectedAccount,
  PortfolioHolding,
  Client,
  ClientDraft,
  HoldingDraft,
  CloudSettings,
  AuthSession,
  CATEGORY_OPTIONS,
  ASSET_CLASS_OPTIONS,
  CATEGORY_FILTER_OPTIONS,
  PRIORITY_OPTIONS,
  CHANNEL_OPTIONS,
  BROADCAST_CHANNEL_OPTIONS,
  CASH_FLOW_FREQUENCIES,
  CASH_FLOW_MODES,
  SIP_FREQUENCIES,
  CALCULATOR_TABS,
  GOAL_TYPE_OPTIONS,
  GOAL_PRIORITY_OPTIONS,
  emptyDraft,
  emptyHoldingDraft,
  defaultMessage,
} from "./src/types/wealth";
import {
  CLIENTS_QUARANTINE_KEY,
  ClientRosterStorageError,
  loadAndMigrateClients,
  persistMigratedClients,
  protectedRestoreStorage,
  restoreUnreadableRoster,
} from "./src/services/clientStorageMigration";
import { ConfirmModal } from "./src/components/modals/ConfirmModal";
import { filterSyntheticClients } from "./src/services/syntheticClients";

const PIN_KEY = "asset_array_pin";
const CLIENTS_KEY = "asset_array_clients";
const BIOMETRIC_KEY = "asset_array_biometric";
const CLOUD_SETTINGS_KEY = "asset_array_cloud_settings";
const AUTH_SESSION_KEY = "asset_array_auth_session";
const MARKET_MESSAGE_KEY = "asset_array_market_message";
const DARK_MODE_KEY = "asset_array_dark_mode";
const THEME_MODE_KEY = "asset_array_theme_mode";
const HAPTICS_KEY = "asset_array_haptics";
const APP_VERSION = "3.3.1";
const SUPPORT_EMAIL = "support@assetarray.app";
const BUG_REPORT_EMAIL = "bugs@assetarray.app";
const GOALS_KEY = "asset_array_goals";
const ADVISOR_MESSAGES_KEY = "asset_array_advisor_messages";
const VAULT_DOCUMENTS_KEY = "asset_array_vault_documents";


const emptyCloudSettings: CloudSettings = {
  endpoint: DEFAULT_BACKEND_ENDPOINT,
  ownerName: "",
  authUsername: "",
};

const emptyGoalDraft: GoalDraft = {
  title: "",
  goalType: "Wealth",
  targetAmount: "",
  currentAmount: "",
  targetYear: `${new Date().getFullYear() + 5}`,
  monthlyContribution: "",
  priority: "Core",
};

const emptyAdvisorMessageDraft: AdvisorMessageDraft = {
  clientName: "",
  title: "",
  body: "",
};

const emptyVaultDocumentDraft: VaultDocumentDraft = {
  clientName: "",
  fileName: "",
  category: "Report",
};

const emptyConnectedAccounts: ConnectedAccount[] = [];

import {
  todayISO,
  formatDate,
  formatReminderDate,
  isReminderDue,
  numericValue,
  currencyDisplay,
  compactText,
  parseStoredJson,
  personalizedClientMessage,
  clientInsightList,
  buildClientFromDraft,
  buildDraftFromClient,
  buildHoldingFromDraft,
  buildHoldingDraftFromHolding,
} from "./src/services/wealthHelpers";

const BACKUP_REVISION_KEY = "asset_array_backup_revision";
const RESTORE_JOURNAL_KEY = "asset_array_restore_journal";
const workspaceProtectedKeys = (scope: string) => [
  CLIENTS_KEY, MARKET_MESSAGE_KEY, GOALS_KEY, ADVISOR_MESSAGES_KEY, VAULT_DOCUMENTS_KEY,
].map((key) => scopedCacheKey(key, scope));

async function persistClients(clients: Client[], scope: string) {
  // Synthetic aggregates must never be written into the roster store.
  await persistMigratedClients(clients, scope);
}

async function persistDarkMode(value: boolean) {
  await storageService.setSecureItem(DARK_MODE_KEY, JSON.stringify(value));
}

async function persistHaptics(value: boolean) {
  await storageService.setSecureItem(HAPTICS_KEY, JSON.stringify(value));
}

async function persistCloudSettings(value: CloudSettings) {
  await storageService.setSecureItem(CLOUD_SETTINGS_KEY, JSON.stringify(value));
}

let authSessionWrites = Promise.resolve();
function persistAuthSession(value: AuthSession | null) {
  const write = authSessionWrites.catch(() => undefined).then(async () => {
    if (!value) {
      await storageService.removeSecureItem(AUTH_SESSION_KEY);
      return;
    }
    await storageService.setSecureItem(AUTH_SESSION_KEY, await wrapWorkspaceValue(AUTH_SESSION_KEY, JSON.stringify(value)));
  });
  authSessionWrites = write;
  return write;
}

async function persistGoals(goals: Goal[], scope: string) {
  await writeWorkspaceValue(scopedCacheKey(GOALS_KEY, scope), JSON.stringify(goals));
}

async function persistAdvisorMessages(messages: AdvisorMessage[], scope: string) {
  await writeWorkspaceValue(scopedCacheKey(ADVISOR_MESSAGES_KEY, scope), JSON.stringify(messages));
}

async function persistVaultDocuments(documents: VaultDocument[], scope: string) {
  await writeWorkspaceValue(scopedCacheKey(VAULT_DOCUMENTS_KEY, scope), JSON.stringify(documents));
}

function scheduleWorkspaceSave(save: () => Promise<void>, settle: (failed: boolean) => void) {
  let active = true;
  const timeout = setTimeout(() => {
    void save().then(() => { if (active) settle(false); }, () => { if (active) settle(true); });
  }, 800);
  return () => { active = false; clearTimeout(timeout); };
}

function isValidBackendEndpoint(value: string) {
  try {
    normalizeBackendEndpoint(value);
    return true;
  } catch {
    return false;
  }
}

const VALID_APP_TABS: readonly AppTab[] = [
  "Dashboard",
  "Clients",
  "Portfolios",
  "Tools",
  "Workspace",
  "Settings",
  "AI Research",
];

function parseTabFromLocation(): AppTab {
  if (Platform.OS !== "web" || typeof window === "undefined") return "Dashboard";
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("tab");
    if (!raw) return "Dashboard";
    const normalized = raw.trim().toLowerCase();
    const matched = VALID_APP_TABS.find(
      (tab) => tab.toLowerCase() === normalized || tab.toLowerCase().replace(/\s+/g, "-") === normalized
    );
    return matched ?? "Dashboard";
  } catch {
    return "Dashboard";
  }
}

function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  const neutralized = /^(?:[\s\t\r\n]*[=+\-@]|[\t\r\n])/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function AppContent() {
  const systemColorScheme = useColorScheme();
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isDesktop = windowWidth >= 1024;
  const [isReady, setIsReady] = useState(false);
  const [deskPinVerifier, setDeskPinVerifier] = useState<DeskPinVerifier | null>(null);
  const [pinConfirmation, setPinConfirmation] = useState("");
  const [deskPinError, setDeskPinError] = useState("");
  const [isSavingDeskPin, setIsSavingDeskPin] = useState(false);
  const resetDeskLockScope = useRef<string | null>(null);
  const [darkModeEnabled, setDarkModeEnabled] = useState(systemColorScheme === "dark");
  const [themeMode, setThemeMode] = useState<ThemeMode>(systemColorScheme === "dark" ? "dark" : "light");
  const [hapticsEnabled, setHapticsEnabledState] = useState(true);
  const [pinInput, setPinInput] = useState("");
  const [pinSetup, setPinSetup] = useState("");
  const [isUnlocked, setIsUnlocked] = useState(false);
  const biometricEnabled = deskPinVerifier?.biometricEnabled ?? false;
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [selectedClientIds, setSelectedClientIds] = useState<string[]>([]);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    action: () => void;
  } | null>(null);
  const [editorMode, setEditorMode] = useState<"add" | "edit">("add");
  const [draft, setDraft] = useState<ClientDraft>(emptyDraft);
  const [marketMessage, setMarketMessage] = useState(defaultMessage);
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"All" | Category>("All");
  const [filterMode, setFilterMode] = useState<FilterMode>("All");
  const [cloudSettings, setCloudSettings] = useState<CloudSettings>(emptyCloudSettings);
  const [syncState, setSyncState] = useState("Offline only");
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [aboutSheet, setAboutSheet] = useState<AboutSheet | null>(null);
  const [cacheScope, setCacheScope] = useState(OFFLINE_CACHE_SCOPE);
  const [rosterSaveRetry, setRosterSaveRetry] = useState(0);
  const [workspaceSaveErrors, setWorkspaceSaveErrors] = useState<string[]>([]);
  const [isOpeningWorkspace, setIsOpeningWorkspace] = useState(false);
  const loadedWorkspaceScope = useRef<string | null>(null);
  const [rosterIssue, setRosterIssue] = useState<ClientRosterStorageError | null>(null);
  const [recoveryPassphrase, setRecoveryPassphrase] = useState("");
  const [isRetryingRoster, setIsRetryingRoster] = useState(false);
  const accountGeneration = useRef(0);
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [authPassword, setAuthPassword] = useState("");
  const [showAuthPassword, setShowAuthPassword] = useState(false);
  const [authErrorMessage, setAuthErrorMessage] = useState<string | null>(null);
  const [showAdvancedServerConfig, setShowAdvancedServerConfig] = useState(false);
  const [authState, setAuthState] = useState("Not connected");
  const [isAuthChecking, setIsAuthChecking] = useState(false);
  const [finnhubConfigured, setFinnhubConfigured] = useState<boolean | undefined>(undefined);
  const [aiProviderStatus, setAiProviderStatus] = useState<Record<string, AiProviderState> | null>(null);
  const [aiResearchQuery, setAiResearchQuery] = useState("");
  const [aiResearchResult, setAiResearchResult] = useState<AiResearchResult | null>(null);
  const [aiResearchState, setAiResearchState] = useState("Ready");
  const [isAiResearchLoading, setIsAiResearchLoading] = useState(false);
  const [isMarketRefreshing, setIsMarketRefreshing] = useState(false);
  const [selectedAiClient, setSelectedAiClient] = useState<Client | null>(null);
  const [clientAiRecommendation, setClientAiRecommendation] = useState<ClientAiRecommendation | null>(null);
  const [isAiCopilotOpen, setIsAiCopilotOpen] = useState(false);
  const [isDocumentVaultOpen, setIsDocumentVaultOpen] = useState(false);
  const [activeCurrency, setActiveCurrency] = useState<CurrencyCode>("INR");
  const [isOnboardingWizardOpen, setIsOnboardingWizardOpen] = useState(false);
  const [isQuickStatementImportOpen, setIsQuickStatementImportOpen] = useState(false);
  const [lockedDueToInactivity, setLockedDueToInactivity] = useState(false);
  const [portalClientId, setPortalClientId] = useState<string | null>(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return null;
    try {
      const searchParams = new URLSearchParams(window.location.search);
      let p = searchParams.get("portal") || searchParams.get("clientId");
      if (!p && window.location.hash) {
        const hashStr = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
        const hashParams = new URLSearchParams(hashStr.includes("?") ? hashStr.split("?")[1] : hashStr);
        p = hashParams.get("portal") || hashParams.get("clientId");
      }
      if (!p && window.location.pathname.includes("/portal/")) {
        const match = window.location.pathname.match(/\/portal\/(?:investor-)?([a-zA-Z0-9_-]+)/);
        if (match) p = match[1];
      }
      return p;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    void loadCurrencyPreference().then((c) => setActiveCurrency(c));
  }, []);

  // 15-Minute Institutional Inactivity Auto-Lock
  useEffect(() => {
    if (!isUnlocked || !authSession) return;
    const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
    let timer: any = null;

    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setLockedDueToInactivity(true);
        setIsUnlocked(false);
      }, INACTIVITY_TIMEOUT_MS);
    };

    resetTimer();

    if (Platform.OS === "web" && typeof window !== "undefined") {
      const events = ["mousemove", "mousedown", "keydown", "scroll", "touchstart"];
      events.forEach((evt) => window.addEventListener(evt, resetTimer, { passive: true }));
      return () => {
        if (timer) clearTimeout(timer);
        events.forEach((evt) => window.removeEventListener(evt, resetTimer));
      };
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [isUnlocked, authSession]);


  const cycleCurrency = () => {
    const list: CurrencyCode[] = ["INR", "USD", "EUR", "GBP", "AED", "SGD"];
    const nextIdx = (list.indexOf(activeCurrency) + 1) % list.length;
    const nextCurr = list[nextIdx];
    setActiveCurrency(nextCurr);
    void saveCurrencyPreference(nextCurr);
  };

  const [isPro, setIsPro] = useState(false);
  const [isPaywallVisible, setIsPaywallVisible] = useState(false);
  const [revenueCatPackages, setRevenueCatPackages] = useState<BillingPackage[]>([]);
  const [isPaywallLoading, setIsPaywallLoading] = useState(false);
  const [isPortfolioModalOpen, setIsPortfolioModalOpen] = useState(false);
  const [portfolioMode, setPortfolioMode] = useState<"add" | "edit">("add");
  const [holdingDraft, setHoldingDraft] = useState<HoldingDraft>(emptyHoldingDraft);
  const [editingHoldingId, setEditingHoldingId] = useState<string | null>(null);
  const [isBroadcastModalOpen, setIsBroadcastModalOpen] = useState(false);
  const [broadcastMessage, setBroadcastMessage] = useState(defaultMessage);
  const [broadcastChannel, setBroadcastChannel] =
    useState<BroadcastChannel>("Preferred");
  const [cashFlowAmount, setCashFlowAmount] = useState("");
  const [cashFlowRate, setCashFlowRate] = useState("");
  const [cashFlowYears, setCashFlowYears] = useState("1");
  const [cashFlowFrequency, setCashFlowFrequency] =
    useState<CashFlowFrequency>("Monthly");
  const [cashFlowMode, setCashFlowMode] = useState<CashFlowMode>("Payout");
  const [activeCalculator, setActiveCalculator] =
    useState<CalculatorTab>("Cash Flow");
  const [sipAmount, setSipAmount] = useState("");
  const [sipRate, setSipRate] = useState("");
  const [sipYears, setSipYears] = useState("5");
  const [sipFrequency, setSipFrequency] = useState<SipFrequency>("Monthly");
  const [goalTargetAmount, setGoalTargetAmount] = useState("");
  const [goalExpectedReturn, setGoalExpectedReturn] = useState("");
  const [goalYears, setGoalYears] = useState("5");
  const [retirementMonthlyExpense, setRetirementMonthlyExpense] = useState("");
  const [retirementInflation, setRetirementInflation] = useState("6");
  const [retirementReturn, setRetirementReturn] = useState("12");
  const [retirementYearsToRetire, setRetirementYearsToRetire] = useState("15");
  const [retirementYearsAfterRetire, setRetirementYearsAfterRetire] =
    useState("25");
  const [marketResearchNotes, setMarketResearchNotes] = useState("");
  const [activeTab, setActiveTab] = useState<AppTab>(() => parseTabFromLocation());
  const [portfolioActiveModal, setPortfolioActiveModal] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: "info" | "success" | "error";
    title: string;
    message: string;
  } | null>(null);
  const skipNextUrlSync = useRef(false);
  const hasSyncedInitialTab = useRef(false);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [goalDraft, setGoalDraft] = useState<GoalDraft>(emptyGoalDraft);
  const [advisorMessages, setAdvisorMessages] = useState<AdvisorMessage[]>([]);
  const [advisorMessageDraft, setAdvisorMessageDraft] =
    useState<AdvisorMessageDraft>(emptyAdvisorMessageDraft);
  const [vaultDocuments, setVaultDocuments] = useState<VaultDocument[]>([]);
  const [vaultDocumentDraft, setVaultDocumentDraft] =
    useState<VaultDocumentDraft>(emptyVaultDocumentDraft);
  const [connectedAccounts] = useState<ConnectedAccount[]>(emptyConnectedAccounts);
  const [dataQualityReport, setDataQualityReport] = useState<DataQualitySummary | null>(null);

  useEffect(() => {
    let isMounted = true;
    void dataQualityEngine.evaluateDataQuality(clients, goals).then((res) => {
      if (isMounted) setDataQualityReport(res);
    });
    return () => {
      isMounted = false;
    };
  }, [clients, goals]);

  const theme = useMemo(
    () => buildAppTheme(themeMode),
    [themeMode]
  );

  const cycleTheme = () => {
    const modes: ThemeMode[] = ["dark", "terminal", "light"];
    const nextIdx = (modes.indexOf(themeMode) + 1) % modes.length;
    const nextMode = modes[nextIdx];
    setThemeMode(nextMode);
    setDarkModeEnabled(nextMode !== "light");
    void saveThemePreference(nextMode);
  };

  const isCompactPageHeader = windowWidth < 420;
  const contentBottomPadding = isDesktop ? 32 : Math.max(insets.bottom, 16) + 120;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        // Do not force tab to Clients; allow Command Palette listener to open palette anywhere
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setIsBroadcastModalOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setIsDocumentVaultOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setIsUnlocked(false);
      } else if (e.key === "Escape") {
        if (pendingConfirmRef.current) {
          setPendingConfirm(null);
          return;
        }
        closeEditor();
        setIsBroadcastModalOpen(false);
        setIsSyncModalOpen(false);
        closeHoldingModal();
        setIsDocumentVaultOpen(false);
        setAboutSheet(null);
        setActionFeedback(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const handlePopState = () => {
      skipNextUrlSync.current = true;
      setPortfolioActiveModal(null);
      setActiveTab(parseTabFromLocation());
      try {
        const searchParams = new URLSearchParams(window.location.search);
        let p = searchParams.get("portal") || searchParams.get("clientId");
        if (!p && window.location.hash) {
          const hashStr = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
          const hashParams = new URLSearchParams(hashStr.includes("?") ? hashStr.split("?")[1] : hashStr);
          p = hashParams.get("portal") || hashParams.get("clientId");
        }
        if (!p && window.location.pathname.includes("/portal/")) {
          const match = window.location.pathname.match(/\/portal\/(?:investor-)?([a-zA-Z0-9_-]+)/);
          if (match) p = match[1];
        }
        setPortalClientId(p);
      } catch {
        // Ignore malformed URL on popstate
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (activeTab !== "Portfolios" && portfolioActiveModal !== null) {
      setPortfolioActiveModal(null);
    }
  }, [activeTab, portfolioActiveModal]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || !window.history) return;
    if (portalClientId) return;
    if (skipNextUrlSync.current) {
      skipNextUrlSync.current = false;
      return;
    }
    try {
      const url = new URL(window.location.href);
      const currentParam = url.searchParams.get("tab");
      if (!hasSyncedInitialTab.current) {
        hasSyncedInitialTab.current = true;
        if (!currentParam && activeTab === "Dashboard") return;
        if (currentParam === activeTab) return;
        url.searchParams.set("tab", activeTab);
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
        return;
      }
      if (currentParam === activeTab) return;
      url.searchParams.set("tab", activeTab);
      window.history.pushState({ tab: activeTab }, "", url.pathname + url.search + url.hash);
    } catch {
      // Ignore history API errors
    }
  }, [activeTab, portalClientId]);

  async function loadAccountCache(scope: string) {
    const generation = accountGeneration.current;
    const journalKey = scopedCacheKey(RESTORE_JOURNAL_KEY, scope);
    const protectedKeys = workspaceProtectedKeys(scope);
    await recoverInterruptedRestore(protectedRestoreStorage(journalKey, protectedKeys), journalKey,
      [...protectedKeys, scopedCacheKey(BACKUP_REVISION_KEY, scope)]);
    const [roster, savedGoals, messages, documents, market] = await Promise.all([
      loadAndMigrateClients(scope).catch((error: unknown) => {
        if (error instanceof ClientRosterStorageError) return error;
        throw error;
      }),
      readWorkspaceRecords<Goal>(scopedCacheKey(GOALS_KEY, scope)),
      readWorkspaceRecords<AdvisorMessage>(scopedCacheKey(ADVISOR_MESSAGES_KEY, scope)),
      readWorkspaceRecords<VaultDocument>(scopedCacheKey(VAULT_DOCUMENTS_KEY, scope)),
      readAndProtectWorkspaceValue(scopedCacheKey(MARKET_MESSAGE_KEY, scope), value => value, ""),
    ]);
    if (generation !== accountGeneration.current) {
      throw new Error("The active account changed while reading its cache.");
    }
    setSelectedClientId(null);
    setSelectedClientIds([]);
    setRosterIssue(roster instanceof ClientRosterStorageError ? roster : null);
    setClients(roster instanceof ClientRosterStorageError ? [] : roster.clients.map(client => ({ ...client, avatarUrl: getClientAvatar(client) })));
    setGoals(savedGoals);
    setAdvisorMessages(messages);
    setVaultDocuments(documents);
    setMarketMessage(market);
    setBroadcastMessage(market);
    setMarketResearchNotes("");
    setAiResearchQuery("");
    setAiResearchResult(null);
    setAiResearchState("Ready");
    setIsAiResearchLoading(false);
    setSelectedAiClient(null);
    setClientAiRecommendation(null);
    setAdvisorMessageDraft(emptyAdvisorMessageDraft);
    setVaultDocumentDraft(emptyVaultDocumentDraft);
    loadedWorkspaceScope.current = scope;
  }

  function clearAccountView() {
    accountGeneration.current += 1;
    loadedWorkspaceScope.current = null;
    setIsOpeningWorkspace(false);
    setWorkspaceSaveErrors([]);
    setIsUnlocked(false);
    setDeskPinVerifier(null);
    setDeskPinError("");
    setPinSetup("");
    setPinConfirmation("");
    setPinInput("");
    setSelectedClientId(null);
    setSelectedClientIds([]);
    setClients([]);
    setRosterIssue(null);
    setRecoveryPassphrase("");
    setPendingConfirm(null);
    setIsSyncing(false);
    setGoals([]);
    setAdvisorMessages([]);
    setVaultDocuments([]);
    setMarketMessage("");
    setBroadcastMessage("");
    setMarketResearchNotes("");
    setAiResearchQuery("");
    setAiResearchResult(null);
    setAiResearchState("Ready");
    setIsAiResearchLoading(false);
    setSelectedAiClient(null);
    setClientAiRecommendation(null);
    setAdvisorMessageDraft(emptyAdvisorMessageDraft);
    setVaultDocumentDraft(emptyVaultDocumentDraft);
    setIsEditorOpen(false);
    setDraft(emptyDraft);
    setIsSyncModalOpen(false);
    setAboutSheet(null);
    setIsPortfolioModalOpen(false);
    setHoldingDraft(emptyHoldingDraft);
    setEditingHoldingId(null);
    setIsBroadcastModalOpen(false);
    setIsAiCopilotOpen(false);
    setIsDocumentVaultOpen(false);
    setIsOnboardingWizardOpen(false);
    setIsQuickStatementImportOpen(false);
    setIsPaywallVisible(false);
    setPortfolioActiveModal(null);
    setActionFeedback(null);
    setCacheScope(OFFLINE_CACHE_SCOPE);
  }

  useEffect(() => {
    async function load() {
      try {
        await Font.loadAsync(Ionicons.font);
      } catch (fontErr) {
        console.warn("Ionicons font load notice:", fontErr);
      }
      try {
        const [
          rawCloudSettings,
          rawDarkMode,
          rawAuthSession,
          rawHaptics,
          rawThemeMode,
        ] = await Promise.all([
          storageService.getSecureItem(CLOUD_SETTINGS_KEY),
          storageService.getSecureItem(DARK_MODE_KEY),
          storageService.getSecureItem(AUTH_SESSION_KEY),
          storageService.getSecureItem(HAPTICS_KEY),
          storageService.getSecureItem(THEME_MODE_KEY),
        ]);

        // Device-wide PINs from earlier builds cannot be assigned to an account.
        await storageService.removeSecureItem(PIN_KEY).catch(() => undefined);
        const loadedCloudSettings = parseStoredJson(rawCloudSettings, emptyCloudSettings);
        let resetUnapprovedEndpoint = false;
        try {
          loadedCloudSettings.endpoint = normalizeBackendEndpoint(loadedCloudSettings.endpoint || "");
        } catch {
          loadedCloudSettings.endpoint = DEFAULT_BACKEND_ENDPOINT;
          resetUnapprovedEndpoint = true;
        }
        if (loadedCloudSettings.authUsername === "admin") {
          loadedCloudSettings.authUsername = "";
        }
        setCloudSettings(loadedCloudSettings);

        const isDark = parseStoredJson(rawDarkMode, true);
        setDarkModeEnabled(isDark);
        if (rawThemeMode === "terminal" || rawThemeMode === "dark" || rawThemeMode === "light") {
          setThemeMode(rawThemeMode);
        } else {
          setThemeMode(isDark ? "dark" : "light");
        }
        const nextHapticsEnabled = parseStoredJson(rawHaptics, true);
        setHapticsEnabledState(nextHapticsEnabled);
        setHapticsEnabled(nextHapticsEnabled);
        let parsedSession = parseStoredJson<AuthSession | null>(
          await unwrapWorkspaceValue(AUTH_SESSION_KEY, rawAuthSession).catch(() => null), null,
        );
        if (rawAuthSession && !parsedSession) await persistAuthSession(null).catch(() => undefined);
        if (parsedSession && !resetUnapprovedEndpoint) {
          try {
            const savedScope = accountCacheScope(loadedCloudSettings.endpoint, parsedSession.user);
            if (parsedSession.expiresAt <= Date.now() + 15_000) {
              const refreshed = await refreshAdvisorToken({
                endpoint: loadedCloudSettings.endpoint, refreshToken: parsedSession.refreshToken,
              });
              if (accountCacheScope(loadedCloudSettings.endpoint, refreshed.user) !== savedScope) {
                throw new Error("Refreshed session identity changed.");
              }
              parsedSession = {
                user: refreshed.user,
                accessToken: refreshed.accessToken,
                refreshToken: refreshed.refreshToken,
                expiresAt: Date.now() + refreshed.expiresIn * 1000,
              };
              await persistAuthSession(parsedSession);
            }
            const profile = await getAdvisorProfile({
              endpoint: loadedCloudSettings.endpoint, accessToken: parsedSession.accessToken,
            });
            const verifiedScope = accountCacheScope(loadedCloudSettings.endpoint, profile.user);
            if (verifiedScope !== savedScope) {
              throw new Error("Saved session identity changed.");
            }
            const verifier = await readDeskLock(verifiedScope);
            if (!verifier) throw new Error("Sign in again to enroll a desk PIN.");
            if (rawAuthSession && !isProtectedWorkspaceValue(rawAuthSession)) await persistAuthSession(parsedSession);
            setCacheScope(verifiedScope);
            setDeskPinVerifier(verifier);
          } catch (error) {
            if (error instanceof ClientRosterStorageError) setAuthErrorMessage(error.message);
            await persistAuthSession(null).catch(() => undefined);
            parsedSession = null;
          }
        }
        if (parsedSession && resetUnapprovedEndpoint) {
          await persistAuthSession(null);
          setAuthSession(null);
          setAuthState("Session cleared because the saved backend endpoint is not approved. Sign in again.");
          setIsUnlocked(false);
        } else if (parsedSession) {
          setAuthSession(parsedSession);
          setIsUnlocked(false);
          setAuthState(`Connected as ${parsedSession.user.username}`);
        } else {
          setAuthSession(null);
          setAuthState("Not connected");
        }
      } catch (error) {
        setAuthErrorMessage(error instanceof ClientRosterStorageError
          ? error.message
          : "The saved workspace could not be opened. Check browser storage and try signing in again.");
        setDeskPinVerifier(null);
            setClients([]);
        setCloudSettings(emptyCloudSettings);
        setHapticsEnabledState(true);
        setHapticsEnabled(true);
        setGoals([]);
        setAdvisorMessages([]);
        setVaultDocuments([]);
        setAuthSession(null);
        setAuthState("Not connected");
      } finally {
        const hardware = await localAuth.hasHardwareAsync().catch(() => false);
        const enrolled = await localAuth.isEnrolledAsync().catch(() => false);
        setBiometricAvailable(hardware && enrolled);

        await initializeRevenueCat();
        const proStatus = await checkProStatus();
        setIsPro(proStatus);
        const pkgs = await getOfferings();
        setRevenueCatPackages(pkgs);

        await Font.loadAsync(Ionicons.font).catch(() => {});
        setIsReady(true);
      }
    }
    

    void load();
  }, []);

  // Debounced persistence: local state updates immediately, storage writes
  // fire after state settles (800ms), avoiding a write per keystroke/tick.
  const updateWorkspaceSaveStatus = useCallback((field: string, failed: boolean) => {
    setWorkspaceSaveErrors(current => {
      if (failed) return current.includes(field) ? current : [...current, field];
      return current.includes(field) ? current.filter(value => value !== field) : current;
    });
  }, []);

  useEffect(() => {
    if (!isReady || !isUnlocked || isSyncing || rosterIssue) return;
    return scheduleWorkspaceSave(() => persistClients(clients, cacheScope),
      failed => updateWorkspaceSaveStatus("client roster", failed));
  }, [clients, isReady, isUnlocked, cacheScope, isSyncing, rosterSaveRetry, rosterIssue, updateWorkspaceSaveStatus]);

  useEffect(() => {
    if (!isReady || !isUnlocked || isSyncing || rosterIssue) return;
    return scheduleWorkspaceSave(() => writeWorkspaceValue(scopedCacheKey(MARKET_MESSAGE_KEY, cacheScope), marketMessage),
      failed => updateWorkspaceSaveStatus("market message", failed));
  }, [isReady, isUnlocked, marketMessage, cacheScope, isSyncing, rosterIssue, rosterSaveRetry, updateWorkspaceSaveStatus]);

  useEffect(() => {
    if (!isReady || !isUnlocked || isSyncing || rosterIssue) return;
    return scheduleWorkspaceSave(() => persistGoals(goals, cacheScope),
      failed => updateWorkspaceSaveStatus("goals", failed));
  }, [goals, isReady, isUnlocked, cacheScope, isSyncing, rosterIssue, rosterSaveRetry, updateWorkspaceSaveStatus]);

  useEffect(() => {
    if (!isReady || !isUnlocked || isSyncing || rosterIssue) return;
    return scheduleWorkspaceSave(() => persistAdvisorMessages(advisorMessages, cacheScope),
      failed => updateWorkspaceSaveStatus("advisor messages", failed));
  }, [advisorMessages, isReady, isUnlocked, cacheScope, isSyncing, rosterIssue, rosterSaveRetry, updateWorkspaceSaveStatus]);

  useEffect(() => {
    if (!isReady || !isUnlocked || isSyncing || rosterIssue) return;
    return scheduleWorkspaceSave(() => persistVaultDocuments(vaultDocuments, cacheScope),
      failed => updateWorkspaceSaveStatus("document references", failed));
  }, [vaultDocuments, isReady, isUnlocked, cacheScope, isSyncing, rosterIssue, rosterSaveRetry, updateWorkspaceSaveStatus]);

  useEffect(() => {
    setSelectedClientIds((current) =>
      current.filter((clientId) => clients.some((client) => client.id === clientId))
    );
  }, [clients]);

  useEffect(() => {
    let current = true;
    async function verifySession() {
      if (!isReady || !isUnlocked || !authSession || !cloudSettings.endpoint.trim()) {
        return;
      }

      setIsAuthChecking(true);
      try {
        const accessToken =
          authSession.expiresAt > Date.now() + 15_000
            ? authSession.accessToken
            : await refreshAccessTokenIfNeeded();

        if (!accessToken) {
          setAuthState("Session expired");
          return;
        }

        const profile = await getAdvisorProfile({
          endpoint: cloudSettings.endpoint,
          accessToken,
        });
        if (!current) return;
        setAuthState(`Connected as ${profile.user.username}`);
        setAuthSession(session => session?.user.id === profile.user.id && session.user.googleLinked !== profile.user.googleLinked
          ? { ...session, user: { ...session.user, googleLinked: profile.user.googleLinked } } : session);
        void createBackendMarketClient({ endpoint: cloudSettings.endpoint, accessToken }).status()
          .then(configured => { if (current) setFinnhubConfigured(configured); })
          .catch(() => { if (current) setFinnhubConfigured(undefined); });
        try {
          const providers = await getAiProviderStatus({
            endpoint: cloudSettings.endpoint,
            accessToken,
          });
          if (current) setAiProviderStatus(providers);
        } catch {
          if (current) setAiProviderStatus(null);
        }
      } catch {
        const refreshed = await refreshAccessTokenIfNeeded();
        if (refreshed) {
          setAuthState(`Connected as ${authSession.user.username}`);
        } else {
          setAuthState("Session expired");
        }
      } finally {
        setIsAuthChecking(false);
      }
    }

    setFinnhubConfigured(undefined);
    void verifySession();
    return () => { current = false; };
  }, [authSession?.accessToken, cloudSettings.endpoint, isReady, isUnlocked]);

  const selectedClient = useMemo(
    () => clients.find((client) => client.id === selectedClientId) ?? null,
    [clients, selectedClientId]
  );

  const filteredClients = useMemo(() => {
    return clients.filter((client) => {
      const matchesSearch =
        !searchQuery.trim() ||
        [client.name, client.email, client.phone, client.city, client.riskProfile]
          .join(" ")
          .toLowerCase()
          .includes(searchQuery.trim().toLowerCase());

      const matchesCategory =
        categoryFilter === "All" || client.category === categoryFilter;

      const matchesMode =
        filterMode === "All" ||
        (filterMode === "Due" && isReminderDue(client.reminderDate)) ||
        (filterMode === "High Priority" && client.priority === "High");

      return matchesSearch && matchesCategory && matchesMode;
    });
  }, [categoryFilter, clients, filterMode, searchQuery]);

  const dueClients = useMemo(
    () => clients.filter((client) => isReminderDue(client.reminderDate)),
    [clients]
  );

  const highPriorityClients = useMemo(
    () => clients.filter((client) => client.priority === "High"),
    [clients]
  );

  const portfolioStats = useMemo(() => {
  if (!selectedClient || !Array.isArray(selectedClient.portfolio)) {
    return {
      invested: 0,
      current: 0,
      holdings: 0,
    };
  }

  const invested = selectedClient.portfolio.reduce(
    (sum, holding) => sum + numericValue(holding.investedValue),
    0
  );

  const current = selectedClient.portfolio.reduce(
    (sum, holding) => sum + numericValue(holding.currentValue),
    0
  );

  return {
    invested,
    current,
    holdings: selectedClient.portfolio.length,
  };
  }, [selectedClient]);

  const unifiedPortfolioAnalytics = useMemo(() => {
    const holdings = clients.flatMap((client) =>
      (client.portfolio ?? []).map((holding) => {
        const assetClass = holding.assetClass ?? "Stocks";
        const invested = numericValue(holding.investedValue);
        const current = numericValue(holding.currentValue);
        const gainLoss = current - invested;
        const returnPct = invested > 0 ? (gainLoss / invested) * 100 : 0;

        return {
          ...holding,
          assetClass,
          clientId: client.id,
          clientName: client.name,
          invested,
          current,
          gainLoss,
          returnPct,
        };
      })
    );

    const totalInvested = holdings.reduce((sum, holding) => sum + holding.invested, 0);
    const totalCurrent = holdings.reduce((sum, holding) => sum + holding.current, 0);
    const totalGainLoss = totalCurrent - totalInvested;

    const allocation = ASSET_CLASS_OPTIONS.map((assetClass) => {
      const currentValue = holdings
        .filter((holding) => holding.assetClass === assetClass)
        .reduce((sum, holding) => sum + holding.current, 0);
      const investedValue = holdings
        .filter((holding) => holding.assetClass === assetClass)
        .reduce((sum, holding) => sum + holding.invested, 0);
      return {
        assetClass,
        currentValue,
        investedValue,
        weight: totalCurrent > 0 ? (currentValue / totalCurrent) * 100 : 0,
      };
    }).filter((item) => item.currentValue > 0 || item.investedValue > 0);

    const sortedByReturn = [...holdings].sort((a, b) => b.returnPct - a.returnPct);
    const topPerformers = sortedByReturn.slice(0, 3);
    const laggards = [...sortedByReturn].reverse().slice(0, 3);

    const clientSummaries = clients
      .map((client) => {
        const clientHoldings = holdings.filter((holding) => holding.clientId === client.id);
        const invested = clientHoldings.reduce((sum, holding) => sum + holding.invested, 0);
        const current = clientHoldings.reduce((sum, holding) => sum + holding.current, 0);
        return {
          clientId: client.id,
          clientName: client.name,
          category: client.category,
          invested,
          current,
          gainLoss: current - invested,
          holdings: clientHoldings.length,
        };
      })
      .filter((item) => item.holdings > 0)
      .sort((a, b) => b.current - a.current)
      .slice(0, 5);

    const riskFlags: string[] = [];
    const largestHolding = [...holdings].sort((a, b) => b.current - a.current)[0];
    if (largestHolding && totalCurrent > 0) {
      const concentration = (largestHolding.current / totalCurrent) * 100;
      if (concentration >= 35) {
        riskFlags.push(
          `${largestHolding.assetName} is concentrated at ${concentration.toFixed(1)}% of the tracked portfolio.`
        );
      }
    }
    const largestAssetClass = [...allocation].sort((a, b) => b.weight - a.weight)[0];
    if (largestAssetClass && largestAssetClass.weight >= 60) {
      riskFlags.push(
        `${largestAssetClass.assetClass} dominates allocation at ${largestAssetClass.weight.toFixed(1)}%.`
      );
    }
    const untrackedClients = clients.filter((client) => (client.portfolio ?? []).length === 0);
    if (untrackedClients.length) {
      riskFlags.push(
        `${untrackedClients.length} client${untrackedClients.length === 1 ? " has" : "s have"} no portfolio data yet.`
      );
    }
    if (!riskFlags.length) {
      riskFlags.push("No major allocation concentration flags detected in tracked data.");
    }

    return {
      holdings,
      totalInvested,
      totalCurrent,
      totalGainLoss,
      totalClientsTracked: clientSummaries.length,
      allocation,
      topPerformers,
      laggards,
      clientSummaries,
      riskFlags,
    };
  }, [clients]);

  const cashFlowResults = useMemo(
    () =>
      calculateCashFlow({
        principal: numericValue(cashFlowAmount),
        annualRate: numericValue(cashFlowRate),
        years: numericValue(cashFlowYears),
        frequency: cashFlowFrequency,
        mode: cashFlowMode,
      }),
    [
      cashFlowAmount,
      cashFlowFrequency,
      cashFlowMode,
      cashFlowRate,
      cashFlowYears,
    ]
  );

  const sipResults = useMemo(
    () =>
      calculateSip({
        installment: numericValue(sipAmount),
        annualRate: numericValue(sipRate),
        years: numericValue(sipYears),
        frequency: sipFrequency,
      }),
    [sipAmount, sipFrequency, sipRate, sipYears]
  );

  const goalPlannerResults = useMemo(
    () =>
      calculateGoalPlanner({
        targetAmount: numericValue(goalTargetAmount),
        expectedReturn: numericValue(goalExpectedReturn),
        years: numericValue(goalYears),
      }),
    [goalExpectedReturn, goalTargetAmount, goalYears]
  );

  const retirementResults = useMemo(
    () =>
      calculateRetirement({
        monthlyExpense: numericValue(retirementMonthlyExpense),
        inflation: numericValue(retirementInflation),
        returnRate: numericValue(retirementReturn),
        yearsToRetire: numericValue(retirementYearsToRetire),
        retirementYears: numericValue(retirementYearsAfterRetire),
      }),
    [
      retirementInflation,
      retirementMonthlyExpense,
      retirementReturn,
      retirementYearsAfterRetire,
      retirementYearsToRetire,
    ]
  );

  const activeResearchSummary = useMemo(
    () =>
      compactText(
        aiResearchResult?.summary || marketResearchNotes,
        marketMessage || "Markets remain selective and risk-managed positioning is preferred."
      ),
    [aiResearchResult?.summary, marketMessage, marketResearchNotes]
  );

  const selectedClientInsights = useMemo(
    () => (selectedClient ? clientInsightList(selectedClient) : []),
    [selectedClient]
  );

  const selectedClientMessageDraft = useMemo(() => {
    if (!selectedClient) {
      return "";
    }
    return personalizedClientMessage(selectedClient, activeResearchSummary);
  }, [activeResearchSummary, selectedClient]);

  const selectedClientReportDraft = useMemo(() => {
    if (!selectedClient) {
      return "";
    }
    return [
      `Client Report: ${selectedClient.name}`,
      `Category: ${selectedClient.category}`,
      `Risk Profile: ${selectedClient.riskProfile || "Not assigned"}`,
      `Location: ${selectedClient.city || "Not saved"}`,
      `Preferred Channel: ${selectedClient.preferredChannel}`,
      `Portfolio Allocation: ${selectedClient.allocation || "Not saved"}`,
      `Tracked Holdings: ${selectedClient.portfolio.length}`,
      `Next Reminder: ${formatReminderDate(selectedClient.reminderDate)}`,
      `Market View: ${activeResearchSummary}`,
      `Advisor Notes: ${selectedClient.notes || "No private notes added yet."}`,
    ].join("\n");
  }, [activeResearchSummary, selectedClient]);

  const goalCenterStats = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const rows = goals.map((goal) => {
      const target = numericValue(goal.targetAmount);
      const current = numericValue(goal.currentAmount);
      const progress = target > 0 ? Math.min((current / target) * 100, 100) : 0;
      const gap = Math.max(target - current, 0);
      const yearsLeft = Math.max(Number(goal.targetYear) - currentYear, 0);
      return {
        ...goal,
        progress,
        gap,
        yearsLeft,
      };
    });

    return {
      rows,
      totalTarget: rows.reduce((sum, goal) => sum + numericValue(goal.targetAmount), 0),
      totalCurrent: rows.reduce((sum, goal) => sum + numericValue(goal.currentAmount), 0),
      urgentGoals: rows.filter((goal) => goal.yearsLeft <= 3).length,
    };
  }, [goals]);

  const taxReporting = useMemo(() => {
    const unrealizedGain = unifiedPortfolioAnalytics.holdings.reduce(
      (sum, holding) => sum + Math.max(holding.gainLoss, 0),
      0
    );
    const unrealizedLoss = unifiedPortfolioAnalytics.holdings.reduce(
      (sum, holding) => sum + Math.min(holding.gainLoss, 0),
      0
    );
    const taxSensitiveHoldings = unifiedPortfolioAnalytics.holdings
      .filter((holding) => holding.gainLoss > 0 || holding.gainLoss < 0)
      .sort((a, b) => Math.abs(b.gainLoss) - Math.abs(a.gainLoss))
      .slice(0, 4);
    return {
      unrealizedGain,
      unrealizedLoss,
      taxSensitiveHoldings,
    };
  }, [unifiedPortfolioAnalytics]);

  const aggregationSnapshot = useMemo(() => {
    const totalExternalValue = connectedAccounts.reduce(
      (sum, account) => sum + numericValue(account.currentValue),
      0
    );
    const connectedCount = connectedAccounts.filter(
      (account) => account.status === "Connected"
    ).length;
    return {
      totalExternalValue,
      connectedCount,
      reviewCount: connectedAccounts.length - connectedCount,
    };
  }, [connectedAccounts]);

  const formatCurrency = useCallback(
    (raw: string) => currencyDisplay(raw, activeCurrency),
    [activeCurrency]
  );

  const marketStatus: "LIVE" | "REFERENCE" = finnhubConfigured ? "LIVE" : "REFERENCE";

  const dashboardStats = useMemo(
    () => [
      {
        label: "Portfolio Summary",
        value: currencyDisplay(`${unifiedPortfolioAnalytics.totalCurrent}`, activeCurrency),
      },
      { label: "Client Count", value: `${clients.length}` },
      { label: "Due Today", value: `${dueClients.length}` },
      { label: "High Priority", value: `${highPriorityClients.length}` },
    ],
    [
      activeCurrency,
      clients.length,
      dueClients.length,
      highPriorityClients.length,
      unifiedPortfolioAnalytics.totalCurrent,
    ]
  );

  const categorySummary = useMemo(
    () =>
      CATEGORY_OPTIONS.map((category) => ({
        label: category,
        value: `${clients.filter((client) => client.category === category).length}`,
      })),
    [clients]
  );

  const recentClients = useMemo(
    () =>
      [...clients]
        .sort((a, b) => {
          const aTime = Date.parse(a.lastContact || "") || 0;
          const bTime = Date.parse(b.lastContact || "") || 0;
          return bTime - aTime;
        })
        .slice(0, 5),
    [clients]
  );

  const dashboardAnalytics = useMemo(() => {
    const topPerformer = unifiedPortfolioAnalytics.topPerformers[0];
    const biggestCategory = categorySummary
      .slice()
      .sort((a, b) => Number(b.value) - Number(a.value))[0];

    return [
      {
        label: "Tracked Holdings",
        value: `${unifiedPortfolioAnalytics.holdings.length}`,
      },
      {
        label: "Gain / Loss",
        value: currencyDisplay(`${unifiedPortfolioAnalytics.totalGainLoss}`, activeCurrency),
      },
      {
        label: "Top Performer",
        value: topPerformer ? topPerformer.assetName : "No data yet",
      },
      {
        label: "Largest Client Segment",
        value: biggestCategory ? biggestCategory.label : "No data yet",
      },
    ];
  }, [
    activeCurrency,
    categorySummary,
    unifiedPortfolioAnalytics.holdings.length,
    unifiedPortfolioAnalytics.topPerformers,
    unifiedPortfolioAnalytics.totalGainLoss,
  ]);

  const dashboardReminderKpis = useMemo(() => {
    const today = todayISO();
    const scheduledClients = clients.filter((client) => Boolean(client.reminderDate));
    const dueTodayCount = scheduledClients.filter(
      (client) => client.reminderDate === today
    ).length;
    const overdueCount = scheduledClients.filter(
      (client) => client.reminderDate < today
    ).length;
    const upcomingCount = scheduledClients.filter(
      (client) => client.reminderDate > today
    ).length;

    return {
      dueToday: dueTodayCount,
      overdue: overdueCount,
      upcoming: upcomingCount,
    };
  }, [clients]);

  const dashboardDueClients = useMemo(
    () =>
      dueClients.map((client) => ({
        id: client.id,
        name: client.name,
        category: client.category,
        reminderDate: formatReminderDate(client.reminderDate),
        lastContact: client.lastContact,
        priority: client.priority,
        avatarUrl: getClientAvatar(client),
      })),
    [dueClients]
  );

  const dashboardRecentClients = useMemo(
    () =>
      recentClients.slice(0, 3).map((client) => ({
        id: client.id,
        name: client.name,
        category: client.category,
        reminderDate: formatReminderDate(client.reminderDate),
        lastContact: client.lastContact,
        priority: client.priority,
        avatarUrl: getClientAvatar(client),
      })),
    [recentClients]
  );

  const visibleTabs = useMemo(() => VISIBLE_TABS, []);
  const mobileTabs = useMemo(() => MOBILE_TABS, []);
  const statementImportGateway = useMemo(() => authSession?.accessToken
    ? createStatementImportClient({ endpoint: cloudSettings.endpoint, accessToken: authSession.accessToken })
    : null, [authSession?.accessToken, cloudSettings.endpoint]);

  async function identityReviewSession(signal: AbortSignal) {
    const generation = accountGeneration.current;
    const token = await refreshAccessTokenIfNeeded();
    if (!token || signal.aborted || generation !== accountGeneration.current) throw new Error("Session unavailable.");
    return { endpoint: cloudSettings.endpoint, accessToken: token, signal };
  }

  async function openUnlockedWorkspace(generation: number) {
    if (cacheScope === OFFLINE_CACHE_SCOPE || generation !== accountGeneration.current) return;
    setIsOpeningWorkspace(true);
    setDeskPinError("");
    try {
      if (loadedWorkspaceScope.current !== cacheScope) await loadAccountCache(cacheScope);
      if (generation !== accountGeneration.current) return;
      setLockedDueToInactivity(false);
      setPinInput("");
      setIsUnlocked(true);
    } catch {
      if (generation === accountGeneration.current) {
        setDeskPinError("The saved workspace could not be opened. Its local records were preserved.");
      }
    } finally {
      if (generation === accountGeneration.current) setIsOpeningWorkspace(false);
    }
  }

  async function handleBiometricUnlock() {
    if (!authSession || !deskPinVerifier?.biometricEnabled || isOpeningWorkspace) return;
    const generation = accountGeneration.current;
    const result = await localAuth.authenticateAsync({
      promptMessage: "Unlock Asset Array",
      cancelLabel: "Cancel",
      fallbackLabel: "Use PIN",
    }).catch(() => null);

    if (result?.success && generation === accountGeneration.current) {
      await openUnlockedWorkspace(generation);
    }
  }

  async function setupPinAction() {
    if (!authSession || deskPinVerifier || isSavingDeskPin || isOpeningWorkspace || cacheScope === OFFLINE_CACHE_SCOPE) return;
    const generation = accountGeneration.current;
    setDeskPinError("");
    if (pinSetup !== pinConfirmation) {
      setDeskPinError("The PINs do not match.");
      return;
    }
    setIsSavingDeskPin(true);
    try {
      const verifier = createDeskPinVerifier(pinSetup);
      await saveDeskLock(cacheScope, verifier);
      if (generation !== accountGeneration.current) return;
      clearPinFailures(deskPinStorageKey(cacheScope));
      setDeskPinVerifier(verifier);
      setPinSetup("");
      setPinConfirmation("");
      await openUnlockedWorkspace(generation);
    } catch (error) {
      if (generation === accountGeneration.current) {
        setDeskPinError(error instanceof Error ? error.message : "Unable to save the desk PIN.");
      }
    } finally {
      setIsSavingDeskPin(false);
    }
  }

  function unlockAction() {
    if (!authSession || !deskPinVerifier || isOpeningWorkspace) return;
    const attemptKey = deskPinStorageKey(cacheScope);
    if (isPinLocked(attemptKey)) {
      const waitSec = Math.max(1, Math.ceil(pinLockDelayMs(attemptKey) / 1000));
      const msg = `Desk is temporarily locked due to repeated incorrect PIN attempts. Please wait ${waitSec} second${waitSec === 1 ? "" : "s"}.`;
      setDeskPinError(msg);
      if (Platform.OS !== "web") {
        Alert.alert("Desk Locked", msg);
      }
      return;
    }

    if (matchesDeskPin(pinInput, deskPinVerifier)) {
      clearPinFailures(attemptKey);
      void openUnlockedWorkspace(accountGeneration.current);
      return;
    }

    const { count, lockedUntil } = recordPinFailure(attemptKey);
    if (lockedUntil > Date.now()) {
      const waitSec = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000));
      const msg = `Incorrect PIN. Desk is locked for ${waitSec} seconds due to repeated failed attempts.`;
      setDeskPinError(msg);
      if (Platform.OS !== "web") {
        Alert.alert("Desk Locked", msg);
      }
    } else {
      const remaining = 5 - (count % 5);
      const msg = `Incorrect PIN. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining before lockout.`;
      setDeskPinError(msg);
      if (Platform.OS !== "web") {
        Alert.alert("Access Denied", msg);
      }
    }
  }

  function openAddModal() {
    setEditorMode("add");
    setDraft(emptyDraft);
    setIsEditorOpen(true);
  }

  function handleCompleteOnboarding(newClient: Client, optionalGoal?: Goal) {
    setClients((prev) => [newClient, ...prev]);
    setSelectedClientId(newClient.id);
    setSelectedClientIds([newClient.id]);
    if (optionalGoal) {
      setGoals((prev) => [optionalGoal, ...prev]);
    }
    setActiveTab("Clients");
  }

  function exportAllClientsCsv() {
    if (!clients || clients.length === 0) {
      setActionFeedback({
        tone: "info",
        title: "No client records",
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

    const rows = clients.map((c) => {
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
      setActionFeedback({
        tone: "success",
        title: "CSV export ready",
        message: `Exported ${clients.length} client record${clients.length === 1 ? "" : "s"} with formula-injection protection.`,
      });
    } else {
      setActionFeedback({
        tone: "info",
        title: "CSV prepared",
        message: "Browser download is only available on web.",
      });
    }
  }

  function openEditModal(client: Client) {
    setEditorMode("edit");
    setDraft(buildDraftFromClient(client));
    setSelectedClientId(client.id);
    setIsEditorOpen(true);
  }

  function closeEditor() {
    setIsEditorOpen(false);
    setDraft(emptyDraft);
  }

  function requestConfirm(confirm: NonNullable<typeof pendingConfirm>) {
    setPendingConfirm(confirm);
  }

  const pendingConfirmRef = useRef(pendingConfirm);
  useEffect(() => {
    pendingConfirmRef.current = pendingConfirm;
  }, [pendingConfirm]);

  function updateDraft<K extends keyof ClientDraft>(key: K, value: ClientDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function submitDraft() {
    if (!draft.name.trim() || !draft.phone.trim()) {
      Alert.alert("Missing details", "Client name and phone number are required.");
      return;
    }

    if (editorMode === "add") {
      const next = buildClientFromDraft(draft);
      setClients((current) => [next, ...current]);
      setSelectedClientId(next.id);
    } else if (selectedClient) {
      const updated = buildClientFromDraft(draft, selectedClient);
      setClients((current) =>
        current.map((client) => (client.id === updated.id ? updated : client))
      );
      setSelectedClientId(updated.id);
    }

    closeEditor();
  }

  function deleteClient(client: Client) {
    // In-app confirm: Alert.alert buttons do not render on web, so a web
    // delete gated behind Alert.alert would silently never execute.
    requestConfirm({
      title: "Delete client",
      message: `Remove ${client.name} and all linked notes from Asset Array?`,
      confirmLabel: "Delete",
      action: () => {
        setClients((current) =>
          current.filter((item) => item.id !== client.id)
        );
        setSelectedClientIds((current) =>
          current.filter((clientId) => clientId !== client.id)
        );
        setAdvisorMessages((current) =>
          current.filter((m) => m.clientName.toLowerCase() !== client.name.toLowerCase())
        );
        setVaultDocuments((current) =>
          current.filter((v) => v.clientName.toLowerCase() !== client.name.toLowerCase())
        );
        if (selectedClientId === client.id) {
          setSelectedClientId(null);
        }
      },
    });
  }

  function toggleSelectedClient(clientId: string) {
    setSelectedClientIds((current) =>
      current.includes(clientId)
        ? current.filter((id) => id !== clientId)
        : [...current, clientId]
    );
  }

  function selectAllVisibleClients() {
    setSelectedClientIds(filteredClients.map((client) => client.id));
  }

  function clearSelectedClients() {
    setSelectedClientIds([]);
  }

  async function contactClient(client: Client, channel: Channel) {
    const encodedMessage = encodeURIComponent(
      `Hello ${client.name}, ${marketMessage}`
    );

    const targets: Record<Channel, string> = {
      Phone: `tel:${client.phone}`,
      SMS: `sms:${client.phone}?body=${encodedMessage}`,
      Email: `mailto:${client.email}?subject=Asset Array Market Update&body=${encodedMessage}`,
      WhatsApp: `https://wa.me/${client.phone.replace(/[^\d]/g, "")}?text=${encodedMessage}`,
    };

    const url = targets[channel];
    const canOpen = await Linking.canOpenURL(url);

    if (!canOpen) {
      Alert.alert(
        "Action unavailable",
        `This device cannot open ${channel} for the selected client.`
      );
      return;
    }

    await Linking.openURL(url);
    const stamp = formatDate();
    const historyItem = `${stamp}: ${marketMessage}`;

    setClients((current) =>
      current.map((item) =>
        item.id === client.id
          ? {
              ...item,
              lastContact: stamp,
              updateHistory: [historyItem, ...item.updateHistory].slice(0, 10),
            }
          : item
      )
    );
  }

  async function openSystemLink(url: string, errorTitle: string, errorMessage: string) {
    const canOpen = await Linking.canOpenURL(url);

    if (!canOpen) {
      Alert.alert(errorTitle, errorMessage);
      return;
    }

    await Linking.openURL(url);
  }

  function openPrivacyPolicy() {
    setAboutSheet("Privacy Policy");
  }

  function openTermsAndConditions() {
    setAboutSheet("Terms & Conditions");
  }

  async function contactSupport() {
    await openSystemLink(
      `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Asset Array Support")}`,
      "Support unavailable",
      "This device cannot open the support email composer."
    );
  }

  async function reportBug() {
    await openSystemLink(
      `mailto:${BUG_REPORT_EMAIL}?subject=${encodeURIComponent("Asset Array Bug Report")}`,
      "Bug reporting unavailable",
      "This device cannot open the bug report email composer."
    );
  }

  async function toggleBiometric(value: boolean) {
    if (!authSession || !deskPinVerifier || !isUnlocked) return;
    const generation = accountGeneration.current;
    try {
      if (value) {
        if (!biometricAvailable) throw new Error("This device does not have biometric authentication enabled.");
        const result = await localAuth.authenticateAsync({ promptMessage: "Enable biometric unlock for this account" });
        if (!result.success || generation !== accountGeneration.current) return;
      }
      const updated = { ...deskPinVerifier, biometricEnabled: value };
      await saveDeskLock(cacheScope, updated);
      if (generation === accountGeneration.current) setDeskPinVerifier(updated);
    } catch (error) {
      Alert.alert("Biometric setting not saved", error instanceof Error ? error.message : "Try again.");
    }
  }

  async function toggleDarkMode(value: boolean) {
    const nextMode: ThemeMode = value ? "dark" : "light";
    setThemeMode(nextMode);
    setDarkModeEnabled(value);
    await saveThemePreference(nextMode);
  }

  async function saveThemePreference(mode: ThemeMode) {
    try {
      await storageService.setSecureItem(THEME_MODE_KEY, mode);
      await persistDarkMode(mode !== "light");
    } catch {
      Alert.alert("Theme preference not saved", "Check whether local storage is available, then try again.");
    }
  }

  async function toggleHaptics(value: boolean) {
    setHapticsEnabledState(value);
    setHapticsEnabled(value);
    try {
      await persistHaptics(value);
    } catch {
      Alert.alert("Haptics preference not saved", "Check whether local storage is available, then try again.");
    }
  }

  async function saveCloudSettingsAction() {
    if (cloudSettings.endpoint.trim() && !isValidBackendEndpoint(cloudSettings.endpoint)) {
      Alert.alert("Invalid backend URL", "Backend URL must be a valid http or https address.");
      return;
    }

    try {
      await persistCloudSettings(cloudSettings);
    } catch {
      Alert.alert("Cloud settings not saved", "Check whether local storage is available, then try again.");
      return;
    }
    setIsSyncModalOpen(false);
    setSyncState(
      cloudSettings.endpoint.trim()
        ? `Cloud sync configured${authSession ? " + auth active" : ""}`
        : "Offline only"
    );
  }

  async function refreshAccessTokenIfNeeded() {
    if (!authSession || !cloudSettings.endpoint.trim()) {
      return null;
    }

    if (authSession.expiresAt > Date.now() + 15_000) {
      return authSession.accessToken;
    }

    const generation = accountGeneration.current;
    try {
      const next = await refreshAdvisorToken({
        endpoint: cloudSettings.endpoint,
        refreshToken: authSession.refreshToken,
      });
      const nextSession: AuthSession = {
        user: next.user,
        accessToken: next.accessToken,
        refreshToken: next.refreshToken,
        expiresAt: Date.now() + next.expiresIn * 1000,
      };
      if (generation !== accountGeneration.current) return null;
      setAuthSession(nextSession);
      await persistAuthSession(nextSession);
      setAuthState(`Connected as ${nextSession.user.username}`);
      return nextSession.accessToken;
    } catch {
      if (generation !== accountGeneration.current) return null;
      clearAccountView();
      setAuthSession(null);
      await persistAuthSession(null);
      setAuthState("Session expired");
      return null;
    }
  }

  async function acceptDeskSignIn(session: AuthSession, endpoint: string) {
    const scope = accountCacheScope(endpoint, session.user);
    clearAccountView();
    const generation = accountGeneration.current;
    const resetting = resetDeskLockScope.current === scope;
    const verifier = resetting ? null : await readDeskLock(scope).catch(error => {
      if (error instanceof UnreadableDeskLockError) return null;
      throw error;
    });
    if (generation !== accountGeneration.current) return;
    resetDeskLockScope.current = null;
    await persistAuthSession(session);
    if (generation !== accountGeneration.current) return;
    setCacheScope(scope);
    setDeskPinVerifier(verifier);
    setPinSetup("");
    setPinConfirmation("");
    setPinInput("");
    setDeskPinError("");
    setAuthSession(session);
    setAuthPassword("");
    setLockedDueToInactivity(false);
  }

  async function loginToBackend() {
    setAuthErrorMessage(null);
    const endpoint = cloudSettings.endpoint.trim() || DEFAULT_BACKEND_ENDPOINT;
    if (!cloudSettings.authUsername.trim() || !authPassword.trim()) {
      setAuthErrorMessage("Please enter both your advisor identifier and security password, or choose Google Sign-In.");
      return;
    }

    try {
      setAuthState("Signing in...");
      await persistCloudSettings({ ...cloudSettings, endpoint });
      const response = await loginAdvisor({
        endpoint,
        username: cloudSettings.authUsername.trim(),
        password: authPassword,
      });
      const session: AuthSession = {
        user: response.user,
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
        expiresAt: Date.now() + response.expiresIn * 1000,
      };
      await acceptDeskSignIn(session, endpoint);
      setAuthState(`Connected as ${session.user.username}`);
      setSyncState("Cloud sync configured + auth active");
    } catch (error) {
      setAuthState("Login failed");
      setAuthErrorMessage(
        error instanceof Error
          ? error.message
          : "Invalid credentials. Please verify your username and password."
      );
    }
  }

  async function handleGoogleLogin(idToken: string) {
    setAuthErrorMessage(null);
    const endpoint = cloudSettings.endpoint.trim() || DEFAULT_BACKEND_ENDPOINT;
    try {
      setAuthState("Signing in with Google...");
      const response = await loginWithGoogle({
        endpoint,
        idToken,
      });
      const session: AuthSession = {
        user: response.user,
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
        expiresAt: Date.now() + response.expiresIn * 1000,
      };
      await acceptDeskSignIn(session, endpoint);
      const displayName = session.user.username || session.user.email || "Advisor";
      setAuthState(`Connected as ${displayName}`);
      setSyncState("Cloud sync configured + Google auth active");
    } catch (error) {
      setAuthState("Google Sign-In failed");
      setAuthErrorMessage(
        error instanceof Error
          ? error.message
          : "Google authentication failed. Please verify your Google account."
      );
    }
  }

  async function linkDeskGoogle(idToken: string, password: string) {
    const generation = accountGeneration.current;
    const accessToken = await refreshAccessTokenIfNeeded();
    if (!accessToken || generation !== accountGeneration.current) throw new Error("Sign in before linking Google.");
    await linkGoogleIdentity({ endpoint: cloudSettings.endpoint, accessToken, idToken, password });
    if (generation !== accountGeneration.current) return;
    setAuthSession(current => current ? { ...current, user: { ...current.user, googleLinked: true } } : current);
  }

  async function logoutFromBackend() {
    const session = authSession;
    const endpoint = cloudSettings.endpoint.trim();
    clearAccountView();
    const generation = accountGeneration.current;
    setAuthSession(null);
    setAuthPassword("");
    setIsSyncModalOpen(false);
    setAuthState("Not connected");
    setSyncState(endpoint ? "Cloud sync configured" : "Offline only");
    const persisted = persistAuthSession(null).catch(() => {
      if (generation === accountGeneration.current) {
        setAuthErrorMessage("Local storage could not confirm removal of the saved session.");
      }
    });
    if (session && endpoint) {
      try {
        await logoutAdvisor({
          endpoint,
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
        });
      } catch {
        if (generation === accountGeneration.current) {
          setAuthState("Signed out on this device · server logout unavailable");
        }
      }
    }
    await persisted;
  }

  async function runAiResearch(publicResearchConfirmed: true) {
    await runAiResearchForQuery(aiResearchQuery.trim(), publicResearchConfirmed);
  }

  async function runAiResearchForQuery(query: string, publicResearchConfirmed: true) {
    if (isAiResearchLoading) return;
    const generation = accountGeneration.current;
    if (!query) {
      Alert.alert(
        "Research topic needed",
        "Enter a stock, company, fund, ETF, sector, or market topic."
      );
      return;
    }

    if (!cloudSettings.endpoint.trim()) {
      Alert.alert("Backend URL needed", "Configure your backend URL before using AI Research.");
      return;
    }

    try {
      setIsAiResearchLoading(true);
      setAiResearchState("Researching...");
      const publicQuery = selectPublicQuery(query, publicResearchConfirmed, clients.map(client => client.name));
      const accessToken = await refreshAccessTokenIfNeeded();
      if (generation !== accountGeneration.current) return;
      if (!accessToken) {
        setAiResearchState("Backend login required");
        Alert.alert(
          "Backend login required",
          "Sign in to the backend before generating AI research."
        );
        return;
      }
      const result = await requestAiResearch({
        endpoint: cloudSettings.endpoint,
        query: publicQuery,
        publicResearchConfirmed,
        accessToken,
        onUnauthorized: () => generation === accountGeneration.current ? refreshAccessTokenIfNeeded() : Promise.resolve(null),
      });
      if (generation !== accountGeneration.current) return;
      setAiResearchQuery(query);
      setAiResearchResult(result);
      setAiResearchState(`Research complete for ${query}`);
    } catch (error) {
      if (generation === accountGeneration.current) {
        setAiResearchState(error instanceof Error ? error.message : "Current research unavailable.");
      }
    } finally {
      if (generation === accountGeneration.current) setIsAiResearchLoading(false);
    }
  }

  async function runWorkspaceAiBrief() {
    setActiveTab("AI Research");
  }

  async function refreshLiveMarketPrices() {
    if (!authSession || !isUnlocked || isMarketRefreshing) return;
    const generation = accountGeneration.current;
    setIsMarketRefreshing(true);
    try {
      const accessToken = await refreshAccessTokenIfNeeded();
      if (!accessToken || generation !== accountGeneration.current) return;
      const market = createBackendMarketClient({ endpoint: cloudSettings.endpoint, accessToken });
      if (!await market.status()) throw new Error("Market quotes are not configured on the backend.");
      const holdings = clients.flatMap(client => client.portfolio ?? []);
      const symbols = [...new Set(holdings.filter(holding =>
        holding.assetClass === "Stocks" && holding.currency === "USD" &&
        ["US", "USA", "UNITED STATES"].includes(holding.country?.toUpperCase().trim() ?? "")
      ).map(holding => holding.ticker?.trim().toUpperCase()).filter(symbol =>
        typeof symbol === "string" && /^[A-Z0-9][A-Z0-9.-]{0,19}$/.test(symbol)
      ))].slice(0, 10);
      const requested = symbols.length ? symbols : ["AAPL", "MSFT", "NVDA"];
      const pending = await Promise.allSettled(requested.map(symbol => market.quote(symbol)));
      if (generation !== accountGeneration.current) return;
      const rows = pending.flatMap((result, index) => {
        const quote = result.status === "fulfilled" ? result.value : null;
        if (!quote || quote.symbol !== requested[index] || quote.currency !== "USD" ||
            quote.source !== "FINNHUB" || !Number.isFinite(quote.price) || quote.price <= 0 ||
            !Number.isFinite(quote.lastUpdated)) {
          return [`${requested[index]}: unavailable`];
        }
        const price = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(quote.price);
        return [`${quote.symbol}: ${price} USD · ${new Date(quote.lastUpdated).toLocaleString()}`];
      });
      const message = `${rows.join(" · ")} — Stored portfolio values were not changed.`;
      setActionFeedback({
        tone: "info",
        title: "USD reference quotes",
        message,
      });
    } catch (error) {
      if (generation !== accountGeneration.current) return;
      const message = error instanceof Error ? error.message : "Unable to fetch market quotes.";
      setActionFeedback({
        tone: "error",
        title: "Market quotes unavailable",
        message,
      });
    } finally {
      setIsMarketRefreshing(false);
    }
  }

  async function runClientAiCoPilot(targetClient: Client) {
    if (!isPro) {
      setIsPaywallVisible(true);
      return;
    }
    setSelectedAiClient(targetClient);
    setClientAiRecommendation(analyzeClientPortfolioLocally(targetClient, activeCurrency));
  }

  function useAiBriefAsDailyMessage() {
    if (!aiResearchResult) {
      Alert.alert("Generate research first", "Create an AI brief before using it as your market message.");
      return;
    }

    const nextMessage = compactText(
      `${aiResearchResult.summary} Short term: ${aiResearchResult.shortTermOutlook}`,
      marketMessage
    );
    setMarketMessage(nextMessage);
    setBroadcastMessage(nextMessage);
    Alert.alert("Daily message updated", "The AI brief is now set as your default outreach message.");
  }

  function updateGoalDraft<K extends keyof GoalDraft>(key: K, value: GoalDraft[K]) {
    setGoalDraft((current) => ({ ...current, [key]: value }));
  }

  function saveGoalFromDraft(overrideDraft?: Partial<GoalDraft>) {
    const resolvedDraft: GoalDraft = overrideDraft ? { ...goalDraft, ...overrideDraft } : goalDraft;
    if (!resolvedDraft.title.trim() || !resolvedDraft.targetAmount.trim()) {
      setActionFeedback({
        tone: "error",
        title: "Goal details missing",
        message: "Please enter at least a goal title and target amount.",
      });
      return;
    }

    setGoals((current) => [
      {
        id: `${Date.now()}`,
        ...resolvedDraft,
      },
      ...current,
    ]);
    setGoalDraft(emptyGoalDraft);
    setActionFeedback({
      tone: "success",
      title: "Goal saved",
      message: `Added "${resolvedDraft.title.trim()}" to the Goal Center.`,
    });
  }

  function updateAdvisorMessageDraft<K extends keyof AdvisorMessageDraft>(
    key: K,
    value: AdvisorMessageDraft[K]
  ) {
    setAdvisorMessageDraft((current) => ({ ...current, [key]: value }));
  }

  function saveAdvisorMessageDraftAction() {
    if (!advisorMessageDraft.clientName.trim() || !advisorMessageDraft.title.trim()) {
      Alert.alert("Message missing", "Enter client name and message title first.");
      return;
    }

    const next: AdvisorMessage = {
      id: `${Date.now()}`,
      clientName: advisorMessageDraft.clientName.trim(),
      title: advisorMessageDraft.title.trim(),
      body: advisorMessageDraft.body.trim() || "No body added yet.",
      date: formatDate(),
      status: "Pending",
    };
    setAdvisorMessages((current) => [next, ...current]);
    setAdvisorMessageDraft(emptyAdvisorMessageDraft);
  }

  function saveVaultDocumentDraftAction() {
    if (!vaultDocumentDraft.clientName.trim() || !vaultDocumentDraft.fileName.trim()) {
      Alert.alert("Document missing", "Enter client name and file name first.");
      return;
    }

    const next: VaultDocument = {
      id: `${Date.now()}`,
      clientName: vaultDocumentDraft.clientName.trim(),
      fileName: vaultDocumentDraft.fileName.trim(),
      category: vaultDocumentDraft.category,
      date: formatDate(),
      status: "Reference",
    };
    setVaultDocuments((current) => [next, ...current]);
    setVaultDocumentDraft(emptyVaultDocumentDraft);
  }

  async function syncToCloud(passphrase: string) {
    if (rosterIssue) return;
    if (!authSession || isSyncing) {
      return;
    }

    if (passphrase.trim().length < 16 || passphrase.length > 256) {
      setSyncState("Choose a backup passphrase of 16 to 256 characters.");
      return;
    }

    if (!cloudSettings.endpoint.trim()) {
      Alert.alert("Cloud setup needed", "Add your backend URL before syncing.");
      return;
    }

    if (!getOnlineStatus()) {
      setSyncState("Sync failed (Offline)");
      Alert.alert("Sync failed", "Device is currently offline. Please check your internet connection.");
      return;
    }

    const generation = accountGeneration.current;
    const revisionKey = scopedCacheKey(BACKUP_REVISION_KEY, cacheScope);
    try {
      if (accountCacheScope(cloudSettings.endpoint, authSession.user) !== cacheScope) {
        throw new Error("Sign in to this backend before saving a backup.");
      }
      setIsSyncing(true);
      setSyncState("Pushing encrypted backup...");
      const accessToken = await refreshAccessTokenIfNeeded();
      if (!accessToken) {
        setSyncState("Backend login required");
        Alert.alert("Backend login required", "Sign in before pushing encrypted backup.");
        return;
      }
      const owner = { ownerId: authSession.user.id, firmId: authSession.user.firmId! };
      const encryptedPayload = encryptPayload(createBackupManifest(owner, {
        clients: filterSyntheticClients(clients), marketMessage, goals, advisorMessages, vaultDocuments,
      }), passphrase);

      const expectedRevision = parseStoredJson(await AsyncStorage.getItem(revisionKey), 0);
      if (generation !== accountGeneration.current) return;
      const saved = await pushPayload({
        endpoint: cloudSettings.endpoint,
        ownerId: authSession.user.id,
        expectedRevision,
        ciphertext: encryptedPayload,
        accessToken,
        onUnauthorized: refreshAccessTokenIfNeeded,
      });
      await AsyncStorage.setItem(revisionKey, JSON.stringify(saved.revision));
      if (generation !== accountGeneration.current) return;

      setSyncState("Encrypted backup pushed");
      Alert.alert("Sync complete", "Encrypted client data has been pushed to cloud.");
    } catch (error) {
      setSyncState("Sync failed");
      Alert.alert(
        "Sync failed",
        error instanceof Error ? error.message : "Unable to push encrypted backup."
      );
    } finally {
      setIsSyncing(false);
    }
  }

  async function previewLegacyBackup(oldPin: string, newPassphrase: string) {
    if (!authSession || !isUnlocked || isSyncing || !/^\d{4,6}$/.test(oldPin) ||
        newPassphrase.trim().length < 16 || newPassphrase.length > 256) return;
    const endpoint = cloudSettings.endpoint;
    const generation = accountGeneration.current;
    try {
      if (accountCacheScope(endpoint, authSession.user) !== cacheScope) {
        throw new Error("Sign in to this backend before recovering an older backup.");
      }
      setIsSyncing(true);
      setSyncState("Looking for a verified older backup…");
      const token = await refreshAccessTokenIfNeeded();
      if (!token || generation !== accountGeneration.current) return;
      const gateway = createLegacyBackupClient({ endpoint, accessToken: token, onUnauthorized: refreshAccessTokenIfNeeded });
      const legacyOwnerId = buildOwnerId(oldPin);
      const source = await gateway.preview(legacyOwnerId);
      if (generation !== accountGeneration.current) return;
      const scope = { ownerId: authSession.user.id, firmId: authSession.user.firmId! };
      let prepared;
      try {
        prepared = prepareLegacyBackup(source.ciphertext, oldPin, newPassphrase, scope);
      } catch {
        throw new Error("The older backup could not be decrypted and verified with this PIN.");
      }
      setSyncState("Review older backup migration.");
      requestConfirm({
        title: "Migrate older backup",
        message: `The recovered backup contains ${prepared.clientCount} client records. It will become this account's first cloud backup. The original encrypted copy will be retained. You can preview and restore the new backup with your new passphrase.`,
        confirmLabel: "Save migrated backup",
        action: () => {
          if (generation !== accountGeneration.current) return;
          setIsSyncing(true);
          void gateway.migrate(legacyOwnerId, source.sourceDigest, prepared.ciphertext)
            .then(() => {
              if (generation === accountGeneration.current) {
                setSyncState("Older backup migrated. Use the new passphrase to preview and restore it.");
              }
            })
            .catch(error => {
              if (generation === accountGeneration.current) {
                setSyncState(error instanceof Error ? error.message : "Older backup migration failed.");
              }
            })
            .finally(() => { if (generation === accountGeneration.current) setIsSyncing(false); });
        },
      });
    } catch (error) {
      if (generation === accountGeneration.current) {
        setSyncState(error instanceof Error ? error.message : "Older backup recovery is unavailable.");
      }
    } finally {
      if (generation === accountGeneration.current) setIsSyncing(false);
    }
  }

  const restoreSourceRef = useRef({ clients, marketMessage, goals, advisorMessages, vaultDocuments });
  restoreSourceRef.current = { clients, marketMessage, goals, advisorMessages, vaultDocuments };

  async function restoreFromCloud(previous: boolean, passphrase: string) {
    if (!authSession || isSyncing) {
      return;
    }

    if (!cloudSettings.endpoint.trim()) {
      Alert.alert("Cloud setup needed", "Add your backend URL before restoring.");
      return;
    }

    if (!getOnlineStatus()) {
      setSyncState("Restore failed (Offline)");
      Alert.alert("Restore failed", "Device is currently offline. Please check your internet connection.");
      return;
    }

    const generation = accountGeneration.current;
    const recovering = rosterIssue?.replaceable === true;
    if (rosterIssue && !recovering) return;
    try {
      if (accountCacheScope(cloudSettings.endpoint, authSession.user) !== cacheScope) {
        throw new Error("Sign in to this backend before restoring a backup.");
      }
      setIsSyncing(true);
      setSyncState("Pulling encrypted backup...");
      const accessToken = await refreshAccessTokenIfNeeded();
      if (!accessToken) {
        setSyncState("Backend login required");
        Alert.alert("Backend login required", "Sign in before restoring encrypted backup.");
        return;
      }
      const payload = await pullPayload({
        endpoint: cloudSettings.endpoint,
        ownerId: authSession.user.id,
        previous,
        accessToken,
        onUnauthorized: refreshAccessTokenIfNeeded,
      });
      if (generation !== accountGeneration.current) return;

      const restoreSecret = passphrase;
      if (!restoreSecret) throw new Error("Enter the passphrase or old PIN used to create this backup.");
      const decoded = readBackupManifest(decryptPayload<unknown>(payload.ciphertext, restoreSecret), {
        ownerId: authSession.user.id, firmId: authSession.user.firmId!,
      });
      if (!Number.isSafeInteger(payload.revision) || payload.revision < 1 ||
          !Number.isSafeInteger(payload.headRevision) || payload.headRevision < payload.revision) {
        throw new Error("The backup revision is invalid.");
      }

      const safeClients = filterSyntheticClients(
        Array.isArray(decoded?.clients)
          ? decoded.clients.map((client) => ({
              ...client,
              portfolio: Array.isArray(client.portfolio) ? client.portfolio : [],
              watchlist: Array.isArray(client.watchlist) ? client.watchlist : [],
              updateHistory: Array.isArray(client.updateHistory)
                ? client.updateHistory
                : [],
            }))
          : []
      );

      const previewSource = restoreSourceRef.current;
      const localIds = new Set(previewSource.clients.map((client) => client.id));
      const backupIds = new Set(safeClients.map((client) => client.id));
      const added = [...backupIds].filter((id) => !localIds.has(id)).length;
      const removed = [...localIds].filter((id) => !backupIds.has(id)).length;
      const restoredMessage = typeof decoded.marketMessage === "string" ? decoded.marketMessage : defaultMessage;
      setSyncState("Review backup before restoring");
      requestConfirm({
        title: `Restore backup revision ${payload.revision}`,
        message: recovering
          ? `This backup has ${safeClients.length} clients. Asset Array will save an encrypted copy of the unreadable roster on this device before replacing it with this backup. ${decoded.goals ? "Goals, messages, and vault metadata are also replaced." : "Goals, messages, and vault records stay on this device."}`
          : `This backup has ${safeClients.length} clients. It adds ${added} and removes ${removed} client records on this device. Matching records and the market message are replaced. ${decoded.goals ? "Goals, messages, and vault metadata are also replaced." : "Goals, messages, and vault records stay on this device."}`,
        confirmLabel: "Restore",
        action: () => {
          void (async () => {
            if (generation !== accountGeneration.current) return;
            if (restoreSourceRef.current.clients !== previewSource.clients ||
                restoreSourceRef.current.marketMessage !== previewSource.marketMessage ||
                restoreSourceRef.current.goals !== previewSource.goals ||
                restoreSourceRef.current.advisorMessages !== previewSource.advisorMessages ||
                restoreSourceRef.current.vaultDocuments !== previewSource.vaultDocuments) {
              setSyncState("Workspace changed. Preview the backup again.");
              return;
            }
            const revisionKey = scopedCacheKey(BACKUP_REVISION_KEY, cacheScope);
            const messageKey = scopedCacheKey(MARKET_MESSAGE_KEY, cacheScope);
            const journalKey = scopedCacheKey(RESTORE_JOURNAL_KEY, cacheScope);
            const protectedKeys = workspaceProtectedKeys(cacheScope);
            try {
              setIsSyncing(true);
              await saveWithRestoreJournal(
                protectedRestoreStorage(journalKey, protectedKeys), journalKey, [...protectedKeys, revisionKey],
                async () => {
                  if (generation !== accountGeneration.current) throw new Error("Account changed during restore.");
                  if (recovering) await restoreUnreadableRoster(safeClients, cacheScope);
                  else await persistClients(safeClients, cacheScope);
                  await writeWorkspaceValue(messageKey, restoredMessage);
                  if (decoded.goals) await persistGoals(decoded.goals, cacheScope);
                  if (decoded.advisorMessages) await persistAdvisorMessages(decoded.advisorMessages, cacheScope);
                  if (decoded.vaultDocuments) await persistVaultDocuments(decoded.vaultDocuments, cacheScope);
                  await AsyncStorage.setItem(revisionKey, JSON.stringify(payload.headRevision));
                },
              );
              if (generation !== accountGeneration.current) return;
              setClients(safeClients);
              if (decoded.goals) setGoals(decoded.goals);
              if (decoded.advisorMessages) setAdvisorMessages(decoded.advisorMessages);
              if (decoded.vaultDocuments) setVaultDocuments(decoded.vaultDocuments);
              setMarketMessage(restoredMessage);
              setBroadcastMessage(restoredMessage);
              setSelectedClientId(safeClients[0]?.id ?? null);
              setRosterIssue(null);
              setRecoveryPassphrase("");
              setSyncState(`Backup revision ${payload.revision} restored`);
            } catch (error) {
              if (generation === accountGeneration.current) {
                setSyncState(error instanceof ClientRosterStorageError ? error.message : "Restore could not be saved");
              }
            } finally {
              if (generation === accountGeneration.current) setIsSyncing(false);
            }
          })();
        },
      });
    } catch (error) {
      setSyncState("Restore failed");
      Alert.alert(
        "Restore failed",
        error instanceof Error ? error.message : "Unable to restore cloud backup."
      );
    } finally {
      setIsSyncing(false);
    }
  }

  function openAddHoldingModal() {
    if (!selectedClient) {
      Alert.alert("Select a client", "Open a client first to manage a portfolio.");
      return;
    }

    setPortfolioMode("add");
    setHoldingDraft(emptyHoldingDraft);
    setEditingHoldingId(null);
    setIsPortfolioModalOpen(true);
  }

  function openEditHoldingModal(holding: PortfolioHolding) {
    setPortfolioMode("edit");
    setHoldingDraft(buildHoldingDraftFromHolding(holding));
    setEditingHoldingId(holding.id);
    setIsPortfolioModalOpen(true);
  }

  function closeHoldingModal() {
    setIsPortfolioModalOpen(false);
    setHoldingDraft(emptyHoldingDraft);
    setEditingHoldingId(null);
  }

  function updateHoldingDraft<K extends keyof HoldingDraft>(
    key: K,
    value: HoldingDraft[K]
  ) {
    setHoldingDraft((current) => ({ ...current, [key]: value }));
  }

  function saveHolding() {
    if (!selectedClient) {
      return;
    }

    if (!holdingDraft.assetName.trim()) {
      return "Give this portfolio item a name first.";
    }

    const existingHolding = selectedClient.portfolio.find(
      (holding) => holding.id === editingHoldingId
    );
    let nextHolding: PortfolioHolding;
    try {
      nextHolding = buildHoldingFromDraft(holdingDraft, existingHolding);
    } catch (error) {
      return error instanceof Error ? error.message : "Could not save the instrument terms.";
    }

    setClients((current) =>
      current.map((client) => {
        if (client.id !== selectedClient.id) {
          return client;
        }

        const nextPortfolio =
          portfolioMode === "add"
            ? [nextHolding, ...client.portfolio]
            : client.portfolio.map((holding) =>
                holding.id === nextHolding.id ? nextHolding : holding
              );

        return {
          ...client,
          portfolio: nextPortfolio,
        };
      })
    );

    closeHoldingModal();
  }

  function deleteHolding(holding: PortfolioHolding) {
    if (!selectedClient) {
      return;
    }

    requestConfirm({
      title: "Delete portfolio item",
      message: `Remove ${holding.assetName} from ${selectedClient.name}'s portfolio?`,
      confirmLabel: "Delete",
      action: () => {
        setClients((current) =>
          current.map((client) =>
            client.id === selectedClient.id
              ? {
                  ...client,
                  portfolio: client.portfolio.filter(
                    (item) => item.id !== holding.id
                  ),
                }
              : client
          )
        );
      },
    });
  }

  async function resetLock() {
    if (!authSession || cacheScope === OFFLINE_CACHE_SCOPE) return;
    resetDeskLockScope.current = cacheScope;
    await logoutFromBackend();
    setAuthState("Sign in again to reset your desk PIN.");
  }

  // Full wipe of ALL locally stored Asset Array state: client roster, goals,
  // advisor activity/decisions, vault documents, market broadcasts & research
  // notes, historical snapshots/telemetry caches, PIN/biometric lock, auth
  // session, cloud settings, dark mode and haptics preferences. Cloud backup
  // data on the server is NOT deleted; users can restore from the cloud.
  async function clearAllLocalData() {
    if (cacheScope !== OFFLINE_CACHE_SCOPE) await removeDeskLock(cacheScope);
    // 1) Wipe every secure/platform item owned by Asset Array
    await Promise.all(
      [
        PIN_KEY,
        BIOMETRIC_KEY,
        CLOUD_SETTINGS_KEY,
        AUTH_SESSION_KEY,
        MARKET_MESSAGE_KEY,
        DARK_MODE_KEY,
        HAPTICS_KEY,
      ].map((key) => storageService.removeSecureItem(key).catch(() => undefined))
    );

    // 2) Wipe all asset-array-prefixed AsyncStorage keys (catch-all sweep,
    //    including any keys not registered as constants above) plus every
    //    generic `__sec_` key this app owns on web (legacy secure orphans
    //    such as `__sec_pin`/`__sec_auth_session` from earlier builds).
    //    On native, mobile secure items live in Keychain/Keystore, not
    //    AsyncStorage, so this sweep is inherently web-only.
    try {
      const allKeys = await AsyncStorage.getAllKeys();
      const appKeys = allKeys.filter((key) => /^@?asset_?array/i.test(key));
      const secureKeys = allKeys.filter((key) => key.startsWith("__sec_"));
      const toRemove = [...appKeys, ...secureKeys];
      if (toRemove.length > 0) {
        await AsyncStorage.multiRemove(toRemove);
      }
    } catch (err: any) {
      console.warn("Error sweeping localStorage keys:", err.message);
    }

    // 3) Safety net for the explicitly registered module-level keys
    await AsyncStorage.multiRemove([
      CLIENTS_KEY,
      GOALS_KEY,
      ADVISOR_MESSAGES_KEY,
      VAULT_DOCUMENTS_KEY,
      CLIENTS_QUARANTINE_KEY,
    ]).catch(() => undefined);

    // 4) Clear in-memory caches so nothing resurfaces within the session
    await snapshotStore.clear().catch(() => undefined);
    aiTelemetry.clear();
    try {
      clearIngestionMemory();
      clearReconciliationMemory();
    } catch (err: any) {
      console.warn("Error clearing memory stores:", err.message);
    }

    // 5) Persist empty defaults for the core client/module stores
    await persistClients([], cacheScope);
    await persistGoals([], cacheScope);
    await persistAdvisorMessages([], cacheScope);
    await persistVaultDocuments([], cacheScope);

    // 6) Reset every affected React state slice
    setClients([]);
    setSelectedClientId(null);
    setSelectedClientIds([]);
    setGoals([]);
    setAdvisorMessages([]);
    setVaultDocuments([]);
    setMarketMessage("");
    setBroadcastMessage("");
    setMarketResearchNotes("");
    setCloudSettings(emptyCloudSettings);
    setAuthSession(null);
    setAuthPassword("");
    setAuthState("Not connected");
    setSyncState("Offline only");
    setDeskPinVerifier(null);
    setPinInput("");
    setPinSetup("");
    setIsUnlocked(false);
    setIsEditorOpen(false);
    setDraft(emptyDraft);
    setIsSyncModalOpen(false);
    setAboutSheet(null);
    setIsPortfolioModalOpen(false);
    setHoldingDraft(emptyHoldingDraft);
    setEditingHoldingId(null);
    setIsBroadcastModalOpen(false);
    setIsAiCopilotOpen(false);
    setIsDocumentVaultOpen(false);
    setIsOnboardingWizardOpen(false);
    setIsQuickStatementImportOpen(false);
    setIsPaywallVisible(false);
    setPortfolioActiveModal(null);
    setActionFeedback(null);
    setDarkModeEnabled(systemColorScheme === "dark");
    setHapticsEnabledState(true);
    setHapticsEnabled(true);
  }

  if (!isReady) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <StatusBar style="light" />
        <Text style={styles.loadingTitle}>Preparing Asset Array...</Text>
      </SafeAreaView>
    );
  }

  if (portalClientId) {
    return (
      <SafeAreaView style={[styles.authScreen, darkModeEnabled ? styles.authScreenDark : null]}>
        <StatusBar style="light" />
        <View style={styles.authCard}>
          <Text style={styles.authTitle}>Investor portal unavailable</Text>
          <Text style={styles.authText}>Contact your advisor for portfolio information.</Text>
          <Pressable style={styles.secondaryAction} onPress={() => {
            setPortalClientId(null);
            if (Platform.OS === "web" && typeof window !== "undefined" && window.history) {
              const url = new URL(window.location.href);
              for (const key of ["portal", "token", "clientId"]) url.searchParams.delete(key);
              window.history.replaceState({}, "", url.pathname + (url.search || ""));
            }
          }}>
            <Text style={styles.secondaryActionText}>Back to AssetArray</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  if (!authSession) {
    return (
      <SafeAreaView style={[styles.authScreen, darkModeEnabled ? styles.authScreenDark : null]}>
        <StatusBar style="light" />
        <View style={[styles.authCard, { maxWidth: 440, width: "100%", alignSelf: "center" }]}>
          {/* Institutional Header */}
          <View style={{ alignItems: "center", marginBottom: 20 }}>
            <View
              style={{
                width: 48,
                height: 48,
                borderRadius: 9999,
                backgroundColor: "rgba(224, 168, 76, 0.12)",
                borderWidth: 1,
                borderColor: "rgba(224, 168, 76, 0.3)",
                alignItems: "center",
                justifyContent: "center",
                marginBottom: 12,
              }}
            >
              <Ionicons name="shield-checkmark" size={24} color="#E0A84C" />
            </View>
            <Text style={styles.authEyebrow}>ASSET ARRAY INSTITUTIONAL</Text>
            <Text style={[styles.authTitle, { textAlign: "center", fontSize: 24, lineHeight: 30 }]}>
              Advisor Workstation
            </Text>
            <Text style={[styles.authText, { textAlign: "center", marginBottom: 12 }]}>
              Private wealth management and institutional client execution
            </Text>

            {/* Compliance & Security Pills */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 }}>
              <View style={{ backgroundColor: "rgba(255,255,255,0.05)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }}>
                <Text style={{ color: "#94A3B8", fontSize: 10, fontWeight: "600" }}>🔒 HTTPS Transport</Text>
              </View>
              <View style={{ backgroundColor: "rgba(255,255,255,0.05)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }}>
                <Text style={{ color: "#94A3B8", fontSize: 10, fontWeight: "600" }}>🛡️ DPDP Aligned</Text>
              </View>
              <View style={{ backgroundColor: "rgba(255,255,255,0.05)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }}>
                <Text style={{ color: "#94A3B8", fontSize: 10, fontWeight: "600" }}>🏛️ Multi-Tenant RBAC</Text>
              </View>
            </View>
          </View>

          {/* Inline Error Notice */}
          {authErrorMessage ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                backgroundColor: "rgba(239, 68, 68, 0.12)",
                borderWidth: 1,
                borderColor: "rgba(239, 68, 68, 0.35)",
                borderRadius: 8,
                padding: 12,
                marginBottom: 16,
                gap: 8,
              }}
            >
              <Ionicons name="alert-circle" size={18} color="#F87171" />
              <Text style={{ color: "#FCA5A5", fontSize: 13, flex: 1, lineHeight: 18 }}>
                {authErrorMessage}
              </Text>
              <Pressable onPress={() => setAuthErrorMessage(null)} hitSlop={8}>
                <Ionicons name="close" size={18} color="#F87171" />
              </Pressable>
            </View>
          ) : null}

          {/* 1-Click Institutional Google Sign-In on Web */}
          {Platform.OS === "web" && (
            <View style={{ width: "100%", alignItems: "center", marginBottom: 16 }}>
              <GoogleSignInButton
                onSuccess={(idToken) => void handleGoogleLogin(idToken)}
                onError={(err) => {
                  setAuthState("Google Sign-In failed");
                  setAuthErrorMessage(err);
                }}
                disabled={authState.includes("Signing in...")}
              />
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 12, marginBottom: 8, width: "100%" }}>
                <View style={{ flex: 1, height: 1, backgroundColor: "rgba(255,255,255,0.12)" }} />
                <Text style={{ color: "#7f90a8", paddingHorizontal: 12, fontSize: 11, fontWeight: "700", letterSpacing: 0.8 }}>
                  OR SIGN IN WITH CREDENTIALS
                </Text>
                <View style={{ flex: 1, height: 1, backgroundColor: "rgba(255,255,255,0.12)" }} />
              </View>
            </View>
          )}

          {/* Credentials Form */}
          <Text style={{ color: "#94A3B8", fontSize: 12, fontWeight: "600", marginBottom: 6 }}>
            Advisor Identifier or Email
          </Text>
          <TextInput
            value={cloudSettings.authUsername}
            onChangeText={(value) => {
              setCloudSettings((current) => ({ ...current, authUsername: value }));
              if (authErrorMessage) setAuthErrorMessage(null);
            }}
            placeholder="e.g. saksham or advisor@firm.com"
            placeholderTextColor="#64748B"
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.authInput}
          />

          <Text style={{ color: "#94A3B8", fontSize: 12, fontWeight: "600", marginBottom: 6 }}>
            Security Password
          </Text>
          <View style={{ position: "relative", marginBottom: 18 }}>
            <TextInput
              value={authPassword}
              onChangeText={(val) => {
                setAuthPassword(val);
                if (authErrorMessage) setAuthErrorMessage(null);
              }}
              placeholder="Enter account password"
              placeholderTextColor="#64748B"
              secureTextEntry={!showAuthPassword}
              returnKeyType="go"
              onSubmitEditing={() => void loginToBackend()}
              style={[styles.authInput, { marginBottom: 0, paddingRight: 46 }]}
            />
            <Pressable
              onPress={() => setShowAuthPassword((prev) => !prev)}
              style={{
                position: "absolute",
                right: 14,
                top: 0,
                bottom: 0,
                justifyContent: "center",
                alignItems: "center",
              }}
              hitSlop={10}
            >
              <Ionicons
                name={showAuthPassword ? "eye-off-outline" : "eye-outline"}
                size={20}
                color="#94A3B8"
              />
            </Pressable>
          </View>

          <Pressable
            style={[
              styles.primaryButton,
              { backgroundColor: "#E0A84C", opacity: authState === "Signing in..." ? 0.7 : 1 },
            ]}
            onPress={() => void loginToBackend()}
            disabled={authState === "Signing in..."}
          >
            <Text style={[styles.primaryButtonText, { color: "#030712", fontWeight: "700" }]}>
              {authState === "Signing in..." ? "Authenticating..." : "Sign In to Advisory Desk"}
            </Text>
          </Pressable>

          {/* Advanced Server Gateway Config */}
          <View style={{ marginTop: 18, alignItems: "center" }}>
            <Pressable
              onPress={() => setShowAdvancedServerConfig((prev) => !prev)}
              style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
            >
              <Ionicons name="server-outline" size={13} color="#64748B" />
              <Text style={{ color: "#64748B", fontSize: 12 }}>
                {showAdvancedServerConfig ? "Hide server gateway settings" : "Custom server connection"}
              </Text>
            </Pressable>

            {showAdvancedServerConfig && (
              <View
                style={{
                  width: "100%",
                  marginTop: 12,
                  padding: 12,
                  backgroundColor: "rgba(0,0,0,0.3)",
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.08)",
                }}
              >
                <Text style={{ color: "#94A3B8", fontSize: 11, marginBottom: 6 }}>
                  Gateway Endpoint URL
                </Text>
                <TextInput
                  value={cloudSettings.endpoint}
                  onChangeText={(value) =>
                    setCloudSettings((current) => ({ ...current, endpoint: value }))
                  }
                  placeholder={`Default: ${DEFAULT_BACKEND_ENDPOINT}`}
                  placeholderTextColor="#64748B"
                  autoCapitalize="none"
                  style={[styles.authInput, { fontSize: 13, paddingVertical: 8, marginBottom: 8 }]}
                />
                <Pressable
                  onPress={() =>
                    setCloudSettings((current) => ({
                      ...current,
                      endpoint: DEFAULT_BACKEND_ENDPOINT,
                    }))
                  }
                >
                  <Text style={{ color: "#E0A84C", fontSize: 11, textDecorationLine: "underline" }}>
                    Reset to configured gateway ({DEFAULT_BACKEND_ENDPOINT})
                  </Text>
                </Pressable>
              </View>
            )}
          </View>

          <Text style={[styles.authStatusText, { marginTop: 14, fontSize: 11, color: "#64748B" }]}>
            Authorized institutional personnel only • Tamper-evident audit active
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  // Workstation Lock Screen (only when logged in and desk explicitly locked)
  if (!isUnlocked || !deskPinVerifier) {
    const needsSetup = !deskPinVerifier;

    return (
      <SafeAreaView style={[styles.authScreen, darkModeEnabled ? styles.authScreenDark : null]}>
        <StatusBar style="light" />
        <View style={[styles.authCard, { maxWidth: 440, width: "100%", alignSelf: "center" }]}>
          <Text style={styles.authEyebrow}>Asset Array Security</Text>
          <Text style={styles.authTitle}>
            {needsSetup ? "Create your private lock" : "Unlock your advisory desk"}
          </Text>
          <Text style={styles.authText}>
            {needsSetup
              ? "Secure client records, portfolios, follow-up plans, and market communication behind your personal PIN."
              : "Desk is locked for client privacy. Use your PIN or biometrics to resume."}
          </Text>

          {lockedDueToInactivity ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                backgroundColor: "rgba(224, 168, 76, 0.12)",
                borderWidth: 1,
                borderColor: "rgba(224, 168, 76, 0.35)",
                borderRadius: 8,
                padding: 10,
                marginTop: 10,
                marginBottom: 16,
                gap: 8,
              }}
            >
              <Ionicons name="time-outline" size={16} color="#E0A84C" />
              <Text style={{ color: "#E0A84C", fontSize: 12, fontWeight: "600", flex: 1, lineHeight: 16 }}>
                Desk automatically locked after 15 minutes of inactivity to protect client privacy.
              </Text>
            </View>
          ) : null}

          <TextInput
            value={needsSetup ? pinSetup : pinInput}
            onChangeText={needsSetup ? setPinSetup : setPinInput}
            placeholder="Enter 4-6 Digit PIN"
            placeholderTextColor="#7f90a8"
            keyboardType="number-pad"
            secureTextEntry
            maxLength={6}
            style={styles.authInput}
          />

          {needsSetup ? (
            <TextInput
              value={pinConfirmation}
              onChangeText={setPinConfirmation}
              placeholder="Confirm PIN"
              placeholderTextColor="#7f90a8"
              keyboardType="number-pad"
              secureTextEntry
              maxLength={6}
              style={styles.authInput}
            />
          ) : null}
          {deskPinError ? <Text accessibilityRole="alert" style={styles.authText}>{deskPinError}</Text> : null}

          <Pressable
            style={styles.primaryButton}
            disabled={isSavingDeskPin || isOpeningWorkspace}
            onPress={needsSetup ? () => void setupPinAction() : unlockAction}
          >
            <Text style={styles.primaryButtonText}>
              {isOpeningWorkspace ? "Opening workspace…" : isSavingDeskPin ? "Saving PIN…" : needsSetup ? "Save PIN & Enter" : "Unlock with PIN"}
            </Text>
          </Pressable>

          {!needsSetup && biometricEnabled && biometricAvailable ? (
            <Pressable
              style={styles.secondaryAction}
              onPress={() => void handleBiometricUnlock()}
            >
              <Text style={styles.secondaryActionText}>Use biometric unlock</Text>
            </Pressable>
          ) : null}

          <View style={{ marginTop: 16, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Pressable onPress={() => void logoutFromBackend()}>
              <Text style={{ color: "#E0A84C", fontSize: 13, textDecorationLine: "underline" }}>
                Sign In with Different Account
              </Text>
            </Pressable>

            {!needsSetup ? (
              <Pressable onPress={() => void resetLock()}>
                <Text style={{ color: "#7f90a8", fontSize: 13, textDecorationLine: "underline" }}>
                  Reset App Lock
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </SafeAreaView>
    );
  }

  if (isAuthChecking) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <StatusBar style="light" />
        <Text style={styles.loadingTitle}>Verifying secure session...</Text>
      </SafeAreaView>
    );
  }

  if (rosterIssue) {
    const busy = isSyncing || isRetryingRoster;
    return (
      <SafeAreaView style={[styles.authScreen, darkModeEnabled ? styles.authScreenDark : null]}>
        <View style={[styles.authCard, { maxWidth: 480, width: "100%", alignSelf: "center" }]}>
          <Text style={styles.authTitle}>Recover client roster</Text>
          <Text accessibilityRole="alert" style={styles.authText}>{rosterIssue.message}</Text>
          {rosterIssue.replaceable ? (
            <>
              <Text style={styles.authText}>Open a verified cloud backup with the passphrase or old PIN used to create it.</Text>
              <TextInput
                accessibilityLabel="Backup passphrase or old PIN"
                placeholder="Backup passphrase or old PIN"
                placeholderTextColor="#7f90a8"
                value={recoveryPassphrase}
                onChangeText={setRecoveryPassphrase}
                editable={!busy}
                secureTextEntry
                style={styles.authInput}
              />
              <Pressable accessibilityRole="button" style={styles.primaryButton} disabled={busy || !recoveryPassphrase}
                onPress={() => void restoreFromCloud(false, recoveryPassphrase)}>
                <Text style={styles.primaryButtonText}>Review latest backup</Text>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.secondaryAction} disabled={busy || !recoveryPassphrase}
                onPress={() => void restoreFromCloud(true, recoveryPassphrase)}>
                <Text style={styles.secondaryActionText}>Review previous backup</Text>
              </Pressable>
              {!busy ? <LegacyBackupRecoveryForm theme={theme} onPreview={previewLegacyBackup} /> : null}
            </>
          ) : null}
          <Pressable accessibilityRole="button" style={styles.secondaryAction} disabled={busy}
            onPress={() => {
              setIsRetryingRoster(true);
              void loadAccountCache(cacheScope)
                .then(() => setSyncState("Local roster check complete."))
                .catch(() => setSyncState("The saved workspace is still unavailable."))
                .finally(() => setIsRetryingRoster(false));
            }}>
            <Text style={styles.secondaryActionText}>Retry local roster</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.secondaryAction} disabled={busy} onPress={() => void logoutFromBackend()}>
            <Text style={styles.secondaryActionText}>Sign out</Text>
          </Pressable>
          <Text accessibilityLiveRegion="polite" style={styles.authText}>{syncState}</Text>
        </View>
        <ConfirmModal
          visible={pendingConfirm !== null}
          isDesktop={isDesktop}
          theme={theme}
          title={pendingConfirm?.title ?? ""}
          message={pendingConfirm?.message ?? ""}
          confirmLabel={pendingConfirm?.confirmLabel ?? "Restore"}
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            pendingConfirm?.action();
            setPendingConfirm(null);
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={[
        styles.screen,
        darkModeEnabled ? styles.screenDark : null,
        { backgroundColor: theme.colors.background },
      ]}
    >
      {workspaceSaveErrors.length > 0 ? (
        <View style={{ padding: 12, backgroundColor: theme.colors.background }}>
          <Text accessibilityRole="alert" style={{ color: theme.colors.textPrimary }}>
            Could not save {workspaceSaveErrors.join(", ")}. Keep this page open, check local storage, and retry.
          </Text>
          <Pressable accessibilityRole="button" onPress={() => setRosterSaveRetry(current => current + 1)}>
            <Text style={{ color: theme.colors.textPrimary, textDecorationLine: "underline" }}>Retry workspace save</Text>
          </Pressable>
        </View>
      ) : null}
      <AppShell
        isDesktop={isDesktop}
        theme={theme}
        darkModeEnabled={darkModeEnabled}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        visibleTabs={visibleTabs}
        mobileTabs={mobileTabs}
        selectedClient={selectedClient}
        advisorName={authSession?.user?.username || "Senior Wealth Advisor"}
        dueClientsCount={dueClients.length}
        isPro={isPro}
        syncStatus={syncState}
        marketStatus={marketStatus}
        dataQualityPct={dataQualityReport?.overallScore ?? 0}
        dataQualityTier={dataQualityReport?.overallTier ?? "MISSING"}
        activeCurrency={activeCurrency}
        isMarketRefreshing={isMarketRefreshing}
        onRefreshMarket={() => void refreshLiveMarketPrices()}
        onCycleCurrency={cycleCurrency}
        onLockDesk={() => setIsUnlocked(false)}
        onOpenProModal={() => setIsPaywallVisible(true)}
        onQuickAddClient={openAddModal}
        onQuickBroadcast={() => {
          setIsBroadcastModalOpen(true);
        }}
        onQuickImportStatement={() => setIsQuickStatementImportOpen(true)}
        onQuickExportRoster={exportAllClientsCsv}
        onOpenDocumentVault={() => setIsDocumentVaultOpen(true)}
        onClearSelectedClient={() => setSelectedClientId(null)}
        onNavigateTab={(tab, params) => {
          setActiveTab(tab as AppTab);
          if (params?.clientId) setSelectedClientId(params.clientId);
          if (tab === "Portfolios" && params?.view) {
            setPortfolioActiveModal(params.view);
          }
        }}
        insetsBottom={insets.bottom}
        contentBottomPadding={contentBottomPadding}
      >
        {activeCurrency !== "INR" ? (
          <View
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 6,
              marginHorizontal: 12,
              marginTop: 8,
              borderRadius: 6,
              backgroundColor: "rgba(224, 168, 76, 0.12)",
              borderWidth: 1,
              borderColor: "rgba(224, 168, 76, 0.35)",
            }}
          >
            <Text style={{ color: theme.colors.textPrimary, fontSize: 11, fontWeight: "600", flex: 1 }}>
              Indicative static FX ({CURRENCY_REGISTRY[activeCurrency].code}) — display values converted using reference rates; underlying stored records remain in INR.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reset display currency to INR"
              onPress={() => {
                setActiveCurrency("INR");
                void saveCurrencyPreference("INR");
              }}
              style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, backgroundColor: theme.colors.surfaceStrong }}
            >
              <Text style={{ color: theme.colors.brand, fontSize: 11, fontWeight: "700" }}>Reset INR</Text>
            </Pressable>
          </View>
        ) : null}
        {actionFeedback ? (
          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              marginHorizontal: 12,
              marginTop: 8,
              borderRadius: 6,
              backgroundColor:
                actionFeedback.tone === "error"
                  ? "rgba(239, 68, 68, 0.14)"
                  : actionFeedback.tone === "success"
                  ? "rgba(16, 185, 129, 0.14)"
                  : "rgba(56, 189, 248, 0.12)",
              borderWidth: 1,
              borderColor:
                actionFeedback.tone === "error"
                  ? "rgba(239, 68, 68, 0.4)"
                  : actionFeedback.tone === "success"
                  ? "rgba(16, 185, 129, 0.4)"
                  : "rgba(56, 189, 248, 0.35)",
            }}
          >
            <Text style={{ color: theme.colors.textPrimary, fontSize: 12, flex: 1 }}>
              <Text style={{ fontWeight: "800" }}>{actionFeedback.title}: </Text>
              {actionFeedback.message}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss notification"
              onPress={() => setActionFeedback(null)}
              hitSlop={8}
            >
              <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
            </Pressable>
          </View>
        ) : null}
            {activeTab === "Dashboard" ? (
        <AdvisorCommandCenter
          key={cacheScope}
          scope={cacheScope}
          clients={clients}
          goals={goals}
          theme={theme}
          themeMode={themeMode}
          advisorName={authSession?.user?.username}
          meetingRequest={authSession ? async (signal) =>
            requestScheduledMeetings(await identityReviewSession(signal)) : undefined}
          reminderRequest={authSession ? async (signal, completeTaskId) =>
            requestAdvisorPortfolioReminders({ ...await identityReviewSession(signal), completeTaskId }) : undefined}
          onCycleTheme={cycleTheme}
          contentBottomPadding={contentBottomPadding}
          onNavigateTab={(tab, params) => {
            setActiveTab(tab);
            if (params?.clientId) {
              setSelectedClientId(params.clientId);
            }
            if (tab === "Portfolios") {
              if (params?.view === "attribution" || params?.screen === "attribution") {
                setPortfolioActiveModal("attribution");
              } else if (params?.view === "tax-harvest" || params?.screen === "Tax") {
                setPortfolioActiveModal("tax-harvest");
              } else if (params?.view === "rebalance" || params?.screen === "Rebalancer") {
                setPortfolioActiveModal("rebalance");
              } else if (params?.view === "stress" || params?.screen === "Drawdown") {
                setPortfolioActiveModal("stress");
              } else if (params?.view === "whatif") {
                setPortfolioActiveModal("whatif");
              }
            }
            if (tab === "Tools" && params?.calculator) {
              setActiveCalculator(params.calculator);
            }
          }}
          onSelectClient={(clientId) => {
            setSelectedClientId(clientId);
            setActiveTab("Clients");
          }}
          onAddClient={openAddModal}
          onOpenOnboardingWizard={() => setIsOnboardingWizardOpen(true)}
          onGenerateReport={(clientId) => {
            setSelectedClientId(clientId);
            const cl = clients.find((c) => c.id === clientId);
            if (cl) {
              exportClientPdfReport({ client: cl });
            }
          }}
          onBroadcastOutreach={() => {
            setIsBroadcastModalOpen(true);
          }}
          onOpenAiCopilot={() => setIsAiCopilotOpen(true)}
          onOpenAiResearch={() => setActiveTab("AI Research")}
          onOpenDocumentVault={() => setIsDocumentVaultOpen(true)}
        />

      ) : (
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.container,
          { paddingBottom: contentBottomPadding },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {!isDesktop ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 12,
              paddingVertical: 8,
              marginBottom: 10,
              backgroundColor: theme.colors.surface,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ fontSize: 16, fontWeight: "800", color: theme.colors.textPrimary }}>
                {activeTab}
              </Text>
              <SyncBadge isSyncing={isSyncing} syncState={syncState} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Pressable
                onPress={() => setIsPaywallVisible(true)}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 12,
                  backgroundColor: isPro ? "rgba(224, 168, 76, 0.15)" : "rgba(255, 255, 255, 0.08)",
                  borderWidth: 1,
                  borderColor: isPro ? theme.colors.brand : "rgba(255, 255, 255, 0.15)",
                }}
              >
                <Text style={{ fontSize: 10, fontWeight: "800", color: isPro ? theme.colors.brand : theme.colors.textSecondary }}>
                  {isPro ? "👑 PRO" : "⚡ UPGRADE"}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View
            style={[
              styles.pageHeader,
              { backgroundColor: theme.colors.surface },
            ]}
          >
            <View style={styles.heroCopy}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 }}>
                <Text style={[styles.heroEyebrow, { color: theme.colors.brand }]}>Asset Array</Text>
                <SyncBadge isSyncing={isSyncing} syncState={syncState} />
                <Pressable
                  onPress={() => setIsPaywallVisible(true)}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 12,
                    backgroundColor: isPro ? "rgba(224, 168, 76, 0.15)" : "rgba(255, 255, 255, 0.08)",
                    borderWidth: 1,
                    borderColor: isPro ? theme.colors.brand : "rgba(255, 255, 255, 0.15)",
                  }}
                >
                  <Text style={{ fontSize: 10, fontWeight: "800", color: isPro ? theme.colors.brand : theme.colors.textSecondary }}>
                    {isPro ? "👑 PRO" : "⚡ UPGRADE"}
                  </Text>
                </Pressable>
              </View>
              <Text style={[styles.pageHeaderTitle, { color: theme.colors.textPrimary }]}>
                {activeTab}
              </Text>
            </View>
            <View style={styles.heroActionRow}>
              {activeTab !== "AI Research" ? (
                <Pressable
                  style={[styles.secondaryButton, { backgroundColor: theme.colors.surfaceStrong }]}
                  onPress={() => setActiveTab("AI Research")}
                >
                  <Text style={[styles.secondaryButtonText, { color: theme.colors.textPrimary }]}>
                    AI Research
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                style={[styles.secondaryButton, styles.logoutButton]}
                onPress={() => void logoutFromBackend()}
              >
                <Text style={[styles.secondaryButtonText, styles.logoutButtonText]}>Logout</Text>
              </Pressable>
            </View>
          </View>
        )}

        {activeTab === "AI Research" ? (
          <AiResearchScreen
            theme={theme}
            clients={clients}
            aiResearchQuery={aiResearchQuery}
            setAiResearchQuery={setAiResearchQuery}
            runAiResearch={runAiResearch}
            isAiResearchLoading={isAiResearchLoading}
            aiResearchState={aiResearchState}
            aiResearchResult={aiResearchResult}
            selectedAiClient={selectedAiClient}
            setSelectedAiClient={(client) => {
              setSelectedAiClient(client);
              setClientAiRecommendation(null);
            }}
            runClientAiCoPilot={runClientAiCoPilot}
            clientAiRecommendation={clientAiRecommendation}
            onNavigateTab={(tab, params) => {
              setActiveTab(tab as AppTab);
              if (params?.clientId) setSelectedClientId(params.clientId);
            }}
            styles={styles}
          />
        ) : null}


        {activeTab === "Portfolios" ? (
          <>
            <PortfoliosScreen
              theme={theme}
              onNavigateTab={(tab, params) => {
                setActiveTab(tab as AppTab);
                if (params?.query) setAiResearchQuery(params.query);
              }}
              statementImportGateway={statementImportGateway}
              unifiedPortfolioAnalytics={unifiedPortfolioAnalytics}
              taxReporting={taxReporting}
              isMarketRefreshing={isMarketRefreshing}
              refreshLiveMarketPrices={refreshLiveMarketPrices}
              marketStatus={marketStatus}
              currencyDisplay={formatCurrency}
              activeModal={portfolioActiveModal}
              onCloseActiveModal={() => setPortfolioActiveModal(null)}
              isDesktop={isDesktop}
              styles={styles}
            />
            <PortfolioManagerSection
              selectedClient={selectedClient}
              portfolioStats={portfolioStats}
              currencyDisplay={formatCurrency}
              openAddHoldingModal={openAddHoldingModal}
              openEditHoldingModal={openEditHoldingModal}
              deleteHolding={deleteHolding}
              dueClients={dueClients}
              formatReminderDate={formatReminderDate}
              setSelectedClientId={setSelectedClientId}
              categorySummary={categorySummary}
              isDesktop={isDesktop}
              styles={styles}
            />
          </>
        ) : null}

        {activeTab === "Workspace" ? (
          <WorkspaceScreen
            theme={theme}
            isDesktop={isDesktop}
            onLogout={() => void logoutFromBackend()}
            onNavigateTab={(tab, params) => {
              setActiveTab(tab as AppTab);
              if (tab === "Portfolios" && params?.view) {
                setPortfolioActiveModal(params.view);
              } else if (tab === "Tools" && params?.calculator) {
                setActiveCalculator(params.calculator);
              }
            }}
            marketMessage={marketMessage}
            setMarketMessage={setMarketMessage}
            setBroadcastMessage={setBroadcastMessage}
            marketResearchNotes={marketResearchNotes}
            setMarketResearchNotes={setMarketResearchNotes}
            runWorkspaceAiBrief={runWorkspaceAiBrief}
            useAiBriefAsDailyMessage={useAiBriefAsDailyMessage}
            isAiResearchLoading={isAiResearchLoading}
            aiResearchState={aiResearchState}
            aiResearchResult={aiResearchResult}
            categorySummary={categorySummary}
            advisorMessages={advisorMessages}
            advisorMessageDraft={advisorMessageDraft}
            updateAdvisorMessageDraft={updateAdvisorMessageDraft}
            saveAdvisorMessageDraftAction={saveAdvisorMessageDraftAction}
            aggregationSnapshot={aggregationSnapshot}
            connectedAccounts={connectedAccounts}
            currencyDisplay={formatCurrency}
            styles={styles}
          />
        ) : null}

        {activeTab === "Tools" ? (
          <ToolsScreen
            theme={theme}
            activeCalculator={activeCalculator}
            setActiveCalculator={setActiveCalculator}
            cashFlowAmount={cashFlowAmount}
            setCashFlowAmount={setCashFlowAmount}
            cashFlowRate={cashFlowRate}
            setCashFlowRate={setCashFlowRate}
            cashFlowYears={cashFlowYears}
            setCashFlowYears={setCashFlowYears}
            cashFlowFrequency={cashFlowFrequency}
            setCashFlowFrequency={setCashFlowFrequency}
            cashFlowMode={cashFlowMode}
            setCashFlowMode={setCashFlowMode}
            cashFlowResults={cashFlowResults}
            sipAmount={sipAmount}
            setSipAmount={setSipAmount}
            sipRate={sipRate}
            setSipRate={setSipRate}
            sipYears={sipYears}
            setSipYears={setSipYears}
            sipFrequency={sipFrequency}
            setSipFrequency={setSipFrequency}
            sipResults={sipResults}
            goalTargetAmount={goalTargetAmount}
            setGoalTargetAmount={setGoalTargetAmount}
            goalExpectedReturn={goalExpectedReturn}
            setGoalExpectedReturn={setGoalExpectedReturn}
            goalYears={goalYears}
            setGoalYears={setGoalYears}
            goalPlannerResults={goalPlannerResults}
            retirementMonthlyExpense={retirementMonthlyExpense}
            setRetirementMonthlyExpense={setRetirementMonthlyExpense}
            retirementInflation={retirementInflation}
            setRetirementInflation={setRetirementInflation}
            retirementReturn={retirementReturn}
            setRetirementReturn={setRetirementReturn}
            retirementYearsToRetire={retirementYearsToRetire}
            setRetirementYearsToRetire={setRetirementYearsToRetire}
            retirementYearsAfterRetire={retirementYearsAfterRetire}
            setRetirementYearsAfterRetire={setRetirementYearsAfterRetire}
            retirementResults={retirementResults}
            goalDraft={goalDraft}
            updateGoalDraft={updateGoalDraft}
            saveGoalFromDraft={saveGoalFromDraft}
            goalCenterStats={goalCenterStats}
            vaultDocumentDraft={vaultDocumentDraft}
            setVaultDocumentDraft={setVaultDocumentDraft}
            saveVaultDocumentDraftAction={saveVaultDocumentDraftAction}
            onOpenDocumentVault={() => setIsDocumentVaultOpen(true)}
            vaultDocuments={vaultDocuments}
            currencyDisplay={formatCurrency}
            styles={styles}
          />
        ) : null}

        {activeTab === "Clients" ? (
          <ClientsScreen
            key={cacheScope}
            theme={theme}
            isDesktop={isDesktop}
            activeCurrency={activeCurrency}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            categoryFilter={categoryFilter}
            setCategoryFilter={setCategoryFilter}
            filterMode={filterMode}
            setFilterMode={setFilterMode}
            selectedClientIds={selectedClientIds}
            selectAllVisibleClients={selectAllVisibleClients}
            clearSelectedClients={clearSelectedClients}
            setIsBroadcastModalOpen={setIsBroadcastModalOpen}
            filteredClients={filteredClients}
            identityReview={authSession && !rosterIssue ? {
              scope: cacheScope,
              clients,
              load: async signal => loadServerClientIdentities(await identityReviewSession(signal)),
              changeLink: async (signal, change) => changeClientIdentityLink({ ...await identityReviewSession(signal), change }),
              requestPortfolioDates: async (signal, linkId, change) =>
                requestPortfolioEventSharing({ ...await identityReviewSession(signal), linkId, change }),
              requestPortfolioTotals: async (signal, linkId) =>
                requestPortfolioComparison({ ...await identityReviewSession(signal), linkId }),
            } : undefined}
            selectedClientId={selectedClientId}
            setSelectedClientId={setSelectedClientId}
            toggleSelectedClient={toggleSelectedClient}
            selectedClient={selectedClient}
            getClientAvatar={getClientAvatar}
            formatReminderDate={formatReminderDate}
            isReminderDue={isReminderDue}
            contactClient={contactClient}
            isPro={isPro}
            setIsPaywallVisible={setIsPaywallVisible}
            exportClientPdfReport={exportClientPdfReport}
            advisorName={authSession?.user?.username || cloudSettings.ownerName || "Asset Array Advisor"}
            openEditModal={openEditModal}
            deleteClient={deleteClient}
            onAddClient={openAddModal}
            onOpenOnboardingWizard={() => setIsOnboardingWizardOpen(true)}
            selectedClientInsights={selectedClientInsights}
            selectedClientMessageDraft={selectedClientMessageDraft}
            selectedClientReportDraft={selectedClientReportDraft}
            statementImportGateway={statementImportGateway}
            goals={goals}
            onNavigateTab={(tab, params) => {
              setActiveTab(tab as AppTab);
              if (tab === "Portfolios" && params?.view) {
                setPortfolioActiveModal(params.view);
              } else if (tab === "Tools" && params?.calculator) {
                setActiveCalculator(params.calculator);
              }
            }}
            styles={styles}
          />
        ) : null}

        {activeTab === "Settings" ? (
          <SettingsScreen
            scope={cacheScope}
            biometricAvailable={biometricAvailable}
            googleLinked={authSession?.user.googleLinked}
            linkGoogle={authSession ? linkDeskGoogle : undefined}
            theme={theme}
            authState={authState}
            syncState={syncState}
            isPro={isPro}
            setIsPro={setIsPro}
            setIsPaywallVisible={setIsPaywallVisible}
            biometricEnabled={biometricEnabled}
            toggleBiometric={toggleBiometric}
            hapticsEnabled={hapticsEnabled}
            toggleHaptics={toggleHaptics}
            resetLock={resetLock}
            darkModeEnabled={darkModeEnabled}
            toggleDarkMode={toggleDarkMode}
            themeMode={themeMode}
            onSetThemeMode={(m) => {
              setThemeMode(m);
              setDarkModeEnabled(m !== "light");
              void saveThemePreference(m);
            }}
            setIsSyncModalOpen={setIsSyncModalOpen}
            syncToCloud={syncToCloud}
            restoreFromCloud={restoreFromCloud}
            previewLegacyBackup={previewLegacyBackup}
            clearAllLocalData={clearAllLocalData}
            requestConfirm={requestConfirm}
            setIsBroadcastModalOpen={setIsBroadcastModalOpen}
            appVersion={APP_VERSION}
            openPrivacyPolicy={openPrivacyPolicy}
            openTermsAndConditions={openTermsAndConditions}
            contactSupport={contactSupport}
            reportBug={reportBug}
            aiProviderStatus={aiProviderStatus}
            finnhubConfigured={finnhubConfigured}
            styles={styles}
          />
        ) : null}
      </ScrollView>
      )}
      </AppShell>


      <AiWealthCopilot
        providerStatus={aiProviderStatus}
        theme={theme}
        isOpen={isAiCopilotOpen}
        onOpenChange={setIsAiCopilotOpen}
        bottomOffset={!isDesktop ? insets.bottom + 68 : 24}
        accessToken={authSession?.accessToken ?? null}
        endpoint={cloudSettings.endpoint}
        onUnauthorized={refreshAccessTokenIfNeeded}
        allClients={clients}
        selectedClientId={selectedClientId}
        onSelectClientId={(id) => setSelectedClientId(id)}
        goals={goals}
        unifiedPortfolioAnalytics={unifiedPortfolioAnalytics}
        activeCurrency={activeCurrency}
        onOpenHoldingModal={(holdingPrefill) => {
          if (holdingPrefill) {
            setHoldingDraft({
              assetName: holdingPrefill.assetName || "",
              assetClass: holdingPrefill.assetClass || "Stocks",
              ticker: holdingPrefill.ticker || "",
              quantity: holdingPrefill.quantity || "",
              investedValue: holdingPrefill.investedValue || "",
              currentValue: holdingPrefill.currentValue || "",
              targetWeight: holdingPrefill.targetWeight || "",
              notes: holdingPrefill.notes || "",
            });
            setPortfolioMode("add");
            setEditingHoldingId(null);
          }
          setIsPortfolioModalOpen(true);
        }}
        onDraftWhatsApp={(client, message) => {
          if (client) {
            setSelectedClientId(client.id);
            setSelectedClientIds([client.id]);
          }
          setBroadcastChannel("WhatsApp");
          setBroadcastMessage(message);
          setIsBroadcastModalOpen(true);
        }}
        onNavigateToTab={(tab) => {
          setActiveTab(tab as AppTab);
        }}
      />

      <AppModalsHost
        theme={theme}
        isDesktop={isDesktop}
        insetsBottom={insets.bottom}
        isEditorOpen={isEditorOpen}
        editorMode={editorMode}
        draft={draft}
        updateDraft={updateDraft}
        closeEditor={closeEditor}
        submitDraft={submitDraft}
        isPortfolioModalOpen={isPortfolioModalOpen}
        portfolioMode={portfolioMode}
        holdingDraft={holdingDraft}
        updateHoldingDraft={updateHoldingDraft}
        closeHoldingModal={closeHoldingModal}
        saveHolding={saveHolding}
        pendingConfirm={pendingConfirm}
        setPendingConfirm={setPendingConfirm}
        isSyncModalOpen={isSyncModalOpen}
        setIsSyncModalOpen={setIsSyncModalOpen}
        cloudSettings={cloudSettings}
        setCloudSettings={setCloudSettings}
        defaultBackendEndpoint={DEFAULT_BACKEND_ENDPOINT}
        authState={authState}
        authSession={authSession}
        logoutFromBackend={logoutFromBackend}
        saveCloudSettingsAction={saveCloudSettingsAction}
        isBroadcastModalOpen={isBroadcastModalOpen}
        setIsBroadcastModalOpen={setIsBroadcastModalOpen}
        broadcastChannel={broadcastChannel}
        setBroadcastChannel={setBroadcastChannel}
        broadcastMessage={broadcastMessage}
        setBroadcastMessage={setBroadcastMessage}
        clients={clients}
        selectedClientIds={selectedClientIds}
        setSelectedClientIds={setSelectedClientIds}
        toggleSelectedClient={toggleSelectedClient}
        aboutSheet={aboutSheet}
        setAboutSheet={setAboutSheet}
        isPaywallVisible={isPaywallVisible}
        setIsPaywallVisible={setIsPaywallVisible}
        revenueCatPackages={revenueCatPackages}
        isPaywallLoading={isPaywallLoading}
        setIsPaywallLoading={setIsPaywallLoading}
        setIsPro={setIsPro}
        isDocumentVaultOpen={isDocumentVaultOpen}
        setIsDocumentVaultOpen={setIsDocumentVaultOpen}
        selectedClient={selectedClient}
        vaultScope={cacheScope}
        onSelectVaultClient={setSelectedClientId}
        statementImportGateway={statementImportGateway}
      />

      <StatementImportModal
        visible={isQuickStatementImportOpen}
        onClose={() => setIsQuickStatementImportOpen(false)}
        theme={theme}
        gateway={statementImportGateway}
      />
      <ClientOnboardingWizardModal
        visible={isOnboardingWizardOpen}
        isDesktop={isDesktop}
        theme={theme}
        onClose={() => setIsOnboardingWizardOpen(false)}
        onCompleteOnboarding={handleCompleteOnboarding}
      />
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <GlobalStyleInjector />
      <AppContent />
    </SafeAreaProvider>
  );
}

