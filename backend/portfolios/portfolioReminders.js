const { createHash } = require("node:crypto");

const SOURCE = "PORTFOLIO_DATE";
const generatedPrefix = "task_pe_";
const pendingStatuses = ["OPEN", "IN_PROGRESS", "SNOOZED", "BLOCKED"];
const allowedOffsets = [0, 1, 3, 7, 14, 30];

function normalizeReminderOffsets(value) {
  if (!Array.isArray(value) || value.length > allowedOffsets.length ||
      value.some(offset => !allowedOffsets.includes(offset)) || new Set(value).size !== value.length) {
    throw Object.assign(new Error("Choose distinct reminder days from the supported options."), { status: 400 });
  }
  return [...value].sort((a, b) => a - b);
}

function reminderDueOn(eventDate, offset) {
  const date = new Date(eventDate + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

async function syncPortfolioReminders(tasks, event, session) {
  const scope = { tenantId: event.firmId, clientId: event.wealthClientId, source: SOURCE, sourceEntityId: event.eventId };
  const desired = new Set(event.status === "CONFIRMED" ? event.reminderOffsets : []);
  const existing = await tasks.find(scope, { session }).toArray();
  for (const task of existing) {
    const offset = task.reminderOffsetDays;
    const enabled = desired.delete(offset);
    const pending = pendingStatuses.includes(task.status);
    const restoring = enabled && task.status === "CANCELLED" && task.reminderSourceCancelled === true;
    if (!pending && !restoring) continue;

    const update = { updatedAt: event.occurredAt, sourceRevision: event.sourceRevision };
    if (enabled) {
      update.dueAt = reminderDueOn(event.eventDate, offset);
      update.dueTimezone = event.dateTimezone;
      if (restoring) {
        update.status = "OPEN";
        update.reminderSourceCancelled = false;
      }
    } else {
      update.status = "CANCELLED";
      update.cancellationReason = event.status === "CANCELLED" ? "Shared portfolio date withdrawn" : "Portfolio reminder removed";
      update.reminderSourceCancelled = true;
    }
    const unset = restoring ? { cancellationReason: "", snoozedUntil: "", blockReason: "" } : {};
    await tasks.updateOne({ ...scope, taskId: task.taskId }, {
      $set: update, $inc: { revision: 1 }, ...(restoring ? { $unset: unset } : {}),
    }, { session });
  }

  for (const offset of desired) {
    const taskId = generatedPrefix + createHash("sha256").update(JSON.stringify([event.firmId, event.linkId, event.eventId, offset])).digest("hex");
    const title = event.kind === "MATURITY" ? "Follow up on bond maturity" : "Follow up on coupon payment";
    await tasks.insertOne({
      ...scope, taskId, title, description: "", type: "PORTFOLIO_DATE_FOLLOW_UP", priority: "MEDIUM", status: "OPEN",
      ownerUserId: event.userId, createdBy: event.userId, revision: 0,
      createdAt: event.occurredAt, updatedAt: event.occurredAt, sourceRevision: event.sourceRevision,
      dueAt: reminderDueOn(event.eventDate, offset), dueTimezone: event.dateTimezone,
      reminderLinkId: event.linkId, reminderOffsetDays: offset,
    }, { session });
  }
}

async function cancelLinkedReminders(tasks, firmId, linkId, now, session) {
  return tasks.updateMany(
    { tenantId: firmId, source: SOURCE, reminderLinkId: linkId, status: { $in: pendingStatuses } },
    { $set: { status: "CANCELLED", cancellationReason: "Reviewed client link removed", updatedAt: now,
      reminderSourceCancelled: true }, $inc: { revision: 1, sourceRevision: 1 } },
    { session },
  );
}

module.exports = { normalizeReminderOffsets, syncPortfolioReminders, cancelLinkedReminders, SOURCE, generatedPrefix };
