const { randomUUID } = require("node:crypto");
const {
  TIMEZONE_DEFAULT,
  PENDING_TASK_STATUSES,
  FINANCIAL_EVENT_TYPES,
  FINANCIAL_EVENT_STATUSES,
  newId,
  isValidDateStr,
  isValidTimezone,
  hasDemoOrTestProvenance,
  computeFinancialEventReminders,
} = require("./crmModels");

const DEFAULT_SWEEP_INTERVAL_MS = 30_000;
const DEFAULT_LEASE_MS = 30_000;
const MAX_ATTEMPTS = 5;
const PORTFOLIO_EVENT_TOPIC = "portfolio.event.changed.v1";
const CRM_INTEGRATION_CONSUMER_ID = "crm-integration";

function consumerError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

async function readSettingsForFirm(dbManager, firmId, session) {
  const settingsCol = dbManager.getCollection("crmWorkspaceSettings");
  const existing = settingsCol
    ? await settingsCol.findOne({ firmId }, { session, projection: { _id: 0 } })
    : null;
  if (existing) return existing;
  const firmsCol = dbManager.getCollection("firms");
  const firm = firmsCol ? await firmsCol.findOne({ id: firmId }, { session, projection: { _id: 0, name: 1 } }) : null;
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

async function reconcileLinkedPortfolioEvent({
  dbManager,
  link,
  crmClient,
  eventPayload,
  settings,
  actorUserId,
  nowIso,
  session,
}) {
  const firmId = link.firmId;
  const provenance =
    typeof eventPayload.provenance === "string" && eventPayload.provenance.trim()
      ? eventPayload.provenance.trim().slice(0, 60)
      : "ADVISER_VERIFIED";

  if (process.env.NODE_ENV === "production" && hasDemoOrTestProvenance(provenance)) {
    throw consumerError(422, "UNTRUSTED_PROVENANCE", "Demo or test provenance events are rejected in production.");
  }

  if (!Array.isArray(link.scopes) || !link.scopes.includes("EVENT_DATES")) {
    return { applied: false, reason: "SCOPE_NOT_GRANTED", tasks: [] };
  }

  const eventsCol = dbManager.getCollection("crmFinancialEvents");
  const tasksCol = dbManager.getCollection("crmTasks");
  if (!eventsCol || !tasksCol) {
    throw consumerError(503, "DB_UNAVAILABLE", "CRM event storage is unavailable.");
  }

  const sourceEventId = String(eventPayload.sourceEventId || "").trim();
  const sourceRevision = Number(eventPayload.sourceRevision);
  const status = String(eventPayload.status || "").toUpperCase();
  const kind = eventPayload.kind ? String(eventPayload.kind).toUpperCase() : null;
  const eventDate = eventPayload.eventDate;
  const requestedTz = eventPayload.dateTimezone || eventPayload.timezone;
  const timezone = requestedTz && isValidTimezone(requestedTz) ? String(requestedTz).trim() : (settings?.timezone || TIMEZONE_DEFAULT);

  const currentEvent = await eventsCol.findOne(
    { firmId, linkId: link.id, sourceEventId },
    { session, projection: { _id: 0 } },
  );

  if (currentEvent && Number(currentEvent.sourceRevision || 0) >= sourceRevision) {
    return { applied: false, reason: "STALE_REVISION", event: currentEvent, tasks: [] };
  }

  if (!currentEvent && status === "CANCELLED") {
    return { applied: false, reason: "CANCEL_UNKNOWN_EVENT", tasks: [] };
  }

  const hasMinimalLabels = link.scopes.includes("MINIMAL_LABELS");
  const instrumentLabel =
    hasMinimalLabels && typeof eventPayload.instrumentLabel === "string" && eventPayload.instrumentLabel.trim()
      ? eventPayload.instrumentLabel.trim().slice(0, 160)
      : null;

  const leadDays =
    Array.isArray(currentEvent?.leadDays) && currentEvent.leadDays.length > 0
      ? currentEvent.leadDays
      : Array.isArray(eventPayload.reminderOffsets) && eventPayload.reminderOffsets.length > 0
      ? eventPayload.reminderOffsets
      : settings?.defaultLeadDays || [7, 1];

  let upsertedEvent;
  if (currentEvent) {
    const patch = {
      type: kind || currentEvent.type,
      instrumentLabel,
      eventDate: eventDate || currentEvent.eventDate,
      timezone: requestedTz ? timezone : currentEvent.timezone,
      status,
      sourceRevision,
      sourceAsOf: eventPayload.sourceAsOf || eventPayload.occurredAt || nowIso,
      provenance,
      updatedAt: nowIso,
    };
    await eventsCol.updateOne(
      { firmId, id: currentEvent.id },
      { $set: patch, $inc: { version: 1 } },
      session ? { session } : undefined,
    );
    upsertedEvent = {
      ...currentEvent,
      ...patch,
      version: (currentEvent.version || 1) + 1,
    };
  } else {
    upsertedEvent = {
      id: newId(),
      firmId,
      clientId: link.crmClientId,
      type: kind,
      instrumentLabel,
      eventDate,
      timezone,
      leadDays,
      origin: "ASSETARRAY_LINKED",
      linkId: link.id,
      portfolioId: link.portfolioId,
      wealthClientId: link.wealthClientId,
      sourceEventId,
      sourceRevision,
      sourceAsOf: eventPayload.sourceAsOf || eventPayload.occurredAt || nowIso,
      provenance,
      sourceNote: "",
      status,
      suppressedByAdviser: false,
      ownerId: crmClient?.ownerId || link.linkedBy || actorUserId || "system",
      createdAt: nowIso,
      updatedAt: nowIso,
      version: 1,
    };
    await eventsCol.insertOne(upsertedEvent, session ? { session } : undefined);
  }

  const desiredSpecs = computeFinancialEventReminders({ firmId, event: upsertedEvent, settings });
  const desiredByKey = new Map(desiredSpecs.map((spec) => [spec.generationKey, spec]));

  const taskQuery =
    desiredByKey.size > 0
      ? {
          firmId,
          $or: [
            { sourceEventId: upsertedEvent.id, source: "FINANCIAL_EVENT" },
            { generationKey: { $in: [...desiredByKey.keys()] } },
          ],
        }
      : { firmId, sourceEventId: upsertedEvent.id, source: "FINANCIAL_EVENT" };

  const existingTasks = await tasksCol
    .find(taskQuery, { session, projection: { _id: 0 } })
    .toArray();

  const activeTasks = [];
  for (const task of existingTasks) {
    if (task.source !== "FINANCIAL_EVENT" || task.origin === "MANUAL") {
      continue;
    }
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
          updatedAt: nowIso,
          ...(task.status === "CANCELLED" ? { status: "OPEN", sourceCancelled: false } : {}),
        };
        const updateOp = {
          $set: updateFields,
          $inc: { version: 1 },
          ...(task.status === "CANCELLED" ? { $unset: { cancelledReason: "" } } : {}),
        };
        await tasksCol.updateOne(
          { firmId, id: task.id },
          updateOp,
          session ? { session } : undefined,
        );
        activeTasks.push({ ...task, ...updateFields, version: (task.version || 1) + 1 });
      }
    } else if (isPending) {
      await tasksCol.updateOne(
        { firmId, id: task.id },
        {
          $set: {
            status: "CANCELLED",
            cancelledReason:
              upsertedEvent.status === "CANCELLED"
                ? "Source portfolio event cancelled"
                : "Financial event schedule changed",
            sourceCancelled: true,
            updatedAt: nowIso,
          },
          $inc: { version: 1 },
        },
        session ? { session } : undefined,
      );
    }
  }

  for (const spec of desiredByKey.values()) {
    const newTask = {
      id: newId(),
      firmId,
      clientId: upsertedEvent.clientId,
      title: spec.title,
      description: spec.description,
      type: spec.type,
      priority: spec.priority,
      dueDate: spec.dueDate,
      timezone: upsertedEvent.timezone,
      status: "OPEN",
      ownerId: crmClient?.ownerId || link.linkedBy || actorUserId || "system",
      source: "FINANCIAL_EVENT",
      origin: "ASSETARRAY_LINKED",
      sourceEventId: upsertedEvent.id,
      linkId: link.id,
      generationKey: spec.generationKey,
      createdAt: nowIso,
      updatedAt: nowIso,
      version: 1,
    };
    await tasksCol.insertOne(newTask, session ? { session } : undefined);
    activeTasks.push(newTask);
  }

  return { applied: true, event: upsertedEvent, tasks: activeTasks };
}

