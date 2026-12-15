import { apiRequest, clearAuthState, createIdempotencyKey, setInMemoryCsrfToken } from "./client";
import { setScopeIdentity } from "./queryStore";
import type {
  AiDraftInput,
  AiDraftResponse,
  AiStatusResponse,
  AuditLogItem,
  AuthSessionResponse,
  CalendarIcsExportResponse,
  CalendarItem,
  ClientAssignmentsResponse,
  ClientDetailResponse,
  ClientPriority,
  ContactChannel,
  ContactConsent,
  CrmClient,
  CrmFinancialEvent,
  CrmImportJob,
  CrmInteraction,
  CrmOpportunity,
  CrmPortfolioLink,
  CrmTask,
  CrmTemplate,
  CrosswalkPreviewResponse,
  ExportResponse,
  FinancialEventStatus,
  FinancialEventType,
  LifecycleStatus,
  OnboardingCase,
  OnboardingStage,
  OnboardingStepStatus,
  OpportunityStage,
  PipelineReport,
  PortfolioCandidate,
  PortfolioLinkScope,
  PortfolioSummaryProjection,
  RenderTemplateInput,
  RenderTemplateResponse,
  TemplateChannel,
  TimelineItem,
  TodayResponse,
  UpdateClientAssignmentsInput,
  UpdateClientAssignmentsResponse,
  WorkspaceSettings,
  WorkloadReport,
} from "./types";

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      sp.set(k, String(v));
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

// Auth & Session
export async function loginWithPassword(
  username: string,
  password: string
): Promise<AuthSessionResponse> {
  const res = await apiRequest<AuthSessionResponse>("/auth/session", {
    method: "POST",
    body: { username, password },
    skipAuthRetry: true,
  });
  if (res.csrfToken) setInMemoryCsrfToken(res.csrfToken);
  if (res.user && res.firm) {
    setScopeIdentity(res.firm.id, res.user.id);
  }
  return res;
}

export async function fetchCurrentSession(): Promise<AuthSessionResponse> {
  const res = await apiRequest<AuthSessionResponse>("/auth/me", {
    skipAuthRetry: false,
  });
  if (res.csrfToken) setInMemoryCsrfToken(res.csrfToken);
  if (res.user && res.firm) {
    setScopeIdentity(res.firm.id, res.user.id);
  }
  return res;
}

export async function logoutSession(): Promise<void> {
  try {
    await apiRequest<{ ok: boolean }>("/auth/logout", {
      method: "POST",
      body: {},
      skipAuthRetry: true,
    });
  } finally {
    clearAuthState();
  }
}

// Workspace Settings
export async function getWorkspaceSettings(): Promise<{ settings: WorkspaceSettings }> {
  return apiRequest<{ settings: WorkspaceSettings }>("/workspace/settings");
}

export async function updateWorkspaceSettings(
  patch: Partial<WorkspaceSettings> & { expectedVersion: number }
): Promise<{ settings: WorkspaceSettings }> {
  return apiRequest<{ settings: WorkspaceSettings }>("/workspace/settings", {
    method: "PATCH",
    body: patch,
  });
}

// Today & Calendar
export async function getTodayQueue(date?: string): Promise<TodayResponse> {
  return apiRequest<TodayResponse>(`/today${qs({ date })}`);
}

export async function getCalendarItems(from: string, to: string): Promise<{
  from: string;
  to: string;
  timezone: string;
  items: CalendarItem[];
}> {
  return apiRequest(`/calendar${qs({ from, to })}`);
}

// Tasks
export async function listTasks(params?: {
  status?: string;
  dueFrom?: string;
  dueTo?: string;
  clientId?: string;
  cursor?: string;
  limit?: number;
}): Promise<{ items: CrmTask[]; nextCursor: string | null }> {
  return apiRequest(`/tasks${qs(params || {})}`);
}

export async function createClientTask(
  clientId: string,
  payload: {
    title: string;
    description?: string;
    type?: string;
    priority?: ClientPriority;
    dueDate: string;
    timezone?: string;
  },
  idempotencyKey = createIdempotencyKey("task-create")
): Promise<{ task: CrmTask }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/tasks`, {
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

export async function startTask(
  taskId: string,
  expectedVersion: number
): Promise<{ task: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/start`, {
    method: "POST",
    body: { expectedVersion },
    idempotencyKey: createIdempotencyKey("task-start"),
  });
}

