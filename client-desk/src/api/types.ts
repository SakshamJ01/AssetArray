export type UserRole =
  | "ADMIN"
  | "ADVISOR"
  | "ANALYST"
  | "OPERATIONS"
  | "COMPLIANCE"
  | "READ_ONLY";

export interface CrmUser {
  id: string;
  username: string;
  role: UserRole | string;
  firmId: string;
  displayName: string;
}

export interface CrmFirm {
  id: string;
  name: string;
  timezone: string;
  status: string;
}

export interface AuthSessionResponse {
  authenticated: boolean;
  user: CrmUser;
  firm: CrmFirm;
  csrfToken?: string;
  expiresIn?: number;
  permissions?: string[];
}

export type WeekendShiftPolicy = "KEEP_EXACT" | "PREVIOUS_WORKING_DAY";

export interface WorkspaceSettings {
  firmId: string;
  firmName: string;
  timezone: string;
  weekendShiftPolicy: WeekendShiftPolicy;
  defaultLeadDays: number[];
  defaultFollowUpDays: number;
  holidays: string[];
  version: number;
}

export type LifecycleStatus =
  | "LEAD"
  | "INTERESTED"
  | "ONBOARDING"
  | "ACTIVE"
  | "DORMANT"
  | "ARCHIVED";
export type ClientPriority = "LOW" | "MEDIUM" | "HIGH";
export type ContactChannel = "CALL" | "WHATSAPP" | "EMAIL" | "IN_PERSON" | "OTHER";
export type ContactConsent = boolean | "OPTED_IN" | "UNKNOWN" | "OPTED_OUT";

export interface CrmClient {
  id: string;
  firmId: string;
  displayName: string;
  normalizedName?: string;
  phone?: string | null;
  normalizedPhone?: string | null;
  email?: string | null;
  normalizedEmail?: string | null;
  city?: string | null;
  segment?: string | null;
  tags: string[];
  lifecycleStatus: LifecycleStatus;
  priority: ClientPriority;
  preferredChannel: ContactChannel;
  preferredContactTime?: string | null;
  contactConsent: ContactConsent;
  lastContactAt?: string | null;
  ownerId: string;
  externalRef?: string | null;
  notes?: string | null;
  archivedAt?: string | null;
  archivedBy?: string | null;
  archiveReason?: string | null;
  version: number;
  createdAt?: string;
  updatedAt?: string;
  nextFollowUpDate?: string | null;
  nextActionTitle?: string | null;
}

export type TaskStatus =
  | "OPEN"
  | "IN_PROGRESS"
  | "SNOOZED"
  | "BLOCKED"
  | "DONE"
  | "CANCELLED";

export type TaskType =
  | "FOLLOW_UP"
  | "CALLBACK"
  | "ONBOARDING_STEP"
  | "OPPORTUNITY_FOLLOW_UP"
  | "MATURITY_REMINDER"
  | "MATURITY_REVIEW"
  | "VERIFY_ESTIMATED_DATE"
  | "REVIEW"
  | "OTHER";

export interface CrmTask {
  id: string;
  firmId: string;
  clientId: string;
  title: string;
  description?: string | null;
  type: TaskType | string;
  priority: ClientPriority;
  dueDate: string; // YYYY-MM-DD
  dueAt?: string | null;
  timezone: string;
  status: TaskStatus;
  ownerId: string;
  source?: string;
  sourceEventId?: string | null;
  linkId?: string | null;
  generationKey?: string | null;
  completedAt?: string | null;
  outcome?: string | null;
  snoozedUntil?: string | null;
  blockedReason?: string | null;
  cancelledReason?: string | null;
  sourceCancelled?: boolean;
  version: number;
  createdAt?: string;
  updatedAt?: string;
  // Enriched fields on /today
  clientDisplayName?: string;
  clientPhone?: string | null;
  clientEmail?: string | null;
  preferredChannel?: ContactChannel;
  contactConsent?: ContactConsent;
}