async function applyIncomingPortfolioEvent(event, context = {}) {
  const { dbManager, auditedCommit, auditLogger, processedCol: providedProcessedCol, nowIso = new Date().toISOString() } = context;
  if (!dbManager) {
    throw consumerError(503, "DB_UNAVAILABLE", "Database manager is required.");
  }

  const payload = event?.payload && typeof event.payload === "object" ? event.payload : event;
  const eventId = event?.eventId || payload?.eventId;

  if (process.env.NODE_ENV === "production" && hasDemoOrTestProvenance(payload?.provenance)) {
    throw consumerError(422, "UNTRUSTED_PROVENANCE", "Demo or test provenance events are rejected in production.");
  }

  const firmId = payload?.firmId || event?.firmId;
  const wealthClientId = payload?.wealthClientId;
  const portfolioId = payload?.portfolioId;
  const sourceEventId = payload?.sourceEventId;
  const sourceRevision = payload?.sourceRevision;
  const status = typeof payload?.status === "string" ? payload.status.trim().toUpperCase() : "";
  const kind = payload?.kind ? String(payload.kind).trim().toUpperCase() : null;
  const eventDate = payload?.eventDate;
  const dateTimezone = payload?.dateTimezone || payload?.timezone || TIMEZONE_DEFAULT;

  if (
    typeof eventId !== "string" ||
    !eventId.trim() ||
    typeof firmId !== "string" ||
    !firmId.trim() ||
    typeof wealthClientId !== "string" ||
    !wealthClientId.trim() ||
    typeof portfolioId !== "string" ||
    !portfolioId.trim() ||
    typeof sourceEventId !== "string" ||
    !sourceEventId.trim() ||
    !Number.isSafeInteger(sourceRevision) ||
    sourceRevision < 1 ||
    !FINANCIAL_EVENT_STATUSES.includes(status)
  ) {
    throw consumerError(422, "VALIDATION_ERROR", "Malformed portfolio event payload.");
  }

  if (status !== "CANCELLED") {
    if (!FINANCIAL_EVENT_TYPES.includes(kind) || !isValidDateStr(eventDate) || !isValidTimezone(dateTimezone)) {
      throw consumerError(422, "VALIDATION_ERROR", "Invalid portfolio event kind, date, or timezone.");
    }
  } else {
    if (kind !== null && !FINANCIAL_EVENT_TYPES.includes(kind)) {
      throw consumerError(422, "VALIDATION_ERROR", "Invalid portfolio event kind.");
    }
    if (eventDate !== undefined && !isValidDateStr(eventDate)) {
      throw consumerError(422, "VALIDATION_ERROR", "Invalid portfolio event date.");
    }
  }

  const processedCol = providedProcessedCol || dbManager.getCollection("crmProcessedEvents");
  if (processedCol) {
    const existingProcessed = await processedCol.findOne({
      consumerId: CRM_INTEGRATION_CONSUMER_ID,
      eventId,
    });
    if (existingProcessed) {
      return { skipped: true, reason: "DUPLICATE_EVENT" };
    }
  }

  const firmsCol = dbManager.getCollection("firms");
  const linksCol = dbManager.getCollection("crmPortfolioLinks");
  const crmClientsCol = dbManager.getCollection("crmClients");
  if (!firmsCol || !linksCol || !crmClientsCol) {
    throw consumerError(503, "DB_UNAVAILABLE", "CRM integration storage is unavailable.");
  }

  const runCommit = async (session) => {
    if (processedCol) {
      const dup = await processedCol.findOne(
        { consumerId: CRM_INTEGRATION_CONSUMER_ID, eventId },
        session ? { session } : undefined,
      );
      if (dup) {
        return false;
      }
    }

    const firm = await firmsCol.findOne({ id: firmId }, session ? { session } : undefined);
    if (!firm || firm.status !== "ACTIVE") {
      if (processedCol) {
        try {
          await processedCol.insertOne(
            { consumerId: CRM_INTEGRATION_CONSUMER_ID, eventId, firmId, outcome: "FIRM_INACTIVE", receivedAt: nowIso },
            session ? { session } : undefined,
          );
        } catch (err) {
          if (err?.code !== 11000) throw err;
        }
      }
      return { skipped: true, reason: "FIRM_INACTIVE", appliedCount: 0 };
    }

    const activeLinks = await linksCol
      .find(
        {
          firmId,
          wealthClientId,
          portfolioId,
          status: { $in: ["ACTIVE", "PENDING_SYNC", "STALE"] },
        },
        { session, projection: { _id: 0 } },
      )
      .toArray();

    if (activeLinks.length === 0) {
      if (processedCol) {
        try {
          await processedCol.insertOne(
            { consumerId: CRM_INTEGRATION_CONSUMER_ID, eventId, firmId, outcome: "NO_ACTIVE_LINK", receivedAt: nowIso },
            session ? { session } : undefined,
          );
        } catch (err) {
          if (err?.code !== 11000) throw err;
        }
      }
      return { skipped: true, reason: "NO_ACTIVE_LINK", appliedCount: 0 };
    }

    const settings = await readSettingsForFirm(dbManager, firmId, session);
    let appliedCount = 0;
    let firstClientId = null;
    const appliedLinkIds = [];

    for (const link of activeLinks) {
      const crmClient = await crmClientsCol.findOne(
        { firmId, id: link.crmClientId },
        { session, projection: { _id: 0 } },
      );
      if (!crmClient || crmClient.archivedAt != null) {
        continue;
      }
      const res = await reconcileLinkedPortfolioEvent({
        dbManager,
        link,
        crmClient,
        eventPayload: payload,
        settings,
        actorUserId: link.linkedBy || crmClient.ownerId || "system_outbox_worker",
        nowIso,
        session,
      });

      await linksCol.updateOne(
        { firmId, id: link.id },
        {
          $set: {
            lastSyncedAt: nowIso,
            lastError: null,
            updatedAt: nowIso,
            ...(link.status !== "ACTIVE" ? { status: "ACTIVE" } : {}),
          },
          ...(link.status !== "ACTIVE" ? { $inc: { version: 1 } } : {}),
        },
        session ? { session } : undefined,
      );

      if (res.applied) {
        appliedCount++;
        appliedLinkIds.push(link.id);
        if (!firstClientId) firstClientId = link.crmClientId;
      }
    }

    const outcomeLabel = appliedCount > 0 ? "APPLIED" : "IGNORED";
    if (processedCol) {
      try {
        await processedCol.insertOne(
          { consumerId: CRM_INTEGRATION_CONSUMER_ID, eventId, firmId, outcome: outcomeLabel, receivedAt: nowIso },
          session ? { session } : undefined,
        );
      } catch (err) {
        if (err?.code === 11000) return false;
        throw err;
      }
    }

    return {
      skipped: appliedCount === 0,
      reason: appliedCount === 0 ? "IGNORED" : null,
      appliedCount,
      appliedLinkIds,
      firstClientId,
    };
  };

  const describeAudit = (res) => ({
    firmId,
    actorId: "system_outbox_worker",
    actorUsername: "system",
    actorRole: "SYSTEM",
    action: res.appliedCount > 0 ? "CRM_PORTFOLIO_EVENT_SYNCED" : "CRM_PORTFOLIO_EVENT_SKIPPED",
    entityType: "CRM_FINANCIAL_EVENT",
    entityId: eventId,
    metadata: {
      clientId: res.firstClientId || undefined,
      portfolioId,
      sourceEventId,
      sourceRevision,
      appliedCount: res.appliedCount,
      reason: res.reason || null,
    },
  });

  if (dbManager.supportsTransactions && auditedCommit) {
    const out = await auditedCommit(runCommit, describeAudit);
    return out === false ? { skipped: true, reason: "DUPLICATE_EVENT" } : out;
  }

  const out = await runCommit(null);
  if (out === false) {
    return { skipped: true, reason: "DUPLICATE_EVENT" };
  }
  if (out && auditLogger) {
    await auditLogger.log(describeAudit(out));
  }
  return out;
}