export async function completeTask(
  taskId: string,
  payload: {
    expectedVersion: number;
    outcome: string;
    nextFollowUp?: {
      title: string;
      dueDate: string;
      priority?: ClientPriority;
      type?: string;
    };
  },
  idempotencyKey = createIdempotencyKey("task-complete")
): Promise<{ task: CrmTask; nextTask?: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/complete`, {
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

export async function snoozeTask(
  taskId: string,
  expectedVersion: number,
  snoozedUntil: string
): Promise<{ task: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/snooze`, {
    method: "POST",
    body: { expectedVersion, snoozedUntil },
    idempotencyKey: createIdempotencyKey("task-snooze"),
  });
}

export async function rescheduleTask(
  taskId: string,
  expectedVersion: number,
  dueDate: string
): Promise<{ task: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/reschedule`, {
    method: "POST",
    body: { expectedVersion, dueDate },
    idempotencyKey: createIdempotencyKey("task-resched"),
  });
}

export async function blockTask(
  taskId: string,
  expectedVersion: number,
  blockedReason: string
): Promise<{ task: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/block`, {
    method: "POST",
    body: { expectedVersion, blockedReason },
    idempotencyKey: createIdempotencyKey("task-block"),
  });
}

export async function cancelTask(
  taskId: string,
  expectedVersion: number,
  cancelledReason: string
): Promise<{ task: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/cancel`, {
    method: "POST",
    body: { expectedVersion, cancelledReason },
    idempotencyKey: createIdempotencyKey("task-cancel"),
  });
}

export async function reopenTask(
  taskId: string,
  expectedVersion: number,
  reason?: string
): Promise<{ task: CrmTask }> {
  return apiRequest(`/tasks/${encodeURIComponent(taskId)}/reopen`, {
    method: "POST",
    body: { expectedVersion, reason },
    idempotencyKey: createIdempotencyKey("task-reopen"),
  });
}

// Clients & Interactions
export async function listClients(params?: {
  q?: string;
  stage?: string;
  priority?: string;
  includeArchived?: boolean;
  cursor?: string;
  limit?: number;
}): Promise<{ items: CrmClient[]; nextCursor: string | null }> {
  return apiRequest(`/clients${qs(params || {})}`);
}

export interface CreateClientInput {
  displayName: string;
  phone?: string;
  email?: string;
  city?: string;
  segment?: string;
  tags?: string[];
  lifecycleStatus?: LifecycleStatus;
  priority?: ClientPriority;
  preferredChannel?: ContactChannel;
  preferredContactTime?: string;
  contactConsent?: ContactConsent;
  notes?: string;
}

export async function createClient(
  payload: CreateClientInput,
  idempotencyKey = createIdempotencyKey("client-create")
): Promise<{ client: CrmClient; duplicateCandidates: CrmClient[] }> {
  return apiRequest("/clients", {
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

export async function getClientDetail(clientId: string): Promise<ClientDetailResponse> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}`);
}

export async function updateClient(
  clientId: string,
  patch: Partial<CreateClientInput> & { expectedVersion: number }
): Promise<{ client: CrmClient }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}`, {
    method: "PATCH",
    body: patch,
  });
}

export async function archiveClient(
  clientId: string,
  expectedVersion: number,
  archiveReason: string,
  taskPolicy: "CANCEL_OPEN" | "KEEP" = "CANCEL_OPEN"
): Promise<{ client: CrmClient; cancelledTasksCount: number }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/archive`, {
    method: "POST",
    body: { expectedVersion, archiveReason, taskPolicy },
    idempotencyKey: createIdempotencyKey("client-archive"),
  });
}

export async function restoreClient(
  clientId: string,
  expectedVersion: number
): Promise<{ client: CrmClient }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/restore`, {
    method: "POST",
    body: { expectedVersion },
    idempotencyKey: createIdempotencyKey("client-restore"),
  });
}

export async function getClientTimeline(
  clientId: string,
  cursor?: string
): Promise<{ items: TimelineItem[]; nextCursor: string | null }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/timeline${qs({ cursor })}`);
}