export interface TodayResponse {
  date: string;
  timezone: string;
  counts: {
    overdue: number;
    dueToday: number;
    snoozed: number;
    upcoming: number;
    openTotal: number;
  };
  overdue: CrmTask[];
  dueToday: CrmTask[];
  snoozed: CrmTask[];
  upcoming: CrmTask[];
}

export interface CalendarItem {
  kind: "TASK" | "EVENT";
  id: string;
  date: string;
  clientId: string;
  clientDisplayName: string;
  title: string;
  type: string;
  status: string;
  priority?: ClientPriority;
  origin?: "MANUAL" | "ASSETARRAY_LINKED";
  instrumentLabel?: string | null;
  provenance?: string | null;
}

export interface CrmInteraction {
  id: string;
  firmId: string;
  clientId: string;
  performedAt: string;
  loggedAt: string;
  channel: ContactChannel;
  outcome: string;
  note: string;
  linkedTaskId?: string | null;
  ownerId: string;
  source: string;
  editedFromId?: string | null;
}

export interface TimelineItem {
  id: string;
  kind?: "INTERACTION" | "AUDIT" | string;
  timestamp?: string;
  performedAt?: string;
  loggedAt?: string;
  occurredAt?: string;
  createdAt?: string;
  channel?: ContactChannel;
  outcome?: string;
  note?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  summary?: string;
  actorId?: string;
  actorName?: string;
  actorUsername?: string;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  ownerId?: string;
  source?: string;
}

export type OnboardingStage =
  | "LEAD"
  | "INTERESTED"
  | "DOCS_PENDING"
  | "SUBMITTED"
  | "ACTIVE"
  | "REJECTED";

export type OnboardingStepStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "WAIVED"
  | "REJECTED";

export interface OnboardingStep {
  key: string;
  label: string;
  mandatory?: boolean;
  status: OnboardingStepStatus;
  evidenceRef?: string | null;
  reason?: string | null;
  updatedAt?: string;
}

export interface OnboardingCase {
  id: string;
  firmId: string;
  clientId: string;
  clientDisplayName?: string;
  stage: OnboardingStage;
  templateVersion: string;
  caseRef?: string | null;
  kycAdminStatus?: string | null;
  steps: OnboardingStep[];
  openedAt: string;
  completedAt?: string | null;
  ownerId: string;
  version: number;
  updatedAt?: string;
}

export type OpportunityStage =
  | "DISCOVERY"
  | "DETAILS_SHARED"
  | "IN_REVIEW"
  | "WON"
  | "LOST"
  | "DEFERRED";

export interface CrmOpportunity {
  id: string;
  firmId: string;
  clientId: string;
  clientDisplayName?: string;
  productCategory: string;
  description?: string | null;
  stage: OpportunityStage;
  indicatedAmount?: string | null; // Decimal string
  currency: string;
  nextTaskId?: string | null;
  outcomeReason?: string | null;
  ownerId: string;
  version: number;
  createdAt?: string;
  updatedAt?: string;
}

export type FinancialEventType =
  | "MATURITY"
  | "RENEWAL"
  | "COUPON_DUE"
  | "REVIEW_DUE";

export type FinancialEventStatus =
  | "CONFIRMED"
  | "ESTIMATED"
  | "UNKNOWN"
  | "CANCELLED";

