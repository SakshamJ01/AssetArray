import type { OutreachCampaign, OutreachRecipient } from "./broadcastOutreach";
import { normalizeBackendEndpoint } from "./backendEndpoint";
import { newPinSalt } from "./pinCrypto";
import type { HistoricalPricePoint } from "./market/types";
import type { ImportDiscrepancy, ImportHistory, ImportPreview, ImportResolution, ImportTarget, StatementRow } from "./statementImport";
import type { ClientIdentityChange, ClientIdentitySnapshot } from "./clientIdentityReview";
import type { PortfolioDateCommand, EventSharingSnapshot } from "./portfolioEventProjection";
import type { AdvisorPortfolioReminder } from "./advisor/portfolioReminderQueue";
import type { PortfolioReviewSummary } from "../../backend/portfolios/portfolioReview";

export type FinnhubQuote = {
  symbol: string;
  price: number;
  currency: "USD";
  lastUpdated: number;
  source: "FINNHUB";
};

type PushOptions = {
  endpoint: string;
  ownerId: string;
  ciphertext: string;
  expectedRevision: number;
  accessToken?: string | null;
  onUnauthorized?: () => Promise<string | null>;
};

type PullOptions = {
  endpoint: string;
  ownerId: string;
  previous?: boolean;
  accessToken?: string | null;
  onUnauthorized?: () => Promise<string | null>;
};

export type AiResearchResult = {
  summary: string;
  opportunities: string[];
  risks: string[];
  sentiment: "Bullish" | "Neutral" | "Bearish";
  shortTermOutlook: string;
  longTermOutlook: string;
};

type AiResearchOptions = {
  endpoint: string;
  query: string;
  publicResearchConfirmed: true;
  accessToken?: string | null;
  onUnauthorized?: () => Promise<string | null>;
};

export type AuthUser = {
  googleLinked?: boolean;
  id: string;
  username: string;
  role: string;
  firmId?: string;
  email?: string | null;
  picture?: string | null;
  authProvider?: string;
  createdAt?: string;
  active?: boolean;
};

export type GoogleLoginOptions = {
  endpoint: string;
  idToken: string;
};

type LoginOptions = {
  endpoint: string;
  username: string;
  password: string;
};

type RefreshOptions = {
  endpoint: string;
  refreshToken: string;
};

type TokenOptions = {
  endpoint: string;
  accessToken: string;
};

type LogoutOptions = {
  endpoint: string;
  accessToken: string;
  refreshToken: string;
};

const normalizeEndpoint = normalizeBackendEndpoint;

async function readErrorMessage(response: Response, fallback: string) {
  const payload = await response.json().catch(() => null);
  if (payload?.error && typeof payload.error === "string") {
    return payload.error;
  }

  const text = await response.text().catch(() => "");
  return text || fallback;
}

async function authorizedFetch(
  url: string,
  init: RequestInit,
  accessToken?: string | null,
  onUnauthorized?: () => Promise<string | null>
) {
  const firstHeaders = new Headers(init.headers);
  if (accessToken) {
    firstHeaders.set("Authorization", `Bearer ${accessToken}`);
  }

  let response = await fetch(url, { ...init, headers: firstHeaders });

  if (response.status === 401 && onUnauthorized) {
    const nextToken = await onUnauthorized();
    if (nextToken) {
      const retryHeaders = new Headers(init.headers);
      retryHeaders.set("Authorization", `Bearer ${nextToken}`);
      response = await fetch(url, { ...init, headers: retryHeaders });
    }
  }

  return response;
}

export { buildOwnerId, encryptPayload, decryptPayload } from "./pinCrypto";

export function createBackendMarketClient({ endpoint, accessToken, onUnauthorized }: TokenOptions & {
  onUnauthorized?: () => Promise<string | null>;
}) {
  async function get(path: "status" | "quote" | "history", query?: Record<string, string>) {
    if (!accessToken) throw new Error("Sign in to request market data.");
    const url = new URL(`${normalizeEndpoint(endpoint)}/api/market/${path}`);
    if (query) url.search = new URLSearchParams(query).toString();
    const response = await authorizedFetch(url.toString(), { redirect: "error" }, accessToken, onUnauthorized);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(await readErrorMessage(response, "Market data is unavailable."));
    return response.json();
  }

  return {
    async status(): Promise<boolean> {
      return (await get("status"))?.finnhubConfigured === true;
    },
    async quote(symbol: string): Promise<FinnhubQuote | null> {
      return get("quote", { symbol });
    },
    async history(symbol: string, days: number): Promise<HistoricalPricePoint[]> {
      return await get("history", { symbol, days: String(days) }) ?? [];
    },
  };
}