export interface LogInteractionInput {
  channel: ContactChannel;
  outcome: string;
  performedAt?: string;
  note: string;
  completeTaskId?: string;
  expectedTaskVersion?: number;
  nextFollowUp?: {
    title: string;
    dueDate: string;
    timezone?: string;
    priority?: ClientPriority;
    type?: string;
  };
}

export async function logClientInteraction(
  clientId: string,
  payload: LogInteractionInput,
  idempotencyKey = createIdempotencyKey("interaction")
): Promise<{
  interaction: CrmInteraction;
  completedTask?: CrmTask;
  nextTask?: CrmTask;
  client: CrmClient;
}> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/interactions`, {
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

// Onboarding
export async function listOnboardingBoard(): Promise<{ items: OnboardingCase[] }> {
  return apiRequest("/onboarding");
}

export async function createOnboardingCase(
  clientId: string,
  payload?: { templateVersion?: string; caseRef?: string }
): Promise<{ onboardingCase: OnboardingCase }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/onboarding`, {
    method: "POST",
    body: payload || {},
    idempotencyKey: createIdempotencyKey("onboard-create"),
  });
}

export async function updateOnboardingStep(
  caseId: string,
  stepKey: string,
  payload: {
    expectedVersion: number;
    status: OnboardingStepStatus;
    evidenceRef?: string;
    reason?: string;
  }
): Promise<{ onboardingCase: OnboardingCase }> {
  return apiRequest(
    `/onboarding/${encodeURIComponent(caseId)}/steps/${encodeURIComponent(stepKey)}`,
    {
      method: "PATCH",
      body: payload,
    }
  );
}

export async function transitionOnboardingStage(
  caseId: string,
  payload: {
    expectedVersion: number;
    stage: OnboardingStage;
    kycAdminStatus?: string;
    reason?: string;
  }
): Promise<{ onboardingCase: OnboardingCase }> {
  return apiRequest(`/onboarding/${encodeURIComponent(caseId)}/transition`, {
    method: "POST",
    body: payload,
    idempotencyKey: createIdempotencyKey("onboard-stage"),
  });
}

// Opportunities
export async function listOpportunities(params?: {
  stage?: string;
  clientId?: string;
}): Promise<{ items: CrmOpportunity[] }> {
  return apiRequest(`/opportunities${qs(params || {})}`);
}

