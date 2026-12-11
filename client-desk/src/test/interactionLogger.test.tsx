import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InteractionLoggerModal } from "../components/InteractionLoggerModal";

describe("InteractionLoggerModal (<30s interaction + follow-up flow)", () => {
  it("validates note and submits interaction, task completion, and next follow-up atomically", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          interaction: { id: "int-1" },
          completedTask: { id: "t-1", status: "DONE" },
          nextTask: { id: "t-2", status: "OPEN" },
          client: { id: "c-1", displayName: "Meera Sharma" },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <InteractionLoggerModal
        open={true}
        onClose={onClose}
        client={{ id: "c-1", displayName: "Meera Sharma", preferredChannel: "CALL" }}
        linkedTask={{ id: "t-1", title: "Call Meera about bond maturity", version: 3 }}
        defaultFollowUpDays={3}
        onSaved={onSaved}
      />
    );

    await user.selectOptions(screen.getByLabelText("Channel"), "WHATSAPP");
    await user.selectOptions(screen.getByLabelText("Outcome"), "CALLBACK_REQUESTED");
    await user.type(
      screen.getByLabelText(/Quick Note/i),
      "Client asked to send REC 54EC bond term sheet tomorrow"
    );

    await user.click(screen.getByRole("button", { name: "Save Interaction" }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({
        clientId: "c-1",
        summary: "Logged WHATSAPP (CALLBACK_REQUESTED) for Meera Sharma",
      });
    });

    expect(onClose).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/crm/v1/clients/c-1/interactions");
    const body = JSON.parse(String(init.body));
    expect(body.channel).toBe("WHATSAPP");
    expect(body.outcome).toBe("CALLBACK_REQUESTED");
    expect(body.completeTaskId).toBe("t-1");
    expect(body.expectedTaskVersion).toBe(3);
    expect(body.nextFollowUp.title).toContain("Meera Sharma");
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toMatch(/^interaction-/);
  });
});
