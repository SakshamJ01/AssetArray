const { createHash } = require("node:crypto");
const {
  TIMEZONE_DEFAULT,
  WEEKEND_SHIFT_POLICIES,
  CLIENT_LIFECYCLE_STATUSES,
  CLIENT_PRIORITIES,
  PREFERRED_CHANNELS,
  INTERACTION_CHANNELS,
  INTERACTION_OUTCOMES,
  TASK_STATUSES,
  PENDING_TASK_STATUSES,
  TASK_PRIORITIES,
  TASK_TYPES,
  ONBOARDING_STAGES,
  ONBOARDING_STEP_STATUSES,
  DEFAULT_ONBOARDING_STEPS,
  OPPORTUNITY_STAGES,
  FINANCIAL_EVENT_TYPES,
  FINANCIAL_EVENT_STATUSES,
  newId,
  isValidTimezone,
  isValidDateStr,
  todayInTimezone,
  addDaysToDateStr,
  isValidDecimalMoney,
  sumDecimalStrings,
  normalizeName,
  normalizeEmail,
  normalizePhone,
  normalizeTags,
  normalizeLeadDays,
  canTransitionTask,
  hasDemoOrTestProvenance,
  computeFinancialEventReminders,
} = require("./crmModels");
const { parseCsvMatrix, inferColumnMapping, computeCsvDigest, evaluateImportRows } = require("./csvImport");
const { buildCsvExport } = require("./exportCsv");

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

const ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/i;

function parseStrictIsoTimestamp(raw, fieldName = "timestamp") {
  if (typeof raw !== "string" || !raw.trim()) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} timestamp.`, {
      [fieldName]: "Invalid date/timestamp.",
    });
  }
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    if (!isValidDateStr(trimmed)) {
      throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} date.`, {
        [fieldName]: "Invalid calendar date.",
      });
    }
    const dt = new Date(`${trimmed}T00:00:00.000Z`);
    if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== trimmed) {
      throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} date.`, {
        [fieldName]: "Invalid calendar date.",
      });
    }
    return dt.toISOString();
  }
  const match = ISO_DATETIME_RE.exec(trimmed);
  if (!match) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} timestamp.`, {
      [fieldName]: "Must be YYYY-MM-DD or ISO-8601 timestamp.",
    });
  }
  const [, datePart, hhStr, mmStr, ssStr, , tzPart] = match;
  if (!isValidDateStr(datePart)) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} calendar date.`, {
      [fieldName]: "Invalid calendar date.",
    });
  }
  const hh = Number(hhStr);
  const mm = Number(mmStr);
  const ss = ssStr !== undefined ? Number(ssStr) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} time.`, {
      [fieldName]: "Invalid time component.",
    });
  }
  let offsetMinutes = null;
  if (tzPart) {
    if (tzPart.toUpperCase() === "Z") {
      offsetMinutes = 0;
    } else {
      const sign = tzPart[0] === "-" ? -1 : 1;
      const digits = tzPart.slice(1).replace(":", "");
      const oh = Number(digits.slice(0, 2));
      const om = Number(digits.slice(2, 4));
      if (oh > 23 || om > 59) {
        throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} timezone offset.`, {
          [fieldName]: "Invalid timezone offset.",
        });
      }
      offsetMinutes = sign * (oh * 60 + om);
    }
  }
  const parsed = new Date(trimmed);
  if (!Number.isFinite(parsed.getTime())) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} timestamp.`, {
      [fieldName]: "Invalid date/timestamp.",
    });
  }
  if (offsetMinutes !== null) {
    const shifted = new Date(parsed.getTime() + offsetMinutes * 60_000);
    if (shifted.toISOString().slice(0, 10) !== datePart) {
      throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} calendar date.`, {
        [fieldName]: "Invalid calendar date.",
      });
    }
  } else {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, "0");
    const d = String(parsed.getDate()).padStart(2, "0");
    if (`${y}-${m}-${d}` !== datePart) {
      throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName} calendar date.`, {
        [fieldName]: "Invalid calendar date.",
      });
    }
  }
  return parsed.toISOString();
}

function normalizeSnoozeTimestamp(snoozedUntil, timezone = TIMEZONE_DEFAULT) {
  if (typeof snoozedUntil !== "string" || !snoozedUntil.trim()) {
    throw httpError(400, "VALIDATION_ERROR", "snoozedUntil is required.", { snoozedUntil: "Required." });
  }
  const trimmed = snoozedUntil.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    if (!isValidDateStr(trimmed)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid snoozedUntil date.", {
        snoozedUntil: "Invalid calendar date.",
      });
    }
    const offset = timezone === "Asia/Kolkata" ? "+05:30" : "Z";
    const parsed = new Date(`${trimmed}T00:00:00${offset}`);
    if (!Number.isFinite(parsed.getTime())) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid snoozedUntil date.", {
        snoozedUntil: "Invalid calendar date.",
      });
    }
    return parsed.toISOString();
  }
  return parseStrictIsoTimestamp(trimmed, "snoozedUntil");
}

function normalizeContactConsent(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    throw httpError(400, "VALIDATION_ERROR", "Invalid contactConsent value.", {
      contactConsent: "Must be boolean or OPTED_IN / OPTED_OUT / UNKNOWN.",
    });
  }
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (["opted_in", "true", "yes", "y", "1"].includes(lower)) return true;
    if (["opted_out", "unknown", "false", "no", "n", "0"].includes(lower)) return false;
  }
  throw httpError(400, "VALIDATION_ERROR", "Invalid contactConsent value.", {
    contactConsent: "Must be boolean or OPTED_IN / OPTED_OUT / UNKNOWN.",
  });
}

function validateOptionalTimezone(tz, fieldName = "timezone") {
  if (tz === undefined || tz === null || tz === "") return null;
  if (!isValidTimezone(tz)) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldName}.`, {
      [fieldName]: "Invalid IANA timezone.",
    });
  }
  return tz.trim();
}

function validateNextFollowUp(nf, fieldPrefix = "nextFollowUp") {
  if (nf === undefined || nf === null) return null;
  if (typeof nf !== "object" || Array.isArray(nf)) {
    throw httpError(400, "VALIDATION_ERROR", `${fieldPrefix} must be an object.`);
  }
  const title = typeof nf.title === "string" ? nf.title.trim() : "";
  if (!title || title.length > 200) {
    throw httpError(400, "VALIDATION_ERROR", `${fieldPrefix}.title is required (1..200 chars).`);
  }
  if (!isValidDateStr(nf.dueDate)) {
    throw httpError(400, "VALIDATION_ERROR", `${fieldPrefix}.dueDate must be YYYY-MM-DD.`);
  }
  const priority = nf.priority ? String(nf.priority).toUpperCase() : "MEDIUM";
  if (!TASK_PRIORITIES.includes(priority)) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldPrefix}.priority.`);
  }
  const type = nf.type ? String(nf.type).toUpperCase() : "FOLLOW_UP";
  if (!TASK_TYPES.includes(type)) {
    throw httpError(400, "VALIDATION_ERROR", `Invalid ${fieldPrefix}.type.`);
  }
  if (nf.description !== undefined && (typeof nf.description !== "string" || nf.description.length > 2000)) {
    throw httpError(400, "VALIDATION_ERROR", `${fieldPrefix}.description must be <= 2000 characters.`);
  }
  const timezone = validateOptionalTimezone(nf.timezone, `${fieldPrefix}.timezone`);
  return {
    title,
    description: typeof nf.description === "string" ? nf.description.trim().slice(0, 2000) : "",
    dueDate: nf.dueDate,
    priority,
    type,
    timezone,
  };
}

function parseLimit(raw, defaultVal = 50, maxVal = 200) {
  if (raw === undefined || raw === null || raw === "") return defaultVal;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw httpError(400, "VALIDATION_ERROR", "limit must be a positive integer.");
  }
  return Math.min(n, maxVal);
}

function encodeCursor(sortVal, id) {
  return Buffer.from(JSON.stringify([sortVal ?? "", id]), "utf8").toString("base64url");
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[1] === "string") {
      return { sortVal: String(parsed[0] ?? ""), id: parsed[1] };
    }
  } catch {
    // Fall through to validation error
  }
  throw httpError(400, "VALIDATION_ERROR", "Invalid pagination cursor.");
}

