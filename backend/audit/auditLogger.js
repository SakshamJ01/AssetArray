/**
 * AssetArray 4.0 — Audit Logger Service
 * Emits and persists immutable, tenant-partitioned audit events.
 */

const { AuditModel } = require("./auditModel");
const { CHAIN_VERSION, makePersistedEvent, matchesHead, eventHashIsValid } = require("./ledger");

// In-memory fallback if MongoDB collection is offline
const memAuditLogs = [];
const firmLastHash = new Map();

async function appendSequencedEvent(collection, record, session, heads) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const previous = await collection.findOne(
      { firmId: record.firmId, chainVersion: CHAIN_VERSION },
      { sort: { sequence: -1 }, session },
    );
    const checkpoint = heads ? await heads.findOne({ _id: record.firmId }, { session }) : null;
    if (heads && ((previous && !eventHashIsValid(previous)) || (checkpoint && !matchesHead(checkpoint, previous)))) {
      throw new Error("The firm audit ledger does not match its last checkpoint.");
    }
    const event = {
      ...record,
      chainVersion: CHAIN_VERSION,
      sequence: previous ? previous.sequence + 1 : 1,
      prevHash: previous?.sha256Hash ?? null,
    };
    event.sha256Hash = AuditModel.computeSequencedHash(event);
    try {
      await collection.insertOne(event, { session });
      if (heads) {
        await heads.updateOne({ _id: record.firmId }, {
          $set: { sequence: event.sequence, sha256Hash: event.sha256Hash },
        }, { session, upsert: true });
      }
      return event;
    } catch (error) {
      // A concurrent writer won this position. Read the new head and retry.
      if (session || error.code !== 11000 || !error.keyPattern?.sequence) throw error;
    }
  }
  throw new Error("Audit chain is busy; event could not be committed.");
}

class AuditLogger {
  constructor(auditCollection = null) {
    this.auditCollection = auditCollection;
    this.heads = null;
    this.commit = null;
  }

  setCollection(col) {
    this.auditCollection = col;
  }

  configureLedger(collection, heads, commit) {
    this.auditCollection = collection;
    this.heads = heads;
    this.commit = commit;
  }

  async logRequired(eventParams, session) {
    if (!session || !this.auditCollection || !eventParams.firmId) {
      throw Object.assign(new Error("Transactional audit storage is unavailable."), { status: 503 });
    }
    const event = this.heads ? makePersistedEvent(eventParams) : AuditModel.createEvent({
      ...eventParams,
      metadata: { ...eventParams.details, ...eventParams.metadata },
      prevHash: null,
    });
    return appendSequencedEvent(this.auditCollection, JSON.parse(JSON.stringify(event)), session, this.heads);
  }

  /**
   * Logs an action with actor, tenant, snapshot state, and hash chaining.
   */
  async log(eventParams) {
    try {
      if (this.commit) {
        if (!eventParams.firmId) return null;
        return await this.commit(async () => true, () => eventParams);
      }
      const firmId = eventParams.firmId || "firm_default_practice";
      const event = AuditModel.createEvent({
        ...eventParams,
        metadata: { ...eventParams.details, ...eventParams.metadata },
        prevHash: this.auditCollection ? null : firmLastHash.get(firmId) || null,
      });

      if (this.auditCollection) {
        // Use the representation that will be read back from MongoDB for hashing.
        return await appendSequencedEvent(this.auditCollection, JSON.parse(JSON.stringify(event)));
      }
      memAuditLogs.unshift(event);
      if (memAuditLogs.length > 500) memAuditLogs.pop();
      firmLastHash.set(firmId, event.sha256Hash);

      return event;
    } catch (err) {
      console.warn(`[AuditLogger] Failed to write audit event: ${err.message}`);
      return null;
    }
  }

  /**
   * Reads tenant-scoped audit records.
   */
  async getEvents(firmId, { limit = 100, entityType, entityId, entityTypes, clientId, clientIds, requireStorage = false } = {}) {
    const filter = { firmId: String(firmId) };
    if (entityType) filter.entityType = String(entityType).toUpperCase();
    else if (entityTypes) filter.entityType = { $in: entityTypes };
    if (entityId) filter.entityId = String(entityId);
    if (clientId) filter["metadata.clientId"] = String(clientId);
    else if (clientIds) filter["metadata.clientId"] = { $in: clientIds };

    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);

    if (this.auditCollection) {
      return await this.auditCollection
        .find(filter)
        .sort({ timestamp: -1, id: -1 })
        .limit(safeLimit)
        .toArray();
    }
    if (requireStorage) throw Object.assign(new Error("Audit event storage is unavailable."), { status: 503 });

    return memAuditLogs
      .filter((e) => {
        if (e.firmId !== firmId) return false;
        if (entityType && e.entityType !== entityType.toUpperCase()) return false;
        if (entityTypes && !entityTypes.includes(e.entityType)) return false;
        if (entityId && e.entityId !== entityId) return false;
        if (clientId && e.metadata?.clientId !== clientId) return false;
        if (clientIds && !clientIds.includes(e.metadata?.clientId)) return false;
        return true;
      })
      .slice(0, safeLimit);
  }
}

const defaultAuditLogger = new AuditLogger();

module.exports = {
  AuditLogger,
  auditLogger: defaultAuditLogger,
};