export async function createOpportunity(
  clientId: string,
  payload: {
    productCategory: string;
    description?: string;
    stage?: OpportunityStage;
    indicatedAmount?: string;
    currency?: string;
    followUpDate?: string;
  }
): Promise<{ opportunity: CrmOpportunity; nextTask?: CrmTask }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/opportunities`, {
    method: "POST",
    body: payload,
    idempotencyKey: createIdempotencyKey("opp-create"),
  });
}

export async function updateOpportunity(
  oppId: string,
  payload: {
    expectedVersion: number;
    productCategory?: string;
    description?: string;
    indicatedAmount?: string;
  }
): Promise<{ opportunity: CrmOpportunity }> {
  return apiRequest(`/opportunities/${encodeURIComponent(oppId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export async function transitionOpportunity(
  oppId: string,
  payload: {
    expectedVersion: number;
    stage: OpportunityStage;
    outcomeReason?: string;
    nextFollowUpDate?: string;
  }
): Promise<{ opportunity: CrmOpportunity; nextTask?: CrmTask }> {
  return apiRequest(`/opportunities/${encodeURIComponent(oppId)}/transition`, {
    method: "POST",
    body: payload,
    idempotencyKey: createIdempotencyKey("opp-stage"),
  });
}

// Financial Events (Manual Dates in M1)
export async function listFinancialEvents(params?: {
  clientId?: string;
  from?: string;
  to?: string;
}): Promise<{ items: CrmFinancialEvent[] }> {
  return apiRequest(`/financial-events${qs(params || {})}`);
}

export async function createFinancialEvent(
  clientId: string,
  payload: {
    type: FinancialEventType;
    instrumentLabel?: string;
    eventDate: string;
    timezone?: string;
    leadDays?: number[];
    status?: FinancialEventStatus;
    provenance?: string;
    sourceNote?: string;
  }
): Promise<{ event: CrmFinancialEvent; tasks: CrmTask[] }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/financial-events`, {
    method: "POST",
    body: payload,
    idempotencyKey: createIdempotencyKey("fin-event"),
  });
}

export async function updateFinancialEvent(
  eventId: string,
  payload: {
    expectedVersion: number;
    eventDate?: string;
    leadDays?: number[];
    instrumentLabel?: string;
    status?: FinancialEventStatus;
    sourceNote?: string;
  }
): Promise<{ event: CrmFinancialEvent; tasks: CrmTask[] }> {
  return apiRequest(`/financial-events/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export async function cancelFinancialEvent(
  eventId: string,
  expectedVersion: number,
  reason?: string
): Promise<{ event: CrmFinancialEvent; cancelledTasksCount: number }> {
  return apiRequest(`/financial-events/${encodeURIComponent(eventId)}/cancel`, {
    method: "POST",
    body: { expectedVersion, reason },
    idempotencyKey: createIdempotencyKey("fin-cancel"),
  });
}

// CSV Imports
export async function stageCsvImport(
  csvText: string,
  fileName?: string
): Promise<{ job: CrmImportJob }> {
  return apiRequest("/imports", {
    method: "POST",
    body: { csvText, fileName },
    idempotencyKey: createIdempotencyKey("import-stage"),
  });
}

export async function previewCsvImport(
  jobId: string,
  mapping?: Record<string, string>
): Promise<{ job: CrmImportJob }> {
  return apiRequest(`/imports/${encodeURIComponent(jobId)}/preview`, {
    method: "POST",
    body: mapping ? { mapping } : {},
    idempotencyKey: createIdempotencyKey("import-preview"),
  });
}

export async function commitCsvImport(
  jobId: string,
  resolutions: Record<string, "CREATE" | "SKIP" | "UPDATE">
): Promise<{
  job: CrmImportJob;
  createdCount: number;
  skippedCount: number;
  updatedCount: number;
  errorCount: number;
}> {
  return apiRequest(`/imports/${encodeURIComponent(jobId)}/commit`, {
    method: "POST",
    body: { resolutions },
    idempotencyKey: createIdempotencyKey("import-commit"),
  });
}

// Reports & Exports
export async function getWorkloadReport(): Promise<WorkloadReport> {
  return apiRequest("/reports/workload");
}

export async function getPipelineReport(): Promise<PipelineReport> {
  return apiRequest("/reports/pipeline");
}

export async function getMaturitiesReport(
  from?: string,
  to?: string
): Promise<{ items: CrmFinancialEvent[] }> {
  return apiRequest(`/reports/maturities${qs({ from, to })}`);
}

export async function requestCsvExport(
  kind: "CLIENTS" | "TASKS" | "OPPORTUNITIES" | "MATURITIES"
): Promise<ExportResponse> {
  return apiRequest("/exports", {
    method: "POST",
    body: { kind, format: "csv" },
    idempotencyKey: createIdempotencyKey("export"),
  });
}

// M2 AssetArray Portfolio Integration & Crosswalk
export async function getClientLinkCandidates(
  clientId: string
): Promise<{ candidates: PortfolioCandidate[] }> {
  const res = await apiRequest<{
    candidates?: PortfolioCandidate[];
    items?: PortfolioCandidate[];
  }>(`/clients/${encodeURIComponent(clientId)}/link-candidates`);
  return {
    candidates: Array.isArray(res?.candidates)
      ? res.candidates
      : Array.isArray(res?.items)
        ? res.items
        : [],
  };
}

export async function createPortfolioLink(
  clientId: string,
  payload: {
    wealthClientId: string;
    portfolioId: string;
    scopes: PortfolioLinkScope[];
    consentRef: string;
  },
  idempotencyKey = createIdempotencyKey("portfolio-link-create")
): Promise<{ link: CrmPortfolioLink }> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/portfolio-links`, {
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

export async function getPortfolioLink(
  linkId: string
): Promise<{ link: CrmPortfolioLink }> {
  return apiRequest(`/portfolio-links/${encodeURIComponent(linkId)}`);
}

export async function revokePortfolioLink(
  linkId: string,
  expectedVersion: number,
  reason?: string,
  idempotencyKey = createIdempotencyKey("portfolio-link-revoke")
): Promise<{ link: CrmPortfolioLink; cancelledTasksCount?: number }> {
  return apiRequest(`/portfolio-links/${encodeURIComponent(linkId)}/revoke`, {
    method: "POST",
    body: { expectedVersion, reason },
    idempotencyKey,
  });
}

export async function resyncPortfolioLink(
  linkId: string,
  idempotencyKey = createIdempotencyKey("portfolio-link-resync")
): Promise<{ link: CrmPortfolioLink }> {
  return apiRequest(`/portfolio-links/${encodeURIComponent(linkId)}/resync`, {
    method: "POST",
    body: {},
    idempotencyKey,
  });
}

export async function getClientPortfolioSummary(
  clientId: string
): Promise<PortfolioSummaryProjection> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/portfolio-summary`);
}