export async function loadServerClientIdentities({ endpoint, accessToken, signal }: TokenOptions & {
  signal: AbortSignal;
}): Promise<ClientIdentitySnapshot> {
  const response = await authorizedFetch(
    normalizeEndpoint(endpoint) + "/api/v4/clients/review/identities",
    { method: "GET", redirect: "error", signal },
    accessToken,
  );
  if (!response.ok) throw new Error("Server client identities are unavailable.");
  const { clients, links, canManageLinks } = await response.json();
  if (!Array.isArray(clients) || !clients.every(client => client &&
      typeof client.id === "string" && typeof client.name === "string" &&
      Number.isSafeInteger(client.version) && client.version >= 0 &&
      [client.email, client.phone].every(field => field == null || typeof field === "string")) ||
      !Array.isArray(links) || !links.every(link => link &&
        typeof link.id === "string" && typeof link.deviceClientId === "string" &&
        (link.clientId === null || typeof link.clientId === "string")) ||
      typeof canManageLinks !== "boolean") {
    throw new Error("The server returned an invalid client identity list.");
  }
  return { clients, links, canManageLinks };
}

export async function changeClientIdentityLink({ endpoint, accessToken, signal, change }: TokenOptions & {
  signal: AbortSignal;
  change: ClientIdentityChange;
}): Promise<void> {
  const removing = "removeLinkId" in change;
  const backfilling = "backfill" in change;
  const path = "/api/v4/clients/review/" + (backfilling ? "backfill" : "links") +
    (removing ? "/" + encodeURIComponent(change.removeLinkId) : "");
  const response = await authorizedFetch(normalizeEndpoint(endpoint) + path, {
    method: removing ? "DELETE" : "POST",
    headers: removing ? undefined : { "Content-Type": "application/json" },
    body: removing ? undefined : JSON.stringify(backfilling ? change.backfill : change),
    signal, redirect: "error",
  }, accessToken);
  if (!response.ok) throw new Error(await readErrorMessage(response, "The identity link could not be updated."));
}

export type ServerPortfolioComparison = PortfolioReviewSummary & { portfolioCount: number };

export async function requestPortfolioComparison({ endpoint, accessToken, signal, linkId }: TokenOptions & {
  signal: AbortSignal;
  linkId: string;
}): Promise<ServerPortfolioComparison> {
  const path = "/api/v4/clients/review/links/" + encodeURIComponent(linkId) + "/portfolio-comparison";
  const response = await authorizedFetch(normalizeEndpoint(endpoint) + path, {
    signal, redirect: "error", cache: "no-store",
  }, accessToken);
  if (!response.ok) throw new Error(await readErrorMessage(response, "Server portfolio comparison is unavailable."));
  const summary = await response.json() as ServerPortfolioComparison | null;
  const isCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const isAmount = (value: unknown) => value === null || typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);
  if (!summary || !isCount(summary.portfolioCount) || !isCount(summary.unknownCurrencyHoldingCount) ||
      typeof summary.cashWithoutCurrency !== "boolean" || !Array.isArray(summary.currencies) ||
      !summary.currencies.every(row => row && /^[A-Z]{3}$/.test(row.currency) && isCount(row.holdingCount) &&
        [row.current, row.invested, row.cash].every(isAmount)) ||
      new Set(summary.currencies.map(row => row.currency)).size !== summary.currencies.length) {
    throw new Error("The server returned an invalid portfolio comparison.");
  }
  return summary;
}

export async function requestPortfolioEventSharing({ endpoint, accessToken, signal, linkId, change }: TokenOptions & {
  signal: AbortSignal;
  linkId: string;
  change?: PortfolioDateCommand;
}): Promise<EventSharingSnapshot | void> {
  const complete = change && "completeTaskId" in change;
  const path = complete ? "/api/v4/tasks/" + encodeURIComponent(change.completeTaskId) :
    "/api/v4/clients/review/links/" + encodeURIComponent(linkId) + "/events";
  const response = await authorizedFetch(normalizeEndpoint(endpoint) + path, {
    method: complete ? "PATCH" : change ? "POST" : "GET", signal, redirect: "error",
    headers: change ? { "Content-Type": "application/json" } : undefined,
    body: change ? JSON.stringify(complete ? { status: "DONE" } : change) : undefined,
  }, accessToken);
  if (!response.ok) throw new Error(await readErrorMessage(response, "Shared portfolio dates are unavailable."));
  if (change) return;
  const { events, reminders, canPublish, canManageReminders } = await response.json();
  if (!Array.isArray(events) || !Array.isArray(reminders) ||
      typeof canPublish !== "boolean" || typeof canManageReminders !== "boolean") {
    throw new Error("The server returned an invalid shared date list.");
  }
  return { events, reminders, canPublish, canManageReminders };
}

