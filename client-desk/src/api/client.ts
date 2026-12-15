import type { ApiErrorPayload, AuthSessionResponse } from "./types";
import { clearAllCachesAndDrafts, setScopeIdentity } from "./queryStore";

const STATE_CHANGING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const AUTH_NO_RETRY_PATHS = new Set([
  "/auth/session",
  "/auth/refresh",
  "/auth/logout",
]);

let inMemoryCsrfToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;
let sessionExpiredHandler: ((reason: string) => void) | null = null;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: Record<string, string>;
  readonly requestId?: string;

  constructor(
    status: number,
    payload: Partial<ApiErrorPayload> & { message?: string }
  ) {
    super(payload.message || payload.error || `Request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = payload.code || `HTTP_${status}`;
    this.fieldErrors = payload.fieldErrors;
    this.requestId = payload.requestId;
  }
}

export function getApiOrigin(): string {
  const raw = import.meta.env.VITE_API_ORIGIN as string | undefined;
  if (!raw) return "";
  return raw.replace(/\/+$/, "");
}

export function buildCrmUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${getApiOrigin()}/api/crm/v1${normalized}`;
}

export function readCookie(name: string): string | null {
  if (typeof document === "undefined" || !document.cookie) return null;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(trimmed.slice(eqIndex + 1));
    }
  }
  return null;
}

export function getCsrfToken(): string | null {
  // Prefer readable cookie aa_desk_csrf; fallback to in-memory csrfToken for cross-origin staging
  return readCookie("aa_desk_csrf") || inMemoryCsrfToken;
}

export function setInMemoryCsrfToken(token: string | null | undefined): void {
  inMemoryCsrfToken = token ? String(token) : null;
}

export function clearAuthState(): void {
  inMemoryCsrfToken = null;
  clearAllCachesAndDrafts();
}

export function registerSessionExpiredHandler(
  handler: ((reason: string) => void) | null
): void {
  sessionExpiredHandler = handler;
}

export function createIdempotencyKey(prefix = "aa"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const text = await res.text();
  if (text) {
    try {
      const json = JSON.parse(text) as Partial<ApiErrorPayload>;
      return new ApiError(res.status, json);
    } catch {
      return new ApiError(res.status, {
        code: `HTTP_${res.status}`,
        error: res.statusText || "Request error",
        message: text.slice(0, 240),
      });
    }
  }
  return new ApiError(res.status, {
    code: `HTTP_${res.status}`,
    error: res.statusText || "Request error",
    message: res.statusText || `HTTP ${res.status}`,
  });
}

async function attemptTokenRefresh(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const res = await fetch(buildCrmUrl("/auth/refresh"), {
        method: "POST",
        credentials: "include",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        return false;
      }
      const data = (await res.json()) as Partial<AuthSessionResponse>;
      if (data.csrfToken) {
        setInMemoryCsrfToken(data.csrfToken);
      }
      if (data.user && data.firm) {
        setScopeIdentity(data.firm.id, data.user.id);
      }
      return Boolean(data.authenticated);
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  skipAuthRetry?: boolean;
  signal?: AbortSignal;
  accept?: string;
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const pathOnly = normalizedPath.split("?")[0];

  const execute = async (): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: options.accept || "application/json",
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (
      STATE_CHANGING_METHODS.has(method) &&
      pathOnly !== "/auth/session" &&
      pathOnly !== "/auth/refresh"
    ) {
      const csrf = getCsrfToken();
      if (csrf) {
        headers["X-CSRF-Token"] = csrf;
      }
    }
    if (options.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }

    return fetch(buildCrmUrl(normalizedPath), {
      method,
      credentials: "include",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  };

  let res = await execute();

  if (
    res.status === 401 &&
    !options.skipAuthRetry &&
    !AUTH_NO_RETRY_PATHS.has(pathOnly)
  ) {
    const refreshed = await attemptTokenRefresh();
    if (refreshed) {
      res = await execute();
    } else {
      clearAuthState();
      sessionExpiredHandler?.("Session expired or revoked. Please sign in again.");
      throw await parseErrorResponse(res);
    }
  }

  if (!res.ok) {
    const err = await parseErrorResponse(res);
    if (
      (res.status === 401 ||
        (res.status === 403 &&
          (err.code === "FIRM_INACTIVE" || err.code === "MEMBERSHIP_REVOKED"))) &&
      !AUTH_NO_RETRY_PATHS.has(pathOnly)
    ) {
      clearAuthState();
      sessionExpiredHandler?.(err.message);
    }
    throw err;
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("text/csv")) {
    const csv = await res.text();
    return {
      filename: "client-desk-export.csv",
      contentType,
      csv,
      rowCount: Math.max(0, csv.trim().split(/\r?\n/).length - 1),
    } as unknown as T;
  }

  if (
    contentType.includes("text/calendar") ||
    (pathOnly.endsWith(".ics") && !contentType.includes("application/json"))
  ) {
    const ics = await res.text();
    const disposition = res.headers.get("content-disposition") || "";
    const match = /filename="?([^";\r\n]+)"?/i.exec(disposition);
    return {
      filename: (match?.[1] || "client-desk-calendar.ics").trim(),
      contentType: contentType || "text/calendar; charset=utf-8",
      ics,
    } as unknown as T;
  }

  const data = (await res.json()) as T;
  if (
    data &&
    typeof data === "object" &&
    "csrfToken" in data &&
    typeof (data as { csrfToken?: unknown }).csrfToken === "string"
  ) {
    setInMemoryCsrfToken((data as { csrfToken: string }).csrfToken);
  }
  return data;
}
