import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import React from "react";
const { renderToStaticMarkup } = require("react-dom/server") as {
  renderToStaticMarkup: (element: React.ReactElement) => string;
};

const capturedPressables: Array<{ label: string; onPress?: () => void; props: any }> = [];

function flattenText(node: any): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(flattenText).join(" ");
  if (React.isValidElement(node)) {
    return flattenText((node.props as any)?.children);
  }
  return "";
}

const RN_ONLY_PROPS = new Set([
  "accessibilityLabel",
  "accessibilityRole",
  "accessibilityState",
  "accessibilityViewIsModal",
  "activeOpacity",
  "animationType",
  "contentContainerStyle",
  "ellipsizeMode",
  "hitSlop",
  "horizontal",
  "keyboardType",
  "numberOfLines",
  "onChangeText",
  "onLayout",
  "onPress",
  "onRequestClose",
  "placeholderTextColor",
  "refreshControl",
  "showsHorizontalScrollIndicator",
  "showsVerticalScrollIndicator",
  "transparent",
]);

function flattenStyleProp(style: any): Record<string, any> | undefined {
  const raw = typeof style === "function" ? style({ pressed: false, hovered: false }) : style;
  if (!raw) return undefined;
  const list = Array.isArray(raw) ? raw.flat(Infinity) : [raw];
  const merged = Object.assign({}, ...list.filter((item) => item && typeof item === "object"));
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function stripRnProps(props: any) {
  const out: any = {};
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "style") {
      const flat = flattenStyleProp(v);
      if (flat) out.style = flat;
    } else if (!RN_ONLY_PROPS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

const makeTag = (tag: string) => {
  return ({ children, ...props }: any) => React.createElement(tag, stripRnProps(props), children);
};

jest.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (obj: any) => obj?.web ?? obj?.default ?? Object.values(obj || {})[0],
  },
  useWindowDimensions: () => ({ width: 1280, height: 800, scale: 1, fontScale: 1 }),
  StyleSheet: {
    create: (styles: any) => styles,
    flatten: (s: any) => (Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean)) : s || {}),
  },
  Animated: {
    Value: class {
      constructor(_v: number) {}
      setValue() {}
      interpolate() {
        return 1;
      }
    },
    timing: () => ({ start: (cb?: () => void) => cb?.() }),
    spring: () => ({ start: (cb?: () => void) => cb?.() }),
    parallel: () => ({ start: (cb?: () => void) => cb?.() }),
    createAnimatedComponent: (Comp: any) => Comp,
    View: makeTag("div"),
    Text: makeTag("span"),
  },
  AccessibilityInfo: {
    isReduceMotionEnabled: jest.fn().mockResolvedValue(false),
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
  Alert: { alert: jest.fn() },
  View: makeTag("div"),
  Text: makeTag("span"),
  Image: ({ source, ...props }: any) => {
    const uri = typeof source === "string" ? source : source?.uri || "";
    return React.createElement("img", { ...(uri ? { src: uri } : {}), ...stripRnProps(props) });
  },
  RefreshControl: makeTag("div"),
  TextInput: ({ value, placeholder, ...props }: any) =>
    React.createElement("input", { ...stripRnProps(props), defaultValue: value ?? "", placeholder }),
  ScrollView: makeTag("div"),
  ActivityIndicator: makeTag("span"),
  Switch: ({ value, disabled, accessibilityLabel, ...props }: any) =>
    React.createElement("input", {
      type: "checkbox",
      checked: Boolean(value),
      disabled: Boolean(disabled),
      "aria-label": accessibilityLabel,
      readOnly: true,
      ...stripRnProps(props),
    }),
  Modal: ({ visible, children, onRequestClose, ...props }: any) =>
    visible ? React.createElement("div", { "data-modal": "true", ...stripRnProps(props) }, children) : null,
  Pressable: ({ children, onPress, accessibilityLabel, ...props }: any) => {
    const label = accessibilityLabel || flattenText(children).trim();
    if (onPress) {
      capturedPressables.push({ label, onPress, props });
    }
    return React.createElement("button", { type: "button", "aria-label": label, ...stripRnProps(props) }, children);
  },
  TouchableOpacity: ({ children, onPress, accessibilityLabel, ...props }: any) => {
    const label = accessibilityLabel || flattenText(children).trim();
    if (onPress) {
      capturedPressables.push({ label, onPress, props });
    }
    return React.createElement("button", { type: "button", "aria-label": label, ...stripRnProps(props) }, children);
  },
}));

jest.mock("@expo/vector-icons", () => ({
  Ionicons: ({ name }: any) => React.createElement("span", { "data-icon": name }),
}));

jest.mock("@react-native-async-storage/async-storage", () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (k: string) => (store.has(k) ? store.get(k)! : null)),
      setItem: jest.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        store.delete(k);
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
    },
  };
});

const secureStoreMemory = new Map<string, string>();
jest.mock("../src/platform/storage", () => ({
  storageService: {
    getSecureItem: jest.fn(async (key: string) => secureStoreMemory.get(key) ?? null),
    setSecureItem: jest.fn(async (key: string, val: string) => {
      secureStoreMemory.set(key, val);
    }),
    removeSecureItem: jest.fn(async (key: string) => {
      secureStoreMemory.delete(key);
    }),
  },
}));

const workspaceMemory = new Map<string, string>();
jest.mock("../src/services/protectedWorkspace", () => ({
  readWorkspaceRecords: jest.fn(async (key: string) => {
    const raw = workspaceMemory.get(key);
    return raw ? JSON.parse(raw) : [];
  }),
  writeWorkspaceValue: jest.fn(async (key: string, val: string) => {
    workspaceMemory.set(key, val);
  }),
}));

