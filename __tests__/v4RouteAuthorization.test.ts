const { createDecisionRouter } = require("../backend/v4/decisions/decisionRoutes");
const { createMeetingRouter } = require("../backend/v4/meetings/meetingRoutes");
const { createReportingRouter } = require("../backend/v4/reporting/reportingRoutes");
const { createPortalRouter } = require("../backend/v4/portal/portalRoutes");

type Method = "get" | "post" | "patch";

async function invoke(router: any, method: Method, routePath: string, req: any) {
  const layer = router.stack.find((entry: any) => entry.route?.path === routePath && entry.route.methods[method]);
  if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${routePath}`);
  const result: { status: number; body?: any } = { status: 200 };
  const res = {
    status(code: number) { result.status = code; return this; },
    json(body: any) { result.body = body; return this; },
  };
  const handlers = layer.route.stack.map((entry: any) => entry.handle);
  const run = async (index: number): Promise<void> => {
    if (index < handlers.length) await handlers[index](req, res, () => run(index + 1));
  };
  await run(0);
  return result;
}

const request = (role: string, body: any = {}, params: any = {}, query: any = {}) => ({
  user: { id: `test-${role}`, role, firmId: "firm_test", clientId: "client_test" },
  tenant: { firmId: "firm_test" },
  body,
  params,
  query,
});

describe("V4 route-level authorization and unsafe surface quarantine", () => {
  test("meeting completion retries a failed task write through the shared repository", async () => {
    const repository = {
      create: jest.fn().mockRejectedValueOnce(Object.assign(new Error("Unavailable"), { status: 503 }))
        .mockResolvedValueOnce(true),
    };
    const meetings = createMeetingRouter(repository);
    const meetingId = "meeting_task_retry";
    expect((await invoke(meetings, "post", "/", request("ADVISOR", {
      meetingId, clientId: "client_test", title: "Review", scheduledAt: new Date().toISOString(),
    }))).status).toBe(201);
    const complete = () => invoke(meetings, "post", "/:id/complete",
      request("ADVISOR", { followUpTasks: [{ title: "Send notes" }] }, { id: meetingId }));
    expect((await complete()).status).toBe(503);
    const pending = await invoke(meetings, "get", "/:id", request("ADVISOR", {}, { id: meetingId }));
    expect(pending.body.completionPending).toBe(true);
    expect(pending.body.completionPlan).toBeUndefined();
    const resumed = await invoke(meetings, "post", "/:id/complete",
      request("ADVISOR", { followUpTasks: [{ title: "Changed retry" }] }, { id: meetingId }));
    expect(resumed.status).toBe(200);
    expect(repository.create).toHaveBeenLastCalledWith(expect.objectContaining({
      tenantId: "firm_test", taskId: "task_fu_meeting_task_retry_1", sourceEntityId: meetingId, title: "Send notes",
    }));
  });

  test("analysts cannot create decisions or meetings", async () => {
    const decision = await invoke(createDecisionRouter(), "post", "/", request("ANALYST", {
      clientId: "client_test", subject: "Restricted change", decisionType: "TEST",
    }));
    const meeting = await invoke(createMeetingRouter(), "post", "/", request("ANALYST", {
      clientId: "client_test", title: "Restricted meeting", scheduledAt: new Date().toISOString(),
    }));

    expect(decision.status).toBe(403);
    expect(meeting.status).toBe(403);
  });

  test("decision finalization is versioned and a finalized decision cannot be reversed", async () => {
    const router = createDecisionRouter();
    const decisionId = "test_finalized_decision";
    const input = { decisionId, clientId: "client_test", subject: "Review", decisionType: "TEST" };
    const invalid = await invoke(router, "post", "/", request("ADVISOR", { ...input, decisionStatus: "APPROVED" }));
    expect(invalid.status).toBe(400);
    expect((await invoke(router, "post", "/", request("ADVISOR", input))).status).toBe(201);
    const [approve, reject] = await Promise.all([
      invoke(router, "post", "/:id/approve", request("ADVISOR", {}, { id: decisionId })),
      invoke(router, "post", "/:id/reject", request("ADVISOR", { reason: "Test" }, { id: decisionId })),
    ]);
    expect([approve.status, reject.status].sort()).toEqual([200, 409]);
    const result = await invoke(router, "get", "/:id", request("ADVISOR", {}, { id: decisionId }));
    expect(result.body.version).toBe(2);
  });

  test("analysts cannot generate reports or create share links", async () => {
    const reports = createReportingRouter();
    const create = await invoke(reports, "post", "/", request("ANALYST", {
      clientId: "client_test", reportType: "CLIENT_REVIEW_REPORT",
    }));
    const share = await invoke(reports, "post", "/:id/share", request("ANALYST", {}, { id: "report_test" }));

    expect(create.status).toBe(403);
    expect(share.status).toBe(403);
  });

  test("report shares are unavailable until safe projections and durable tokens exist", async () => {
    const reports = createReportingRouter();
    const createShare = await invoke(reports, "post", "/:id/share", request("ADVISOR", {}, { id: "report_test" }));
    const redeemShare = await invoke(reports, "get", "/share/:token", request("ADVISOR", {}, { token: "synthetic-token" }));

    expect(createShare.status).toBe(503);
    expect(redeemShare.status).toBe(503);
  });

  test("portal never returns caller-selected or fabricated client data", async () => {
    const portal = createPortalRouter();
    for (const [method, routePath, params] of [
      ["get", "/me", {}],
      ["get", "/portfolio", {}],
      ["get", "/goals", {}],
      ["get", "/reports", {}],
      ["get", "/documents", {}],
      ["get", "/action-items", {}],
      ["post", "/action-items/:id/respond", { id: "synthetic-action" }],
    ] as const) {
      const response = await invoke(portal, method, routePath, request("ADVISOR", {}, params, { clientId: "attacker-selected" }));
      expect(response.status).toBe(503);
      expect(JSON.stringify(response.body)).not.toContain("50000000");
    }
  });
});
