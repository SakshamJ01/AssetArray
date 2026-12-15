import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ClientProfileScreen } from "../features/clients/ClientProfileScreen";
import { SettingsScreen } from "../features/settings/SettingsScreen";
import { formatReadableDate } from "../utils/date";

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("M1 Gate 2 frontend fixes", () => {
  it("formats ISO timestamps in IST while preserving YYYY-MM-DD calendar dates", () => {
    expect(formatReadableDate("2026-12-14T18:30:00.000Z")).toBe("15 Dec 2026");
    expect(formatReadableDate("2026-12-14T18:30:00.000Z", "UTC")).toBe("14 Dec 2026");
    expect(formatReadableDate("2026-12-15")).toBe("15 Dec 2026");
    expect(formatReadableDate(null)).toBe("—");
  });

  it("renders AUDIT timeline items, removes URGENT priority, sends cleared fields on PATCH, and catches 409 inline errors", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/clients/c1") && (!init?.method || init.method === "GET")) {
        return jsonResp(200, {
          client: {
            id: "c1",
            firmId: "f1",
            displayName: "Meera Sharma",
            phone: "9820011223",
            email: "meera@example.com",
            tags: [],
            lifecycleStatus: "ACTIVE",
            priority: "HIGH",
            preferredChannel: "CALL",
            contactConsent: true,
            ownerId: "u1",
            notes: "Existing note",
            version: 2,
          },
          onboardingCases: [
            {
              id: "oc1",
              firmId: "f1",
              clientId: "c1",
              stage: "DOCS_PENDING",
              templateVersion: "v1",
              steps: [{ key: "KYC_DOCS", label: "Collect KYC", status: "PENDING" }],
              openedAt: "2026-12-01T10:00:00.000Z",
              ownerId: "u1",
              version: 1,
            },
          ],
          opportunities: [
            {
              id: "opp1",
              firmId: "f1",
              clientId: "c1",
              productCategory: "Bonds",
              stage: "DISCOVERY",
              currency: "INR",
              ownerId: "u1",
              version: 1,
            },
          ],
          openTasks: [
            {
              id: "t1",
              firmId: "f1",
              clientId: "c1",
              title: "Call Meera",
              type: "FOLLOW_UP",
              priority: "HIGH",
              dueDate: "2026-12-15",
              timezone: "Asia/Kolkata",
              status: "OPEN",
              ownerId: "u1",
              version: 1,
            },
          ],
          financialEvents: [
            {
              id: "ev1",
              firmId: "f1",
              clientId: "c1",
              type: "MATURITY",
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
        return jsonResp(200, {
          items: [
            {
              id: "aud1",
              kind: "AUDIT",
              timestamp: "2026-12-10T10:30:00.000Z",
              action: "CRM_CLIENT_ARCHIVED",
              actorUsername: "adv_1",
              reason: "Moved overseas",
            },
          ],
          nextCursor: null,
        });
      }
      if (u.endsWith("/clients/c1") && init?.method === "PATCH") {
        return jsonResp(200, {
          client: {
            id: "c1",
            firmId: "f1",
            displayName: "Meera Sharma",
            phone: null,
            email: null,
            tags: [],
            lifecycleStatus: "ACTIVE",
            priority: "HIGH",
            preferredChannel: "CALL",
            contactConsent: true,
            ownerId: "u1",
            notes: "",
            version: 3,
          },
        });
      }
      if (u.endsWith("/tasks/t1/complete")) {
        return jsonResp(409, {
          code: "VERSION_CONFLICT",
          error: "Version conflict",
          message: "Task was modified by another request.",
        });
      }
      if (u.includes("/onboarding/oc1/steps/")) {
        return jsonResp(409, {
          code: "VERSION_CONFLICT",
          error: "Version conflict",
          message: "Onboarding case changed concurrently.",
        });
      }
      if (u.endsWith("/financial-events/ev1/cancel")) {
        return jsonResp(403, {
          code: "FORBIDDEN",
          error: "Forbidden",
          message: "Permission denied for cancel.",
        });
      }
      if (u.endsWith("/opportunities/opp1/transition")) {
        return jsonResp(409, {
          code: "VERSION_CONFLICT",
          error: "Version conflict",
          message: "Opportunity changed concurrently.",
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

    // AUDIT timeline item displays timestamp, actorUsername, and reason
    expect(await screen.findByText(/CRM CLIENT ARCHIVED · by adv_1 · Reason: Moved overseas/)).toBeInTheDocument();
    expect(screen.getByText(/10 Dec/)).toBeInTheDocument();

    // Open Edit Client modal: verify no URGENT option and clearing fields sends ""
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const prioritySelect = screen.getByLabelText("Priority");
    expect(Array.from(prioritySelect.querySelectorAll("option")).map((o) => o.value)).toEqual([
      "LOW",
      "MEDIUM",
      "HIGH",
    ]);

    await user.clear(screen.getByLabelText("Phone"));
    await user.clear(screen.getByLabelText("Email"));
    await user.clear(screen.getByLabelText("Notes"));
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        (c) => String(c[0]).endsWith("/clients/c1") && c[1]?.method === "PATCH"
      );
      expect(patchCall).toBeTruthy();
      const body = JSON.parse(String(patchCall?.[1]?.body));
      expect(body.phone).toBe("");
      expect(body.email).toBe("");
      expect(body.notes).toBe("");
    });

    // Inline mutation error handling: Complete task 409
    await user.click(screen.getByRole("tab", { name: /Tasks/i }));
    await user.click(screen.getByRole("button", { name: "Complete" }));
    expect(await screen.findByText(/Task was modified by another request/i)).toBeInTheDocument();

    // Onboarding step select 409
    await user.click(screen.getByRole("tab", { name: /Onboarding/i }));
    await user.selectOptions(screen.getByLabelText("Status for Collect KYC"), "COMPLETED");
    expect(await screen.findByText(/Onboarding case changed concurrently/i)).toBeInTheDocument();

    // Cancel Date 403
    await user.click(screen.getByRole("tab", { name: /Financial Dates/i }));
    await user.click(screen.getByRole("button", { name: "Cancel Date" }));
    expect(await screen.findByText(/Permission denied for cancel/i)).toBeInTheDocument();

    // Opportunity stage select 409
    await user.click(screen.getByRole("tab", { name: /Opportunities/i }));
    await user.selectOptions(screen.getByLabelText("Stage for Bonds"), "WON");
    expect(await screen.findByText(/Opportunity changed concurrently/i)).toBeInTheDocument();
  });

  it("disables workspace settings for non-admin users and enables them for ADMIN", () => {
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

    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(screen.getByText(/Workspace settings are read-only for your role \(ADVISOR\)/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Firm / Desk Name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save Workspace Settings" })).toBeDisabled();

    rerender(
      <SettingsScreen
        user={{ id: "u2", username: "adm1", role: "ADMIN", firmId: "f1", displayName: "Admin" }}
        settings={baseSettings}
        onSettingsUpdated={vi.fn()}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />
    );

    expect(screen.queryByText("Read-only")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Firm / Desk Name")).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Save Workspace Settings" })).not.toBeDisabled();
  });
});
