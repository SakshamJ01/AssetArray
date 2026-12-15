import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { CrmClient, CrmPortfolioLink } from "../api/types";
import { ClientProfileScreen } from "../features/clients/ClientProfileScreen";
import { CrosswalkPreviewPanel } from "../features/integration/CrosswalkPreviewPanel";
import { PortfolioLinkPanel } from "../features/integration/PortfolioLinkPanel";
import { SettingsScreen } from "../features/settings/SettingsScreen";

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sampleClient: CrmClient = {
  id: "c1",
  firmId: "f1",
  displayName: "Meera Sharma",
  phone: "9820011223",
  email: "meera@example.com",
  tags: [],
  lifecycleStatus: "ACTIVE",
  priority: "HIGH",
  preferredChannel: "CALL",
  contactConsent: "OPTED_IN",
  ownerId: "u1",
  version: 2,
};

describe("M2 AssetArray Portfolio Integration & Crosswalk UI", () => {
  it("supports candidate load, link creation with Idempotency-Key, summary display (stale/null handling), resync, and revoke", async () => {
    const user = userEvent.setup();
    let currentLinks: CrmPortfolioLink[] = [];
    let summaryMode: "VALID_WITH_UNKNOWN" | "STALE_UNAVAILABLE" = "VALID_WITH_UNKNOWN";

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/clients/c1/link-candidates")) {
        return jsonResp(200, {
          candidates: [
            {
              wealthClientId: "wc-101",
              clientName: "Meera Sharma",
              portfolioId: "p-901",
              portfolioName: "Meera Core Fixed Income",
              currency: "INR",
              holdingsCount: 6,
              hasFixedIncomeTerms: true,
              dataPrivacyMode: "LOCAL_PRIVATE",
              asOf: "2026-12-11T09:00:00.000Z",
              alreadyLinked: false,
            },
          ],
        });
      }

      if (u.endsWith("/clients/c1/portfolio-links") && init?.method === "POST") {
        const created: CrmPortfolioLink = {
          id: "link-1",
          firmId: "f1",
          crmClientId: "c1",
          wealthClientId: "wc-101",
          portfolioId: "p-901",
          scopes: ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"],
          status: "ACTIVE",
          consentRef: "CONSENT-2026-EMAIL",
          linkedBy: "u1",
          linkedAt: "2026-12-11T10:00:00.000Z",
          lastSyncedAt: "2026-12-11T10:00:05.000Z",
          sourceVersion: 3,
          version: 1,
        };
        currentLinks = [created];
        return jsonResp(201, { link: created });
      }

      if (u.endsWith("/clients/c1/portfolio-summary")) {
        if (summaryMode === "VALID_WITH_UNKNOWN") {
          return jsonResp(200, {
            available: true,
            stale: false,
            linkStatus: "ACTIVE",
            lastSyncedAt: "2026-12-11T10:00:05.000Z",
            summary: {
              portfolioId: "p-901",
              wealthClientId: "wc-101",
              portfolioName: "Meera Core Fixed Income",
              currency: "INR",
              holdingsCount: 6,
              knownValuedCount: 4,
              unknownValuedCount: 2,
              totalRecordedValue: null,
              cashBalance: "250000.00",
              dataQuality: "PARTIAL",
              dataPrivacyMode: "LOCAL_PRIVATE",
              version: 3,
              asOf: "2026-12-11T09:55:00.000Z",
            },
          });
        }
        return jsonResp(200, {
          available: false,
          stale: true,
          linkStatus: "STALE",
          lastSyncedAt: "2026-12-11T10:00:05.000Z",
          lastError: "AssetArray upstream timeout",
          summary: null,
        });
      }

      if (u.endsWith("/portfolio-links/link-1/resync") && init?.method === "POST") {
        summaryMode = "STALE_UNAVAILABLE";
        currentLinks = [
          {
            ...currentLinks[0],
            status: "STALE",
            lastError: "AssetArray upstream timeout",
            version: 2,
          },
        ];
        return jsonResp(200, { link: currentLinks[0] });
      }

      if (u.endsWith("/portfolio-links/link-1/revoke") && init?.method === "POST") {
        currentLinks = [
          {
            ...currentLinks[0],
            status: "REVOKED",
            revokedAt: "2026-12-11T10:15:00.000Z",
            version: 3,
          },
        ];
        return jsonResp(200, { link: currentLinks[0], cancelledTasksCount: 2 });
      }

      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onNotify = vi.fn();
    let rerenderPanel!: (links: CrmPortfolioLink[]) => void;
    const onChanged = vi.fn(async () => {
      rerenderPanel(currentLinks);
    });

    const view = render(
      <PortfolioLinkPanel
        client={sampleClient}
        portfolioLinks={currentLinks}
        onChanged={onChanged}
        onNotify={onNotify}
      />
    );
    rerenderPanel = (links: CrmPortfolioLink[]) => {
      view.rerender(
        <PortfolioLinkPanel
          client={sampleClient}
          portfolioLinks={links}
          onChanged={onChanged}
          onNotify={onNotify}
        />
      );
    };

    expect(screen.getByText(/No AssetArray portfolios linked/i)).toBeInTheDocument();

    // 1. Load candidates
    await user.click(screen.getByRole("button", { name: "Load AssetArray Candidates" }));
    expect(await screen.findByText("Meera Core Fixed Income")).toBeInTheDocument();

    // 2. Enter consentRef & authorize link
    await user.type(screen.getByLabelText(/Client Consent Reference/i), "CONSENT-2026-EMAIL");
    await user.click(screen.getByRole("button", { name: "Authorize & Link Portfolio" }));

    await waitFor(() => {
      const linkCall = fetchMock.mock.calls.find(
        (c) => String(c[0]).endsWith("/clients/c1/portfolio-links") && c[1]?.method === "POST"
      );
      expect(linkCall).toBeTruthy();
      const headers = linkCall?.[1]?.headers as Record<string, string>;
      expect(headers["Idempotency-Key"]).toMatch(/^portfolio-link-create-/);
      const body = JSON.parse(String(linkCall?.[1]?.body));
      expect(body).toEqual({
        wealthClientId: "wc-101",
        portfolioId: "p-901",
        scopes: ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"],
        consentRef: "CONSENT-2026-EMAIL",
      });
    });

    // 3. Summary displays null recorded value honestly without fabricating ₹0, while showing separate cash balance
    expect(await screen.findByText(/Permitted Portfolio Summary/i)).toBeInTheDocument();
    expect(await screen.findByText("Unavailable (unvalued)")).toBeInTheDocument();
    expect(screen.getByText(/₹2,50,000(\.00)?/)).toBeInTheDocument();
    expect(screen.getByText("4 / 2")).toBeInTheDocument();

    // 4. Resync -> switches to STALE & unavailable summary state
    await user.click(screen.getByRole("button", { name: "Resync Now" }));

    await waitFor(() => {
      const resyncCall = fetchMock.mock.calls.find((c) =>
        String(c[0]).endsWith("/portfolio-links/link-1/resync")
      );
      expect(resyncCall).toBeTruthy();
      const headers = resyncCall?.[1]?.headers as Record<string, string>;
      expect(headers["Idempotency-Key"]).toMatch(/^portfolio-link-resync-/);
    });

    expect(await screen.findByText(/Stale summary warning/i)).toBeInTheDocument();
    expect(screen.getByText(/Summary projection is currently unavailable/i)).toBeInTheDocument();

    // 5. Revoke Link -> confirms modal with expectedVersion=2 & Idempotency-Key
    await user.click(screen.getByRole("button", { name: "Revoke Link" }));
    expect(screen.getByRole("dialog", { name: "Revoke Portfolio Link" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Revocation Reason/i), "Client withdrew consent");
    await user.click(screen.getByRole("button", { name: "Confirm Revoke" }));

    await waitFor(() => {
      const revokeCall = fetchMock.mock.calls.find((c) =>
        String(c[0]).endsWith("/portfolio-links/link-1/revoke")
      );
      expect(revokeCall).toBeTruthy();
      const headers = revokeCall?.[1]?.headers as Record<string, string>;
      expect(headers["Idempotency-Key"]).toMatch(/^portfolio-link-revoke-/);
      const body = JSON.parse(String(revokeCall?.[1]?.body));
      expect(body).toEqual({
        expectedVersion: 2,
        reason: "Client withdrew consent",
      });
    });

    expect(await screen.findByText("REVOKED")).toBeInTheDocument();
  });

  it("keeps manual CRM usable when AssetArray candidate lookup returns 503 and enforces ASSETARRAY_LINKED rules on Financial Dates", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith("/clients/c1")) {
        return jsonResp(200, {
          client: sampleClient,
          onboardingCases: [],
          opportunities: [],
          openTasks: [],
          financialEvents: [
            {
              id: "ev-linked",
              firmId: "f1",
              clientId: "c1",
              type: "MATURITY",
              instrumentLabel: "REC 54EC Bond",
              eventDate: "2027-03-31",
              timezone: "Asia/Kolkata",
              leadDays: [30, 14, 7],
              origin: "ASSETARRAY_LINKED",
              linkId: "link-1",
              sourceEventId: "src-1",
              sourceRevision: 4,
              sourceAsOf: "2026-12-11T08:00:00.000Z",
              provenance: "WEALTH_FIXED_INCOME",
              status: "CONFIRMED",
              version: 1,
            },
            {
              id: "ev-manual",
              firmId: "f1",
              clientId: "c1",
              type: "RENEWAL",
              instrumentLabel: "HDFC FD",
              eventDate: "2026-12-30",
              timezone: "Asia/Kolkata",
              leadDays: [7],
              origin: "MANUAL",
              sourceRevision: 1,
              provenance: "MANUAL_ADVISER",
              status: "CONFIRMED",
              version: 1,
            },
          ],
          portfolioLinks: [],
        });
      }
      if (u.endsWith("/clients/c1/timeline")) {
        return jsonResp(200, { items: [], nextCursor: null });
      }
      if (u.endsWith("/clients/c1/link-candidates")) {
        return jsonResp(503, {
          code: "WEALTH_UNAVAILABLE",
          error: "Service Unavailable",
          message: "AssetArray wealth service offline",
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ClientProfileScreen
        clientId="c1"
        defaultFollowUpDays={3}
        onBack={vi.fn()}
        onNotify={vi.fn()}
      />
    );

    // Check Financial Dates tab shows provenance/revision/asOf and only allows Cancel Date on MANUAL event
    await user.click(await screen.findByRole("tab", { name: /Financial Dates/i }));
    expect(screen.getByText("REC 54EC Bond")).toBeInTheDocument();
    expect(screen.getByText(/WEALTH_FIXED_INCOME/)).toBeInTheDocument();
    expect(screen.getByText(/v4/)).toBeInTheDocument();
    expect(screen.getByText(/Managed via AssetArray \/ Portfolio Link revocation/i)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Cancel Date" })).toHaveLength(1);

    // Switch to Portfolio Link tab and trigger 503 on candidate load
    await user.click(screen.getByRole("tab", { name: "Portfolio Link" }));
    await user.click(screen.getByRole("button", { name: "Load AssetArray Candidates" }));

    expect(
      await screen.findByText(/AssetArray wealth service offline.*Manual CRM workflows.*100% usable/i)
    ).toBeInTheDocument();
  });

  it("renders CrosswalkPreviewPanel read-only dry-run counts and rows, and gates visibility to ADMIN in SettingsScreen", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/migration/crosswalk-preview")) {
        return jsonResp(200, {
          dryRun: true,
          readOnly: true,
          firmId: "f1",
          generatedAt: "2026-12-11T10:30:00.000Z",
          counts: {
            alreadyLinked: 2,
            exactExternalRefMatches: 1,
            contactCandidates: 3,
            wealthOnly: 4,
            crmOnly: 5,
            conflicts: 1,
          },
          rows: [
            {
              category: "EXACT_EXTERNAL_REF",
              wealthClientId: "wc-202",
              wealthClientName: "Rohan Mehta",
              crmClientId: "c-202",
              crmClientName: "Rohan Mehta",
              portfolioIds: ["p-202"],
              reason: "Matched externalRef wc-202",
            },
            {
              category: "CONFLICT",
              wealthClientId: "wc-999",
              wealthClientName: "Anita Kapoor",
              crmClientId: "c-999",
              crmClientName: "Anita K.",
              portfolioIds: ["p-999"],
              reason: "Multiple CRM clients share normalized phone",
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const baseSettings = {
      firmId: "f1",
      firmName: "Alpha Wealth",
      timezone: "Asia/Kolkata",
      weekendShiftPolicy: "KEEP_EXACT" as const,
      defaultLeadDays: [14, 7],
      defaultFollowUpDays: 3,
      holidays: [],
      version: 1,
    };

    const { rerender } = render(
      <SettingsScreen
        user={{ id: "u1", username: "adv1", role: "ADVISOR", firmId: "f1", displayName: "Adviser" }}
        settings={baseSettings}
        onSettingsUpdated={vi.fn()}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />
    );
    expect(screen.queryByText(/AssetArray Identity Crosswalk/i)).not.toBeInTheDocument();

    rerender(
      <SettingsScreen
        user={{ id: "u2", username: "adm1", role: "ADMIN", firmId: "f1", displayName: "Admin" }}
        settings={baseSettings}
        onSettingsUpdated={vi.fn()}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />
    );

    expect(screen.getByText(/AssetArray Identity Crosswalk \(Dry-Run\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Read-only dry run — zero records modified/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Run Dry-Run Preview" }));

    expect(await screen.findByText("EXACT_EXTERNAL_REF")).toBeInTheDocument();
    expect(screen.getByText("Matched externalRef wc-202")).toBeInTheDocument();
    expect(screen.getByText("Multiple CRM clients share normalized phone")).toBeInTheDocument();
    expect(screen.getByText("Exact External Ref Matches")).toBeInTheDocument();
    expect(screen.getByText("Conflicts")).toBeInTheDocument();

    // Direct standalone CrosswalkPreviewPanel check
    render(<CrosswalkPreviewPanel />);
    expect(screen.getAllByText(/Read-only dry run — zero records modified/i).length).toBeGreaterThan(0);
    expect(screen.getByText("Client Desk")).toBeInTheDocument();
  });

  it("refreshes link status/version via onChanged() and displays inline error when resync fails with 503 or 403", async () => {
    const user = userEvent.setup();
    let resyncOutcome: "503" | "403" = "503";
    let currentLinks: CrmPortfolioLink[] = [
      {
        id: "link-err-1",
        firmId: "f1",
        crmClientId: "c1",
        wealthClientId: "wc-101",
        portfolioId: "p-901",
        scopes: ["EVENT_DATES", "MINIMAL_LABELS"],
        status: "ACTIVE",
        consentRef: "CONSENT-2026-EMAIL",
        linkedBy: "u1",
        linkedAt: "2026-12-11T10:00:00.000Z",
        lastSyncedAt: "2026-12-11T10:00:05.000Z",
        sourceVersion: 3,
        version: 1,
      },
    ];

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/portfolio-links/link-err-1/resync") && init?.method === "POST") {
        if (resyncOutcome === "503") {
          currentLinks = [
            {
              ...currentLinks[0],
              status: "STALE",
              lastError: "AssetArray upstream timeout",
              version: 2,
            },
          ];
          return jsonResp(503, {
            code: "WEALTH_UNAVAILABLE",
            error: "Service Unavailable",
            message: "AssetArray service unavailable during resync",
          });
        }
        currentLinks = [
          {
            ...currentLinks[0],
            status: "DENIED",
            lastError: "Wealth sharing consent denied",
            version: 3,
          },
        ];
        return jsonResp(403, {
          code: "WEALTH_CONSENT_DENIED",
          error: "Forbidden",
          message: "AssetArray denied portfolio sharing consent",
        });
      }

      if (u.endsWith("/portfolio-links/link-err-1/revoke") && init?.method === "POST") {
        currentLinks = [
          {
            ...currentLinks[0],
            status: "REVOKED",
            revokedAt: "2026-12-11T10:20:00.000Z",
            version: 3,
          },
        ];
        return jsonResp(200, { link: currentLinks[0], cancelledTasksCount: 0 });
      }

      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onNotify = vi.fn();
    let rerenderPanel!: (links: CrmPortfolioLink[]) => void;
    const onChanged = vi.fn(async () => {
      rerenderPanel(currentLinks);
    });

    const view = render(
      <PortfolioLinkPanel
        client={sampleClient}
        portfolioLinks={currentLinks}
        onChanged={onChanged}
        onNotify={onNotify}
      />
    );
    rerenderPanel = (links: CrmPortfolioLink[]) => {
      view.rerender(
        <PortfolioLinkPanel
          client={sampleClient}
          portfolioLinks={links}
          onChanged={onChanged}
          onNotify={onNotify}
        />
      );
    };

    // 1. 503 resync failure still invokes onChanged(), updates status to STALE and version to 2, and shows inline error
    await user.click(screen.getByRole("button", { name: "Resync Now" }));

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText("STALE")).toBeInTheDocument();
    expect(screen.getByText(/AssetArray service unavailable during resync/i)).toBeInTheDocument();

    // 2. 403 resync failure invokes onChanged(), updates status to DENIED, and shows inline error
    resyncOutcome = "403";
    await user.click(screen.getByRole("button", { name: "Resync Now" }));

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText("DENIED")).toBeInTheDocument();
    expect(screen.getByText(/AssetArray denied portfolio sharing consent/i)).toBeInTheDocument();
  });
});
