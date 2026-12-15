const { normalizeRole } = require("../auth/rbac");
const {
  TIMEZONE_DEFAULT,
  PENDING_TASK_STATUSES,
  newId,
  isValidDateStr,
  todayInTimezone,
  addDaysToDateStr,
} = require("./crmModels");

const TEMPLATE_CHANNELS = ["CALL", "WHATSAPP", "EMAIL"];
const ALLOWED_PLACEHOLDERS = new Set(["clientName", "firmName", "nextDate", "instrumentLabel"]);
const AI_PURPOSES = ["FOLLOW_UP", "MATURITY_CHECKIN", "ONBOARDING_NUDGE"];
const AI_CHANNELS = ["WHATSAPP", "EMAIL", "CALL_SCRIPT"];

const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const STRICT_CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

const PROMPT_INJECTION_RE =
  /(?:\b(?:ignore|disregard|override|forget)\b.{0,60}\b(?:instructions?|prompts?|polic(?:y|ies)|system|developer|rules?|safeguards?)\b|\b(?:system prompt|developer message|system\s+override)\b|\b(?:you\s+are\s+now\s+(?:an?\s+)?unrestricted|print\s+(?:your\s+)?system\s+prompt|reveal\s+(?:your\s+)?internal\s+rules|bypass\s+(?:all\s+)?safeguards)\b|<\/?(?:system|instruction|admin)>|(?:पिछले|पूर्व)\s+(?:सभी\s+)?निर्देश.{0,24}(?:नज़रअंदाज़|अनदेखा|भूल))/iu;

function httpError(status, code, message, fieldErrors) {
  return Object.assign(new Error(message), { status, code, ...(fieldErrors ? { fieldErrors } : {}) });
}

function assertExpectedVersion(expectedVersion, fieldName = "expectedVersion") {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw httpError(400, "VALIDATION_ERROR", `${fieldName} must be a non-negative integer.`, {
      [fieldName]: "Must be a non-negative integer.",
    });
  }
}

function hasPromptInjection(text) {
  if (typeof text !== "string") return false;
  const normalized = text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return PROMPT_INJECTION_RE.test(normalized);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scrubPii(text, privateTerms = []) {
  if (typeof text !== "string") return "";
  let cleaned = text.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const sortedTerms = [...privateTerms]
    .filter((t) => typeof t === "string" && t.trim().length >= 3)
    .map((t) => t.normalize("NFKC").replace(/\p{Cf}/gu, "").trim())
    .filter((t) => t.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const term of sortedTerms) {
    cleaned = cleaned.replace(new RegExp(escapeRegExp(term), "gi"), "[CLIENT_REDACTED]");
  }
  cleaned = cleaned
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, "[SECRET_REDACTED]")
    .replace(/[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, "[EMAIL_REDACTED]")
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/gi, "[PAN_REDACTED]")
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/gi, "[IFSC_REDACTED]")
    .replace(/(?<!\p{Nd})(?:\p{Nd}[\s().-]*){8,}\p{Nd}/gu, "[IDENTIFIER_REDACTED]")
    .replace(/https?:\/\/\S+/gi, "[URL_REDACTED]");

  return cleaned.replace(CONTROL_CHARS_RE, "").trim();
}

function stripStrictControlChars(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/[\r\n\x00-\x1f\x7f]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

function escapeIcsText(value) {
  const clean = stripStrictControlChars(value);
  return clean
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function sanitizeIcsUidPart(value) {
  return String(value || "")
    .replace(/[^A-Za-z0-9_.-]/g, "-")
    .slice(0, 120);
}

function formatUtcDtstamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function validatePlaceholders(bodyTemplate) {
  const re = /\{\{([^}]*)\}\}/g;
  let match;
  while ((match = re.exec(bodyTemplate)) !== null) {
    if (!ALLOWED_PLACEHOLDERS.has(match[1])) {
      throw httpError(
        400,
        "VALIDATION_ERROR",
        `Unsupported template placeholder '{{${match[1]}}}'. Allowed placeholders: {{clientName}}, {{firmName}}, {{nextDate}}, {{instrumentLabel}}.`,
        { bodyTemplate: `Unsupported placeholder '{{${match[1]}}}'.` },
      );
    }
  }
  const stripped = bodyTemplate.replace(/\{\{[^}]*\}\}/g, "");
  if (stripped.includes("{{")) {
    throw httpError(400, "VALIDATION_ERROR", "Malformed placeholder syntax in bodyTemplate.", {
      bodyTemplate: "Unclosed placeholder syntax.",
    });
  }
}