function createOutboxWorker({ dbManager, auditedCommit, auditLogger, logger = console }) {
  const consumers = new Map();
  let timer = null;
  let running = false;

  function registerConsumer(topic, handler) {
    if (typeof topic !== "string" || !topic.trim() || typeof handler !== "function") {
      throw new Error("registerConsumer requires a topic string and handler function.");
    }
    consumers.set(topic.trim(), handler);
  }

  async function wakeSnoozedTasks(nowIso) {
    const tasksCol = dbManager.getCollection("crmTasks");
    if (!tasksCol) return { wokenCount: 0 };

    const dueTasks = await tasksCol
      .find({ status: "SNOOZED", snoozedUntil: { $lte: nowIso } })
      .limit(100)
      .toArray();

    let wokenCount = 0;
    for (const task of dueTasks) {
      const eventMeta = {
        firmId: task.firmId,
        actorId: "system_outbox_worker",
        actorUsername: "system",
        actorRole: "SYSTEM",
        action: "TASK_SNOOZE_WOKEN",
        entityType: "CRM_TASK",
        entityId: task.id,
        beforeSnapshot: { status: task.status, snoozedUntil: task.snoozedUntil, version: task.version },
        afterSnapshot: { status: "OPEN", snoozedUntil: null, version: task.version + 1 },
        metadata: { clientId: task.clientId, wokenAt: nowIso },
      };

      const applyWake = async (session) => {
        const result = await tasksCol.updateOne(
          { firmId: task.firmId, id: task.id, status: "SNOOZED", version: task.version },
          {
            $set: { status: "OPEN", updatedAt: nowIso },
            $unset: { snoozedUntil: "" },
            $inc: { version: 1 },
          },
          session ? { session } : undefined,
        );
        return result.modifiedCount === 1;
      };

      let woke = false;
      if (dbManager.supportsTransactions && auditedCommit) {
        woke = Boolean(await auditedCommit(applyWake, () => eventMeta));
      } else {
        woke = await applyWake(null);
        if (woke && auditLogger) {
          await auditLogger.log(eventMeta);
        }
      }
      if (woke) wokenCount++;
    }
    return { wokenCount };
  }

  async function dispatchOutboxEvents(nowIso) {
    if (consumers.size === 0) return { processedCount: 0, deadLetterCount: 0 };
    const outboxCol = dbManager.getCollection("crmOutboxEvents");
    const processedCol = dbManager.getCollection("crmProcessedEvents");
    if (!outboxCol) return { processedCount: 0, deadLetterCount: 0 };

    const topics = [...consumers.keys()];
    const leaseUntil = new Date(Date.parse(nowIso) + DEFAULT_LEASE_MS).toISOString();
    let processedCount = 0;
    let deadLetterCount = 0;

    for (let i = 0; i < 50; i++) {
      const leased = await outboxCol.findOneAndUpdate(
        {
          topic: { $in: topics },
          $or: [
            { state: "PENDING", availableAt: { $lte: nowIso } },
            { state: "LEASED", leaseUntil: { $lte: nowIso } },
          ],
        },
        {
          $set: { state: "LEASED", leaseUntil, leaseOwner: randomUUID() },
          $inc: { attempts: 1 },
        },
        { sort: { availableAt: 1 }, returnDocument: "after" },
      );

      const event = leased?.value !== undefined ? leased.value : leased;
      if (!event) break;

      const handler = consumers.get(event.topic);
      if (!handler) continue;

      try {
        await handler(event, { dbManager, auditedCommit, auditLogger, processedCol, nowIso });
        await outboxCol.updateOne(
          { eventId: event.eventId },
          { $set: { state: "PROCESSED", processedAt: new Date().toISOString() }, $unset: { leaseUntil: "", lastError: "" } },
        );
        processedCount++;
      } catch (err) {
        const attempts = Number(event.attempts || 1);
        const dead = err?.status === 422 || attempts >= MAX_ATTEMPTS;
        const backoffMs = Math.min(60_000, 1000 * Math.pow(2, attempts));
        const nextAvailable = new Date(Date.now() + backoffMs).toISOString();
        await outboxCol.updateOne(
          { eventId: event.eventId },
          {
            $set: {
              state: dead ? "DEAD_LETTER" : "PENDING",
              lastError: String(err?.message || "Consumer error").slice(0, 500),
              availableAt: dead ? event.availableAt : nextAvailable,
            },
            $unset: { leaseUntil: "" },
          },
        );
        if (dead) deadLetterCount++;
      }
    }

    return { processedCount, deadLetterCount };
  }

  async function runSweep(nowIso = new Date().toISOString()) {
    if (running) return { skipped: true };
    running = true;
    try {
      const wakeResult = await wakeSnoozedTasks(nowIso);
      const outboxResult = await dispatchOutboxEvents(nowIso);
      return { skipped: false, ...wakeResult, ...outboxResult };
    } catch (err) {
      logger?.warn?.(`[CRM OutboxWorker] Sweep error: ${err?.message || err}`);
      return { skipped: false, error: err?.message || "Sweep failed" };
    } finally {
      running = false;
    }
  }

  function start(intervalMs = DEFAULT_SWEEP_INTERVAL_MS) {
    if (timer) return;
    timer = setInterval(() => {
      runSweep().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    registerConsumer,
    runSweep,
    start,
    stop,
  };
}

module.exports = {
  createOutboxWorker,
  PORTFOLIO_EVENT_TOPIC,
  CRM_INTEGRATION_CONSUMER_ID,
  applyIncomingPortfolioEvent,
  reconcileLinkedPortfolioEvent,
};