export interface CrmFinancialEvent {
  id: string;
  firmId: string;
  clientId: string;
  clientDisplayName?: string;
  type: FinancialEventType;
  instrumentLabel?: string | null;
  eventDate: string; // YYYY-MM-DD
  timezone: string;
  leadDays: number[];
  origin: "MANUAL" | "ASSETARRAY_LINKED";
  linkId?: string | null;
  sourceEventId?: string | null;
  sourceRevision: number;
  sourceAsOf?: string | null;
  provenance: string;
  sourceNote?: string | null;
  status: FinancialEventStatus;
  suppressedByAdviser?: boolean;
  version: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ImportRowPreview {
  rowId?: string;
  rowNumber?: number;
  rowIndex?: number;
  raw: Record<string, string>;
  normalized?: Partial<CrmClient>;
  status?: "VALID" | "DUPLICATE" | "ERROR";
  suggestedAction?: "CREATE" | "SKIP" | "UPDATE" | "ERROR";
  errors: string[];
  duplicateCandidates?: Array<Pick<CrmClient, "id" | "displayName"> & { reason?: string }>;
  resolution?: "CREATE" | "SKIP" | "UPDATE";
}

export interface CrmImportJob {
  id: string;
  firmId: string;
  fileName?: string;
  fileDigest: string;
  mappingVersion?: string | number;
  mapping?: Record<string, string>;
  headers?: string[];
  status: "UPLOADED" | "PREVIEWED" | "COMMITTED" | "FAILED";
  rowCount: number;
  summary?: {
    validCount: number;
    duplicateCount: number;
    errorCount: number;
    createdCount?: number;
    skippedCount?: number;
    updatedCount?: number;
  } | null;
  rows: ImportRowPreview[];
  initiatedBy: string;
  committedAt?: string | null;
  version: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkloadReport {
  asOf: string;
  totalOpen: number;
  overdue: number;
  dueToday: number;
  snoozed: number;
  completedLast7Days: number;
  byOwner: Array<{
    ownerId: string;
    ownerName?: string;
    open: number;
    overdue: number;
    dueToday: number;
    snoozed: number;
    completedLast7Days?: number;
  }>;
}

export interface PipelineReport {
  onboardingByStage: Record<string, number>;
  opportunitiesByStage: Record<string, number>;
  totalIndicatedAmountInr: string;
}

export interface ExportResponse {
  exportId?: string;
  filename: string;
  contentType: string;
  csv: string;
  rowCount: number;
}

export interface PortfolioSummaryProjection {
  available: boolean;
  stale: boolean;
  linkStatus: PortfolioLinkStatus;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  summary: {
    portfolioId: string;
    wealthClientId: string;
    portfolioName?: string;
    currency: string | null;
    holdingsCount: number;
    knownValuedCount: number;
    unknownValuedCount: number;
    totalRecordedValue: string | null;
    cashBalance: string | null;
    dataQuality?: string;
    dataPrivacyMode?: string;
    version?: number;
    asOf?: string;
  } | null;
}

export type PortfolioLinkScope = "EVENT_DATES" | "MINIMAL_LABELS" | "SUMMARY";

export type PortfolioLinkStatus =
  | "PENDING_SYNC"
  | "ACTIVE"
  | "STALE"
  | "ERROR"
  | "REVOKED"
  | "DENIED";

export interface PortfolioCandidate {
  wealthClientId: string;
  clientName: string;
  portfolioId: string;
  portfolioName: string;
  currency: string | null;
  holdingsCount: number;
  hasFixedIncomeTerms: boolean;
  dataPrivacyMode: string;
  reviewedLinkId?: string | null;
  asOf?: string | null;
  alreadyLinked?: boolean;
}

export interface CrmPortfolioLink {
  id: string;
  firmId: string;
  crmClientId: string;
  wealthClientId: string;
  portfolioId: string;
  scopes: PortfolioLinkScope[];
  status: PortfolioLinkStatus;
  consentRef: string;
  linkedBy: string;
  linkedAt: string;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  revokedAt?: string | null;
  sourceVersion: number;
  version: number;
}

export interface CrosswalkPreviewResponse {
  dryRun: boolean;
  readOnly: boolean;
  firmId: string;
  generatedAt: string;
  counts: {
    alreadyLinked: number;
    exactExternalRefMatches: number;
    contactCandidates: number;
    wealthOnly: number;
    crmOnly: number;
    conflicts: number;
  };
  rows: Array<{
    category: string;
    wealthClientId?: string | null;
    wealthClientName?: string | null;
    crmClientId?: string | null;
    crmClientName?: string | null;
    portfolioIds?: string[];
    reason: string;
  }>;
}

export interface ClientDetailResponse {
  client: CrmClient;
  onboardingCases: OnboardingCase[];
  opportunities: CrmOpportunity[];
  openTasks: CrmTask[];
  financialEvents: CrmFinancialEvent[];
  portfolioLinks: CrmPortfolioLink[];
}

// M3 Team Assignments
export interface FirmUserSummary {
  id: string;
  username: string;
  displayName: string;
  role: UserRole | string;
}

export interface ClientAssignment {
  id: string;
  firmId: string;
  clientId: string;
  userId: string;
  permissionSet: string[];
  status: string;
  assignedBy?: string;
  assignedAt?: string;
  updatedAt?: string;
}

export interface ClientAssignmentsResponse {
  clientId: string;
  ownerId: string;
  version: number;
  assignments: ClientAssignment[];
  firmUsers: FirmUserSummary[];
}

export interface UpdateClientAssignmentsInput {
  expectedVersion: number;
  userIds: string[];
  ownerId?: string;
  reassignOpenTasks?: boolean;
}

export interface UpdateClientAssignmentsResponse {
  clientId: string;
  ownerId: string;
  version: number;
  assignments: ClientAssignment[];
}

// M3 Approved Communication Templates
export type TemplateChannel = "CALL" | "WHATSAPP" | "EMAIL";

export interface CrmTemplate {
  id: string;
  firmId: string;
  title: string;
  channel: TemplateChannel;
  bodyTemplate: string;
  category?: string | null;
  archivedAt?: string | null;
  archivedBy?: string | null;
  createdBy?: string;
  updatedBy?: string;
  createdAt?: string;
  updatedAt?: string;
  version: number;
}

export interface RenderTemplateInput {
  templateId: string;
  nextDate?: string;
  instrumentLabel?: string;
}

export interface RenderTemplateResponse {
  templateId: string;
  channel: TemplateChannel;
  destination?: string | null;
  renderedText: string;
  handoffOnly: boolean;
  autoSent: boolean;
}

// M3 Calendar .ics Export
export interface CalendarIcsExportResponse {
  filename: string;
  contentType: string;
  ics: string;
}

// M3 Scoped Audit Log
export type AuditEntityTypeFilter =
  | "ALL"
  | "CRM_CLIENT"
  | "CRM_TASK"
  | "CRM_PORTFOLIO_LINK"
  | "CRM_EXPORT"
  | "SECURITY_EVENT";

export interface AuditLogItem {
  id: string;
  firmId?: string;
  actorId?: string;
  actorUsername?: string;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  timestamp: string;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
}

// M4 Optional Consent-Based Redacted AI Draft Assist
export interface AiStatusResponse {
  enabled: boolean;
  mode: "REDACTED_DRAFT_ASSIST" | "DISABLED" | string;
  disclaimer: string;
}

export type AiDraftPurpose =
  | "FOLLOW_UP"
  | "MATURITY_CHECKIN"
  | "ONBOARDING_NUDGE";

export type AiDraftChannel = "WHATSAPP" | "EMAIL" | "CALL_SCRIPT";

export interface AiDraftInput {
  consentConfirmed: boolean;
  purpose: AiDraftPurpose;
  channel: AiDraftChannel;
  contextNote?: string;
  nextDate?: string;
}

export interface AiDraftResponse {
  reviewRequired: boolean;
  autoSend: boolean;
  channel: AiDraftChannel;
  purpose: AiDraftPurpose;
  redactedContext?: Record<string, unknown> | string;
  draftText: string;
  disclaimer: string;
}

export interface ApiErrorPayload {
  code: string;
  error: string;
  message: string;
  fieldErrors?: Record<string, string>;
  requestId?: string;
}