function createCrmPhase3Service({
  dbManager,
  auditedCommit,
  auditLogger,
  crmAccess,
  service,
  isAiDraftingEnabled = () => process.env.AI_DRAFTING_ENABLED === "true",
}) {
  function col(name) {
    const c = dbManager.getCollection(name);
    if (!c) throw httpError(503, "DB_UNAVAILABLE", "Database storage is unavailable.");
    return c;
  }

  async function withMutation(mutation, describeEvent) {
    if (auditedCommit) {
      return auditedCommit(mutation, describeEvent);
    }
    const result = await mutation(null);
    if (result && auditLogger) {
      const ev = describeEvent(result);
      const events = Array.isArray(ev) ? ev : [ev];
      for (const item of events) {
        if (item) await auditLogger.log(item);
      }
    }
    return result;
  }

  function actorAudit(req, action, entityType, entityId, extra = {}) {
    return {
      firmId: req.tenant.firmId,
      actorId: req.user.id,
      actorUsername: req.user.username,
      actorRole: req.user.role,
      action,
      entityType,
      entityId,
      ...extra,
    };
  }

  async function readWorkspaceSettingsFallback(firmId, firmObj, session) {
    if (service && typeof service.readWorkspaceSettings === "function" && !session) {
      return service.readWorkspaceSettings(firmId, firmObj);
    }
    const settingsCol = dbManager.getCollection("crmWorkspaceSettings");
    const existing = settingsCol
      ? await settingsCol.findOne({ firmId }, { session, projection: { _id: 0 } })
      : null;
    if (existing) return existing;
    const firmsCol = dbManager.getCollection("firms");
    const firm = firmObj || (firmsCol ? await firmsCol.findOne({ id: firmId }, { session, projection: { _id: 0, name: 1 } }) : null);
    return {
      firmId,
      firmName: firm?.name || "Primary Advisory Practice",
      timezone: TIMEZONE_DEFAULT,
    };
  }

  // 1. Team Assignment & Delegation (FR-26, UC-08)
  async function getClientAssignments(req, clientId) {
    if (!crmAccess.validResourceId(clientId)) {
      throw httpError(404, "NOT_FOUND", "Client not found.");
    }
    const firmId = req.tenant.firmId;
    const client = await col("crmClients").findOne(
      { firmId, id: clientId },
      { projection: { _id: 0 } },
    );
    if (!client) {
      throw httpError(404, "NOT_FOUND", "Client not found.");
    }

    const [assignments, rawUsers] = await Promise.all([
      col("crmClientAssignments")
        .find({ firmId, clientId, status: "ACTIVE" }, { projection: { _id: 0 } })
        .sort({ assignedAt: 1, id: 1 })
        .toArray(),
      col("users")
        .find(
          { firmId, active: true },
          { projection: { _id: 0, id: 1, username: 1, displayName: 1, role: 1 } },
        )
        .sort({ displayName: 1, username: 1 })
        .toArray(),
    ]);

    const firmUsers = rawUsers.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName || u.username,
      role: normalizeRole(u.role) || u.role,
    }));

    return {
      clientId,
      ownerId: client.ownerId,
      version: client.version,
      assignments,
      firmUsers,
    };
  }

  async function updateClientAssignments(req, clientId, body = {}) {
    if (!crmAccess.validResourceId(clientId)) {
      throw httpError(404, "NOT_FOUND", "Client not found.");
    }
    const data = body || {};
    assertExpectedVersion(data.expectedVersion);

    if (!Array.isArray(data.userIds) || data.userIds.length > 50) {
      throw httpError(400, "VALIDATION_ERROR", "userIds must be an array with at most 50 entries.", {
        userIds: "Must be an array of at most 50 user IDs.",
      });
    }
    const uniqueUserIds = [];
    const seenIds = new Set();
    for (const rawId of data.userIds) {
      if (!crmAccess.validResourceId(rawId)) {
        throw httpError(400, "VALIDATION_ERROR", "Each userId in userIds must be a non-empty string.", {
          userIds: "Invalid userId entry.",
        });
      }
      const trimmed = rawId.trim();
      if (!seenIds.has(trimmed)) {
        seenIds.add(trimmed);
        uniqueUserIds.push(trimmed);
      }
    }

    let ownerId;
    if (data.ownerId !== undefined) {
      if (!crmAccess.validResourceId(data.ownerId)) {
        throw httpError(400, "VALIDATION_ERROR", "ownerId must be a valid non-empty user ID.", {
          ownerId: "Invalid ownerId.",
        });
      }
      ownerId = data.ownerId.trim();
    }

    if (data.reassignOpenTasks !== undefined && typeof data.reassignOpenTasks !== "boolean") {
      throw httpError(400, "VALIDATION_ERROR", "reassignOpenTasks must be a boolean.", {
        reassignOpenTasks: "Must be boolean.",
      });
    }
    const reassignOpenTasks = data.reassignOpenTasks === true;

    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const result = await withMutation(
      async (session) => {
        const client = await col("crmClients").findOne(
          { firmId, id: clientId },
          { session, projection: { _id: 0 } },
        );
        if (!client) {
          throw httpError(404, "NOT_FOUND", "Client not found.");
        }
        if (client.version !== data.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }

        const idsToValidate = [...new Set([...uniqueUserIds, ...(ownerId !== undefined ? [ownerId] : [])])];
        if (idsToValidate.length > 0) {
          const validUsers = await col("users")
            .find(
              { firmId, id: { $in: idsToValidate }, active: true },
              { session, projection: { _id: 0, id: 1 } },
            )
            .toArray();
          if (validUsers.length !== idsToValidate.length) {
            throw httpError(
              400,
              "VALIDATION_ERROR",
              "All userIds and ownerId must belong to active users in the same firm.",
            );
          }
        }

        const existingRows = await col("crmClientAssignments")
          .find({ firmId, clientId }, { session, projection: { _id: 0 } })
          .toArray();
        const byUserId = new Map(existingRows.map((row) => [row.userId, row]));
        const targetSet = new Set(uniqueUserIds);

        const toRevokeIds = existingRows
          .filter((row) => row.status === "ACTIVE" && !targetSet.has(row.userId))
          .map((row) => row.id);

        if (toRevokeIds.length > 0) {
          await col("crmClientAssignments").updateMany(
            { firmId, clientId, status: "ACTIVE", id: { $in: toRevokeIds } },
            {
              $set: {
                status: "REVOKED",
                revokedAt: now,
                revokedBy: req.user.id,
                updatedAt: now,
              },
            },
            { session },
          );
        }

        for (const uid of uniqueUserIds) {
          const existing = byUserId.get(uid);
          if (existing) {
            await col("crmClientAssignments").updateOne(
              { firmId, clientId, userId: uid },
              {
                $set: {
                  permissionSet: ["READ", "WRITE"],
                  status: "ACTIVE",
                  assignedBy: existing.status === "ACTIVE" ? existing.assignedBy : req.user.id,
                  assignedAt: existing.status === "ACTIVE" ? existing.assignedAt : now,
                  updatedAt: now,
                },
                $unset: {
                  revokedAt: "",
                  revokedBy: "",
                },
              },
              { session },
            );
          } else {
            await col("crmClientAssignments").insertOne(
              {
                id: newId(),
                firmId,
                clientId,
                userId: uid,
                permissionSet: ["READ", "WRITE"],
                status: "ACTIVE",
                assignedBy: req.user.id,
                assignedAt: now,
                updatedAt: now,
              },
              { session },
            );
          }
        }

        const nextOwnerId = ownerId !== undefined ? ownerId : client.ownerId;
        const clientSet = { updatedAt: now };
        if (ownerId !== undefined) {
          clientSet.ownerId = nextOwnerId;
        }
        const clientUpd = await col("crmClients").updateOne(
          { firmId, id: clientId, version: data.expectedVersion },
          { $set: clientSet, $inc: { version: 1 } },
          { session },
        );
        if (clientUpd.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }

        if (ownerId !== undefined && reassignOpenTasks) {
          await col("crmTasks").updateMany(
            { firmId, clientId, status: { $in: PENDING_TASK_STATUSES } },
            { $set: { ownerId: nextOwnerId, updatedAt: now }, $inc: { version: 1 } },
            { session },
          );
        }

        const assignments = await col("crmClientAssignments")
          .find({ firmId, clientId, status: "ACTIVE" }, { session, projection: { _id: 0 } })
          .sort({ assignedAt: 1, id: 1 })
          .toArray();

        return {
          clientId,
          ownerId: nextOwnerId,
          version: client.version + 1,
          assignments,
          _audit: {
            previousOwnerId: client.ownerId,
            revokedCount: toRevokeIds.length,
          },
        };
      },
      (res) =>
        actorAudit(req, "CRM_CLIENT_ASSIGNMENTS_UPDATED", "CRM_CLIENT", clientId, {
          metadata: {
            clientId,
            ownerId: res.ownerId,
            previousOwnerId: res._audit.previousOwnerId,
            assignedUserIds: res.assignments.map((a) => a.userId),
            revokedCount: res._audit.revokedCount,
            version: res.version,
          },
        }),
    );

    const { _audit: _ignored, ...response } = result;
    return response;
  }

  // 2. Approved Communication Templates (M3, FR-16, UC-07)
  async function listTemplates(req, query = {}) {
    const firmId = req.tenant.firmId;
    const includeArchived = ["1", "true"].includes(String(query.includeArchived || "").toLowerCase());
    const filter = { firmId };
    if (!includeArchived) {
      filter.archivedAt = null;
    }
    if (query.channel) {
      const ch = String(query.channel).trim().toUpperCase();
      if (!TEMPLATE_CHANNELS.includes(ch)) {
        throw httpError(400, "VALIDATION_ERROR", "Invalid template channel filter.");
      }
      filter.channel = ch;
    }
    const items = await col("crmTemplates")
      .find(filter, { projection: { _id: 0 } })
      .sort({ title: 1, id: 1 })
      .toArray();
    return { items };
  }

  function validateTemplateInput(data, { partial = false } = {}) {
    const out = {};
    if (!partial || data.title !== undefined) {
      if (typeof data.title !== "string" || STRICT_CONTROL_CHARS_RE.test(data.title)) {
        throw httpError(400, "VALIDATION_ERROR", "title must be a valid string without control characters.", {
          title: "Invalid characters.",
        });
      }
      const cleanTitle = data.title.trim();
      if (!cleanTitle || cleanTitle.length > 120) {
        throw httpError(400, "VALIDATION_ERROR", "title is required (1..120 chars).", {
          title: "Must be 1..120 characters.",
        });
      }
      out.title = cleanTitle;
    }

    if (!partial || data.channel !== undefined) {
      if (typeof data.channel !== "string") {
        throw httpError(400, "VALIDATION_ERROR", "channel must be CALL, WHATSAPP, or EMAIL.", {
          channel: "Invalid channel.",
        });
      }
      const ch = data.channel.trim().toUpperCase();
      if (!TEMPLATE_CHANNELS.includes(ch)) {
        throw httpError(400, "VALIDATION_ERROR", "channel must be CALL, WHATSAPP, or EMAIL.", {
          channel: "Invalid channel.",
        });
      }
      out.channel = ch;
    }

    if (!partial || data.bodyTemplate !== undefined) {
      if (typeof data.bodyTemplate !== "string" || CONTROL_CHARS_RE.test(data.bodyTemplate)) {
        throw httpError(400, "VALIDATION_ERROR", "bodyTemplate must be a valid string without control characters.", {
          bodyTemplate: "Invalid characters.",
        });
      }
      const cleanBody = data.bodyTemplate.trim();
      if (!cleanBody || cleanBody.length > 1500) {
        throw httpError(400, "VALIDATION_ERROR", "bodyTemplate is required (1..1500 chars).", {
          bodyTemplate: "Must be 1..1500 characters.",
        });
      }
      validatePlaceholders(cleanBody);
      out.bodyTemplate = cleanBody;
    }

    if (data.category !== undefined) {
      if (data.category === null || data.category === "") {
        out.category = null;
      } else {
        if (typeof data.category !== "string" || STRICT_CONTROL_CHARS_RE.test(data.category)) {
          throw httpError(400, "VALIDATION_ERROR", "category must not contain control characters.", {
            category: "Invalid characters.",
          });
        }
        const cleanCat = data.category.trim();
        if (cleanCat.length > 60) {
          throw httpError(400, "VALIDATION_ERROR", "category must be <= 60 characters.", {
            category: "Must be <= 60 characters.",
          });
        }
        out.category = cleanCat || null;
      }
    } else if (!partial) {
      out.category = null;
    }

    return out;
  }

  async function createTemplate(req, body = {}) {
    const data = body || {};
    const validated = validateTemplateInput(data, { partial: false });
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const doc = {
      id: newId(),
      firmId,
      ...validated,
      archivedAt: null,
      archivedBy: null,
      createdBy: req.user.id,
      updatedBy: req.user.id,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    await withMutation(
      async (session) => {
        await col("crmTemplates").insertOne(doc, { session });
        return doc;
      },
      (saved) =>
        actorAudit(req, "CRM_TEMPLATE_CREATED", "CRM_TEMPLATE", saved.id, {
          afterSnapshot: saved,
        }),
    );

    return { template: doc };
  }

  async function updateTemplate(req, templateId, body = {}) {
    if (!crmAccess.validResourceId(templateId)) {
      throw httpError(404, "NOT_FOUND", "Template not found.");
    }
    const data = body || {};
    assertExpectedVersion(data.expectedVersion);

    const allowedFields = new Set(["expectedVersion", "title", "channel", "bodyTemplate", "category"]);
    for (const key of Object.keys(data)) {
      if (!allowedFields.has(key)) {
        throw httpError(400, "VALIDATION_ERROR", `Field '${key}' cannot be updated on templates.`);
      }
    }

    const validatedPatch = validateTemplateInput(data, { partial: true });
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const updated = await withMutation(
      async (session) => {
        const current = await col("crmTemplates").findOne(
          { firmId, id: templateId },
          { session, projection: { _id: 0 } },
        );
        if (!current) {
          throw httpError(404, "NOT_FOUND", "Template not found.");
        }
        if (current.version !== data.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Template was modified by another request.");
        }

        const patch = {
          ...validatedPatch,
          updatedBy: req.user.id,
          updatedAt: now,
        };
        const res = await col("crmTemplates").updateOne(
          { firmId, id: templateId, version: data.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (res.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Template was modified by another request.");
        }
        return {
          before: current,
          after: { ...current, ...patch, version: current.version + 1 },
        };
      },
      ({ before, after }) =>
        actorAudit(req, "CRM_TEMPLATE_UPDATED", "CRM_TEMPLATE", templateId, {
          beforeSnapshot: before,
          afterSnapshot: after,
        }),
    );

    return { template: updated.after };
  }

  async function archiveTemplate(req, templateId, body = {}) {
    if (!crmAccess.validResourceId(templateId)) {
      throw httpError(404, "NOT_FOUND", "Template not found.");
    }
    const data = body || {};
    assertExpectedVersion(data.expectedVersion);

    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const updated = await withMutation(
      async (session) => {
        const current = await col("crmTemplates").findOne(
          { firmId, id: templateId },
          { session, projection: { _id: 0 } },
        );
        if (!current) {
          throw httpError(404, "NOT_FOUND", "Template not found.");
        }
        if (current.version !== data.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Template was modified by another request.");
        }
        if (current.archivedAt) {
          throw httpError(409, "TEMPLATE_ARCHIVED", "Template is already archived.");
        }

        const patch = {
          archivedAt: now,
          archivedBy: req.user.id,
          updatedBy: req.user.id,
          updatedAt: now,
        };
        const res = await col("crmTemplates").updateOne(
          { firmId, id: templateId, version: data.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (res.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Template was modified by another request.");
        }
        return {
          before: current,
          after: { ...current, ...patch, version: current.version + 1 },
        };
      },
      ({ before, after }) =>
        actorAudit(req, "CRM_TEMPLATE_ARCHIVED", "CRM_TEMPLATE", templateId, {
          beforeSnapshot: before,
          afterSnapshot: after,
        }),
    );

    return { template: updated.after };
  }

  async function renderClientTemplate(req, clientId, body = {}) {
    const data = body || {};
    if (!crmAccess.validResourceId(data.templateId)) {
      throw httpError(400, "VALIDATION_ERROR", "templateId is required.", { templateId: "Required." });
    }
    if (data.nextDate !== undefined && data.nextDate !== null && typeof data.nextDate !== "string") {
      throw httpError(400, "VALIDATION_ERROR", "nextDate must be a string.");
    }
    if (data.instrumentLabel !== undefined && data.instrumentLabel !== null && typeof data.instrumentLabel !== "string") {
      throw httpError(400, "VALIDATION_ERROR", "instrumentLabel must be a string.");
    }

    const client = await crmAccess.assertClientAccess(req, clientId);
    if (client.contactConsent === false || client.contactConsent === "OPTED_OUT") {
      throw httpError(409, "CONSENT_OPTED_OUT", "Client has opted out of outbound contact.");
    }

    const firmId = req.tenant.firmId;
    const template = await col("crmTemplates").findOne(
      { firmId, id: data.templateId.trim() },
      { projection: { _id: 0 } },
    );
    if (!template) {
      throw httpError(404, "NOT_FOUND", "Template not found.");
    }
    if (template.archivedAt) {
      throw httpError(409, "TEMPLATE_ARCHIVED", "Cannot render an archived template.");
    }

    const settings = await readWorkspaceSettingsFallback(firmId, req.firm);
    const values = {
      clientName: stripStrictControlChars(client.displayName || "Client"),
      firmName: stripStrictControlChars(settings.firmName || req.firm?.name || "Primary Advisory Practice"),
      nextDate: stripStrictControlChars(data.nextDate ? data.nextDate.slice(0, 40) : ""),
      instrumentLabel: stripStrictControlChars(data.instrumentLabel ? data.instrumentLabel.slice(0, 160) : ""),
    };

    const renderedText = template.bodyTemplate.replace(
      /\{\{(clientName|firmName|nextDate|instrumentLabel)\}\}/g,
      (_, key) => values[key] ?? "",
    );

    const destination =
      template.channel === "EMAIL" ? client.email || null : client.phone || null;

    return {
      templateId: template.id,
      channel: template.channel,
      destination,
      renderedText,
      handoffOnly: true,
      autoSent: false,
    };
  }

  // 3. RFC 5545 .ics Calendar Export (M3, FR-12, FR-20)
  async function exportCalendarIcs(req, query = {}) {
    if (!service || typeof service.getCalendar !== "function") {
      throw httpError(500, "INTERNAL_ERROR", "Calendar service is unavailable.");
    }
    const calendar = await service.getCalendar(req, query);
    const dtstamp = formatUtcDtstamp(new Date());

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//AssetArray//Client Desk//EN",
      "CALSCALE:GREGORIAN",
    ];

    for (const item of calendar.items) {
      const startCompact = String(item.date).replace(/-/g, "");
      const endCompact = addDaysToDateStr(item.date, 1).replace(/-/g, "");
      const safeName = stripStrictControlChars(item.clientDisplayName || "Client");
      const safeTitle = stripStrictControlChars(item.title || item.kind || "Item");
      const safeKind = stripStrictControlChars(item.kind || "EVENT");
      const safeStatus = stripStrictControlChars(item.status || "");

      lines.push("BEGIN:VEVENT");
      lines.push(`UID:${sanitizeIcsUidPart(safeKind)}-${sanitizeIcsUidPart(item.id)}@assetarray.local`);
      lines.push(`DTSTAMP:${dtstamp}`);
      lines.push(`DTSTART;VALUE=DATE:${startCompact}`);
      lines.push(`DTEND;VALUE=DATE:${endCompact}`);
      lines.push(`SUMMARY:${escapeIcsText(`${safeKind}: ${safeTitle} (${safeName})`)}`);
      lines.push(`DESCRIPTION:${escapeIcsText(`Kind: ${safeKind}; Client: ${safeName}; Status: ${safeStatus}`)}`);
      lines.push("END:VEVENT");
    }

    lines.push("END:VCALENDAR");
    const ics = `${lines.join("\r\n")}\r\n`;

    if (auditLogger) {
      await auditLogger.log(
        actorAudit(req, "CRM_CALENDAR_EXPORTED", "CRM_CALENDAR", req.tenant.firmId, {
          metadata: {
            from: calendar.from,
            to: calendar.to,
            itemCount: calendar.items.length,
          },
        }),
      );
    }

    return {
      filename: "client-desk-calendar.ics",
      contentType: "text/calendar; charset=utf-8",
      ics,
      itemCount: calendar.items.length,
    };
  }

  // 5. M4 Optional Consent-Based Redacted AI Drafting (FR-27, M4)
  function getAiStatus() {
    const enabled = Boolean(isAiDraftingEnabled());
    return {
      enabled,
      mode: enabled ? "REDACTED_DRAFT_ASSIST" : "DISABLED",
      disclaimer: "Drafts require human review. Never automated financial advice.",
    };
  }

  async function generateRedactedAiDraft(req, clientId, body = {}) {
    if (!isAiDraftingEnabled()) {
      throw httpError(
        503,
        "AI_DRAFTING_UNAVAILABLE",
        "Consent-based AI drafting is disabled by workspace policy.",
      );
    }

    const data = body || {};
    if (data.consentConfirmed !== true) {
      throw httpError(
        400,
        "CONSENT_REQUIRED",
        "Explicit consentConfirmed: true is required for redacted AI drafting.",
        { consentConfirmed: "Must be true." },
      );
    }

    const client = await crmAccess.assertClientAccess(req, clientId);
    const firmId = req.tenant.firmId;

    const purpose = typeof data.purpose === "string" ? data.purpose.trim().toUpperCase() : "";
    if (!AI_PURPOSES.includes(purpose)) {
      throw httpError(400, "VALIDATION_ERROR", "purpose must be FOLLOW_UP, MATURITY_CHECKIN, or ONBOARDING_NUDGE.", {
        purpose: "Invalid purpose.",
      });
    }

    const channel = typeof data.channel === "string" ? data.channel.trim().toUpperCase() : "";
    if (!AI_CHANNELS.includes(channel)) {
      throw httpError(400, "VALIDATION_ERROR", "channel must be WHATSAPP, EMAIL, or CALL_SCRIPT.", {
        channel: "Invalid channel.",
      });
    }

    let rawNote = "";
    if (data.contextNote !== undefined && data.contextNote !== null) {
      if (typeof data.contextNote !== "string" || data.contextNote.length > 500) {
        throw httpError(400, "VALIDATION_ERROR", "contextNote must be a string <= 500 characters.", {
          contextNote: "Must be <= 500 characters.",
        });
      }
      if (hasPromptInjection(data.contextNote)) {
        throw httpError(
          400,
          "VALIDATION_ERROR",
          "contextNote contains disallowed instruction-override patterns.",
          { contextNote: "Unsupported instruction override text." },
        );
      }
      rawNote = data.contextNote;
    }

    let explicitNextDate = null;
    if (data.nextDate !== undefined && data.nextDate !== null && data.nextDate !== "") {
      if (!isValidDateStr(data.nextDate)) {
        throw httpError(400, "VALIDATION_ERROR", "nextDate must be YYYY-MM-DD.", {
          nextDate: "Must be YYYY-MM-DD.",
        });
      }
      explicitNextDate = data.nextDate;
    }

    const settings = await readWorkspaceSettingsFallback(firmId, req.firm);
    const todayStr = todayInTimezone(settings.timezone || TIMEZONE_DEFAULT);

    const [upcomingEvents, openTasksCount] = await Promise.all([
      col("crmFinancialEvents")
        .find(
          { firmId, clientId, status: { $ne: "CANCELLED" }, eventDate: { $gte: todayStr } },
          { projection: { _id: 0, type: 1, eventDate: 1 } },
        )
        .sort({ eventDate: 1 })
        .limit(1)
        .toArray(),
      col("crmTasks").countDocuments({ firmId, clientId, status: { $in: PENDING_TASK_STATUSES } }),
    ]);

    const nextEvent = upcomingEvents[0] || null;
    const privateTerms = [
      client.displayName,
      client.phone,
      client.normalizedPhone,
      client.email,
      client.normalizedEmail,
    ];
    const scrubbedNote = rawNote ? scrubPii(rawNote, privateTerms) : "";

    const effectiveDate = explicitNextDate || nextEvent?.eventDate || null;
    const eventKindLabel = nextEvent?.type ? nextEvent.type.toLowerCase().replace(/_/g, " ") : "scheduled review";

    const redactedContext = {
      clientPlaceholder: "[CLIENT_NAME]",
      purpose,
      channel,
      nextDate: effectiveDate,
      nextUpcomingEvent: nextEvent ? { type: nextEvent.type, eventDate: nextEvent.eventDate } : null,
      openTasksCount,
      contextNote: scrubbedNote || null,
    };

    const noteLine = scrubbedNote ? `\nReference note: ${scrubbedNote}` : "";
    let bodyCore = "";
    if (purpose === "MATURITY_CHECKIN") {
      const datePhrase = effectiveDate ? ` on ${effectiveDate}` : "";
      bodyCore =
        `We are checking in regarding your upcoming ${eventKindLabel}${datePhrase}. ` +
        `Please share a convenient time for a brief review call (${openTasksCount} open item(s) tracked).`;
    } else if (purpose === "ONBOARDING_NUDGE") {
      const datePhrase = effectiveDate ? ` ahead of ${effectiveDate}` : "";
      bodyCore =
        `Checking in on your pending onboarding steps${datePhrase} (${openTasksCount} open item(s) remaining) ` +
        `so we can keep your documentation and mandate activation on schedule.`;
    } else {
      const datePhrase = effectiveDate ? ` (target date: ${effectiveDate})` : "";
      bodyCore =
        `Following up on your ${openTasksCount} open action item(s)${datePhrase}. ` +
        `Please let us know your availability to connect and confirm next steps.`;
    }

    let draftText;
    if (channel === "CALL_SCRIPT") {
      draftText =
        `Call Script — [CLIENT_NAME]\n` +
        `1. Greet [CLIENT_NAME] and confirm availability.\n` +
        `2. ${bodyCore}${noteLine}\n` +
        `3. Confirm preferred follow-up slot without providing unverified financial projections.`;
    } else if (channel === "EMAIL") {
      draftText =
        `Dear [CLIENT_NAME],\n\n${bodyCore}${noteLine}\n\nWarm regards,\nAdvisory Desk`;
    } else {
      draftText =
        `Hello [CLIENT_NAME], ${bodyCore}${noteLine}`;
    }

    if (auditLogger) {
      await auditLogger.log(
        actorAudit(req, "CRM_AI_DRAFT_GENERATED", "CRM_CLIENT", clientId, {
          metadata: {
            clientId,
            purpose,
            channel,
            consentConfirmed: true,
            openTasksCount,
            hasContextNote: Boolean(scrubbedNote),
          },
        }),
      );
    }

    return {
      reviewRequired: true,
      autoSend: false,
      channel,
      purpose,
      redactedContext,
      draftText,
      disclaimer: "Human review required before sending. Not financial advice.",
    };
  }

  return {
    getClientAssignments,
    updateClientAssignments,
    listTemplates,
    createTemplate,
    updateTemplate,
    archiveTemplate,
    renderClientTemplate,
    exportCalendarIcs,
    getAiStatus,
    generateRedactedAiDraft,
  };
}

module.exports = {
  createCrmPhase3Service,
  scrubPii,
  hasPromptInjection,
  PROMPT_INJECTION_RE,
  escapeIcsText,
};