jest.mock("../src/services/haptics", () => ({
  triggerSuccessHaptic: jest.fn().mockResolvedValue(undefined),
  triggerLightHaptic: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../src/services/network", () => ({
  useNetworkStatus: () => ({ isOnline: true }),
}));

jest.mock("../src/components/ClientIdentityReview", () => ({
  ClientIdentityReview: () => null,
}));

jest.mock("../src/components/PortfolioDateSharing", () => ({
  PortfolioDateSharing: () => null,
}));

jest.mock("../src/components/PortfolioComparison", () => ({
  PortfolioComparison: () => null,
}));

jest.mock("../src/features/advisor/Client360Modal", () => ({
  Client360Modal: () => null,
}));

import { storageService } from "../src/platform/storage";
import { writeWorkspaceValue, readWorkspaceRecords } from "../src/services/protectedWorkspace";
import { OllamaProvider } from "../src/services/aiGateway/providers/ollama";
import { PIN_KEY, useInactivityLock } from "../src/hooks/useInactivityLock";
import { deskPinStorageKey, matchesDeskPin } from "../src/services/deskPin";
import { generateDailyAdvisorBrief } from "../src/services/advisor/dailyBrief";
import { realTimeMarket } from "../src/services/realTimeMarket";
import { currencyDisplay } from "../src/services/wealthHelpers";
import {
  INDICATIVE_FX_DISCLOSURE,
  convertCurrency,
  getCurrencyDisplayMeta,
} from "../src/services/currency";
import {
  calculateCashFlow,
  calculateGoalPlanner,
  calculateRetirement,
  calculateSip,
} from "../src/services/calculators";
import { SyncBadge, resolveSyncBadgePresentation } from "../src/components/SyncBadge";
import { DesktopSidebar } from "../src/components/DesktopSidebar";
import { ShadowWealthModal } from "../src/components/modals/ShadowWealthModal";
import { FamilyVaultModal } from "../src/components/modals/FamilyVaultModal";
import { FundXrayModal } from "../src/components/modals/FundXrayModal";
import { ConstitutionModal } from "../src/components/modals/ConstitutionModal";
import { MonteCarloModal } from "../src/components/modals/MonteCarloModal";
import { ClientPortalModal } from "../src/components/modals/ClientPortalModal";
import { PaywallScreen } from "../src/screens/PaywallScreen";
import { ClientsScreen } from "../src/screens/ClientsScreen";
import { SettingsScreen } from "../src/screens/SettingsScreen";
import { ToolsScreen } from "../src/screens/ToolsScreen";
import { AdvisorCommandCenter } from "../src/features/advisor/AdvisorCommandCenter";
import { buildAppTheme } from "../src/theme";
import { Client } from "../src/types/wealth";

const darkTheme = buildAppTheme("dark");

const express = require("express");
const { createAiRouter } = require("../backend/v4/ai/aiRoutes");

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close((err) => (err ? reject(err) : resolve(port)));
      } else {
        srv.close(() => reject(new Error("Could not determine free port")));
      }
    });
  });
}

async function startTestAiServer() {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { id: "adv_1", role: "ADVISOR", firmId: "firm_alpha" };
    req.tenant = { firmId: "firm_alpha" };
    next();
  });
  app.use("/api/v4/ai", createAiRouter());

  const port = await getFreePort();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const dummyStyles = new Proxy(
  {},
  {
    get: () => ({}),
  }
);

