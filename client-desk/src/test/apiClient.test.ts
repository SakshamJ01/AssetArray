import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiRequest,
  clearAuthState,
  registerSessionExpiredHandler,
  setInMemoryCsrfToken,
} from "../api/client";
import { createClientTask, loginWithPassword } from "../api/endpoints";
import {
  __getDebugCountsForTest,
  getCachedQuery,
  getDraft,
  setCachedQuery,
  setDraft,
  setScopeIdentity,
} from "../api/queryStore";

function mockJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Client Desk API client, CSRF & cache isolation", () => {
  beforeEach(() => {
    clearAuthState();
    document.cookie = "aa_desk_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    localStorage.clear();
    sessionStorage.clear();
  });

  it("sends credentials: include, never stores tokens in web storage, and attaches X-CSRF-Token from cookie or memory", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      if (String(_url).endsWith("/auth/session")) {
        return mockJsonResponse(200, {
          authenticated: true,
          user: { id: "u1", username: "adviser", role: "ADVISOR", firmId: "f1", displayName: "Adviser" },
          firm: { id: "f1", name: "Firm 1", timezone: "Asia/Kolkata", status: "ACTIVE" },
          csrfToken: "csrf-mem-123",
          accessToken: "should-never-be-persisted",
          refreshToken: "should-never-be-persisted-2",
        });
      }
      return mockJsonResponse(201, {
        task: { id: "t1", title: "Call", status: "OPEN", version: 1 },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await loginWithPassword("adviser", "secret");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Fallback to in-memory csrfToken when cookie is not readable (cross-origin staging)
    await createClientTask("c1", { title: "Call Meera", dueDate: "2026-12-12" });
    const [, taskInit] = fetchMock.mock.calls[1];
    expect(taskInit?.credentials).toBe("include");
    const headers = taskInit?.headers as Record<string, string>;
    expect(headers["X-CSRF-Token"]).toBe("csrf-mem-123");
    expect(headers["Idempotency-Key"]).toMatch(/^task-create-/);

    // Cookie aa_desk_csrf takes precedence when present
    document.cookie = "aa_desk_csrf=cookie-csrf-999; path=/";
    await apiRequest("/tasks/t1/start", {
      method: "POST",
      body: { expectedVersion: 1 },
      idempotencyKey: "idem-1",
    });
    const [, startInit] = fetchMock.mock.calls[2];
    const startHeaders = startInit?.headers as Record<string, string>;
    expect(startHeaders["X-CSRF-Token"]).toBe("cookie-csrf-999");
    expect(startHeaders["Idempotency-Key"]).toBe("idem-1");
  });

  it("retries once via POST /auth/refresh on 401 and succeeds with fresh CSRF token", async () => {
    setScopeIdentity("f1", "u1");
    setInMemoryCsrfToken("old-csrf");

    let callCount = 0;
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      callCount++;
      const urlStr = String(url);
      if (urlStr.endsWith("/today") && callCount === 1) {
        return mockJsonResponse(401, { code: "TOKEN_EXPIRED", message: "Expired" });
      }
      if (urlStr.endsWith("/auth/refresh")) {
        return mockJsonResponse(200, {
          authenticated: true,
          user: { id: "u1", username: "adviser", role: "ADVISOR", firmId: "f1", displayName: "Adviser" },
          firm: { id: "f1", name: "Firm 1", timezone: "Asia/Kolkata", status: "ACTIVE" },
          csrfToken: "refreshed-csrf",
        });
      }
      return mockJsonResponse(200, { date: "2026-12-10", counts: { overdue: 0, dueToday: 0, snoozed: 0, upcoming: 0, openTotal: 0 } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const data = await apiRequest<{ date: string }>("/today");
    expect(data.date).toBe("2026-12-10");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("wipes all in-memory caches and drafts on unrecoverable 401 or identity change", async () => {
    setScopeIdentity("f1", "u1");
    setCachedQuery("today:2026-12-10", { count: 5 });
    setDraft("client:c1:note", "unsaved note");
    expect(__getDebugCountsForTest()).toEqual({ cacheSize: 1, draftSize: 1 });

    // Identity switch wipes previous user's cache & drafts immediately
    const changed = setScopeIdentity("f1", "u2");
    expect(changed).toBe(true);
    expect(__getDebugCountsForTest()).toEqual({ cacheSize: 0, draftSize: 0 });
    expect(getCachedQuery("today:2026-12-10")).toBeUndefined();
    expect(getDraft("client:c1:note")).toBeUndefined();

    // Unrecoverable 401 wipes caches & triggers session expired handler
    setCachedQuery("clients", [{ id: "x" }]);
    setDraft("draft1", "secret");
    const expiredSpy = vi.fn();
    registerSessionExpiredHandler(expiredSpy);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockJsonResponse(401, { code: "REVOKED", message: "Session revoked" }))
    );

    await expect(apiRequest("/clients")).rejects.toThrow();
    expect(__getDebugCountsForTest()).toEqual({ cacheSize: 0, draftSize: 0 });
    expect(expiredSpy).toHaveBeenCalledTimes(1);
    registerSessionExpiredHandler(null);
  });

  it("wipes caches/drafts and triggers sessionExpiredHandler on 403 FIRM_INACTIVE and MEMBERSHIP_REVOKED", async () => {
    for (const code of ["FIRM_INACTIVE", "MEMBERSHIP_REVOKED"] as const) {
      setScopeIdentity("f1", "u1");
      setCachedQuery("clients", [{ id: "c1" }]);
      setDraft("draft1", "unsaved draft");
      const expiredSpy = vi.fn();
      registerSessionExpiredHandler(expiredSpy);

      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          mockJsonResponse(403, {
            code,
            error: "Access suspended",
            message: `Blocked (${code})`,
          })
        )
      );

      await expect(apiRequest("/clients")).rejects.toThrow();
      expect(__getDebugCountsForTest()).toEqual({ cacheSize: 0, draftSize: 0 });
      expect(expiredSpy).toHaveBeenCalledWith(`Blocked (${code})`);
      registerSessionExpiredHandler(null);
    }
  });
});
