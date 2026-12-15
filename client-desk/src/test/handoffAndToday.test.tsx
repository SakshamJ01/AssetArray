import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TodayScreen } from "../features/today/TodayScreen";
import { evaluateHandoffAvailability } from "../utils/handoff";

describe("Call / WhatsApp handoff guard and Today return sheet", () => {
  it("disables Call and WhatsApp when phone is missing or consent is OPTED_OUT", () => {
    const noPhone = evaluateHandoffAvailability({
      phone: "",
      contactConsent: "OPTED_IN",
      clientName: "Riya",
    });
    expect(noPhone.canCall).toBe(false);
    expect(noPhone.canWhatsApp).toBe(false);
    expect(noPhone.disabledReason).toMatch(/No valid phone/i);

    const optedOut = evaluateHandoffAvailability({
      phone: "9820011223",
      contactConsent: "OPTED_OUT",
      clientName: "Riya",
    });
    expect(optedOut.canCall).toBe(false);
    expect(optedOut.canWhatsApp).toBe(false);
    expect(optedOut.disabledReason).toMatch(/opted out/i);

    const valid = evaluateHandoffAvailability({
      phone: "9820011223",
      contactConsent: "OPTED_IN",
      clientName: "Riya",
    });
    expect(valid.canCall).toBe(true);
    expect(valid.canWhatsApp).toBe(true);
    expect(valid.callHref).toBe("tel:+919820011223");
    expect(valid.whatsAppHref).toContain("https://wa.me/919820011223?text=");
  });

  it("opens outcome-logging sheet on app return after WhatsApp handoff without auto-marking sent", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          date: "2026-12-10",
          timezone: "Asia/Kolkata",
          counts: { overdue: 0, dueToday: 2, snoozed: 0, upcoming: 0, openTotal: 2 },
          overdue: [],
          dueToday: [
            {
              id: "t-wa",
              firmId: "f1",
              clientId: "c-wa",
              clientDisplayName: "Amit Verma",
              clientPhone: "9820011223",
              contactConsent: "OPTED_IN",
              preferredChannel: "WHATSAPP",
              title: "Send bond renewal options",
              type: "FOLLOW_UP",
              priority: "HIGH",
              dueDate: "2026-12-10",
              timezone: "Asia/Kolkata",
              status: "OPEN",
              ownerId: "u1",
              version: 2,
            },
            {
              id: "t-optout",
              firmId: "f1",
              clientId: "c-opt",
              clientDisplayName: "Opted Out Client",
              clientPhone: "9820099999",
              contactConsent: "OPTED_OUT",
              title: "Review account",
              type: "FOLLOW_UP",
              priority: "LOW",
              dueDate: "2026-12-10",
              timezone: "Asia/Kolkata",
              status: "OPEN",
              ownerId: "u1",
              version: 1,
            },
          ],
          snoozed: [],
          upcoming: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <TodayScreen
        defaultFollowUpDays={3}
        onOpenClient={vi.fn()}
        onAddClient={vi.fn()}
        onNotify={vi.fn()}
        refreshSignal={0}
      />
    );

    const waLink = await screen.findByRole("link", { name: "WhatsApp" });
    expect(waLink).toHaveAttribute("href", expect.stringContaining("https://wa.me/919820011223"));

    // Opted-out client has disabled Call/WhatsApp buttons
    const disabledWhatsAppButtons = screen
      .getAllByRole("button", { name: "WhatsApp" })
      .filter((btn) => (btn as HTMLButtonElement).disabled);
    expect(disabledWhatsAppButtons.length).toBe(1);

    // Click WhatsApp handoff link (does NOT call POST /interactions!)
    await user.click(waLink);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only initial GET /today

    // Simulate user returning to the app tab/window
    fireEvent(window, new Event("focus"));

    await waitFor(() => {
      expect(
        screen.getByText(/Returned from WhatsApp handoff\. Confirm what actually happened/i)
      ).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // Still nothing auto-logged as sent
  });

  it("defaults to Overdue once when dueToday=0 and overdue>0, and lets user switch back to Due Today without bouncing", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          date: "2026-12-10",
          timezone: "Asia/Kolkata",
          counts: { overdue: 1, dueToday: 0, snoozed: 0, upcoming: 0, openTotal: 1 },
          overdue: [
            {
              id: "t-ov",
              firmId: "f1",
              clientId: "c-ov",
              clientDisplayName: "Overdue Client",
              title: "Follow up overdue bond",
              type: "FOLLOW_UP",
              priority: "HIGH",
              dueDate: "2026-12-08",
              timezone: "Asia/Kolkata",
              status: "OPEN",
              ownerId: "u1",
              version: 1,
            },
          ],
          dueToday: [],
          snoozed: [],
          upcoming: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <TodayScreen
        defaultFollowUpDays={3}
        onOpenClient={vi.fn()}
        onAddClient={vi.fn()}
        onNotify={vi.fn()}
        refreshSignal={0}
      />
    );

    expect(await screen.findByText("Follow up overdue bond")).toBeInTheDocument();
    const overdueTab = screen.getByRole("tab", { name: /Overdue/i });
    const dueTodayTab = screen.getByRole("tab", { name: /Due Today/i });
    expect(overdueTab).toHaveAttribute("aria-selected", "true");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await user.click(dueTodayTab);

    expect(dueTodayTab).toHaveAttribute("aria-selected", "true");
    expect(overdueTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("No tasks due today")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