export async function getCrosswalkPreview(): Promise<CrosswalkPreviewResponse> {
  return apiRequest("/migration/crosswalk-preview");
}

// M3 Client Assignments
export async function getClientAssignments(
  clientId: string
): Promise<ClientAssignmentsResponse> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/assignments`);
}

export async function updateClientAssignments(
  clientId: string,
  payload: UpdateClientAssignmentsInput
): Promise<UpdateClientAssignmentsResponse> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/assignments`, {
    method: "PUT",
    body: payload,
  });
}

// M3 Approved Templates
export async function listTemplates(params?: {
  includeArchived?: boolean;
}): Promise<{ items: CrmTemplate[] }> {
  return apiRequest(
    `/templates${qs({ includeArchived: params?.includeArchived ? 1 : undefined })}`
  );
}

export async function createTemplate(
  payload: {
    title: string;
    channel: TemplateChannel;
    bodyTemplate: string;
    category?: string;
  },
  idempotencyKey = createIdempotencyKey("tpl-create")
): Promise<{ template: CrmTemplate }> {
  return apiRequest("/templates", {
    method: "POST",
    body: payload,
    idempotencyKey,
  });
}

export async function updateTemplate(
  templateId: string,
  payload: {
    expectedVersion: number;
    title?: string;
    channel?: TemplateChannel;
    bodyTemplate?: string;
    category?: string | null;
  }
): Promise<{ template: CrmTemplate }> {
  return apiRequest(`/templates/${encodeURIComponent(templateId)}`, {
    method: "PATCH",
    body: payload,
  });
}

export async function archiveTemplate(
  templateId: string,
  expectedVersion: number,
  idempotencyKey = createIdempotencyKey("tpl-archive")
): Promise<{ template: CrmTemplate }> {
  return apiRequest(`/templates/${encodeURIComponent(templateId)}/archive`, {
    method: "POST",
    body: { expectedVersion },
    idempotencyKey,
  });
}

export async function renderClientTemplate(
  clientId: string,
  payload: RenderTemplateInput
): Promise<RenderTemplateResponse> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/render-template`, {
    method: "POST",
    body: payload,
  });
}

// M3 Calendar .ics Export
export async function exportCalendarIcs(
  from: string,
  to: string
): Promise<CalendarIcsExportResponse> {
  return apiRequest<CalendarIcsExportResponse>(
    `/calendar/export.ics${qs({ from, to })}`,
    {
      accept: "text/calendar, application/json",
    }
  );
}

// M3 Scoped Audit Query
export async function listAuditLogs(params?: {
  entityType?: string;
  entityId?: string;
  clientId?: string;
  action?: string;
  limit?: number;
}): Promise<{ items: AuditLogItem[] }> {
  return apiRequest(`/audit${qs(params || {})}`);
}

// M4 Optional Consent-Based Redacted AI Draft Assist
export async function getAiStatus(): Promise<AiStatusResponse> {
  return apiRequest("/ai/status");
}

export async function generateClientAiDraft(
  clientId: string,
  payload: AiDraftInput
): Promise<AiDraftResponse> {
  return apiRequest(`/clients/${encodeURIComponent(clientId)}/ai-draft`, {
    method: "POST",
    body: payload,
  });
}
