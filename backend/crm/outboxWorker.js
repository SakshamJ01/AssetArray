const { randomUUID } = require("node:crypto");

const DEFAULT_SWEEP_INTERVAL_MS = 30_000;
const DEFAULT_LEASE_MS = 30_000;
const MAX_ATTEMPTS = 5;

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

module.exports = { createOutboxWorker };