export type ScheduledMeeting = Pick<import("../types/v4/workflow").MeetingRecord,
  "meetingId" | "title" | "scheduledAt">;

export async function requestScheduledMeetings({ endpoint, accessToken, signal }: TokenOptions & {
  signal: AbortSignal;
}): Promise<ScheduledMeeting[]> {
  const response = await authorizedFetch(normalizeEndpoint(endpoint) + "/api/v4/meetings?status=SCHEDULED", {
    method: "GET", signal, redirect: "error",
  }, accessToken);
  if (!response.ok) throw new Error(await readErrorMessage(response, "Meetings are unavailable."));
  const meetings: unknown = await response.json();
  if (!Array.isArray(meetings) || !meetings.every(row => row &&
    typeof row.meetingId === "string" && typeof row.title === "string" &&
    typeof row.scheduledAt === "string" && Number.isFinite(Date.parse(row.scheduledAt)))) {
    throw new Error("The server returned an invalid meeting list.");
  }
  return meetings;
}

export async function requestAdvisorPortfolioReminders({ endpoint, accessToken, signal, completeTaskId }: TokenOptions & {
  signal: AbortSignal;
  completeTaskId?: string;
}): Promise<AdvisorPortfolioReminder[] | void> {
  const path = "/api/v4/tasks/" + (completeTaskId ? encodeURIComponent(completeTaskId) : "portfolio-reminder-queue");
  const response = await authorizedFetch(normalizeEndpoint(endpoint) + path, {
    method: completeTaskId ? "PATCH" : "GET", signal, redirect: "error",
    headers: completeTaskId ? { "Content-Type": "application/json" } : undefined,
    body: completeTaskId ? JSON.stringify({ status: "DONE" }) : undefined,
  }, accessToken);
  if (!response.ok) throw new Error(await readErrorMessage(response, "Portfolio reminders are unavailable."));
  if (completeTaskId) return;
  const { tasks } = await response.json();
  const statuses = ["OPEN", "IN_PROGRESS", "BLOCKED", "SNOOZED", "DONE", "CANCELLED"];
  if (!Array.isArray(tasks) || !tasks.every(task => task && typeof task.taskId === "string" &&
      typeof task.clientName === "string" && typeof task.title === "string" &&
      typeof task.dueTimezone === "string" && typeof task.dueAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(task.dueAt) &&
      (task.deviceClientId === null || typeof task.deviceClientId === "string") &&
      (task.snoozedUntil === null || typeof task.snoozedUntil === "string") &&
      typeof task.canComplete === "boolean" && statuses.includes(task.status))) {
    throw new Error("The server returned an invalid portfolio reminder queue.");
  }
  return tasks;
}

