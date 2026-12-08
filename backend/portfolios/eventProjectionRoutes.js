const express = require("express");
const crypto = require("crypto");
const { requirePermission, enforceTenantScope } = require("../auth/middleware");
const { PERMISSIONS, hasPermission } = require("../auth/rbac");
const { normalizeFixedIncomeTerms } = require("./fixedIncomeTerms");

const opaqueId = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const kinds = ["MATURITY", "COUPON_DUE"];
const financialFields = ["sourceEventId", "instrumentRef", "kind", "eventDate", "dateTimezone", "sourceVerifiedOn"];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function parseCommand(body) {
  const { status, expectedRevision, sharingConfirmed, sourceEventId } = body;
  const expectedFields = status === "CANCELLED" ? ["sourceEventId"] : financialFields;
  const fields = [...expectedFields, "status", "expectedRevision", "sharingConfirmed"];
  if (!["CONFIRMED", "CANCELLED"].includes(status) || sharingConfirmed !== true ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      typeof sourceEventId !== "string" || !opaqueId.test(sourceEventId) ||
      Object.keys(body).length !== fields.length || fields.some(field => !Object.hasOwn(body, field))) {
    fail(400, "Review the date and confirm the sharing change.");
  }
  if (status === "CANCELLED") return { status, sourceEventId };
  const { instrumentRef, kind, eventDate, dateTimezone, sourceVerifiedOn } = body;
  if (typeof instrumentRef !== "string" || !opaqueId.test(instrumentRef) || !kinds.includes(kind) ||
      ![eventDate, dateTimezone, sourceVerifiedOn].every(value => typeof value === "string" && value === value.trim() && value)) {
    fail(400, "Provide an opaque event reference and a verified calendar date.");
  }
  try {
    normalizeFixedIncomeTerms({
      status: "VERIFIED", source: "Adviser verification",
      maturityDate: eventDate, calendarTimeZone: dateTimezone, verificationDate: sourceVerifiedOn,
    });
  } catch {
    fail(400, "The event calendar date or verification date is invalid.");
  }
  return { status, sourceEventId, instrumentRef, kind, eventDate, dateTimezone, sourceVerifiedOn };
}

function publicEvent(event) {
  return {
    schemaVersion: event.schemaVersion, type: event.type, eventId: event.eventId,
    firmId: event.firmId, wealthClientId: event.wealthClientId, portfolioId: event.portfolioId,
    sourceEventId: event.sourceEventId, sourceRevision: event.sourceRevision, instrumentRef: event.instrumentRef,
    kind: event.kind, eventDate: event.eventDate, dateTimezone: event.dateTimezone,
    sourceVerifiedOn: event.sourceVerifiedOn, status: event.status, occurredAt: event.occurredAt,
    provenance: event.provenance,
  };
}

function createEventProjectionRouter(dbManager, commit, clientAccess) {
  const router = express.Router({ mergeParams: true });

  async function scope(req, session) {
    const { linkId } = req.params;
    const owner = enforceTenantScope(req, { userId: req.user.id });
    const link = typeof linkId === "string" && uuid.test(linkId) && await dbManager.getCollection("clientIdentityLinks").findOne(
      { ...owner, id: linkId }, { session, projection: { clientId: 1 } },
    );
    if (!link) fail(404, "Reviewed client link is unavailable.");
    await clientAccess.check(req, link.clientId, {}, session);
    return { ...owner, linkId, wealthClientId: link.clientId };
  }

  function sendError(res, error) {
    res.status(error.status || 503).json({
      error: error.status && error.status < 500 ? error.message : "Portfolio event storage is unavailable.",
    });
  }

  router.get("/", requirePermission(PERMISSIONS.PORTFOLIO_READ), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const query = await scope(req);
      const events = await dbManager.getCollection("portfolioEventProjections").find(query).sort({ eventDate: 1 }).toArray();
      res.json({ events: events.map(publicEvent), canPublish: hasPermission(req.user.role, PERMISSIONS.PORTFOLIO_WRITE) });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/", requirePermission(PERMISSIONS.PORTFOLIO_WRITE), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const command = parseCommand(req.body || {});
      const { sourceEventId, status } = command;
      const { expectedRevision } = req.body;
      const collection = dbManager.getCollection("portfolioEventProjections");
      const newId = crypto.randomUUID();
      let result;
      const publish = () => commit(async session => {
        const link = await scope(req, session);
        const query = { ...link, sourceEventId };
        const current = await collection.findOne(query, { session });
        if (current && Object.entries(command).every(([field, value]) => current[field] === value)) {
          result = current;
          return false;
        }
        if ((current?.sourceRevision ?? 0) !== expectedRevision) fail(409, "This event changed. Refresh the shared dates.");
        if (current && status === "CONFIRMED" && (current.kind !== command.kind || current.instrumentRef !== command.instrumentRef)) {
          fail(409, "An existing event must keep its original instrument and event type.");
        }
        if (!current && status === "CANCELLED") fail(404, "Shared date not found.");
        const change = {
          ...command, sourceRevision: expectedRevision + 1, occurredAt: new Date().toISOString(),
        };
        result = { ...current, ...change };
        if (current) {
          const updated = await collection.updateOne({ ...query, sourceRevision: expectedRevision }, { $set: change }, { session });
          if (updated.matchedCount !== 1) fail(409, "This event changed. Refresh the shared dates.");
        } else {
          result = {
            ...query, ...change, eventId: newId,
            portfolioId: crypto.createHash("sha256").update("device-portfolio:" + link.linkId).digest("hex"),
            schemaVersion: 1, type: "portfolio.event.changed.v1", provenance: "ADVISER_VERIFIED",
          };
          await collection.insertOne({ ...result }, { session });
        }
        return result;
      }, event => ({
        firmId: event.firmId, actorId: event.userId, entityType: "PORTFOLIO_EVENT", entityId: event.eventId,
        action: event.status === "CANCELLED" ? "PORTFOLIO_EVENT_CANCELLED" : "PORTFOLIO_EVENT_PUBLISHED",
        metadata: { clientId: event.wealthClientId, kind: event.kind, revision: event.sourceRevision },
      }));
      const changed = await publish().catch(error => {
        if (error.code === 11000) return publish();
        throw error;
      });
      res.status(changed && result.sourceRevision === 1 ? 201 : 200).json({ event: publicEvent(result) });
    } catch (error) {
      sendError(res, error);
    }
  });
  return router;
}

module.exports = { createEventProjectionRouter };