function createCrmService({ dbManager, auditedCommit, auditLogger, crmAccess }) {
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
        await auditLogger.log(item);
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

  async function runIdempotent(req, path, handler) {
    const rawKey = req.headers?.["idempotency-key"];
    if (rawKey === undefined || rawKey === null || String(rawKey).trim() === "") {
      return { replay: false, ...(await handler()) };
    }
    const key = String(rawKey).trim();
    if (key.length > 128) {
      throw httpError(400, "VALIDATION_ERROR", "Idempotency-Key must be <= 128 characters.");
    }
    const firmId = req.tenant.firmId;
    const userId = req.user.id;
    const method = String(req.method || "POST").toUpperCase();
    const requestHash = createHash("sha256")
      .update(JSON.stringify({ method, path, body: req.body ?? null }))
      .digest("hex");

    const idemCol = col("crmIdempotency");
    const keyFilter = { firmId, userId, key, method, path };
    const deadline = Date.now() + 4000;
    let claimed = false;

    while (!claimed) {
      try {
        await idemCol.insertOne({
          ...keyFilter,
          requestHash,
          status: "IN_PROGRESS",
          expiresAt: new Date(Date.now() + 60_000),
        });
        claimed = true;
      } catch (err) {
        if (err?.code !== 11000) throw err;

        const existing = await idemCol.findOne(keyFilter);
        if (!existing) {
          if (Date.now() >= deadline) {
            throw httpError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key state is unavailable; please retry.");
          }
          continue;
        }
        if (existing.requestHash !== requestHash) {
          throw httpError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key was already used with a different request payload.");
        }
        if (existing.status !== "IN_PROGRESS" && existing.status !== "FAILED") {
          return { replay: true, statusCode: existing.statusCode, responseBody: existing.responseBody };
        }
        if (existing.status === "FAILED") {
          const reclaim = await idemCol.updateOne(
            { ...keyFilter, status: "FAILED", requestHash },
            { $set: { status: "IN_PROGRESS", expiresAt: new Date(Date.now() + 60_000) } },
          );
          if (reclaim.matchedCount === 1) {
            claimed = true;
            break;
          }
        }
        if (Date.now() >= deadline) {
          throw httpError(409, "IDEMPOTENCY_CONFLICT", "A request with this Idempotency-Key is already in progress.");
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    let result;
    try {
      result = await handler();
    } catch (err) {
      try {
        if (typeof idemCol.deleteOne === "function") {
          await idemCol.deleteOne({ ...keyFilter, status: "IN_PROGRESS" });
        } else {
          await idemCol.updateOne({ ...keyFilter, status: "IN_PROGRESS" }, { $set: { status: "FAILED" } });
        }
      } catch {
        // Preserve original handler error
      }
      throw err;
    }

    await idemCol.updateOne(
      { ...keyFilter, status: "IN_PROGRESS" },
      {
        $set: {
          status: "COMPLETED",
          statusCode: result.statusCode,
          responseBody: result.responseBody,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      },
    );
    return { replay: false, ...result };
  }

  async function readWorkspaceSettings(firmId, firmObj, session) {
    const existing = await col("crmWorkspaceSettings").findOne({ firmId }, { session, projection: { _id: 0 } });
    if (existing) return existing;
    const firm = firmObj || (await col("firms").findOne({ id: firmId }, { session, projection: { _id: 0, name: 1 } }));
    return {
      firmId,
      firmName: firm?.name || "Primary Advisory Practice",
      timezone: TIMEZONE_DEFAULT,
      weekendShiftPolicy: "KEEP_EXACT",
      defaultLeadDays: [7, 1],
      defaultFollowUpDays: 3,
      holidays: [],
      version: 0,
    };
  }

  async function updateWorkspaceSettings(req, body) {
    const firmId = req.tenant.firmId;
    const { expectedVersion, weekendShiftPolicy, defaultLeadDays, defaultFollowUpDays, holidays, firmName, timezone } = body || {};
    assertExpectedVersion(expectedVersion);

    if (weekendShiftPolicy !== undefined && !WEEKEND_SHIFT_POLICIES.includes(weekendShiftPolicy)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid weekendShiftPolicy.", { weekendShiftPolicy: "Invalid value." });
    }
    if (defaultFollowUpDays !== undefined && (!Number.isSafeInteger(defaultFollowUpDays) || defaultFollowUpDays < 0 || defaultFollowUpDays > 365)) {
      throw httpError(400, "VALIDATION_ERROR", "defaultFollowUpDays must be an integer between 0 and 365.");
    }
    if (timezone !== undefined && !isValidTimezone(timezone)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid timezone.");
    }
    if (holidays !== undefined && (!Array.isArray(holidays) || holidays.length > 100 || holidays.some((h) => !isValidDateStr(h)))) {
      throw httpError(400, "VALIDATION_ERROR", "holidays must be an array of YYYY-MM-DD strings (max 100).");
    }
    if (firmName !== undefined && (typeof firmName !== "string" || !firmName.trim() || firmName.trim().length > 160)) {
      throw httpError(400, "VALIDATION_ERROR", "firmName must be 1..160 characters.");
    }
    const normalizedLeadDays = defaultLeadDays !== undefined ? normalizeLeadDays(defaultLeadDays) : undefined;

    const now = new Date().toISOString();
    const updated = await withMutation(
      async (session) => {
        const current = await readWorkspaceSettings(firmId, req.firm, session);
        if (current.version !== expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Workspace settings were updated by another user.");
        }
        const nextDoc = {
          firmId,
          firmName: firmName !== undefined ? firmName.trim() : current.firmName,
          timezone: timezone !== undefined ? timezone.trim() : current.timezone,
          weekendShiftPolicy: weekendShiftPolicy !== undefined ? weekendShiftPolicy : current.weekendShiftPolicy,
          defaultLeadDays: normalizedLeadDays !== undefined ? normalizedLeadDays : current.defaultLeadDays,
          defaultFollowUpDays: defaultFollowUpDays !== undefined ? defaultFollowUpDays : current.defaultFollowUpDays,
          holidays: holidays !== undefined ? [...new Set(holidays)].sort() : current.holidays,
          updatedAt: now,
          updatedBy: req.user.id,
          version: current.version + 1,
        };
        if (current.version === 0) {
          try {
            await col("crmWorkspaceSettings").insertOne({ ...nextDoc, createdAt: now }, { session });
          } catch (err) {
            if (err?.code === 11000) {
              throw httpError(409, "VERSION_CONFLICT", "Workspace settings were updated by another user.");
            }
            throw err;
          }
        } else {
          const res = await col("crmWorkspaceSettings").updateOne(
            { firmId, version: expectedVersion },
            { $set: nextDoc },
            { session },
          );
          if (res.matchedCount !== 1) {
            throw httpError(409, "VERSION_CONFLICT", "Workspace settings were updated by another user.");
          }
        }
        return nextDoc;
      },
      (doc) => actorAudit(req, "CRM_WORKSPACE_SETTINGS_UPDATED", "CRM_WORKSPACE", doc.firmId, { afterSnapshot: doc }),
    );
    return { settings: updated };
  }

  async function findDuplicateCandidates(firmId, { nName, nPhone, nEmail }, excludeId, session) {
    const clauses = [];
    if (nPhone) clauses.push({ normalizedPhone: nPhone });
    if (nEmail) clauses.push({ normalizedEmail: nEmail });
    if (nName) clauses.push({ normalizedName: nName });
    if (!clauses.length) return [];
    const filter = {
      firmId,
      archivedAt: null,
      $or: clauses,
      ...(excludeId ? { id: { $ne: excludeId } } : {}),
    };
    return col("crmClients")
      .find(filter, { session, projection: { _id: 0 } })
      .limit(10)
      .toArray();
  }

  async function listClients(req, query = {}) {
    const baseFilter = await crmAccess.clientScopeFilter(req);
    const includeArchived = String(query.includeArchived || "false").toLowerCase() === "true";
    const filter = { ...baseFilter };
    if (!includeArchived) filter.archivedAt = null;
    if (query.stage) {
      const stage = String(query.stage).toUpperCase();
      if (!CLIENT_LIFECYCLE_STATUSES.includes(stage)) {
        throw httpError(400, "VALIDATION_ERROR", "Invalid lifecycle stage filter.");
      }
      filter.lifecycleStatus = stage;
    }
    if (query.priority) {
      const priority = String(query.priority).toUpperCase();
      if (!CLIENT_PRIORITIES.includes(priority)) {
        throw httpError(400, "VALIDATION_ERROR", "Invalid priority filter.");
      }
      filter.priority = priority;
    }
    if (query.q && String(query.q).trim()) {
      const raw = String(query.q).trim();
      const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp(escaped, "i");
      const qClauses = [{ displayName: rx }, { email: rx }, { phone: rx }, { city: rx }, { tags: rx }];
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: qClauses }];
        delete filter.$or;
      } else {
        filter.$or = qClauses;
      }
    }

    const limit = parseLimit(query.limit, 50, 200);
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      const cursorClause = {
        $or: [
          { updatedAt: { $lt: cursor.sortVal } },
          { updatedAt: cursor.sortVal, id: { $lt: cursor.id } },
        ],
      };
      if (filter.$and) filter.$and.push(cursorClause);
      else if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, cursorClause];
        delete filter.$or;
      } else {
        Object.assign(filter, cursorClause);
      }
    }

    const rows = await col("crmClients")
      .find(filter, { projection: { _id: 0 } })
      .sort({ updatedAt: -1, id: -1 })
      .limit(limit + 1)
      .toArray();

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items[items.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.updatedAt, last.id) : null;
    return { items, nextCursor };
  }

  async function createClient(req, body) {
    const firmId = req.tenant.firmId;
    const data = body || {};
    const displayName = typeof data.displayName === "string" ? data.displayName.trim() : "";
    if (!displayName || displayName.length > 160) {
      throw httpError(400, "VALIDATION_ERROR", "displayName is required (1..160 chars).", {
        displayName: "Required (1..160 characters).",
      });
    }

    const phone = typeof data.phone === "string" && data.phone.trim() ? data.phone.trim().slice(0, 40) : null;
    const email = typeof data.email === "string" && data.email.trim() ? data.email.trim().slice(0, 254) : null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid email format.", { email: "Invalid email format." });
    }

    const lifecycleStatus = data.lifecycleStatus ? String(data.lifecycleStatus).toUpperCase() : "LEAD";
    if (!CLIENT_LIFECYCLE_STATUSES.includes(lifecycleStatus)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid lifecycleStatus.");
    }
    const priority = data.priority ? String(data.priority).toUpperCase() : "MEDIUM";
    if (!CLIENT_PRIORITIES.includes(priority)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid priority.");
    }
    const preferredChannel = data.preferredChannel ? String(data.preferredChannel).toUpperCase() : "CALL";
    if (!PREFERRED_CHANNELS.includes(preferredChannel)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid preferredChannel.");
    }
    if (data.notes !== undefined && (typeof data.notes !== "string" || data.notes.length > 4000)) {
      throw httpError(400, "VALIDATION_ERROR", "notes must be <= 4000 characters.");
    }

    const nName = normalizeName(displayName);
    const nPhone = normalizePhone(phone || "");
    const nEmail = normalizeEmail(email || "");
    const now = new Date().toISOString();

    const client = {
      id: newId(),
      firmId,
      displayName,
      normalizedName: nName,
      phone,
      normalizedPhone: nPhone,
      email,
      normalizedEmail: nEmail,
      city: typeof data.city === "string" && data.city.trim() ? data.city.trim().slice(0, 80) : null,
      segment: typeof data.segment === "string" && data.segment.trim() ? data.segment.trim().slice(0, 60) : null,
      tags: normalizeTags(data.tags),
      lifecycleStatus,
      priority,
      preferredChannel,
      preferredContactTime:
        typeof data.preferredContactTime === "string" && data.preferredContactTime.trim()
          ? data.preferredContactTime.trim().slice(0, 80)
          : null,
      contactConsent: data.contactConsent === undefined ? true : normalizeContactConsent(data.contactConsent),
      lastContactAt: null,
      ownerId: req.user.id,
      externalRef:
        typeof data.externalRef === "string" && data.externalRef.trim() ? data.externalRef.trim().slice(0, 120) : null,
      notes: typeof data.notes === "string" ? data.notes.trim() : "",
      archivedAt: null,
      archivedBy: null,
      archiveReason: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    const duplicateCandidates = await findDuplicateCandidates(firmId, { nName, nPhone, nEmail });
    await withMutation(
      async (session) => {
        await col("crmClients").insertOne(client, { session });
        return client;
      },
      (saved) => actorAudit(req, "CRM_CLIENT_CREATED", "CRM_CLIENT", saved.id, {
        afterSnapshot: saved,
        metadata: { clientId: saved.id },
      }),
    );

    return { client, duplicateCandidates };
  }

  async function getClientDetail(req, clientId) {
    const client = await crmAccess.assertClientAccess(req, clientId);
    const firmId = req.tenant.firmId;
    const [onboardingCases, opportunities, openTasks, financialEvents, portfolioLinks] = await Promise.all([
      col("crmOnboardingCases").find({ firmId, clientId }, { projection: { _id: 0 } }).sort({ updatedAt: -1 }).toArray(),
      col("crmOpportunities").find({ firmId, clientId }, { projection: { _id: 0 } }).sort({ updatedAt: -1 }).toArray(),
      col("crmTasks")
        .find({ firmId, clientId, status: { $in: PENDING_TASK_STATUSES } }, { projection: { _id: 0 } })
        .sort({ dueDate: 1 })
        .toArray(),
      col("crmFinancialEvents").find({ firmId, clientId }, { projection: { _id: 0 } }).sort({ eventDate: 1 }).toArray(),
      col("crmPortfolioLinks").find({ firmId, crmClientId: clientId }, { projection: { _id: 0 } }).sort({ linkedAt: -1 }).toArray(),
    ]);

    return { client, onboardingCases, opportunities, openTasks, financialEvents, portfolioLinks };
  }

  async function updateClient(req, clientId, body) {
    const data = body || {};
    assertExpectedVersion(data.expectedVersion);

    const allowedFields = new Set([
      "expectedVersion",
      "displayName",
      "phone",
      "email",
      "city",
      "segment",
      "tags",
      "lifecycleStatus",
      "priority",
      "preferredChannel",
      "preferredContactTime",
      "contactConsent",
      "notes",
      "externalRef",
    ]);
    for (const key of Object.keys(data)) {
      if (!allowedFields.has(key)) {
        throw httpError(400, "VALIDATION_ERROR", `Field '${key}' cannot be updated here.`);
      }
    }

    const now = new Date().toISOString();
    const updated = await withMutation(
      async (session) => {
        const current = await crmAccess.assertClientAccess(req, clientId, { session });
        if (current.version !== data.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }

        const patch = { updatedAt: now };
        if (data.displayName !== undefined) {
          if (typeof data.displayName !== "string" || !data.displayName.trim() || data.displayName.trim().length > 160) {
            throw httpError(400, "VALIDATION_ERROR", "displayName must be 1..160 characters.");
          }
          patch.displayName = data.displayName.trim();
          patch.normalizedName = normalizeName(patch.displayName);
        }
        if (data.phone !== undefined) {
          patch.phone = typeof data.phone === "string" && data.phone.trim() ? data.phone.trim().slice(0, 40) : null;
          patch.normalizedPhone = normalizePhone(patch.phone || "");
        }
        if (data.email !== undefined) {
          const email = typeof data.email === "string" && data.email.trim() ? data.email.trim().slice(0, 254) : null;
          if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw httpError(400, "VALIDATION_ERROR", "Invalid email format.");
          }
          patch.email = email;
          patch.normalizedEmail = normalizeEmail(email || "");
        }
        if (data.city !== undefined) {
          patch.city = typeof data.city === "string" && data.city.trim() ? data.city.trim().slice(0, 80) : null;
        }
        if (data.segment !== undefined) {
          patch.segment = typeof data.segment === "string" && data.segment.trim() ? data.segment.trim().slice(0, 60) : null;
        }
        if (data.tags !== undefined) {
          patch.tags = normalizeTags(data.tags);
        }
        if (data.lifecycleStatus !== undefined) {
          const st = String(data.lifecycleStatus).toUpperCase();
          if (!CLIENT_LIFECYCLE_STATUSES.includes(st)) throw httpError(400, "VALIDATION_ERROR", "Invalid lifecycleStatus.");
          patch.lifecycleStatus = st;
        }
        if (data.priority !== undefined) {
          const pr = String(data.priority).toUpperCase();
          if (!CLIENT_PRIORITIES.includes(pr)) throw httpError(400, "VALIDATION_ERROR", "Invalid priority.");
          patch.priority = pr;
        }
        if (data.preferredChannel !== undefined) {
          const ch = String(data.preferredChannel).toUpperCase();
          if (!PREFERRED_CHANNELS.includes(ch)) throw httpError(400, "VALIDATION_ERROR", "Invalid preferredChannel.");
          patch.preferredChannel = ch;
        }
        if (data.preferredContactTime !== undefined) {
          patch.preferredContactTime =
            typeof data.preferredContactTime === "string" && data.preferredContactTime.trim()
              ? data.preferredContactTime.trim().slice(0, 80)
              : null;
        }
        if (data.contactConsent !== undefined) {
          patch.contactConsent = normalizeContactConsent(data.contactConsent);
        }
        if (data.notes !== undefined) {
          if (typeof data.notes !== "string" || data.notes.length > 4000) {
            throw httpError(400, "VALIDATION_ERROR", "notes must be <= 4000 characters.");
          }
          patch.notes = data.notes.trim();
        }
        if (data.externalRef !== undefined) {
          patch.externalRef =
            typeof data.externalRef === "string" && data.externalRef.trim() ? data.externalRef.trim().slice(0, 120) : null;
        }

        const res = await col("crmClients").updateOne(
          { firmId: req.tenant.firmId, id: clientId, version: data.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (res.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }
        return {
          before: current,
          after: { ...current, ...patch, version: current.version + 1 },
        };
      },
      ({ before, after }) =>
        actorAudit(req, "CRM_CLIENT_UPDATED", "CRM_CLIENT", clientId, {
          beforeSnapshot: before,
          afterSnapshot: after,
          metadata: { clientId },
        }),
    );

    return { client: updated.after };
  }

  async function archiveClient(req, clientId, body) {
    const data = body || {};
    assertExpectedVersion(data.expectedVersion);
    const archiveReason = typeof data.archiveReason === "string" ? data.archiveReason.trim() : "";
    if (!archiveReason || archiveReason.length > 500) {
      throw httpError(400, "VALIDATION_ERROR", "archiveReason is required (1..500 chars).", {
        archiveReason: "Required.",
      });
    }
    const taskPolicy = data.taskPolicy || "KEEP";
    if (!["CANCEL_OPEN", "KEEP"].includes(taskPolicy)) {
      throw httpError(400, "VALIDATION_ERROR", "taskPolicy must be CANCEL_OPEN or KEEP.");
    }

    const now = new Date().toISOString();
    const outcome = await withMutation(
      async (session) => {
        const current = await crmAccess.assertClientAccess(req, clientId, { session });
        if (current.version !== data.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }
        const patch = {
          archivedAt: now,
          archivedBy: req.user.id,
          archiveReason,
          lifecycleStatus: "ARCHIVED",
          updatedAt: now,
        };
        const res = await col("crmClients").updateOne(
          { firmId: req.tenant.firmId, id: clientId, version: data.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (res.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }
        const firmId = req.tenant.firmId;
        const activeLinks = await col("crmPortfolioLinks")
          .find(
            {
              firmId,
              crmClientId: clientId,
              status: { $in: ["PENDING_SYNC", "ACTIVE", "STALE", "ERROR"] },
            },
            { session, projection: { _id: 0, id: 1 } },
          )
          .toArray();
        const revokedLinkIds = activeLinks.map((l) => l.id);
        let revokedLinksCount = 0;
        let cancelledEventsCount = 0;
        let cancelledTasksCount = 0;

        if (revokedLinkIds.length > 0) {
          const linkRes = await col("crmPortfolioLinks").updateMany(
            {
              firmId,
              id: { $in: revokedLinkIds },
              status: { $in: ["PENDING_SYNC", "ACTIVE", "STALE", "ERROR"] },
            },
            {
              $set: {
                status: "REVOKED",
                revokedAt: now,
                revokedBy: req.user.id,
                revokeReason: "Client archived: " + archiveReason,
                updatedAt: now,
              },
              $inc: { version: 1 },
            },
            { session },
          );
          revokedLinksCount = linkRes.modifiedCount || 0;

          const eventRes = await col("crmFinancialEvents").updateMany(
            {
              firmId,
              linkId: { $in: revokedLinkIds },
              origin: "ASSETARRAY_LINKED",
              status: { $ne: "CANCELLED" },
            },
            {
              $set: {
                status: "CANCELLED",
                cancelReason: "Client archived: " + archiveReason,
                updatedAt: now,
              },
              $inc: { version: 1 },
            },
            { session },
          );
          cancelledEventsCount = eventRes.modifiedCount || 0;

          const linkedTaskRes = await col("crmTasks").updateMany(
            {
              firmId,
              linkId: { $in: revokedLinkIds },
              source: "FINANCIAL_EVENT",
              status: { $in: PENDING_TASK_STATUSES },
            },
            {
              $set: {
                status: "CANCELLED",
                cancelledReason: "Client archived: " + archiveReason,
                sourceCancelled: true,
                updatedAt: now,
              },
              $inc: { version: 1 },
            },
            { session },
          );
          cancelledTasksCount += linkedTaskRes.modifiedCount || 0;
        }

        if (taskPolicy === "CANCEL_OPEN") {
          const taskRes = await col("crmTasks").updateMany(
            { firmId, clientId, status: { $in: PENDING_TASK_STATUSES } },
            {
              $set: { status: "CANCELLED", cancelledReason: `Client archived: ${archiveReason}`, updatedAt: now },
              $inc: { version: 1 },
            },
            { session },
          );
          cancelledTasksCount += taskRes.modifiedCount || 0;
        }
        return {
          client: { ...current, ...patch, version: current.version + 1 },
          cancelledTasksCount,
          revokedLinksCount,
          cancelledEventsCount,
        };
      },
      (res) =>
        actorAudit(req, "CRM_CLIENT_ARCHIVED", "CRM_CLIENT", clientId, {
          reason: archiveReason,
          afterSnapshot: res.client,
          metadata: {
            clientId,
            taskPolicy,
            cancelledTasksCount: res.cancelledTasksCount,
            revokedLinksCount: res.revokedLinksCount,
            cancelledEventsCount: res.cancelledEventsCount,
          },
        }),
    );
    return outcome;
  }

  async function restoreClient(req, clientId, body) {
    const data = body || {};
    assertExpectedVersion(data.expectedVersion);
    const now = new Date().toISOString();

    const updated = await withMutation(
      async (session) => {
        const current = await crmAccess.assertClientAccess(req, clientId, { session });
        if (current.version !== data.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }
        const restoredStatus = current.lifecycleStatus === "ARCHIVED" ? "ACTIVE" : current.lifecycleStatus;
        const patch = {
          archivedAt: null,
          archivedBy: null,
          archiveReason: null,
          lifecycleStatus: restoredStatus,
          updatedAt: now,
        };
        const res = await col("crmClients").updateOne(
          { firmId: req.tenant.firmId, id: clientId, version: data.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (res.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified by another request.");
        }
        return { ...current, ...patch, version: current.version + 1 };
      },
      (client) =>
        actorAudit(req, "CRM_CLIENT_RESTORED", "CRM_CLIENT", clientId, {
          afterSnapshot: client,
          metadata: { clientId },
        }),
    );
    return { client: updated };
  }

  async function getClientTimeline(req, clientId, query = {}) {
    await crmAccess.assertClientAccess(req, clientId);
    const firmId = req.tenant.firmId;
    const limit = parseLimit(query.limit, 50, 200);
    const cursor = decodeCursor(query.cursor);

    const [interactions, audits] = await Promise.all([
      col("crmInteractions")
        .find({ firmId, clientId }, { projection: { _id: 0 } })
        .sort({ performedAt: -1, id: -1 })
        .limit(200)
        .toArray(),
      auditLogger
        ? auditLogger.getEvents(firmId, { clientId, limit: 200 })
        : [],
    ]);

    const merged = [
      ...interactions.map((item) => ({
        kind: "INTERACTION",
        id: item.id,
        timestamp: item.performedAt,
        ...item,
      })),
      ...audits.map((ev) => ({
        kind: "AUDIT",
        id: ev.id,
        timestamp: ev.timestamp,
        action: ev.action,
        entityType: ev.entityType,
        entityId: ev.entityId,
        actorId: ev.actorId,
        actorUsername: ev.actorUsername,
        reason: ev.reason || null,
        metadata: ev.metadata || {},
      })),
    ].sort((a, b) => {
      const cmp = String(b.timestamp).localeCompare(String(a.timestamp));
      return cmp !== 0 ? cmp : String(b.id).localeCompare(String(a.id));
    });

    const filtered = cursor
      ? merged.filter(
          (item) =>
            String(item.timestamp) < cursor.sortVal ||
            (String(item.timestamp) === cursor.sortVal && String(item.id) < cursor.id),
        )
      : merged;

    const items = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor(last.timestamp, last.id) : null,
    };
  }

  async function logInteraction(req, clientId, body) {
    const data = body || {};
    const channel = String(data.channel || "").toUpperCase();
    const outcome = String(data.outcome || "").toUpperCase();
    if (!INTERACTION_CHANNELS.includes(channel)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid interaction channel.", { channel: "Invalid channel." });
    }
    if (!INTERACTION_OUTCOMES.includes(outcome)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid interaction outcome.", { outcome: "Invalid outcome." });
    }
    const note = typeof data.note === "string" ? data.note.trim() : "";
    if (note.length > 4000) {
      throw httpError(400, "VALIDATION_ERROR", "note must be <= 4000 characters.");
    }
    const now = new Date().toISOString();
    const performedAtIso =
      data.performedAt !== undefined && data.performedAt !== null && data.performedAt !== ""
        ? parseStrictIsoTimestamp(data.performedAt, "performedAt")
        : now;

    let completeTaskId = null;
    if (data.completeTaskId !== undefined && data.completeTaskId !== null && data.completeTaskId !== "") {
      if (!crmAccess.validResourceId(data.completeTaskId)) {
        throw httpError(400, "VALIDATION_ERROR", "completeTaskId must be a valid string ID.", {
          completeTaskId: "Invalid task ID.",
        });
      }
      completeTaskId = data.completeTaskId.trim();
    }
    if (completeTaskId && data.expectedTaskVersion !== undefined) {
      assertExpectedVersion(data.expectedTaskVersion, "expectedTaskVersion");
    }

    const nextFollowUp = validateNextFollowUp(data.nextFollowUp, "nextFollowUp");

    const firmId = req.tenant.firmId;
    const result = await withMutation(
      async (session) => {
        const client = await crmAccess.assertClientAccess(req, clientId, { session });
        const settings = await readWorkspaceSettings(firmId, req.firm, session);

        let existingTask = null;
        if (completeTaskId) {
          existingTask = await col("crmTasks").findOne(
            { firmId, id: completeTaskId, clientId },
            { session, projection: { _id: 0 } },
          );
          if (!existingTask) {
            throw httpError(404, "NOT_FOUND", "Linked task not found.");
          }
          if (data.expectedTaskVersion !== undefined && existingTask.version !== data.expectedTaskVersion) {
            throw httpError(409, "VERSION_CONFLICT", "Task was modified concurrently.");
          }
          if (existingTask.status !== "DONE" && !canTransitionTask(existingTask.status, "DONE")) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot complete task from status ${existingTask.status}.`);
          }
        }

        const interaction = {
          id: newId(),
          firmId,
          clientId,
          performedAt: performedAtIso,
          loggedAt: now,
          channel,
          outcome,
          note,
          linkedTaskId: completeTaskId,
          ownerId: req.user.id,
          source: "MANUAL",
          editedFromId: null,
          createdAt: now,
          updatedAt: now,
        };
        await col("crmInteractions").insertOne(interaction, { session });

        const nextLastContact =
          !client.lastContactAt || performedAtIso > client.lastContactAt ? performedAtIso : client.lastContactAt;
        const clientRes = await col("crmClients").updateOne(
          { firmId, id: clientId, version: client.version },
          { $set: { lastContactAt: nextLastContact, updatedAt: now }, $inc: { version: 1 } },
          { session },
        );
        if (clientRes.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Client record was modified concurrently.");
        }
        const updatedClient = { ...client, lastContactAt: nextLastContact, updatedAt: now, version: client.version + 1 };

        let completedTask;
        if (existingTask) {
          if (existingTask.status === "DONE") {
            completedTask = existingTask;
          } else {
            const taskPatch = {
              status: "DONE",
              completedAt: now,
              outcome,
              updatedAt: now,
            };
            const taskUpd = await col("crmTasks").updateOne(
              { firmId, id: existingTask.id, version: existingTask.version },
              { $set: taskPatch, $unset: { snoozedUntil: "", blockedReason: "" }, $inc: { version: 1 } },
              { session },
            );
            if (taskUpd.matchedCount !== 1) {
              throw httpError(409, "VERSION_CONFLICT", "Task was modified concurrently.");
            }
            completedTask = { ...existingTask, ...taskPatch, version: existingTask.version + 1 };
          }
        }

        let nextTask;
        if (nextFollowUp) {
          nextTask = {
            id: newId(),
            firmId,
            clientId,
            title: nextFollowUp.title,
            description: nextFollowUp.description,
            type: nextFollowUp.type,
            priority: nextFollowUp.priority,
            dueDate: nextFollowUp.dueDate,
            timezone: nextFollowUp.timezone || settings.timezone || TIMEZONE_DEFAULT,
            status: "OPEN",
            ownerId: req.user.id,
            source: "INTERACTION_FOLLOW_UP",
            sourceInteractionId: interaction.id,
            createdAt: now,
            updatedAt: now,
            version: 1,
          };
          await col("crmTasks").insertOne(nextTask, { session });
        }

        return {
          interaction,
          ...(completedTask ? { completedTask } : {}),
          ...(nextTask ? { nextTask } : {}),
          client: updatedClient,
        };
      },
      (res) => {
        const events = [
          actorAudit(req, "CRM_INTERACTION_LOGGED", "CRM_INTERACTION", res.interaction.id, {
            afterSnapshot: res.interaction,
            metadata: { clientId, channel, outcome, linkedTaskId: res.completedTask?.id || null },
          }),
        ];
        if (res.completedTask) {
          events.push(
            actorAudit(req, "CRM_TASK_COMPLETED", "CRM_TASK", res.completedTask.id, {
              afterSnapshot: res.completedTask,
              metadata: { clientId, interactionId: res.interaction.id },
            }),
          );
        }
        if (res.nextTask) {
          events.push(
            actorAudit(req, "CRM_TASK_CREATED", "CRM_TASK", res.nextTask.id, {
              afterSnapshot: res.nextTask,
              metadata: { clientId, interactionId: res.interaction.id },
            }),
          );
        }
        return events;
      },
    );

    return result;
  }

  async function enrichTasksWithClient(firmId, tasks, clientMap) {
    const missingIds = [...new Set(tasks.map((t) => t.clientId).filter((id) => !clientMap.has(id)))];
    if (missingIds.length > 0) {
      const found = await col("crmClients")
        .find({ firmId, id: { $in: missingIds } }, { projection: { _id: 0 } })
        .toArray();
      for (const c of found) clientMap.set(c.id, c);
    }
    return tasks.map((t) => {
      const c = clientMap.get(t.clientId);
      return {
        ...t,
        clientDisplayName: c?.displayName || "Unknown Client",
        clientPhone: c?.phone || null,
        clientEmail: c?.email || null,
        preferredChannel: c?.preferredChannel || "CALL",
        contactConsent: c ? Boolean(c.contactConsent) : false,
      };
    });
  }

  async function getToday(req, query = {}) {
    const firmId = req.tenant.firmId;
    const settings = await readWorkspaceSettings(firmId, req.firm);
    const timezone = settings.timezone || TIMEZONE_DEFAULT;
    const targetDate = query.date ? String(query.date).trim() : todayInTimezone(timezone);
    if (!isValidDateStr(targetDate)) {
      throw httpError(400, "VALIDATION_ERROR", "date must be YYYY-MM-DD.");
    }

    const clientFilter = await crmAccess.clientScopeFilter(req);
    const clients = await col("crmClients")
      .find({ ...clientFilter, archivedAt: null }, { projection: { _id: 0 } })
      .toArray();
    const clientMap = new Map(clients.map((c) => [c.id, c]));
    const clientIds = [...clientMap.keys()];

    if (clientIds.length === 0) {
      return {
        date: targetDate,
        timezone,
        counts: { overdue: 0, dueToday: 0, snoozed: 0, upcoming: 0, openTotal: 0 },
        overdue: [],
        dueToday: [],
        snoozed: [],
        upcoming: [],
      };
    }

    const tasks = await col("crmTasks")
      .find(
        { firmId, clientId: { $in: clientIds }, status: { $in: PENDING_TASK_STATUSES } },
        { projection: { _id: 0 } },
      )
      .sort({ dueDate: 1, id: 1 })
      .toArray();

    const enriched = await enrichTasksWithClient(firmId, tasks, clientMap);
    const overdue = [];
    const dueToday = [];
    const snoozed = [];
    const upcoming = [];

    for (const task of enriched) {
      if (task.status === "SNOOZED") {
        snoozed.push(task);
      } else if (task.dueDate < targetDate) {
        overdue.push(task);
      } else if (task.dueDate === targetDate) {
        dueToday.push(task);
      } else {
        upcoming.push(task);
      }
    }

    return {
      date: targetDate,
      timezone,
      counts: {
        overdue: overdue.length,
        dueToday: dueToday.length,
        snoozed: snoozed.length,
        upcoming: upcoming.length,
        openTotal: enriched.length,
      },
      overdue,
      dueToday,
      snoozed,
      upcoming,
    };
  }

  async function getCalendar(req, query = {}) {
    const firmId = req.tenant.firmId;
    const settings = await readWorkspaceSettings(firmId, req.firm);
    const timezone = settings.timezone || TIMEZONE_DEFAULT;
    const today = todayInTimezone(timezone);
    const from = query.from ? String(query.from).trim() : today;
    const to = query.to ? String(query.to).trim() : addDaysToDateStr(from, 30);
    if (!isValidDateStr(from) || !isValidDateStr(to) || from > to) {
      throw httpError(400, "VALIDATION_ERROR", "from and to must be valid YYYY-MM-DD dates with from <= to.");
    }

    const clientFilter = await crmAccess.clientScopeFilter(req);
    const clients = await col("crmClients")
      .find({ ...clientFilter, archivedAt: null }, { projection: { _id: 0 } })
      .toArray();
    const clientMap = new Map(clients.map((c) => [c.id, c]));
    const clientIds = [...clientMap.keys()];

    if (clientIds.length === 0) {
      return { from, to, timezone, items: [] };
    }

    const [tasks, events] = await Promise.all([
      col("crmTasks")
        .find(
          { firmId, clientId: { $in: clientIds }, status: { $ne: "CANCELLED" }, dueDate: { $gte: from, $lte: to } },
          { projection: { _id: 0 } },
        )
        .toArray(),
      col("crmFinancialEvents")
        .find(
          { firmId, clientId: { $in: clientIds }, status: { $ne: "CANCELLED" }, eventDate: { $gte: from, $lte: to } },
          { projection: { _id: 0 } },
        )
        .toArray(),
    ]);

    const items = [
      ...tasks.map((t) => ({
        kind: "TASK",
        id: t.id,
        date: t.dueDate,
        clientId: t.clientId,
        clientDisplayName: clientMap.get(t.clientId)?.displayName || "Unknown Client",
        title: t.title,
        type: t.type,
        status: t.status,
        priority: t.priority,
      })),
      ...events.map((e) => ({
        kind: "EVENT",
        id: e.id,
        date: e.eventDate,
        clientId: e.clientId,
        clientDisplayName: clientMap.get(e.clientId)?.displayName || "Unknown Client",
        title: e.instrumentLabel ? `${e.type.replace(/_/g, " ")}: ${e.instrumentLabel}` : e.type.replace(/_/g, " "),
        type: e.type,
        status: e.status,
        origin: e.origin,
        instrumentLabel: e.instrumentLabel || null,
        provenance: e.provenance || null,
      })),
    ].sort((a, b) => {
      const cmp = String(a.date).localeCompare(String(b.date));
      return cmp !== 0 ? cmp : String(a.id).localeCompare(String(b.id));
    });

    return { from, to, timezone, items };
  }

  async function listTasks(req, query = {}) {
    const firmId = req.tenant.firmId;
    const scope = await crmAccess.childScopeFilter(req, query.clientId);
    const filter = { ...scope };
    if (query.status) {
      const statuses = String(query.status)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (statuses.some((s) => !TASK_STATUSES.includes(s))) {
        throw httpError(400, "VALIDATION_ERROR", "Invalid task status filter.");
      }
      filter.status = statuses.length === 1 ? statuses[0] : { $in: statuses };
    }
    if (query.dueFrom || query.dueTo) {
      filter.dueDate = {};
      if (query.dueFrom) {
        if (!isValidDateStr(query.dueFrom)) throw httpError(400, "VALIDATION_ERROR", "Invalid dueFrom.");
        filter.dueDate.$gte = query.dueFrom;
      }
      if (query.dueTo) {
        if (!isValidDateStr(query.dueTo)) throw httpError(400, "VALIDATION_ERROR", "Invalid dueTo.");
        filter.dueDate.$lte = query.dueTo;
      }
    }

    const limit = parseLimit(query.limit, 50, 200);
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      filter.$or = [
        { dueDate: { $gt: cursor.sortVal } },
        { dueDate: cursor.sortVal, id: { $gt: cursor.id } },
      ];
    }

    const rows = await col("crmTasks")
      .find(filter, { projection: { _id: 0 } })
      .sort({ dueDate: 1, id: 1 })
      .limit(limit + 1)
      .toArray();
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const enriched = await enrichTasksWithClient(firmId, sliced, new Map());
    const last = enriched[enriched.length - 1];
    return {
      items: enriched,
      nextCursor: hasMore && last ? encodeCursor(last.dueDate, last.id) : null,
    };
  }

  async function getTask(req, taskId) {
    if (!crmAccess.validResourceId(taskId)) throw httpError(404, "NOT_FOUND", "Task not found.");
    const task = await col("crmTasks").findOne({ firmId: req.tenant.firmId, id: taskId }, { projection: { _id: 0 } });
    if (!task) throw httpError(404, "NOT_FOUND", "Task not found.");
    await crmAccess.assertClientAccess(req, task.clientId);
    const [enriched] = await enrichTasksWithClient(req.tenant.firmId, [task], new Map());
    return { task: enriched };
  }

  async function createTask(req, clientId, body) {
    const data = body || {};
    const title = typeof data.title === "string" ? data.title.trim() : "";
    if (!title || title.length > 200) {
      throw httpError(400, "VALIDATION_ERROR", "title is required (1..200 chars).", { title: "Required." });
    }
    if (!isValidDateStr(data.dueDate)) {
      throw httpError(400, "VALIDATION_ERROR", "dueDate must be YYYY-MM-DD.", { dueDate: "Invalid YYYY-MM-DD." });
    }
    const priority = data.priority ? String(data.priority).toUpperCase() : "MEDIUM";
    if (!TASK_PRIORITIES.includes(priority)) throw httpError(400, "VALIDATION_ERROR", "Invalid priority.");
    const type = data.type ? String(data.type).toUpperCase() : "FOLLOW_UP";
    if (!TASK_TYPES.includes(type)) throw httpError(400, "VALIDATION_ERROR", "Invalid type.");
    if (data.description !== undefined && (typeof data.description !== "string" || data.description.length > 2000)) {
      throw httpError(400, "VALIDATION_ERROR", "description must be <= 2000 characters.");
    }
    const requestedTimezone = validateOptionalTimezone(data.timezone, "timezone");

    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();
    const task = await withMutation(
      async (session) => {
        const client = await crmAccess.assertClientAccess(req, clientId, { session });
        if (data.expectedVersion !== undefined) {
          assertExpectedVersion(data.expectedVersion);
          if (client.version !== data.expectedVersion) {
            throw httpError(409, "VERSION_CONFLICT", "Client record was modified concurrently.");
          }
        }
        const settings = await readWorkspaceSettings(firmId, req.firm, session);
        const timezone = requestedTimezone || settings.timezone || TIMEZONE_DEFAULT;
        const doc = {
          id: newId(),
          firmId,
          clientId,
          title,
          description: typeof data.description === "string" ? data.description.trim() : "",
          type,
          priority,
          dueDate: data.dueDate,
          timezone,
          status: "OPEN",
          ownerId: req.user.id,
          source: "MANUAL",
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
        await col("crmTasks").insertOne(doc, { session });
        return doc;
      },
      (doc) =>
        actorAudit(req, "CRM_TASK_CREATED", "CRM_TASK", doc.id, {
          afterSnapshot: doc,
          metadata: { clientId: doc.clientId },
        }),
    );

    const [enriched] = await enrichTasksWithClient(firmId, [task], new Map());
    return { task: enriched };
  }

  async function transitionTask(req, taskId, actionKind, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const nextFollowUp = actionKind === "COMPLETE" ? validateNextFollowUp(body.nextFollowUp, "nextFollowUp") : null;
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const result = await withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(taskId)) throw httpError(404, "NOT_FOUND", "Task not found.");
        const current = await col("crmTasks").findOne({ firmId, id: taskId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Task not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });

        // Idempotent repeat completion per SPEC §9.3
        if (actionKind === "COMPLETE" && current.status === "DONE" && (current.version === body.expectedVersion || current.version === body.expectedVersion + 1)) {
          return { task: current, idempotentNoop: true };
        }

        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Task was modified by another request.");
        }

        const settings = await readWorkspaceSettings(firmId, req.firm, session);
        const setPatch = { updatedAt: now };
        const unsetPatch = {};
        let targetStatus = current.status;

        if (actionKind === "START") {
          targetStatus = "IN_PROGRESS";
          if (!canTransitionTask(current.status, targetStatus)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot start task from ${current.status}.`);
          }
          setPatch.status = targetStatus;
        } else if (actionKind === "COMPLETE") {
          targetStatus = "DONE";
          if (!canTransitionTask(current.status, targetStatus)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot complete task from ${current.status}.`);
          }
          const outcome = typeof body.outcome === "string" && body.outcome.trim() ? body.outcome.trim().slice(0, 200) : "COMPLETED";
          setPatch.status = targetStatus;
          setPatch.completedAt = now;
          setPatch.outcome = outcome;
          unsetPatch.snoozedUntil = "";
          unsetPatch.blockedReason = "";
        } else if (actionKind === "SNOOZE") {
          targetStatus = "SNOOZED";
          if (!canTransitionTask(current.status, targetStatus)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot snooze task from ${current.status}.`);
          }
          setPatch.status = targetStatus;
          setPatch.snoozedUntil = normalizeSnoozeTimestamp(body.snoozedUntil, settings.timezone || TIMEZONE_DEFAULT);
        } else if (actionKind === "RESCHEDULE") {
          if (["DONE", "CANCELLED"].includes(current.status)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot reschedule task in ${current.status} state.`);
          }
          if (!isValidDateStr(body.dueDate)) {
            throw httpError(400, "VALIDATION_ERROR", "dueDate must be YYYY-MM-DD.", { dueDate: "Invalid YYYY-MM-DD." });
          }
          setPatch.dueDate = body.dueDate;
          if (current.status === "SNOOZED") {
            setPatch.status = "OPEN";
            unsetPatch.snoozedUntil = "";
          }
        } else if (actionKind === "BLOCK") {
          targetStatus = "BLOCKED";
          if (!canTransitionTask(current.status, targetStatus)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot block task from ${current.status}.`);
          }
          const blockedReason = typeof body.blockedReason === "string" ? body.blockedReason.trim() : "";
          if (!blockedReason || blockedReason.length > 500) {
            throw httpError(400, "VALIDATION_ERROR", "blockedReason is required (1..500 chars).");
          }
          setPatch.status = targetStatus;
          setPatch.blockedReason = blockedReason;
        } else if (actionKind === "CANCEL") {
          targetStatus = "CANCELLED";
          if (!canTransitionTask(current.status, targetStatus)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot cancel task from ${current.status}.`);
          }
          const cancelledReason = typeof body.cancelledReason === "string" ? body.cancelledReason.trim() : "";
          if (!cancelledReason || cancelledReason.length > 500) {
            throw httpError(400, "VALIDATION_ERROR", "cancelledReason is required (1..500 chars).");
          }
          setPatch.status = targetStatus;
          setPatch.cancelledReason = cancelledReason;
        } else if (actionKind === "REOPEN") {
          targetStatus = "OPEN";
          if (!canTransitionTask(current.status, targetStatus)) {
            throw httpError(409, "INVALID_TASK_TRANSITION", `Cannot reopen task from ${current.status}.`);
          }
          setPatch.status = targetStatus;
          unsetPatch.completedAt = "";
          unsetPatch.outcome = "";
          unsetPatch.snoozedUntil = "";
          unsetPatch.blockedReason = "";
          unsetPatch.cancelledReason = "";
        }

        const updateOp = { $set: setPatch, $inc: { version: 1 } };
        if (Object.keys(unsetPatch).length > 0) updateOp.$unset = unsetPatch;

        const upd = await col("crmTasks").updateOne(
          { firmId, id: taskId, version: body.expectedVersion },
          updateOp,
          { session },
        );
        if (upd.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Task was modified by another request.");
        }

        const updatedTask = { ...current, ...setPatch, version: current.version + 1 };
        for (const k of Object.keys(unsetPatch)) delete updatedTask[k];

        let nextTask;
        if (actionKind === "COMPLETE" && nextFollowUp) {
          nextTask = {
            id: newId(),
            firmId,
            clientId: current.clientId,
            title: nextFollowUp.title,
            description: nextFollowUp.description,
            type: nextFollowUp.type,
            priority: nextFollowUp.priority,
            dueDate: nextFollowUp.dueDate,
            timezone: nextFollowUp.timezone || settings.timezone || TIMEZONE_DEFAULT,
            status: "OPEN",
            ownerId: req.user.id,
            source: "TASK_FOLLOW_UP",
            previousTaskId: current.id,
            createdAt: now,
            updatedAt: now,
            version: 1,
          };
          await col("crmTasks").insertOne(nextTask, { session });
        }

        return { before: current, task: updatedTask, ...(nextTask ? { nextTask } : {}) };
      },
      (res) => {
        if (res.idempotentNoop) return [];
        const events = [
          actorAudit(req, `CRM_TASK_${actionKind}`, "CRM_TASK", res.task.id, {
            beforeSnapshot: res.before,
            afterSnapshot: res.task,
            metadata: { clientId: res.task.clientId },
          }),
        ];
        if (res.nextTask) {
          events.push(
            actorAudit(req, "CRM_TASK_CREATED", "CRM_TASK", res.nextTask.id, {
              afterSnapshot: res.nextTask,
              metadata: { clientId: res.nextTask.clientId, previousTaskId: res.task.id },
            }),
          );
        }
        return events;
      },
    );

    const [enrichedTask] = await enrichTasksWithClient(firmId, [result.task], new Map());
    let enrichedNext;
    if (result.nextTask) {
      [enrichedNext] = await enrichTasksWithClient(firmId, [result.nextTask], new Map());
    }
    return { task: enrichedTask, ...(enrichedNext ? { nextTask: enrichedNext } : {}) };
  }

  async function createOnboardingCase(req, clientId, body = {}) {
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();
    const doc = await withMutation(
      async (session) => {
        await crmAccess.assertClientAccess(req, clientId, { session });
        const newCase = {
          id: newId(),
          firmId,
          clientId,
          stage: "LEAD",
          templateVersion: typeof body.templateVersion === "string" && body.templateVersion.trim() ? body.templateVersion.trim().slice(0, 40) : "v1",
          caseRef: typeof body.caseRef === "string" && body.caseRef.trim() ? body.caseRef.trim().slice(0, 80) : null,
          kycAdminStatus: "PENDING",
          steps: DEFAULT_ONBOARDING_STEPS.map((s) => ({ ...s, updatedAt: now })),
          openedAt: now,
          completedAt: null,
          ownerId: req.user.id,
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
        await col("crmOnboardingCases").insertOne(newCase, { session });
        return newCase;
      },
      (saved) =>
        actorAudit(req, "CRM_ONBOARDING_CREATED", "CRM_ONBOARDING_CASE", saved.id, {
          afterSnapshot: saved,
          metadata: { clientId },
        }),
    );
    return { onboardingCase: doc };
  }

  async function listOnboardingCases(req, clientId) {
    const scope = await crmAccess.childScopeFilter(req, clientId);
    const items = await col("crmOnboardingCases")
      .find(scope, { projection: { _id: 0 } })
      .sort({ updatedAt: -1 })
      .toArray();
    return { items };
  }

  async function updateOnboardingStep(req, caseId, stepKey, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const status = String(body.status || "").toUpperCase();
    if (!ONBOARDING_STEP_STATUSES.includes(status)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid onboarding step status.");
    }
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const updated = await withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(caseId)) throw httpError(404, "NOT_FOUND", "Onboarding case not found.");
        const current = await col("crmOnboardingCases").findOne({ firmId, id: caseId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Onboarding case not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Onboarding case changed concurrently.");
        }
        const idx = current.steps.findIndex((s) => s.key === stepKey);
        if (idx === -1) throw httpError(404, "NOT_FOUND", "Onboarding step not found.");

        const steps = current.steps.map((s, i) =>
          i === idx
            ? {
                ...s,
                status,
                evidenceRef: typeof body.evidenceRef === "string" ? body.evidenceRef.trim().slice(0, 200) : s.evidenceRef || null,
                reason: typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : s.reason || null,
                updatedAt: now,
              }
            : s,
        );
        const upd = await col("crmOnboardingCases").updateOne(
          { firmId, id: caseId, version: body.expectedVersion },
          { $set: { steps, updatedAt: now }, $inc: { version: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) throw httpError(409, "VERSION_CONFLICT", "Onboarding case changed concurrently.");
        return { ...current, steps, updatedAt: now, version: current.version + 1 };
      },
      (saved) =>
        actorAudit(req, "CRM_ONBOARDING_STEP_UPDATED", "CRM_ONBOARDING_CASE", caseId, {
          afterSnapshot: saved,
          metadata: { clientId: saved.clientId, stepKey, status },
        }),
    );

    return { onboardingCase: updated };
  }

  async function transitionOnboardingCase(req, caseId, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const stage = String(body.stage || "").toUpperCase();
    if (!ONBOARDING_STAGES.includes(stage)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid onboarding stage.");
    }
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const updated = await withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(caseId)) throw httpError(404, "NOT_FOUND", "Onboarding case not found.");
        const current = await col("crmOnboardingCases").findOne({ firmId, id: caseId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Onboarding case not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Onboarding case changed concurrently.");
        }
        const patch = {
          stage,
          updatedAt: now,
          ...(body.kycAdminStatus ? { kycAdminStatus: String(body.kycAdminStatus).trim().slice(0, 40) } : {}),
          ...(body.reason ? { transitionReason: String(body.reason).trim().slice(0, 500) } : {}),
          completedAt: stage === "ACTIVE" || stage === "REJECTED" ? now : null,
        };
        const upd = await col("crmOnboardingCases").updateOne(
          { firmId, id: caseId, version: body.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) throw httpError(409, "VERSION_CONFLICT", "Onboarding case changed concurrently.");
        return { ...current, ...patch, version: current.version + 1 };
      },
      (saved) =>
        actorAudit(req, "CRM_ONBOARDING_TRANSITIONED", "CRM_ONBOARDING_CASE", caseId, {
          afterSnapshot: saved,
          metadata: { clientId: saved.clientId, stage },
        }),
    );
    return { onboardingCase: updated };
  }

  async function listOpportunities(req, query = {}) {
    const scope = await crmAccess.childScopeFilter(req, query.clientId);
    const filter = { ...scope };
    if (query.stage) {
      const stage = String(query.stage).toUpperCase();
      if (!OPPORTUNITY_STAGES.includes(stage)) throw httpError(400, "VALIDATION_ERROR", "Invalid opportunity stage.");
      filter.stage = stage;
    }
    const items = await col("crmOpportunities")
      .find(filter, { projection: { _id: 0 } })
      .sort({ updatedAt: -1 })
      .toArray();
    return { items };
  }

  async function createOpportunity(req, clientId, body = {}) {
    const productCategory = typeof body.productCategory === "string" ? body.productCategory.trim() : "";
    if (!productCategory || productCategory.length > 100) {
      throw httpError(400, "VALIDATION_ERROR", "productCategory is required (1..100 chars).");
    }
    const stage = body.stage ? String(body.stage).toUpperCase() : "DISCOVERY";
    if (!OPPORTUNITY_STAGES.includes(stage)) throw httpError(400, "VALIDATION_ERROR", "Invalid opportunity stage.");
    let indicatedAmount = null;
    if (body.indicatedAmount !== undefined && body.indicatedAmount !== null && body.indicatedAmount !== "") {
      if (!isValidDecimalMoney(body.indicatedAmount)) {
        throw httpError(400, "INVALID_MONEY", "indicatedAmount must be a non-negative decimal string (max 4 decimals).");
      }
      indicatedAmount = body.indicatedAmount;
    }
    if (body.followUpDate !== undefined && body.followUpDate !== null && !isValidDateStr(body.followUpDate)) {
      throw httpError(400, "VALIDATION_ERROR", "followUpDate must be YYYY-MM-DD.");
    }

    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();
    const res = await withMutation(
      async (session) => {
        await crmAccess.assertClientAccess(req, clientId, { session });
        const settings = await readWorkspaceSettings(firmId, req.firm, session);
        const oppId = newId();
        let nextTask;
        if (body.followUpDate) {
          nextTask = {
            id: newId(),
            firmId,
            clientId,
            title: `Follow up: ${productCategory}`,
            description: typeof body.description === "string" ? body.description.trim().slice(0, 1000) : "",
            type: "OPPORTUNITY_FOLLOW_UP",
            priority: "MEDIUM",
            dueDate: body.followUpDate,
            timezone: settings.timezone || TIMEZONE_DEFAULT,
            status: "OPEN",
            ownerId: req.user.id,
            source: "OPPORTUNITY",
            sourceOpportunityId: oppId,
            createdAt: now,
            updatedAt: now,
            version: 1,
          };
          await col("crmTasks").insertOne(nextTask, { session });
        }
        const opportunity = {
          id: oppId,
          firmId,
          clientId,
          productCategory,
          description: typeof body.description === "string" ? body.description.trim().slice(0, 2000) : "",
          stage,
          indicatedAmount,
          currency: body.currency ? String(body.currency).toUpperCase().slice(0, 8) : "INR",
          nextTaskId: nextTask ? nextTask.id : null,
          outcomeReason: null,
          ownerId: req.user.id,
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
        await col("crmOpportunities").insertOne(opportunity, { session });
        return { opportunity, ...(nextTask ? { nextTask } : {}) };
      },
      (saved) =>
        actorAudit(req, "CRM_OPPORTUNITY_CREATED", "CRM_OPPORTUNITY", saved.opportunity.id, {
          afterSnapshot: saved.opportunity,
          metadata: { clientId },
        }),
    );
    return res;
  }

  async function updateOpportunity(req, oppId, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();
    const updated = await withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(oppId)) throw httpError(404, "NOT_FOUND", "Opportunity not found.");
        const current = await col("crmOpportunities").findOne({ firmId, id: oppId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Opportunity not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Opportunity changed concurrently.");
        }
        const patch = { updatedAt: now };
        if (body.productCategory !== undefined) {
          if (typeof body.productCategory !== "string" || !body.productCategory.trim()) {
            throw httpError(400, "VALIDATION_ERROR", "Invalid productCategory.");
          }
          patch.productCategory = body.productCategory.trim().slice(0, 100);
        }
        if (body.description !== undefined) {
          patch.description = typeof body.description === "string" ? body.description.trim().slice(0, 2000) : "";
        }
        if (body.indicatedAmount !== undefined) {
          if (body.indicatedAmount !== null && !isValidDecimalMoney(body.indicatedAmount)) {
            throw httpError(400, "INVALID_MONEY", "indicatedAmount must be a decimal string.");
          }
          patch.indicatedAmount = body.indicatedAmount;
        }
        const upd = await col("crmOpportunities").updateOne(
          { firmId, id: oppId, version: body.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) throw httpError(409, "VERSION_CONFLICT", "Opportunity changed concurrently.");
        return { ...current, ...patch, version: current.version + 1 };
      },
      (saved) =>
        actorAudit(req, "CRM_OPPORTUNITY_UPDATED", "CRM_OPPORTUNITY", oppId, {
          afterSnapshot: saved,
          metadata: { clientId: saved.clientId },
        }),
    );
    return { opportunity: updated };
  }

  async function transitionOpportunity(req, oppId, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const stage = String(body.stage || "").toUpperCase();
    if (!OPPORTUNITY_STAGES.includes(stage)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid opportunity stage.");
    }
    if (body.nextFollowUpDate !== undefined && body.nextFollowUpDate !== null && !isValidDateStr(body.nextFollowUpDate)) {
      throw httpError(400, "VALIDATION_ERROR", "nextFollowUpDate must be YYYY-MM-DD.");
    }
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const res = await withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(oppId)) throw httpError(404, "NOT_FOUND", "Opportunity not found.");
        const current = await col("crmOpportunities").findOne({ firmId, id: oppId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Opportunity not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Opportunity changed concurrently.");
        }
        const settings = await readWorkspaceSettings(firmId, req.firm, session);
        let nextTask;
        if (body.nextFollowUpDate) {
          nextTask = {
            id: newId(),
            firmId,
            clientId: current.clientId,
            title: `Follow up: ${current.productCategory}`,
            description: current.description || "",
            type: "OPPORTUNITY_FOLLOW_UP",
            priority: "MEDIUM",
            dueDate: body.nextFollowUpDate,
            timezone: settings.timezone || TIMEZONE_DEFAULT,
            status: "OPEN",
            ownerId: req.user.id,
            source: "OPPORTUNITY",
            sourceOpportunityId: oppId,
            createdAt: now,
            updatedAt: now,
            version: 1,
          };
          await col("crmTasks").insertOne(nextTask, { session });
        }
        const patch = {
          stage,
          outcomeReason: typeof body.outcomeReason === "string" ? body.outcomeReason.trim().slice(0, 500) : current.outcomeReason,
          ...(nextTask ? { nextTaskId: nextTask.id } : {}),
          updatedAt: now,
        };
        const upd = await col("crmOpportunities").updateOne(
          { firmId, id: oppId, version: body.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) throw httpError(409, "VERSION_CONFLICT", "Opportunity changed concurrently.");
        return {
          opportunity: { ...current, ...patch, version: current.version + 1 },
          ...(nextTask ? { nextTask } : {}),
        };
      },
      (saved) =>
        actorAudit(req, "CRM_OPPORTUNITY_TRANSITIONED", "CRM_OPPORTUNITY", oppId, {
          afterSnapshot: saved.opportunity,
          metadata: { clientId: saved.opportunity.clientId, stage },
        }),
    );
    return res;
  }

  async function listFinancialEvents(req, query = {}) {
    const scope = await crmAccess.childScopeFilter(req, query.clientId);
    const filter = { ...scope };
    if (query.from || query.to) {
      filter.eventDate = {};
      if (query.from) {
        if (!isValidDateStr(query.from)) throw httpError(400, "VALIDATION_ERROR", "Invalid from date.");
        filter.eventDate.$gte = query.from;
      }
      if (query.to) {
        if (!isValidDateStr(query.to)) throw httpError(400, "VALIDATION_ERROR", "Invalid to date.");
        filter.eventDate.$lte = query.to;
      }
    }
    const items = await col("crmFinancialEvents")
      .find(filter, { projection: { _id: 0 } })
      .sort({ eventDate: 1 })
      .toArray();
    return { items };
  }

  async function reconcileEventTasks({ firmId, event, settings, actorUserId, now, session }) {
    const desiredSpecs = computeFinancialEventReminders({ firmId, event, settings });
    const desiredByKey = new Map(desiredSpecs.map((spec) => [spec.generationKey, spec]));
    const existingTasks = await col("crmTasks")
      .find({ firmId, sourceEventId: event.id, source: "FINANCIAL_EVENT" }, { session, projection: { _id: 0 } })
      .toArray();

    const activeTasks = [];
    for (const task of existingTasks) {
      const spec = desiredByKey.get(task.generationKey);
      const isPending = PENDING_TASK_STATUSES.includes(task.status);
      if (spec) {
        desiredByKey.delete(task.generationKey);
        if (task.status === "DONE") {
          // Preserve completed historical tasks untouched
          activeTasks.push(task);
          continue;
        }
        if (isPending || (task.status === "CANCELLED" && task.sourceCancelled === true)) {
          const updateFields = {
            dueDate: spec.dueDate,
            title: spec.title,
            description: spec.description,
            priority: spec.priority,
            updatedAt: now,
            ...(task.status === "CANCELLED" ? { status: "OPEN", sourceCancelled: false } : {}),
          };
          await col("crmTasks").updateOne(
            { firmId, id: task.id },
            { $set: updateFields, $inc: { version: 1 } },
            { session },
          );
          activeTasks.push({ ...task, ...updateFields, version: task.version + 1 });
        }
      } else if (isPending) {
        await col("crmTasks").updateOne(
          { firmId, id: task.id },
          {
            $set: {
              status: "CANCELLED",
              cancelledReason: "Financial event schedule changed",
              sourceCancelled: true,
              updatedAt: now,
            },
            $inc: { version: 1 },
          },
          { session },
        );
      }
    }

    for (const spec of desiredByKey.values()) {
      const newTask = {
        id: newId(),
        firmId,
        clientId: event.clientId,
        title: spec.title,
        description: spec.description,
        type: spec.type,
        priority: spec.priority,
        dueDate: spec.dueDate,
        timezone: event.timezone,
        status: "OPEN",
        ownerId: actorUserId,
        source: "FINANCIAL_EVENT",
        sourceEventId: event.id,
        linkId: event.linkId || null,
        generationKey: spec.generationKey,
        createdAt: now,
        updatedAt: now,
        version: 1,
      };
      await col("crmTasks").insertOne(newTask, { session });
      activeTasks.push(newTask);
    }

    return activeTasks;
  }

  async function createFinancialEvent(req, clientId, body = {}) {
    const type = String(body.type || "").toUpperCase();
    if (!FINANCIAL_EVENT_TYPES.includes(type)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid financial event type.");
    }
    if (!isValidDateStr(body.eventDate)) {
      throw httpError(400, "VALIDATION_ERROR", "eventDate must be YYYY-MM-DD.");
    }
    const status = body.status ? String(body.status).toUpperCase() : "CONFIRMED";
    if (!FINANCIAL_EVENT_STATUSES.includes(status) || status === "CANCELLED") {
      throw httpError(400, "VALIDATION_ERROR", "Invalid financial event status.");
    }
    const provenance = typeof body.provenance === "string" && body.provenance.trim() ? body.provenance.trim().slice(0, 60) : "ADVISER_MANUAL";
    if (process.env.NODE_ENV === "production" && hasDemoOrTestProvenance(provenance)) {
      throw httpError(422, "UNTRUSTED_PROVENANCE", "Demo or test provenance is rejected in production.");
    }
    const requestedTimezone = validateOptionalTimezone(body.timezone, "timezone");

    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    return withMutation(
      async (session) => {
        await crmAccess.assertClientAccess(req, clientId, { session });
        const settings = await readWorkspaceSettings(firmId, req.firm, session);
        const leadDays = normalizeLeadDays(body.leadDays, settings.defaultLeadDays || [7, 1]);
        const timezone = requestedTimezone || settings.timezone || TIMEZONE_DEFAULT;
        const event = {
          id: newId(),
          firmId,
          clientId,
          type,
          instrumentLabel:
            typeof body.instrumentLabel === "string" && body.instrumentLabel.trim()
              ? body.instrumentLabel.trim().slice(0, 160)
              : null,
          eventDate: body.eventDate,
          timezone,
          leadDays,
          origin: "MANUAL",
          linkId: null,
          sourceEventId: null,
          sourceRevision: 1,
          sourceAsOf: now,
          provenance,
          sourceNote: typeof body.sourceNote === "string" ? body.sourceNote.trim().slice(0, 500) : "",
          status,
          suppressedByAdviser: false,
          ownerId: req.user.id,
          createdAt: now,
          updatedAt: now,
          version: 1,
        };
        await col("crmFinancialEvents").insertOne(event, { session });
        const tasks = await reconcileEventTasks({
          firmId,
          event,
          settings,
          actorUserId: req.user.id,
          now,
          session,
        });
        return { event, tasks };
      },
      (res) =>
        actorAudit(req, "CRM_FINANCIAL_EVENT_CREATED", "CRM_FINANCIAL_EVENT", res.event.id, {
          afterSnapshot: res.event,
          metadata: { clientId, generatedTasks: res.tasks.length },
        }),
    );
  }

  async function updateFinancialEvent(req, eventId, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    return withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(eventId)) throw httpError(404, "NOT_FOUND", "Financial event not found.");
        const current = await col("crmFinancialEvents").findOne({ firmId, id: eventId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Financial event not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });
        if (current.origin === "ASSETARRAY_LINKED") {
          throw httpError(
            409,
            "LINKED_EVENT_READ_ONLY",
            "Linked AssetArray financial events are read-only; update or revoke via the portfolio link.",
          );
        }
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Financial event changed concurrently.");
        }
        const settings = await readWorkspaceSettings(firmId, req.firm, session);

        const patch = { updatedAt: now };
        if (body.eventDate !== undefined) {
          if (!isValidDateStr(body.eventDate)) throw httpError(400, "VALIDATION_ERROR", "eventDate must be YYYY-MM-DD.");
          patch.eventDate = body.eventDate;
        }
        if (body.leadDays !== undefined) {
          patch.leadDays = normalizeLeadDays(body.leadDays);
        }
        if (body.instrumentLabel !== undefined) {
          patch.instrumentLabel =
            typeof body.instrumentLabel === "string" && body.instrumentLabel.trim()
              ? body.instrumentLabel.trim().slice(0, 160)
              : null;
        }
        if (body.status !== undefined) {
          const st = String(body.status).toUpperCase();
          if (!FINANCIAL_EVENT_STATUSES.includes(st) || st === "CANCELLED") {
            throw httpError(400, "VALIDATION_ERROR", "Invalid financial event status.");
          }
          patch.status = st;
        }
        if (body.sourceNote !== undefined) {
          patch.sourceNote = typeof body.sourceNote === "string" ? body.sourceNote.trim().slice(0, 500) : "";
        }

        const upd = await col("crmFinancialEvents").updateOne(
          { firmId, id: eventId, version: body.expectedVersion },
          { $set: patch, $inc: { version: 1, sourceRevision: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) throw httpError(409, "VERSION_CONFLICT", "Financial event changed concurrently.");

        const updatedEvent = {
          ...current,
          ...patch,
          version: current.version + 1,
          sourceRevision: (current.sourceRevision || 1) + 1,
        };
        const tasks = await reconcileEventTasks({
          firmId,
          event: updatedEvent,
          settings,
          actorUserId: req.user.id,
          now,
          session,
        });
        return { event: updatedEvent, tasks };
      },
      (res) =>
        actorAudit(req, "CRM_FINANCIAL_EVENT_UPDATED", "CRM_FINANCIAL_EVENT", eventId, {
          afterSnapshot: res.event,
          metadata: { clientId: res.event.clientId, activeTasks: res.tasks.length },
        }),
    );
  }

  async function cancelFinancialEvent(req, eventId, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();
    const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : "Cancelled by adviser";

    return withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(eventId)) throw httpError(404, "NOT_FOUND", "Financial event not found.");
        const current = await col("crmFinancialEvents").findOne({ firmId, id: eventId }, { session, projection: { _id: 0 } });
        if (!current) throw httpError(404, "NOT_FOUND", "Financial event not found.");
        await crmAccess.assertClientAccess(req, current.clientId, { session });
        if (current.origin === "ASSETARRAY_LINKED") {
          throw httpError(
            409,
            "LINKED_EVENT_READ_ONLY",
            "Linked AssetArray financial events are read-only; update or revoke via the portfolio link.",
          );
        }
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Financial event changed concurrently.");
        }
        const upd = await col("crmFinancialEvents").updateOne(
          { firmId, id: eventId, version: body.expectedVersion },
          { $set: { status: "CANCELLED", cancelReason: reason, updatedAt: now }, $inc: { version: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) throw httpError(409, "VERSION_CONFLICT", "Financial event changed concurrently.");

        const taskUpd = await col("crmTasks").updateMany(
          { firmId, sourceEventId: eventId, source: "FINANCIAL_EVENT", status: { $in: PENDING_TASK_STATUSES } },
          {
            $set: { status: "CANCELLED", cancelledReason: reason, sourceCancelled: true, updatedAt: now },
            $inc: { version: 1 },
          },
          { session },
        );
        return {
          event: { ...current, status: "CANCELLED", cancelReason: reason, updatedAt: now, version: current.version + 1 },
          cancelledTasksCount: taskUpd.modifiedCount || 0,
        };
      },
      (res) =>
        actorAudit(req, "CRM_FINANCIAL_EVENT_CANCELLED", "CRM_FINANCIAL_EVENT", eventId, {
          reason,
          afterSnapshot: res.event,
          metadata: { clientId: res.event.clientId, cancelledTasksCount: res.cancelledTasksCount },
        }),
    );
  }

  async function createImportJob(req, body = {}) {
    const csvText = body.csvText;
    const { headers, dataRows } = parseCsvMatrix(csvText);
    const fileDigest = computeCsvDigest(csvText);
    const mapping = inferColumnMapping(headers);
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    const job = {
      id: newId(),
      firmId,
      fileName: typeof body.fileName === "string" && body.fileName.trim() ? body.fileName.trim().slice(0, 160) : "clients.csv",
      fileDigest,
      mappingVersion: 1,
      status: "UPLOADED",
      rowCount: dataRows.length,
      headers,
      dataRows,
      mapping,
      summary: null,
      rows: [],
      initiatedBy: req.user.id,
      committedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    await withMutation(
      async (session) => {
        await col("crmImportJobs").insertOne(job, { session });
        return job;
      },
      (saved) =>
        actorAudit(req, "CRM_IMPORT_CREATED", "CRM_IMPORT_JOB", saved.id, {
          metadata: { rowCount: saved.rowCount, fileDigest: saved.fileDigest },
        }),
    );

    const { dataRows: _omitted, ...publicJob } = job;
    return { job: publicJob };
  }

  async function getImportJob(req, jobId) {
    if (!crmAccess.validResourceId(jobId)) throw httpError(404, "NOT_FOUND", "Import job not found.");
    const job = await col("crmImportJobs").findOne(
      { firmId: req.tenant.firmId, id: jobId },
      { projection: { _id: 0, dataRows: 0 } },
    );
    if (!job) throw httpError(404, "NOT_FOUND", "Import job not found.");
    if (!crmAccess.isAdmin(req) && job.initiatedBy !== req.user.id) {
      throw httpError(404, "NOT_FOUND", "Import job not found.");
    }
    return { job };
  }

  async function previewImportJob(req, jobId, body = {}) {
    if (!crmAccess.validResourceId(jobId)) throw httpError(404, "NOT_FOUND", "Import job not found.");
    const firmId = req.tenant.firmId;
    const job = await col("crmImportJobs").findOne({ firmId, id: jobId }, { projection: { _id: 0 } });
    if (!job || (!crmAccess.isAdmin(req) && job.initiatedBy !== req.user.id)) {
      throw httpError(404, "NOT_FOUND", "Import job not found.");
    }

    const mapping = inferColumnMapping(job.headers, body.mapping);
    const clientScope = await crmAccess.clientScopeFilter(req);
    const existingClients = await col("crmClients")
      .find({ ...clientScope, archivedAt: null }, { projection: { _id: 0 } })
      .toArray();

    // Pure preview: zero writes to crm_clients
    const evaluated = evaluateImportRows({
      headers: job.headers,
      dataRows: job.dataRows,
      mapping,
      existingClients,
    });
    const now = new Date().toISOString();
    await col("crmImportJobs").updateOne(
      { firmId, id: jobId },
      {
        $set: {
          status: "PREVIEWED",
          mapping,
          summary: evaluated.summary,
          rows: evaluated.rows,
          updatedAt: now,
        },
        $inc: { version: 1 },
      },
    );

    const { dataRows: _omitted, ...rest } = job;
    return {
      job: {
        ...rest,
        status: "PREVIEWED",
        mapping,
        summary: evaluated.summary,
        rows: evaluated.rows,
        updatedAt: now,
        version: job.version + 1,
      },
    };
  }

  async function commitImportJob(req, jobId, body = {}) {
    if (!crmAccess.validResourceId(jobId)) throw httpError(404, "NOT_FOUND", "Import job not found.");
    const firmId = req.tenant.firmId;
    const resolutions = body.resolutions && typeof body.resolutions === "object" ? body.resolutions : {};
    const now = new Date().toISOString();

    return withMutation(
      async (session) => {
        const job = await col("crmImportJobs").findOne({ firmId, id: jobId }, { session, projection: { _id: 0 } });
        if (!job || (!crmAccess.isAdmin(req) && job.initiatedBy !== req.user.id)) {
          throw httpError(404, "NOT_FOUND", "Import job not found.");
        }
        if (job.status === "COMMITTED") {
          return {
            job: { ...job, dataRows: undefined },
            ...(job.commitCounts || { createdCount: 0, skippedCount: 0, updatedCount: 0, errorCount: 0 }),
          };
        }

        let rowsToCommit = job.rows;
        let summary = job.summary;
        if (!Array.isArray(rowsToCommit) || rowsToCommit.length === 0) {
          const clientScope = await crmAccess.clientScopeFilter(req, session);
          const existingClients = await col("crmClients")
            .find({ ...clientScope, archivedAt: null }, { session, projection: { _id: 0 } })
            .toArray();
          const evaluated = evaluateImportRows({
            headers: job.headers,
            dataRows: job.dataRows,
            mapping: job.mapping,
            existingClients,
          });
          rowsToCommit = evaluated.rows;
          summary = evaluated.summary;
        }

        let createdCount = 0;
        let skippedCount = 0;
        let updatedCount = 0;
        let errorCount = 0;

        for (const row of rowsToCommit) {
          if (row.errors && row.errors.length > 0) {
            errorCount++;
            continue;
          }
          const action = String(resolutions[row.rowId] || row.suggestedAction || "CREATE").toUpperCase();
          if (!["CREATE", "SKIP", "UPDATE"].includes(action)) {
            throw httpError(400, "VALIDATION_ERROR", `Invalid import resolution '${action}' for ${row.rowId}.`);
          }
          if (action === "SKIP") {
            skippedCount++;
            continue;
          }
          if (action === "UPDATE" && Array.isArray(row.duplicateCandidates) && row.duplicateCandidates.length > 0) {
            const targetId = row.duplicateCandidates[0].id;
            await crmAccess.assertClientAccess(req, targetId, { session });
            const n = row.normalized;
            await col("crmClients").updateOne(
              { firmId, id: targetId },
              {
                $set: {
                  displayName: n.displayName,
                  normalizedName: normalizeName(n.displayName),
                  ...(n.phone ? { phone: n.phone, normalizedPhone: normalizePhone(n.phone) } : {}),
                  ...(n.email ? { email: n.email, normalizedEmail: normalizeEmail(n.email) } : {}),
                  ...(n.city ? { city: n.city } : {}),
                  ...(n.segment ? { segment: n.segment } : {}),
                  ...(n.notes ? { notes: n.notes } : {}),
                  updatedAt: now,
                },
                $inc: { version: 1 },
              },
              { session },
            );
            updatedCount++;
            continue;
          }

          // CREATE
          const n = row.normalized;
          const newClient = {
            id: newId(),
            firmId,
            displayName: n.displayName,
            normalizedName: normalizeName(n.displayName),
            phone: n.phone || null,
            normalizedPhone: normalizePhone(n.phone || ""),
            email: n.email || null,
            normalizedEmail: normalizeEmail(n.email || ""),
            city: n.city || null,
            segment: n.segment || null,
            tags: n.tags || [],
            lifecycleStatus: n.lifecycleStatus || "LEAD",
            priority: n.priority || "MEDIUM",
            preferredChannel: n.preferredChannel || "CALL",
            preferredContactTime: n.preferredContactTime || null,
            contactConsent: n.contactConsent !== undefined ? Boolean(n.contactConsent) : true,
            lastContactAt: null,
            ownerId: req.user.id,
            externalRef: n.externalRef || null,
            notes: n.notes || "",
            archivedAt: null,
            archivedBy: null,
            archiveReason: null,
            importJobId: job.id,
            createdAt: now,
            updatedAt: now,
            version: 1,
          };
          await col("crmClients").insertOne(newClient, { session });
          createdCount++;
        }

        const commitCounts = { createdCount, skippedCount, updatedCount, errorCount };
        await col("crmImportJobs").updateOne(
          { firmId, id: jobId, version: job.version },
          {
            $set: {
              status: "COMMITTED",
              summary,
              rows: rowsToCommit,
              commitCounts,
              committedAt: now,
              updatedAt: now,
            },
            $inc: { version: 1 },
          },
          { session },
        );

        const { dataRows: _omitted, ...rest } = job;
        return {
          job: {
            ...rest,
            status: "COMMITTED",
            summary,
            rows: rowsToCommit,
            commitCounts,
            committedAt: now,
            updatedAt: now,
            version: job.version + 1,
          },
          ...commitCounts,
        };
      },
      (res) =>
        actorAudit(req, "CRM_IMPORT_COMMITTED", "CRM_IMPORT_JOB", jobId, {
          metadata: {
            createdCount: res.createdCount,
            skippedCount: res.skippedCount,
            updatedCount: res.updatedCount,
            errorCount: res.errorCount,
          },
        }),
    );
  }

  async function getWorkloadReport(req) {
    const firmId = req.tenant.firmId;
    const settings = await readWorkspaceSettings(firmId, req.firm);
    const today = todayInTimezone(settings.timezone || TIMEZONE_DEFAULT);
    const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const scope = await crmAccess.childScopeFilter(req);

    const [openTasks, completedLast7Days] = await Promise.all([
      col("crmTasks")
        .find({ ...scope, status: { $in: PENDING_TASK_STATUSES } }, { projection: { _id: 0 } })
        .toArray(),
      col("crmTasks").countDocuments({
        ...scope,
        status: "DONE",
        completedAt: { $gte: sevenDaysAgoIso },
      }),
    ]);

    let overdue = 0;
    let dueToday = 0;
    let snoozed = 0;
    const ownerMap = new Map();

    for (const t of openTasks) {
      if (t.status === "SNOOZED") snoozed++;
      else if (t.dueDate < today) overdue++;
      else if (t.dueDate === today) dueToday++;

      const entry = ownerMap.get(t.ownerId) || { ownerId: t.ownerId, open: 0, overdue: 0, dueToday: 0, snoozed: 0 };
      entry.open++;
      if (t.status === "SNOOZED") entry.snoozed++;
      else if (t.dueDate < today) entry.overdue++;
      else if (t.dueDate === today) entry.dueToday++;
      ownerMap.set(t.ownerId, entry);
    }

    return {
      asOf: new Date().toISOString(),
      totalOpen: openTasks.length,
      overdue,
      dueToday,
      snoozed,
      completedLast7Days,
      byOwner: [...ownerMap.values()],
    };
  }

  async function getPipelineReport(req) {
    const scope = await crmAccess.childScopeFilter(req);
    const [cases, opps] = await Promise.all([
      col("crmOnboardingCases").find(scope, { projection: { _id: 0, stage: 1 } }).toArray(),
      col("crmOpportunities").find(scope, { projection: { _id: 0, stage: 1, indicatedAmount: 1 } }).toArray(),
    ]);

    const onboardingByStage = Object.fromEntries(ONBOARDING_STAGES.map((s) => [s, 0]));
    for (const c of cases) {
      onboardingByStage[c.stage] = (onboardingByStage[c.stage] || 0) + 1;
    }

    const opportunitiesByStage = Object.fromEntries(OPPORTUNITY_STAGES.map((s) => [s, 0]));
    const amounts = [];
    for (const o of opps) {
      opportunitiesByStage[o.stage] = (opportunitiesByStage[o.stage] || 0) + 1;
      if (o.indicatedAmount && isValidDecimalMoney(o.indicatedAmount)) {
        amounts.push(o.indicatedAmount);
      }
    }

    return {
      onboardingByStage,
      opportunitiesByStage,
      totalIndicatedAmountInr: sumDecimalStrings(amounts),
    };
  }

  async function getMaturitiesReport(req, query = {}) {
    return listFinancialEvents(req, query);
  }

  async function createExport(req, body = {}) {
    const kind = String(body.kind || "").toUpperCase();
    const firmId = req.tenant.firmId;
    const clientScope = await crmAccess.clientScopeFilter(req);
    const clients = await col("crmClients").find(clientScope, { projection: { _id: 0 } }).toArray();
    const clientMap = new Map(clients.map((c) => [c.id, c]));
    const clientIds = [...clientMap.keys()];

    let rows = [];
    if (kind === "CLIENTS") {
      rows = clients;
    } else if (kind === "TASKS") {
      const tasks = clientIds.length
        ? await col("crmTasks").find({ firmId, clientId: { $in: clientIds } }, { projection: { _id: 0 } }).toArray()
        : [];
      rows = tasks.map((t) => ({ ...t, clientDisplayName: clientMap.get(t.clientId)?.displayName || "" }));
    } else if (kind === "OPPORTUNITIES") {
      const opps = clientIds.length
        ? await col("crmOpportunities").find({ firmId, clientId: { $in: clientIds } }, { projection: { _id: 0 } }).toArray()
        : [];
      rows = opps.map((o) => ({ ...o, clientDisplayName: clientMap.get(o.clientId)?.displayName || "" }));
    } else if (kind === "MATURITIES") {
      const events = clientIds.length
        ? await col("crmFinancialEvents").find({ firmId, clientId: { $in: clientIds } }, { projection: { _id: 0 } }).toArray()
        : [];
      rows = events.map((e) => ({ ...e, clientDisplayName: clientMap.get(e.clientId)?.displayName || "" }));
    } else {
      throw httpError(400, "VALIDATION_ERROR", "kind must be CLIENTS, TASKS, OPPORTUNITIES, or MATURITIES.");
    }

    const exported = buildCsvExport(kind, rows);
    if (auditLogger) {
      await auditLogger.log(
        actorAudit(req, "CRM_DATA_EXPORTED", "CRM_EXPORT", kind, {
          metadata: { kind, rowCount: exported.rowCount },
        }),
      );
    }
    return exported;
  }

const SENSITIVE_AUDIT_KEYS = new Set([
  "phone",
  "normalizedPhone",
  "clientPhone",
  "email",
  "normalizedEmail",
  "clientEmail",
  "notes",
  "note",
  "sourceNote",
  "password",
  "passwordHash",
  "passwordSalt",
  "googleId",
  "token",
  "accessToken",
  "refreshToken",
  "csrfToken",
  "secret",
  "pan",
  "aadhaar",
  "taxId",
  "address",
]);

function redactAuditValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 8) return "[REDACTED_DEPTH]";
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_AUDIT_KEYS.has(k)) {
        out[k] = v !== null && v !== undefined && v !== "" ? "[REDACTED]" : v === "" ? "" : null;
      } else {
        out[k] = redactAuditValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

  async function getAuditLogs(req, query = {}) {
    if (!auditLogger) return { items: [] };
    const firmId = req.tenant.firmId;
    const limit = parseLimit(query.limit, 50, 200);
    const clientId =
      query.clientId !== undefined && query.clientId !== null && String(query.clientId).trim() !== ""
        ? String(query.clientId).trim()
        : null;
    if (clientId) {
      await crmAccess.assertClientAccess(req, clientId);
    }
    const action =
      query.action !== undefined && query.action !== null && String(query.action).trim() !== ""
        ? String(query.action).trim()
        : null;
    const entityType = query.entityType ? String(query.entityType).trim().toUpperCase() : null;
    const entityId = query.entityId ? String(query.entityId).trim() : null;

    let rawItems = [];
    if (auditLogger.auditCollection) {
      const filter = { firmId: String(firmId) };
      if (entityType) filter.entityType = entityType;
      if (entityId) filter.entityId = entityId;
      if (action) filter.action = action;
      if (clientId) {
        filter.$or = [
          { "metadata.clientId": clientId },
          { entityType: "CRM_CLIENT", entityId: clientId },
        ];
      } else if (!crmAccess.isAdmin(req)) {
        const accessibleIds = await crmAccess.listAccessibleClientIds(req);
        filter["metadata.clientId"] = { $in: accessibleIds };
      }
      rawItems = await auditLogger.auditCollection
        .find(filter, { projection: { _id: 0 } })
        .sort({ timestamp: -1, id: -1 })
        .limit(limit)
        .toArray();
    } else {
      const opts = { limit: action ? 200 : limit, requireStorage: false };
      if (entityType) opts.entityType = entityType;
      if (entityId) opts.entityId = entityId;
      if (clientId) opts.clientId = clientId;
      else if (!crmAccess.isAdmin(req)) {
        opts.clientIds = await crmAccess.listAccessibleClientIds(req);
      }
      rawItems = await auditLogger.getEvents(firmId, opts);
      if (action) {
        rawItems = rawItems.filter((ev) => ev.action === action).slice(0, limit);
      }
    }

    const items = rawItems.map((ev) => {
      const { _id: _omit, ...rest } = ev;
      return {
        ...rest,
        beforeSnapshot: redactAuditValue(rest.beforeSnapshot),
        afterSnapshot: redactAuditValue(rest.afterSnapshot),
        metadata: redactAuditValue(rest.metadata),
      };
    });
    return { items };
  }

  return {
    runIdempotent,
    readWorkspaceSettings,
    updateWorkspaceSettings,
    listClients,
    createClient,
    getClientDetail,
    updateClient,
    archiveClient,
    restoreClient,
    getClientTimeline,
    logInteraction,
    getToday,
    getCalendar,
    listTasks,
    getTask,
    createTask,
    transitionTask,
    createOnboardingCase,
    listOnboardingCases,
    updateOnboardingStep,
    transitionOnboardingCase,
    listOpportunities,
    createOpportunity,
    updateOpportunity,
    transitionOpportunity,
    listFinancialEvents,
    createFinancialEvent,
    updateFinancialEvent,
    cancelFinancialEvent,
    createImportJob,
    getImportJob,
    previewImportJob,
    commitImportJob,
    getWorkloadReport,
    getPipelineReport,
    getMaturitiesReport,
    createExport,
    getAuditLogs,
  };
}

module.exports = { createCrmService, httpError };