export function createStatementImportClient({ endpoint, accessToken, onUnauthorized }: TokenOptions & {
  onUnauthorized?: () => Promise<string | null>;
}) {
  async function request<T>(path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    if (!accessToken) throw new Error("Sign in before importing a statement.");
    const headers = new Headers();
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await authorizedFetch(normalizeEndpoint(endpoint) + path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error", signal: controller.signal,
      }, accessToken, onUnauthorized);
      if (!response.ok) throw new Error(await readErrorMessage(response, "The statement request failed."));
      return await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw new Error("The request timed out. Check recent imports or retry.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  const ingestion = "/api/v4/ingestion";
  const reconciliation = "/api/v4/reconciliation";
  return {
    async targets(clientId?: string) {
      const path = ingestion + "/targets" + (clientId ? "?clientId=" + encodeURIComponent(clientId) : "");
      return (await request<{ portfolios: ImportTarget[] }>(path)).portfolios;
    },
    async history(portfolioId: string) {
      return (await request<{ jobs: ImportHistory[] }>(ingestion + "?portfolioId=" + encodeURIComponent(portfolioId))).jobs;
    },
    createPreview(key: string, target: ImportTarget, rows: StatementRow[]) {
      return request<ImportPreview>(ingestion, {
        portfolioId: target.id, expectedVersion: target.version, sourceType: "BROKER_CSV", rawInput: rows,
      }, key);
    },
    preview(jobId: string) {
      return request<ImportPreview>(ingestion + "/" + encodeURIComponent(jobId));
    },
    async discrepancies(jobId: string) {
      return (await request<{ discrepancies: ImportDiscrepancy[] }>(
        reconciliation + "?jobId=" + encodeURIComponent(jobId),
      )).discrepancies;
    },
    resolveConflict(discrepancyId: string, note: string, resolution: ImportResolution) {
      return request<ImportDiscrepancy>(reconciliation + "/" + encodeURIComponent(discrepancyId) + "/resolve", {
        resolution, note,
      });
    },
    commit(jobId: string) {
      return request<ImportPreview>(ingestion + "/" + encodeURIComponent(jobId) + "/commit", {});
    },
    async portfolioHoldings(portfolioId: string) {
      const response = await request<{ portfolio: { holdings: ImportPreview["records"] } }>(
        "/api/v4/portfolios/" + encodeURIComponent(portfolioId),
      );
      return response.portfolio.holdings;
    },
  };
}

export async function pushPayload({
  endpoint,
  ownerId,
  ciphertext,
  expectedRevision,
  accessToken,
  onUnauthorized,
}: PushOptions) {
  const response = await authorizedFetch(
    `${normalizeEndpoint(endpoint)}/api/sync`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ownerId,
        ciphertext,
        expectedRevision,
      }),
    },
    accessToken,
    onUnauthorized
  );

  if (!response.ok) {
    if (response.status === 409) {
      throw new Error("The cloud backup changed. Review and restore the latest backup before retrying.");
    }
    if (response.status === 401) {
      throw new Error("Session expired. Please login again.");
    }
    throw new Error("Cloud backup request was rejected by the server.");
  }

  return response.json() as Promise<{ ownerId: string; revision: number; updatedAt: string }>;
}

export async function pullPayload({
  endpoint,
  ownerId,
  previous,
  accessToken,
  onUnauthorized,
}: PullOptions) {
  const response = await authorizedFetch(
    `${normalizeEndpoint(endpoint)}/api/sync/${encodeURIComponent(ownerId)}${previous ? "?version=previous" : ""}`,
    { method: "GET" },
    accessToken,
    onUnauthorized
  );

  if (response.status === 404) {
    throw new Error(previous ? "No previous cloud backup is available." : "No encrypted backup was found for this owner.");
  }

  if (response.status === 401) {
    throw new Error("Session expired. Please login again.");
  }

  if (response.status === 409) {
    // Cloud-restore protection: the server refused to serve a development/test
    // backup on the production service. Surface a clear, non-cryptic reason and
    // never resurrect stale test/demo state into the local roster.
    throw new Error(
      "This encrypted backup was created in a development or test environment and cannot be restored here."
    );
  }

  if (!response.ok) {
    throw new Error("Cloud restore request failed.");
  }

  return response.json() as Promise<{
    ciphertext: string; updatedAt: string | null; revision: number; headRevision: number;
  }>;
}

export function createLegacyBackupClient({ endpoint, accessToken, onUnauthorized }: TokenOptions & {
  onUnauthorized?: () => Promise<string | null>;
}) {
  async function post<T>(action: "preview" | "migrate", body: object): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await authorizedFetch(`${normalizeEndpoint(endpoint)}/api/sync/legacy/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        redirect: "error", signal: controller.signal,
      }, accessToken, onUnauthorized);
      if (!response.ok) throw new Error(await readErrorMessage(response, "Older backup recovery is unavailable."));
      return await response.json() as T;
    } finally {
      clearTimeout(timeout);
    }
  }
  return {
    preview: (legacyOwnerId: string) => post<{ ciphertext: string; sourceDigest: string }>("preview", { legacyOwnerId }),
    migrate: (legacyOwnerId: string, sourceDigest: string, ciphertext: string) =>
      post<{ ownerId: string; revision: number; updatedAt: string }>("migrate", { legacyOwnerId, sourceDigest, ciphertext }),
  };
}

export function createBroadcastClient({ endpoint, accessToken }: Omit<TokenOptions, "accessToken"> & { accessToken?: string }) {
  async function post<T>(path: string, body: unknown): Promise<T> {
    if (!accessToken) throw new Error("Sign in to prepare outreach.");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await authorizedFetch(normalizeEndpoint(endpoint) + "/api/broadcast" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: controller.signal,
      }, accessToken);
      if (!response.ok) throw new Error(await readErrorMessage(response, "The outreach record could not be saved."));
      return await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw new Error("The outreach request timed out. Retry to confirm the record.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  return {
    prepare(requestId: string, channel: string, recipients: OutreachRecipient[]) {
      return post<OutreachCampaign>("", { requestId, channel, recipients });
    },
    recordHandoff(campaignId: string, deliveryId: string) {
      return post<{ status: "handoff_requested" }>(
        "/" + encodeURIComponent(campaignId) + "/recipients/" + encodeURIComponent(deliveryId) + "/handoff",
        {},
      );
    },
  };
}

export async function requestAiResearch({
  endpoint,
  query,
  publicResearchConfirmed,
  accessToken,
  onUnauthorized,
}: AiResearchOptions) {
  const response = await authorizedFetch(
    `${normalizeEndpoint(endpoint)}/api/ai/research`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, publicResearchConfirmed }),
      redirect: "error",
    },
    accessToken,
    onUnauthorized
  );

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error("Session expired. Please login again.");
    }
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || "AI research request failed.");
  }

  return response.json() as Promise<AiResearchResult>;
}

export async function loginAdvisor({ endpoint, username, password }: LoginOptions) {
  const response = await fetch(`${normalizeEndpoint(endpoint)}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ username, password }),
  });

  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, "Login failed. Please check backend URL and credentials.")
    );
  }

  return response.json() as Promise<{
    ok: true;
    user: AuthUser;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  }>;
}

