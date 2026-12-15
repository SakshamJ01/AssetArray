import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, clearAuthState, setInMemoryCsrfToken } from "../api/client";
import { setScopeIdentity } from "../api/queryStore";
import type { CrmClient, CrmTemplate } from "../api/types";
import { AuditLogPanel } from "../features/audit/AuditLogPanel";
import { CalendarScreen } from "../features/calendar/CalendarScreen";
import { ClientProfileScreen } from "../features/clients/ClientProfileScreen";
import { SettingsScreen } from "../features/settings/SettingsScreen";
import { TemplatesPanel } from "../features/templates/TemplatesPanel";

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function icsResp(status: number, icsText: string, filename = "client-desk-calendar.ics"): Response {
  return new Response(icsText, {
    status,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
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
  preferredChannel: "WHATSAPP",
  contactConsent: "OPTED_IN",
  ownerId: "u1",
  version: 3,
};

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

describe("M3 & M4 Client Desk UI Features", () => {
  beforeEach(() => {
    clearAuthState();
  });

  it("supports text/calendar response with 401 refresh retry in apiRequest and triggers .ics download in CalendarScreen", async () => {
    const user = userEvent.setup();
    setScopeIdentity("f1", "u1");
    setInMemoryCsrfToken("csrf-1");

    const sampleIcs =
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//AssetArray//ClientDesk//EN\r\nBEGIN:VEVENT\r\nUID:task-1\r\nSUMMARY:Call Meera\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    let exportCalls = 0;
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/calendar/export.ics")) {
        exportCalls++;
        if (exportCalls === 1) {
          return jsonResp(401, { code: "TOKEN_EXPIRED", message: "Expired" });
        }
        return icsResp(200, sampleIcs);
      }
      if (u.endsWith("/auth/refresh")) {
        return jsonResp(200, {
          authenticated: true,
          user: { id: "u1", username: "adv1", role: "ADVISOR", firmId: "f1", displayName: "Adviser" },
          firm: { id: "f1", name: "Alpha Wealth", timezone: "Asia/Kolkata", status: "ACTIVE" },
          csrfToken: "csrf-2",
        });
      }
      if (u.includes("/calendar?")) {
        return jsonResp(200, {
          from: "2026-12-11",
          to: "2027-01-10",
          timezone: "Asia/Kolkata",
          items: [
            {
              kind: "TASK",
              id: "t1",
              date: "2026-12-15",
              clientId: "c1",
              clientDisplayName: "Meera Sharma",
              title: "Call Meera",
              type: "FOLLOW_UP",
              status: "OPEN",
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Direct apiRequest text/calendar with 401 refresh retry
    const directRes = await apiRequest<{ filename: string; contentType: string; ics: string }>(
      "/calendar/export.ics?from=2026-12-11&to=2027-01-10",
      { accept: "text/calendar, application/json" }
    );
    expect(directRes.filename).toBe("client-desk-calendar.ics");
    expect(directRes.contentType).toContain("text/calendar");
    expect(directRes.ics).toContain("BEGIN:VCALENDAR");

    // 2. CalendarScreen Export .ics button triggers Blob download
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLMock = vi.fn((_blob: Blob | MediaSource) => "blob:ics-test-url");
    const revokeObjectURLMock = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectURLMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectURLMock,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      render(<CalendarScreen onOpenClient={vi.fn()} />);
      expect(await screen.findByText("Call Meera")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Export .ics" }));

      await waitFor(() => {
        expect(createObjectURLMock).toHaveBeenCalledTimes(1);
        expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      });
      const blobArg = createObjectURLMock.mock.calls[0]?.[0] as unknown as Blob;
      expect(blobArg).toBeInstanceOf(Blob);
      expect(blobArg.type).toContain("text/calendar");
    } finally {
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        writable: true,
        value: origCreateObjectURL,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        writable: true,
        value: origRevokeObjectURL,
      });
      anchorClickSpy.mockRestore();
    }
  });

  it("allows ADMIN to create/edit/archive approved templates in TemplatesPanel while keeping non-admin read-only", async () => {
    const user = userEvent.setup();
    let templates: CrmTemplate[] = [
      {
        id: "tpl-1",
        firmId: "f1",
        title: "Maturity Check-in",
        channel: "WHATSAPP",
        bodyTemplate: "Hello {{clientName}}, {{instrumentLabel}} matures on {{nextDate}}.",
        category: "MATURITY",
        version: 1,
        updatedAt: "2026-12-11T10:00:00.000Z",
      },
    ];

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/templates") && (!init?.method || init.method === "GET")) {
        return jsonResp(200, { items: templates });
      }
      if (u.endsWith("/templates") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const created: CrmTemplate = {
          id: "tpl-2",
          firmId: "f1",
          title: body.title,
          channel: body.channel,
          bodyTemplate: body.bodyTemplate,
          category: body.category || null,
          version: 1,
          updatedAt: "2026-12-11T10:05:00.000Z",
        };
        templates = [...templates, created];
        return jsonResp(201, { template: created });
      }
      if (u.endsWith("/templates/tpl-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        templates = templates.map((t) =>
          t.id === "tpl-1"
            ? {
                ...t,
                title: body.title ?? t.title,
                channel: body.channel ?? t.channel,
                category: body.category === undefined ? t.category : body.category,
                bodyTemplate: body.bodyTemplate ?? t.bodyTemplate,
                version: 2,
              }
            : t
        );
        return jsonResp(200, { template: templates.find((t) => t.id === "tpl-1") });
      }
      if (u.endsWith("/templates/tpl-2/archive") && init?.method === "POST") {
        templates = templates.map((t) =>
          t.id === "tpl-2" ? { ...t, archivedAt: "2026-12-11T10:10:00.000Z", version: 2 } : t
        );
        return jsonResp(200, { template: templates.find((t) => t.id === "tpl-2") });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(<TemplatesPanel isAdmin={false} />);
    expect(await screen.findByText("Maturity Check-in")).toBeInTheDocument();
    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create Template" })).not.toBeInTheDocument();

    rerender(<TemplatesPanel isAdmin={true} onNotify={vi.fn()} />);
    await user.type(screen.getByLabelText(/Template Title/i), "Onboarding Welcome");
    await user.selectOptions(screen.getByLabelText(/Channel/i), "EMAIL");
    await user.type(
      screen.getByLabelText(/Template Body/i),
      "Welcome {{clientName}} to {{firmName}}"
    );
    await user.click(screen.getByRole("button", { name: "Create Template" }));

    expect(await screen.findByText("Onboarding Welcome")).toBeInTheDocument();

    // Edit tpl-1 and clear category -> persists as null
    const editBtns = screen.getAllByRole("button", { name: "Edit" });
    await user.click(editBtns[0]);
    await user.clear(screen.getByLabelText(/Category/i));
    await user.click(screen.getByRole("button", { name: "Save Template Changes" }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        (c) => String(c[0]).endsWith("/templates/tpl-1") && c[1]?.method === "PATCH"
      );
      expect(patchCall).toBeTruthy();
      expect(JSON.parse(String(patchCall?.[1]?.body)).category).toBeNull();
    });

    // Archive the newly created template
    const archiveBtns = screen.getAllByRole("button", { name: "Archive" });
    await user.click(archiveBtns[archiveBtns.length - 1]);

    await waitFor(() => {
      const archiveCall = fetchMock.mock.calls.find((c) =>
        String(c[0]).endsWith("/templates/tpl-2/archive")
      );
      expect(archiveCall).toBeTruthy();
    });
  });

  it("gates AuditLogPanel in SettingsScreen to ADMIN/COMPLIANCE and supports entityType filtering", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/audit")) {
        const isClientFilter = u.includes("entityType=CRM_CLIENT");
        return jsonResp(200, {
          items: [
            {
              id: isClientFilter ? "aud-client-1" : "aud-sec-1",
              action: isClientFilter ? "CRM_CLIENT_CREATED" : "crm.auth.login_success",
              entityType: isClientFilter ? "CRM_CLIENT" : "SECURITY_EVENT",
              entityId: isClientFilter ? "c1" : null,
              actorUsername: "comp_officer",
              actorRole: "COMPLIANCE",
              timestamp: "2026-12-11T10:30:00.000Z",
              metadata: { redacted: true },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    // ADVISOR cannot see Audit Log tab
    const { rerender } = render(
      <SettingsScreen
        user={{ id: "u1", username: "adv1", role: "ADVISOR", firmId: "f1", displayName: "Adviser" }}
        settings={baseSettings}
        onSettingsUpdated={vi.fn()}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />
    );
    expect(screen.queryByRole("tab", { name: "Audit Log" })).not.toBeInTheDocument();

    // COMPLIANCE sees Audit Log tab and can filter by entityType
    rerender(
      <SettingsScreen
        user={{ id: "u3", username: "comp1", role: "COMPLIANCE", firmId: "f1", displayName: "Compliance" }}
        settings={baseSettings}
        onSettingsUpdated={vi.fn()}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />
    );
    const auditTab = screen.getByRole("tab", { name: "Audit Log" });
    expect(auditTab).toBeInTheDocument();
    await user.click(auditTab);

    expect(await screen.findByText("crm.auth.login_success")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Entity Type"), "CRM_CLIENT");

    expect(await screen.findByText("CRM_CLIENT_CREATED")).toBeInTheDocument();
    expect(screen.getByText(/comp_officer/)).toBeInTheDocument();

    // Direct standalone AuditLogPanel check
    render(<AuditLogPanel defaultLimit={25} />);
    expect(await screen.findAllByText("Scoped Audit Log")).not.toHaveLength(0);
  });

  it("supports ADMIN team assignment update with expectedVersion CAS and template/AI draft flows (disabled vs enabled consent)", async () => {
    const user = userEvent.setup();
    let aiEnabled = false;

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/clients/c1") && (!init?.method || init.method === "GET")) {
        return jsonResp(200, {
          client: sampleClient,
          onboardingCases: [],
          opportunities: [],
          openTasks: [],
          financialEvents: [],
          portfolioLinks: [],
        });
      }
      if (u.endsWith("/clients/c1/timeline")) {
        return jsonResp(200, { items: [], nextCursor: null });
      }
      if (u.endsWith("/clients/c1/assignments") && (!init?.method || init.method === "GET")) {
        return jsonResp(200, {
          clientId: "c1",
          ownerId: "u1",
          version: 3,
          assignments: [
            {
              id: "asg-1",
              firmId: "f1",
              clientId: "c1",
              userId: "u1",
              permissionSet: ["READ", "WRITE"],
              status: "ACTIVE",
            },
          ],
          firmUsers: [
            { id: "u1", username: "adv1", displayName: "Adviser One", role: "ADVISOR" },
            { id: "u2", username: "adv2", displayName: "Adviser Two", role: "ADVISOR" },
          ],
        });
      }
      if (u.endsWith("/clients/c1/assignments") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return jsonResp(200, {
          clientId: "c1",
          ownerId: body.ownerId,
          version: 4,
          assignments: body.userIds.map((uid: string) => ({
            id: `asg-${uid}`,
            firmId: "f1",
            clientId: "c1",
            userId: uid,
            permissionSet: ["READ", "WRITE"],
            status: "ACTIVE",
          })),
        });
      }
      if (u.endsWith("/templates")) {
        return jsonResp(200, {
          items: [
            {
              id: "tpl-1",
              firmId: "f1",
              title: "Maturity Check-in",
              channel: "WHATSAPP",
              bodyTemplate: "Hi {{clientName}}, {{instrumentLabel}} due {{nextDate}}.",
              version: 1,
            },
          ],
        });
      }
      if (u.endsWith("/clients/c1/render-template") && init?.method === "POST") {
        return jsonResp(200, {
          templateId: "tpl-1",
          channel: "WHATSAPP",
          destination: "9820011223",
          renderedText: "Hi Meera Sharma, HDFC FD #4021 due 2026-12-30.",
          handoffOnly: true,
          autoSent: false,
        });
      }
      if (u.endsWith("/ai/status")) {
        return jsonResp(200, {
          enabled: aiEnabled,
          mode: aiEnabled ? "REDACTED_DRAFT_ASSIST" : "DISABLED",
          disclaimer: "Drafts require human review. Never automated financial advice.",
        });
      }
      if (u.endsWith("/clients/c1/ai-draft") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body.consentConfirmed).toBe(true);
        return jsonResp(200, {
          reviewRequired: true,
          autoSend: false,
          channel: body.channel,
          purpose: body.purpose,
          redactedContext: { clientLabel: "Client #c1" },
          draftText: "Hello Client, following up regarding your upcoming review date.",
          disclaimer: "Human review required before sending. Not financial advice.",
        });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ClientProfileScreen
        clientId="c1"
        userRole="ADMIN"
        defaultFollowUpDays={3}
        onBack={vi.fn()}
        onNotify={vi.fn()}
      />
    );

    // 1. ADMIN Team & Access assignment update
    expect(await screen.findByText("Team & Access")).toBeInTheDocument();
    const adv2Checkbox = await screen.findByLabelText("Adviser Two (ADVISOR)");
    await user.click(adv2Checkbox);
    await user.selectOptions(screen.getByLabelText("Primary Owner"), "u2");
    await user.click(screen.getByLabelText("Reassign open tasks to primary owner"));
    await user.click(screen.getByRole("button", { name: "Save Team & Access" }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find(
        (c) => String(c[0]).endsWith("/clients/c1/assignments") && c[1]?.method === "PUT"
      );
      expect(putCall).toBeTruthy();
      expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
        expectedVersion: 3,
        userIds: ["u1", "u2"],
        ownerId: "u2",
        reassignOpenTasks: true,
      });
    });

    // 2. Draft & Templates modal with AI disabled (default) + Template Render
    await user.click(screen.getByRole("button", { name: "Draft Message" }));
    expect(
      await screen.findByText(
        "AI Draft Assist is disabled by workspace policy (manual templates remain active)"
      )
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Instrument Label/i), "HDFC FD #4021");
    await user.click(screen.getByRole("button", { name: "Generate Handoff Preview" }));
    expect(
      await screen.findByDisplayValue("Hi Meera Sharma, HDFC FD #4021 due 2026-12-30.")
    ).toBeInTheDocument();
    const waLink = screen.getByRole("link", { name: "Open WhatsApp Handoff" });
    expect(waLink).toHaveAttribute("href", expect.stringContaining("https://wa.me/919820011223"));

    // Close modal, flip AI policy to enabled, reopen and test consent-required redacted draft
    await user.click(screen.getByRole("button", { name: "Close Draft & Templates" }));
    aiEnabled = true;
    await user.click(screen.getByRole("button", { name: "Draft Message" }));

    const generateAiBtn = await screen.findByRole("button", {
      name: "Generate Redacted Draft",
    });
    expect(generateAiBtn).toBeDisabled();

    await user.click(
      screen.getByLabelText("I confirm consent to generate a redacted draft (PII scrubbed)")
    );
    expect(generateAiBtn).not.toBeDisabled();
    await user.click(generateAiBtn);

    expect(await screen.findByText("REVIEW_REQUIRED")).toBeInTheDocument();
    expect(
      screen.getByDisplayValue("Hello Client, following up regarding your upcoming review date.")
    ).toBeInTheDocument();
  });
});