describe("Phase 1 Repair Audit Closure (AA-02, AA-17, AA-39, AA-43, AA-44, AA-45, AA-48, AA-53, AA-55, AA-56)", () => {
  beforeEach(() => {
    capturedPressables.length = 0;
    secureStoreMemory.clear();
    workspaceMemory.clear();
    jest.clearAllMocks();
  });

  describe("AA-17: firebase.json CSP-Report-Only & Security Headers", () => {
    test("includes Content-Security-Policy-Report-Only and core security headers", () => {
      const firebasePath = path.resolve(__dirname, "../firebase.json");
      const config = JSON.parse(fs.readFileSync(firebasePath, "utf8"));
      const rootHeaderRule = config.hosting.headers.find((h: any) => h.source === "**");
      expect(rootHeaderRule).toBeDefined();

      const headerMap = new Map<string, string>(
        rootHeaderRule.headers.map((h: any) => [h.key, h.value])
      );
      expect(headerMap.get("X-Frame-Options")).toBe("DENY");
      expect(headerMap.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headerMap.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(headerMap.get("Permissions-Policy")).toContain("camera=()");

      const csp = headerMap.get("Content-Security-Policy-Report-Only");
      expect(csp).toBeTruthy();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).toContain("https://accounts.google.com");
      expect(csp).toContain("https://assetarray.onrender.com");
      expect(csp).toContain("https://fonts.gstatic.com");
    });
  });

  describe("AA-55: /api/ready 503 diagnostic shape", () => {
    test("returns HTTP 503 with retryAfterSeconds: 5 and dbState when MongoDB is unavailable", async () => {
      const port = await getFreePort();
      const serverEntry = path.resolve(__dirname, "../backend/server.js");
      const child = spawn(process.execPath, [serverEntry], {
        env: {
          ...process.env,
          NODE_ENV: "development",
          PORT: String(port),
          MONGO_URI: "mongodb://127.0.0.1:1/assetarray_ready_probe?serverSelectionTimeoutMS=250",
          MONGO_DB_NAME: "assetarray_ready_probe",
          AUTH_REQUIRED: "true",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });

      try {
        let readyRes: Response | null = null;
        for (let attempt = 0; attempt < 60; attempt++) {
          try {
            readyRes = await fetch(`http://127.0.0.1:${port}/api/ready`);
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        expect(readyRes).not.toBeNull();
        expect(readyRes!.status).toBe(503);
        const body = await readyRes!.json();
        expect(body).toMatchObject({
          ready: false,
          db: "unavailable",
          transactionalWrites: false,
          authRequired: true,
          retryAfterSeconds: 5,
        });
        expect(["connecting", "unavailable"]).toContain(body.dbState);
        expect(body.release).toBeDefined();
      } finally {
        child.kill("SIGTERM");
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 1500);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve(undefined);
          });
        });
      }
    }, 20000);
  });

  describe("AA-44: backend/v4/ai/aiRoutes.js PII scrubbing, tax 503, and 503 on missing snapshot", () => {
    let srv: Awaited<ReturnType<typeof startTestAiServer>>;

    beforeAll(async () => {
      srv = await startTestAiServer();
    });

    afterAll(async () => {
      await srv.close();
    });

    const piiSnapshot = {
      snapshotId: "snap_pii_1",
      clientSnapshot: {
        name: "Rohan Malhotra",
        pan: "ABCDE1234F",
        phone: "9876543210",
        email: "rohan.malhotra@example.com",
        riskCategory: "GROWTH",
      },
      portfolioSnapshot: {
        totalAUM: 2500000,
        driftScore: 12.5,
        healthScore: 81,
        topHoldingsSummary: [{ symbol: "HDFCBANK", weightPct: 24 }],
      },
    };

    test("POST /explain returns 503 when portfolioSnapshot is missing and 200 with PII scrubbed when present", async () => {
      const noSnap = await fetch(`${srv.baseUrl}/api/v4/ai/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: "Portfolio allocation drift analysis",
          publicResearchConfirmed: true,
          contextSnapshot: { clientSnapshot: piiSnapshot.clientSnapshot },
        }),
      });
      expect(noSnap.status).toBe(503);
      const noSnapBody = await noSnap.json();
      expect(noSnapBody.code).toBe("AI_EXPLANATION_UNAVAILABLE");
      expect(JSON.stringify(noSnapBody)).not.toContain("Deterministic analysis for topic");

      const taxRes = await fetch(`${srv.baseUrl}/api/v4/ai/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: "Estimate capital gains tax liability for FY 2025-26",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(taxRes.status).toBe(503);

      const piiRejected = await fetch(`${srv.baseUrl}/api/v4/ai/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: "Review equity concentration for Rohan Malhotra PAN ABCDE1234F",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(piiRejected.status).toBe(400);

      const okRes = await fetch(`${srv.baseUrl}/api/v4/ai/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: "Review equity concentration and allocation drift",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(okRes.status).toBe(200);
      const okSerialized = JSON.stringify(await okRes.json());
      expect(okSerialized).not.toContain("Rohan Malhotra");
      expect(okSerialized).not.toContain("ABCDE1234F");
      expect(okSerialized).not.toContain("9876543210");
      expect(okSerialized).not.toContain("rohan.malhotra@example.com");
    });

    test("POST /meeting-brief scrubs PII from clientSnapshot/tasks and rejects tax queries with 503", async () => {
      const taxRes = await fetch(`${srv.baseUrl}/api/v4/ai/meeting-brief`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: "cli_1",
          topic: "Tax harvesting strategy",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(taxRes.status).toBe(503);

      const res = await fetch(`${srv.baseUrl}/api/v4/ai/meeting-brief`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: "cli_1",
          contextSnapshot: {
            ...piiSnapshot,
            workflowSnapshot: {
              openTasksCount: 1,
              openTaskTitles: [
                "Call Rohan Malhotra at 9876543210 or rohan.malhotra@example.com about ABCDE1234F",
              ],
            },
          },
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain("Rohan Malhotra");
      expect(serialized).not.toContain("ABCDE1234F");
      expect(serialized).not.toContain("9876543210");
      expect(serialized).not.toContain("rohan.malhotra@example.com");
      expect(body.taxOpportunities.title).toBe("Tax analysis unavailable");
    });

    test("POST /challenge returns 503 without snapshot, rejects tax queries with 503, and scrubs PII", async () => {
      const noSnap = await fetch(`${srv.baseUrl}/api/v4/ai/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thesis: "Reduce equity allocation",
          contextSnapshot: { clientSnapshot: piiSnapshot.clientSnapshot },
        }),
      });
      expect(noSnap.status).toBe(503);

      const taxRes = await fetch(`${srv.baseUrl}/api/v4/ai/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thesis: "Realize LTCG tax harvesting before March",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(taxRes.status).toBe(503);

      const piiRejected = await fetch(`${srv.baseUrl}/api/v4/ai/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thesis: "Reduce HDFCBANK concentration for Rohan Malhotra (rohan.malhotra@example.com)",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(piiRejected.status).toBe(400);

      const okRes = await fetch(`${srv.baseUrl}/api/v4/ai/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thesis: "Reduce HDFCBANK concentration to align with mandate drift targets",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(okRes.status).toBe(200);
      const serialized = JSON.stringify(await okRes.json());
      expect(serialized).not.toContain("Rohan Malhotra");
      expect(serialized).not.toContain("ABCDE1234F");
      expect(serialized).not.toContain("9876543210");
      expect(serialized).not.toContain("rohan.malhotra@example.com");
    });

    test("POST /draft-communication scrubs PII and rejects tax queries with 503", async () => {
      const taxRes = await fetch(`${srv.baseUrl}/api/v4/ai/draft-communication`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: "EMAIL",
          purpose: "STCG tax calculation summary",
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(taxRes.status).toBe(503);

      const piiRejected = await fetch(`${srv.baseUrl}/api/v4/ai/draft-communication`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: "EMAIL",
          purpose: "Quarterly rebalance check-in for Rohan Malhotra",
          keyPoints: ["Portfolio drift is 12.5%"],
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(piiRejected.status).toBe(400);

      const res = await fetch(`${srv.baseUrl}/api/v4/ai/draft-communication`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: "EMAIL",
          purpose: "Quarterly rebalance check-in",
          keyPoints: [
            "Confirm phone 9876543210 and PAN ABCDE1234F for Rohan Malhotra before execution",
            "Portfolio drift is 12.5%",
          ],
          contextSnapshot: piiSnapshot,
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain("Rohan Malhotra");
      expect(serialized).not.toContain("ABCDE1234F");
      expect(serialized).not.toContain("9876543210");
      expect(serialized).not.toContain("rohan.malhotra@example.com");
      expect(body.draftBody).toContain("Dear Client,");
    });
  });

  describe("AA-43: OllamaProvider disables direct localhost:11434 on non-loopback HTTPS origins", () => {
    const originalWindow = (global as any).window;
    const originalFetch = global.fetch;

    afterEach(() => {
      (global as any).window = originalWindow;
      global.fetch = originalFetch;
    });

    test("blocks direct local Ollama fallback when window.location is non-loopback HTTPS", async () => {
      (global as any).window = {
        location: { hostname: "asset-array.web.app", protocol: "https:" },
      };
      const fetchSpy = jest.fn().mockResolvedValue({ ok: false, status: 503 });
      global.fetch = fetchSpy as any;

      const provider = new OllamaProvider("https://assetarray.onrender.com", "http://localhost:11434");
      expect(provider.canUseDirectLocal()).toBe(false);
      expect(provider.getStatus()).toBe("NOT_CONFIGURED");
      expect(await provider.probeAvailability()).toBe("NOT_CONFIGURED");
      expect(fetchSpy).not.toHaveBeenCalled();

      await expect(
        provider.streamResponse("Summarize portfolio", "FAST_SUMMARY", undefined, {
          onToken: jest.fn(),
        })
      ).rejects.toThrow();
      const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
      expect(calledUrls.some((u) => u.includes("localhost:11434"))).toBe(false);
    });

    test("allows direct local probe only on loopback origin", async () => {
      (global as any).window = {
        location: { hostname: "localhost", protocol: "http:" },
      };
      const fetchSpy = jest.fn().mockResolvedValue({ ok: false, status: 404 });
      global.fetch = fetchSpy as any;

      const provider = new OllamaProvider("https://assetarray.onrender.com", "http://localhost:11434");
      expect(provider.canUseDirectLocal()).toBe(true);
      expect(await provider.probeAvailability()).toBe("NOT_CONFIGURED");
      expect(fetchSpy).toHaveBeenCalledWith(
        "http://localhost:11434/api/tags",
        expect.objectContaining({ method: "GET" })
      );
    });
  });

  describe("AA-02: useInactivityLock does not persist raw PIN_KEY plaintext and uses salted DeskPinVerifier", () => {
    test("saves salted verifier under scoped key and purges legacy PIN_KEY", async () => {
      let hookApi: ReturnType<typeof useInactivityLock> | null = null;
      const Harness = () => {
        hookApi = useInactivityLock({
          authSession: {
            token: "tok",
            refreshToken: "ref",
            user: { id: "u_1", firmId: "f_1", name: "Advisor", role: "ADVISOR", username: "adv" },
          } as any,
          lockScope: "prod:f_1:u_1",
        });
        return null;
      };

      renderToStaticMarkup(React.createElement(Harness));
      expect(hookApi).not.toBeNull();

      await hookApi!.handleSaveNewDeskPin("4829");

      expect(storageService.removeSecureItem).toHaveBeenCalledWith(PIN_KEY);
      const setCalls = (storageService.setSecureItem as jest.Mock).mock.calls;
      expect(setCalls.some(([k]) => k === PIN_KEY)).toBe(false);
      expect(setCalls.length).toBe(1);

      const [savedKey, savedPayload] = setCalls[0];
      expect(savedKey).toBe(deskPinStorageKey("prod:f_1:u_1"));
      expect(savedPayload).not.toContain("4829");

      const parsed = JSON.parse(savedPayload);
      expect(parsed.version).toBe(1);
      expect(parsed.salt).toMatch(/^[a-f0-9]{32}$/);
      expect(parsed.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(parsed.biometricEnabled).toBe(false);
      expect(matchesDeskPin("4829", parsed)).toBe(true);
      expect(matchesDeskPin("9999", parsed)).toBe(false);

      hookApi!.resetLock();
      expect(storageService.removeSecureItem).toHaveBeenCalledWith(PIN_KEY);
      expect(storageService.removeSecureItem).toHaveBeenCalledWith(savedKey);
    });
  });

  describe("AA-45: dailyBrief honest empty states & no hardcoded market quote fallback", () => {
    test("empty clients / 0 holdings produces honest empty-state brief without 'Desk Operating Normally'", () => {
      const brief = generateDailyAdvisorBrief({
        actions: [],
        opportunities: [],
        clients: [],
        marketQuotes: [],
        asOfDate: "2026-12-10T09:00:00.000Z",
      });

      expect(brief.headline).toBe("No Client Portfolios Tracked Yet");
      expect(brief.headline).not.toContain("Desk Operating Normally");
      expect(brief.summary).toContain("No client portfolios tracked yet");
      expect(brief.clientTrends.join(" ")).not.toContain("All active retirement and education milestones are on track");
    });

    test("returns empty marketContext when realTimeMarket.getQuotes throws (no hardcoded NIFTY/SENSEX/USDINR)", () => {
      const spy = jest.spyOn(realTimeMarket, "getQuotes").mockImplementation(() => {
        throw new Error("Market feed unavailable");
      });
      try {
        const brief = generateDailyAdvisorBrief({
          actions: [],
          opportunities: [],
          clients: [],
          asOfDate: "2026-12-10T09:00:00.000Z",
        });
        expect(brief.marketContext).toEqual([]);
        const serialized = JSON.stringify(brief);
        expect(serialized).not.toContain("24850.3");
        expect(serialized).not.toContain("81340.5");
        expect(serialized).not.toContain("83.92");
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("Currency formatting & indicative FX disclosure (wealthHelpers.ts & currency.ts)", () => {
    test("currencyDisplay maintains 1-arg INR backwards compatibility and converts non-INR currencies", () => {
      expect(currencyDisplay("150000")).toBe("₹1,50,000");
      expect(currencyDisplay("839000", "INR")).toBe("₹8,39,000");

      const usdOut = currencyDisplay("839000", "USD");
      expect(usdOut).toMatch(/^\$10,000/);

      const expectedUsd = convertCurrency(839000, "INR", "USD");
      expect(expectedUsd).toBeCloseTo(10000, 4);
      expect(INDICATIVE_FX_DISCLOSURE).toContain("static indicative FX");
      expect(getCurrencyDisplayMeta("INR")).toMatchObject({ isConverted: false, disclosure: null });
      expect(getCurrencyDisplayMeta("USD")).toMatchObject({
        isConverted: true,
        isIndicativeFx: true,
      });
      expect(getCurrencyDisplayMeta("USD").disclosure).toContain("Indicative static FX");
    });
  });

  describe("SyncBadge.tsx & DesktopSidebar.tsx status truth", () => {
    test("'Offline only', 'Not connected', and 'Local' never show green 'Synced'", () => {
      for (const state of ["Offline only", "Not connected", "Local", "Local Only", ""]) {
        const pres = resolveSyncBadgePresentation(false, true, state, false);
        expect(pres.statusText).toBe("Local Only");
        expect(pres.badgeColor).not.toBe("#11c49b");

        const badgeHtml = renderToStaticMarkup(
          React.createElement(SyncBadge, { syncState: state, isSyncing: false, hasError: false })
        );
        expect(badgeHtml).toContain("Local Only");
        expect(badgeHtml).not.toContain(">Synced<");

        const sidebarHtml = renderToStaticMarkup(
          React.createElement(DesktopSidebar, {
            theme: darkTheme,
            activeTab: "Dashboard",
            tabs: [{ key: "Dashboard", label: "Dashboard" }],
            onChange: jest.fn(),
            onQuickAddClient: jest.fn(),
            onQuickBroadcast: jest.fn(),
            onLockDesk: jest.fn(),
            syncStatus: state,
          })
        );
        expect(sidebarHtml).toContain("LOCAL ONLY");
        expect(sidebarHtml).not.toContain("VAULT SYNCED");
      }

      const syncedPres = resolveSyncBadgePresentation(false, true, "Synced", false);
      expect(syncedPres.statusText).toBe("Synced");
      expect(syncedPres.badgeColor).toBe("#11c49b");
    });
  });

  describe("AA-39, AA-48, AA-56: Empty-data honesty & modal quarantine", () => {
    const emptyClient: Client = {
      id: "cli_empty",
      name: "Asha Rao",
      phone: "9988776655",
      email: "asha@example.com",
      category: "HNI",
      riskProfile: "Moderate",
      preferredChannel: "Email",
      watchlist: [],
      notes: "",
      city: "Bengaluru",
      allocation: "",
      reminderDate: "",
      priority: "Medium",
      lastContact: "Never",
      updateHistory: [],
      portfolio: [],
    };

    test("ShadowWealthModal shows ₹0.00 Cr and scopes storage instead of ₹23.82 Cr demo preload", async () => {
      const html = renderToStaticMarkup(
        React.createElement(ShadowWealthModal, {
          visible: true,
          onClose: jest.fn(),
          client: emptyClient,
          scope: "prod:firm_1:adv_1",
          isDark: true,
          colors: darkTheme.colors,
        })
      );
      expect(html).not.toContain("23.82");
      expect(html).toContain("₹0.00 Cr");
      expect(html).toContain("No shadow assets recorded");
      expect(writeWorkspaceValue).not.toHaveBeenCalled();
      expect(readWorkspaceRecords).not.toHaveBeenCalled(); // useEffect does not run in SSR; verified no sync demo preload
    });

    test("FamilyVaultModal, FundXrayModal, and ConstitutionModal render empty honest states without demo holdings/contacts", () => {
      const vaultHtml = renderToStaticMarkup(
        React.createElement(FamilyVaultModal, {
          visible: true,
          onClose: jest.fn(),
          client: emptyClient,
          scope: "prod:firm_1:adv_1",
          isDark: true,
          colors: darkTheme.colors,
        })
      );
      expect(vaultHtml).not.toContain("Vikram");
      expect(vaultHtml).not.toContain("RELIANCE");

      const xrayHtml = renderToStaticMarkup(
        React.createElement(FundXrayModal, {
          visible: true,
          onClose: jest.fn(),
          client: emptyClient,
          isDark: true,
          colors: darkTheme.colors,
        })
      );
      expect(xrayHtml).not.toContain("Nifty 50");
      expect(xrayHtml).not.toContain("Parag Parikh");

      const constitutionHtml = renderToStaticMarkup(
        React.createElement(ConstitutionModal, {
          visible: true,
          onClose: jest.fn(),
          client: emptyClient,
          isDark: true,
          colors: darkTheme.colors,
        })
      );
      expect(constitutionHtml).not.toContain("25,00,000");
      expect(constitutionHtml).not.toContain("₹25L");
    });

    test("MonteCarloModal defaults to empty simulation prompt (no ₹25L default)", () => {
      const html = renderToStaticMarkup(
        React.createElement(MonteCarloModal, {
          visible: true,
          onClose: jest.fn(),
          theme: darkTheme,
        })
      );
      expect(html).toContain("MANUAL SIMULATION MODE");
      expect(html).toContain("No tracked portfolio capital exists yet");
      expect(html).not.toContain("2500000");
      expect(html).not.toContain("25.0 L");
    });

    test("ClientPortalModal is quarantined behind investorPortal: false with no fake share URL or 0x approval", () => {
      const html = renderToStaticMarkup(
        React.createElement(ClientPortalModal, {
          visible: true,
          onClose: jest.fn(),
          theme: darkTheme,
          client: emptyClient,
        })
      );
      expect(html).toContain("Investor portal unavailable");
      expect(html).toContain("investorPortal: false");
      expect(html).not.toContain("fiduciary_token_");
      expect(html).not.toContain("?portal=");
      expect(html).not.toContain("0x");
    });

    test("PaywallScreen uses honest copy without unverified 'Trusted by 2,400+' claims", () => {
      const html = renderToStaticMarkup(
        React.createElement(PaywallScreen, {
          theme: darkTheme,
          packages: [],
          isLoading: false,
          onPurchase: jest.fn(),
          onRestore: jest.fn(),
          onClose: jest.fn(),
        })
      );
      expect(html).not.toContain("2,400+");
      expect(html).toContain("Decision-support workspace for independent wealth advisors");
    });

    test("ClientsScreen displays 'H:—' on 0 holdings and formats AUM in activeCurrency", () => {
      const html = renderToStaticMarkup(
        React.createElement(ClientsScreen, {
          theme: darkTheme,
          isDesktop: true,
          searchQuery: "",
          setSearchQuery: jest.fn(),
          categoryFilter: "All",
          setCategoryFilter: jest.fn(),
          filterMode: "All",
          setFilterMode: jest.fn(),
          selectedClientIds: [],
          selectAllVisibleClients: jest.fn(),
          clearSelectedClients: jest.fn(),
          setIsBroadcastModalOpen: jest.fn(),
          filteredClients: [emptyClient],
          selectedClientId: emptyClient.id,
          setSelectedClientId: jest.fn(),
          toggleSelectedClient: jest.fn(),
          selectedClient: emptyClient,
          getClientAvatar: () => "",
          formatReminderDate: (d: string) => d || "Not set",
          isReminderDue: () => false,
          contactClient: jest.fn(),
          isPro: false,
          setIsPaywallVisible: jest.fn(),
          exportClientPdfReport: jest.fn(),
          advisorName: "Test Advisor",
          openEditModal: jest.fn(),
          deleteClient: jest.fn(),
          onAddClient: jest.fn(),
          selectedClientInsights: [],
          selectedClientMessageDraft: "",
          selectedClientReportDraft: "",
          activeCurrency: "USD",
          styles: dummyStyles,
        })
      );
      expect(html).toContain("H:—");
      expect(html).not.toContain("H:78");
      expect(html).toContain("$0");
    });

    test("AdvisorCommandCenter removes '+4.6% Alpha vs Benchmark' and shows honest empty holdings label", () => {
      const html = renderToStaticMarkup(
        React.createElement(AdvisorCommandCenter, {
          clients: [emptyClient],
          goals: [],
          theme: darkTheme,
          onSelectClient: jest.fn(),
          onNavigateTab: jest.fn(),
          onAddClient: jest.fn(),
          onGenerateReport: jest.fn(),
          onBroadcastOutreach: jest.fn(),
        })
      );
      expect(html).not.toContain("+4.6% Alpha vs Benchmark");
      expect(html).toContain("No holdings recorded");
    });

    test("SettingsScreen disables biometric switch when unavailable, gates PIN reset behind requestConfirm, and uses honest copy", () => {
      const resetLock = jest.fn().mockResolvedValue(undefined);
      const requestConfirm = jest.fn();
      const html = renderToStaticMarkup(
        React.createElement(SettingsScreen, {
          theme: darkTheme,
          authState: "Offline only",
          syncState: "Offline only",
          isPro: false,
          setIsPro: jest.fn(),
          setIsPaywallVisible: jest.fn(),
          biometricEnabled: false,
          biometricAvailable: false,
          scope: "offline",
          toggleBiometric: jest.fn().mockResolvedValue(undefined),
          hapticsEnabled: false,
          toggleHaptics: jest.fn().mockResolvedValue(undefined),
          resetLock,
          darkModeEnabled: true,
          toggleDarkMode: jest.fn().mockResolvedValue(undefined),
          setIsSyncModalOpen: jest.fn(),
          syncToCloud: jest.fn().mockResolvedValue(undefined),
          restoreFromCloud: jest.fn().mockResolvedValue(undefined),
          previewLegacyBackup: jest.fn().mockResolvedValue(undefined),
          clearAllLocalData: jest.fn().mockResolvedValue(undefined),
          requestConfirm,
          setIsBroadcastModalOpen: jest.fn(),
          appVersion: "3.3.1",
          openPrivacyPolicy: jest.fn(),
          openTermsAndConditions: jest.fn(),
          contactSupport: jest.fn(),
          reportBug: jest.fn(),
          aiProviderStatus: null,
          finnhubConfigured: false,
          styles: dummyStyles,
        })
      );

      expect(html).toContain("Unavailable on this browser/device");
      expect(html).toContain("disabled=\"\"");
      expect(html).toContain("not GIPS-verified");
      expect(html).not.toContain("GIPS-informed");
      expect(html).toContain("NOT CONFIGURED");

      const resetBtn = capturedPressables.find((p) => p.label.includes("Reset Security Lock PIN"));
      expect(resetBtn?.onPress).toBeDefined();
      resetBtn!.onPress!();

      expect(resetLock).not.toHaveBeenCalled();
      expect(requestConfirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Reset Security Lock PIN",
          confirmLabel: "Reset PIN",
          action: expect.any(Function),
        })
      );
    });
  });

  describe("CSV Formula Injection Neutralization & Calculators / ToolsScreen", () => {
    const origDoc = (global as any).document;
    const origBlob = (global as any).Blob;
    const origURL = (global as any).URL;

    afterEach(() => {
      (global as any).document = origDoc;
      (global as any).Blob = origBlob;
      (global as any).URL = origURL;
    });

    test("ClientsScreen CSV export prefixes =, +, -, @, \\t, \\r cells with leading apostrophe", () => {
      let exportedCsv = "";
      const fakeLink = {
        setAttribute: jest.fn(),
        click: jest.fn(),
      };
      (global as any).document = {
        createElement: jest.fn(() => fakeLink),
        body: { appendChild: jest.fn(), removeChild: jest.fn() },
      };
      (global as any).Blob = class MockBlob {
        constructor(parts: any[]) {
          exportedCsv = parts.join("");
        }
      };
      (global as any).URL = {
        createObjectURL: jest.fn(() => "blob:mock"),
        revokeObjectURL: jest.fn(),
      };

      const injectionClients: Client[] = [
        {
          id: "=1+1",
          name: "+CMD|'/C calc'!A0",
          phone: "-2+3",
          email: "@SUM(A1:A2)",
          category: "HNI",
          riskProfile: "\tAggressive",
          preferredChannel: "Email",
          watchlist: [],
          notes: "",
          city: "\rMumbai",
          allocation: "",
          reminderDate: "",
          priority: "Medium",
          lastContact: "Never",
          updateHistory: [],
          portfolio: [],
        },
        {
          id: "\n=1",
          name: " =1",
          phone: "  +CMD",
          email: "  -2+3",
          category: "Retail",
          riskProfile: "  @SUM(A1)",
          preferredChannel: "Phone",
          watchlist: [],
          notes: "",
          city: "\n+2",
          allocation: "",
          reminderDate: "",
          priority: "Low",
          lastContact: "Never",
          updateHistory: [],
          portfolio: [],
        },
      ];

      renderToStaticMarkup(
        React.createElement(ClientsScreen, {
          theme: darkTheme,
          isDesktop: true,
          searchQuery: "",
          setSearchQuery: jest.fn(),
          categoryFilter: "All",
          setCategoryFilter: jest.fn(),
          filterMode: "All",
          setFilterMode: jest.fn(),
          selectedClientIds: [],
          selectAllVisibleClients: jest.fn(),
          clearSelectedClients: jest.fn(),
          setIsBroadcastModalOpen: jest.fn(),
          filteredClients: injectionClients,
          selectedClientId: injectionClients[0].id,
          setSelectedClientId: jest.fn(),
          toggleSelectedClient: jest.fn(),
          selectedClient: injectionClients[0],
          getClientAvatar: () => "",
          formatReminderDate: (d: string) => d || "Not set",
          isReminderDue: () => false,
          contactClient: jest.fn(),
          isPro: false,
          setIsPaywallVisible: jest.fn(),
          exportClientPdfReport: jest.fn(),
          advisorName: "Test Advisor",
          openEditModal: jest.fn(),
          deleteClient: jest.fn(),
          onAddClient: jest.fn(),
          selectedClientInsights: [],
          selectedClientMessageDraft: "",
          selectedClientReportDraft: "",
          styles: dummyStyles,
        })
      );

      const exportBtn = capturedPressables.find((p) => p.label.includes("Export (.csv)"));
      expect(exportBtn?.onPress).toBeDefined();
      exportBtn!.onPress!();

      expect(exportedCsv).toContain(`"'=1+1"`);
      expect(exportedCsv).toContain(`"'+CMD|'/C calc'!A0"`);
      expect(exportedCsv).toContain(`"'-2+3"`);
      expect(exportedCsv).toContain(`"'@SUM(A1:A2)"`);
      expect(exportedCsv).toContain(`"'\tAggressive"`);
      expect(exportedCsv).toContain(`"'\rMumbai"`);
      expect(exportedCsv).toContain(`"'\n=1"`);
      expect(exportedCsv).toContain(`"' =1"`);
      expect(exportedCsv).toContain(`"'  +CMD"`);
      expect(exportedCsv).toContain(`"'  -2+3"`);
      expect(exportedCsv).toContain(`"'  @SUM(A1)"`);
      expect(exportedCsv).toContain(`"'\n+2"`);
    });

    test("calculators.ts handles Payout vs Cumulative cash flow, frequencies, and zero/empty states", () => {
      const empty = calculateCashFlow({
        principal: 0,
        annualRate: 12,
        years: 5,
        frequency: "Monthly",
        mode: "Payout",
      });
      expect(empty.ready).toBe(false);

      const payoutMonthly = calculateCashFlow({
        principal: 100000,
        annualRate: 12,
        years: 2,
        frequency: "Monthly",
        mode: "Payout",
      });
      expect(payoutMonthly.ready).toBe(true);
      expect(payoutMonthly.payoutPerPeriod).toBeCloseTo(1000, 5);
      expect(payoutMonthly.annualInterest).toBeCloseTo(12000, 5);
      expect(payoutMonthly.totalInterest).toBeCloseTo(24000, 5);
      expect(payoutMonthly.maturityValue).toBeCloseTo(100000, 5);

      const cumulativeMonthly = calculateCashFlow({
        principal: 100000,
        annualRate: 12,
        years: 2,
        frequency: "Monthly",
        mode: "Cumulative",
      });
      expect(cumulativeMonthly.ready).toBe(true);
      expect(cumulativeMonthly.maturityValue).toBeGreaterThan(124000);
      expect(cumulativeMonthly.totalInterest).toBeCloseTo(cumulativeMonthly.maturityValue - 100000, 5);

      expect(calculateSip({ installment: 0, annualRate: 12, years: 10, frequency: "Monthly" }).ready).toBe(false);
      expect(calculateGoalPlanner({ targetAmount: 0, expectedReturn: 12, years: 10 }).ready).toBe(false);
      expect(
        calculateRetirement({
          monthlyExpense: 0,
          inflation: 6,
          returnRate: 10,
          yearsToRetire: 20,
          retirementYears: 25,
        }).ready
      ).toBe(false);

      const negInflationRet = calculateRetirement({
        monthlyExpense: 50000,
        inflation: -5,
        returnRate: 10,
        yearsToRetire: 10,
        retirementYears: 20,
      });
      expect(negInflationRet).toEqual({
        ready: false,
        futureMonthlyExpense: 0,
        targetCorpus: 0,
        requiredMonthlySip: 0,
      });

      const negReturnRet = calculateRetirement({
        monthlyExpense: 50000,
        inflation: 6,
        returnRate: -10,
        yearsToRetire: 10,
        retirementYears: 20,
      });
      expect(negReturnRet).toEqual({
        ready: false,
        futureMonthlyExpense: 0,
        targetCorpus: 0,
        requiredMonthlySip: 0,
      });
    });

    test("ToolsScreen renders isolated calculator empty state without prefilled goal/retirement numbers", () => {
      const html = renderToStaticMarkup(
        React.createElement(ToolsScreen, {
          theme: darkTheme,
          activeCalculator: "Cash Flow",
          setActiveCalculator: jest.fn(),
          cashFlowAmount: "",
          setCashFlowAmount: jest.fn(),
          cashFlowRate: "",
          setCashFlowRate: jest.fn(),
          cashFlowYears: "",
          setCashFlowYears: jest.fn(),
          cashFlowFrequency: "Monthly",
          setCashFlowFrequency: jest.fn(),
          cashFlowMode: "Payout",
          setCashFlowMode: jest.fn(),
          cashFlowResults: calculateCashFlow({
            principal: 0,
            annualRate: 0,
            years: 0,
            frequency: "Monthly",
            mode: "Payout",
          }),
          sipAmount: "",
          setSipAmount: jest.fn(),
          sipRate: "",
          setSipRate: jest.fn(),
          sipYears: "",
          setSipYears: jest.fn(),
          sipFrequency: "Monthly",
          setSipFrequency: jest.fn(),
          sipResults: calculateSip({ installment: 0, annualRate: 0, years: 0, frequency: "Monthly" }),
          goalTargetAmount: "",
          setGoalTargetAmount: jest.fn(),
          goalExpectedReturn: "",
          setGoalExpectedReturn: jest.fn(),
          goalYears: "",
          setGoalYears: jest.fn(),
          goalPlannerResults: calculateGoalPlanner({ targetAmount: 0, expectedReturn: 0, years: 0 }),
          retirementMonthlyExpense: "",
          setRetirementMonthlyExpense: jest.fn(),
          retirementInflation: "",
          setRetirementInflation: jest.fn(),
          retirementReturn: "",
          setRetirementReturn: jest.fn(),
          retirementYearsToRetire: "",
          setRetirementYearsToRetire: jest.fn(),
          retirementYearsAfterRetire: "",
          setRetirementYearsAfterRetire: jest.fn(),
          retirementResults: calculateRetirement({
            monthlyExpense: 0,
            inflation: 0,
            returnRate: 0,
            yearsToRetire: 0,
            retirementYears: 0,
          }),
          goalDraft: {
            clientId: "",
            title: "",
            goalType: "Retirement",
            targetAmount: "",
            currentAmount: "",
            targetYear: "",
            monthlyContribution: "",
            priority: "Core",
          },
          updateGoalDraft: jest.fn(),
          saveGoalFromDraft: jest.fn(),
          goalCenterStats: {
            totalTarget: 0,
            totalCurrent: 0,
            urgentGoals: 0,
            rows: [],
          },
          vaultDocumentDraft: {
            clientName: "",
            fileName: "",
            category: "Report",
          },
          setVaultDocumentDraft: jest.fn(),
          saveVaultDocumentDraftAction: jest.fn(),
          onOpenDocumentVault: jest.fn(),
          vaultDocuments: [],
          currencyDisplay,
          styles: dummyStyles,
        })
      );

      expect(html).toContain("Calculator ready");
      expect(html).not.toContain("Retirement Corpus Target");
    });
  });
});