export async function loginWithGoogle({ endpoint, idToken }: GoogleLoginOptions) {
  const response = await fetch(`${normalizeEndpoint(endpoint)}/api/auth/google`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ idToken }),
    redirect: "error",
  });

  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, "Google sign-in failed. Please verify credentials.")
    );
  }

  return response.json() as Promise<{
    ok: true;
    user: AuthUser;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  }>;
}

export async function linkGoogleIdentity({ endpoint, idToken, password, accessToken }:
  GoogleLoginOptions & { password: string; accessToken: string }) {
  const response = await authorizedFetch(`${normalizeEndpoint(endpoint)}/api/auth/google/link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken, password }),
    redirect: "error",
  }, accessToken);
  if (!response.ok) throw new Error(await readErrorMessage(response, "Google identity could not be linked."));
  return response.json() as Promise<{ ok: true; googleLinked: true }>;
}

type RefreshedSession = { ok: true; user: AuthUser; accessToken: string; refreshToken: string; expiresIn: number };
const pendingRefreshes = new Map<string, Promise<RefreshedSession>>();

async function requestRefresh(url: string, refreshToken: string): Promise<RefreshedSession> {
  const requestId = newPinSalt();
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7_500);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken, requestId }),
        redirect: "error",
        signal: controller.signal,
      });
      if (response.ok) return await response.json() as RefreshedSession;
      if (![502, 503, 504].includes(response.status)) break;
    } catch {
      // The server may have committed before the connection failed.
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error("Session refresh failed. Please sign in again.");
}

export function refreshAdvisorToken({ endpoint, refreshToken }: RefreshOptions) {
  const url = `${normalizeEndpoint(endpoint)}/api/auth/refresh`;
  const key = JSON.stringify([url, refreshToken]);
  const pending = pendingRefreshes.get(key);
  if (pending) return pending;
  const request = requestRefresh(url, refreshToken).finally(() => pendingRefreshes.delete(key));
  pendingRefreshes.set(key, request);
  return request;
}

export async function getAdvisorProfile({ endpoint, accessToken }: TokenOptions) {
  const response = await fetch(`${normalizeEndpoint(endpoint)}/api/auth/me`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error("Unable to verify session.");
  }

  return response.json() as Promise<{
    ok: true;
    user: AuthUser;
  }>;
}

export type AiProviderState = {
  id: string;
  name: string;
  isConfigured: boolean;
  status: string;
};

export async function getAiProviderStatus({ endpoint, accessToken }: TokenOptions) {
  const response = await fetch(`${normalizeEndpoint(endpoint)}/api/ai/status`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error("Unable to load provider status.");
  }

  return response.json() as Promise<Record<string, AiProviderState>>;
}

export async function logoutAdvisor({ endpoint, accessToken, refreshToken }: LogoutOptions) {
  const response = await fetch(`${normalizeEndpoint(endpoint)}/api/auth/logout`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ refreshToken }),
    redirect: "error",
  });

  if (!response.ok) {
    throw new Error("Logout failed on the server.");
  }

  return response.json() as Promise<{ ok: true }>;
}
