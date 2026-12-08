/**
 * AssetArray 4.0 — Immutable Audit Ledger Tests
 *
 * Verifies:
 * 1. Event creation with actor, tenant, timestamps, and before/after states.
 * 2. Cryptographic SHA-256 hash calculation and chaining.
 * 3. Tamper detection if record payload is modified.
 * 4. Tenant isolation of audit logs.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuditModel } = require("../backend/audit/auditModel");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuditLogger } = require("../backend/audit/auditLogger");
const { verifyAuditLedger, makePersistedEvent, publicAuditEvent } = require("../backend/audit/ledger");

describe("V4 IMMUTABLE AUDIT LEDGER & EVENT MODEL", () => {
  test("AuditModel creates structured event with SHA-256 hash", () => {
    const event = AuditModel.createEvent({
      firmId: "firm-101",
      actorId: "usr-42",
      actorUsername: "vikram.advisor",
      actorRole: "ADVISOR",
      action: "CLIENT_CREATED",
      entityType: "CLIENT",
      entityId: "client-88",
      afterSnapshot: { name: "Aditi Rao", pan: "ABCDE5678G" },
      reason: "Onboarding new NRI mandate",
    });

    expect(event.id).toBeDefined();
    expect(event.firmId).toBe("firm-101");
    expect(event.actorId).toBe("usr-42");
    expect(event.action).toBe("CLIENT_CREATED");
    expect(event.entityType).toBe("CLIENT");
    expect(event.sha256Hash).toBeDefined();
    expect(event.sha256Hash.length).toBe(64); // SHA-256 hex length
    expect(event.prevHash).toBeNull(); // First record in chain
  });

  test("Hash chaining: second event chains previous event's sha256Hash", () => {
    const event1 = AuditModel.createEvent({
      firmId: "firm-101",
      actorId: "usr-42",
      action: "CLIENT_CREATED",
      entityType: "CLIENT",
      entityId: "c1",
      prevHash: null,
    });

    const event2 = AuditModel.createEvent({
      firmId: "firm-101",
      actorId: "usr-42",
      action: "HOLDINGS_MUTATED",
      entityType: "PORTFOLIO",
      entityId: "p1",
      prevHash: event1.sha256Hash,
    });

    expect(event2.prevHash).toBe(event1.sha256Hash);
    expect(event2.sha256Hash).not.toBe(event1.sha256Hash);
  });

  test("Tamper detection: modifying snapshot or actor alters calculated hash", () => {
    const originalParams = {
      prevHash: "GENESIS",
      timestamp: "2026-09-11T12:00:00.000Z",
      firmId: "firm-101",
      actorId: "usr-42",
      action: "PORTFOLIO_CREATED",
      entityType: "PORTFOLIO",
      entityId: "port-99",
      beforeSnapshot: null,
      afterSnapshot: { totalValue: 1000000 },
    };

    const legitimateHash = AuditModel.computeHash(originalParams);

    // Attacker tampers with the value
    const tamperedParams = {
      ...originalParams,
      afterSnapshot: { totalValue: 5000000 }, // Fabricated 5x AUM
    };
    const tamperedHash = AuditModel.computeHash(tamperedParams);

    expect(tamperedHash).not.toBe(legitimateHash);
  });

  test("AuditLogger in-memory store isolates logs by firmId", async () => {
    const logger = new AuditLogger(null);

    await logger.log({
      firmId: "firm-alpha",
      actorId: "u1",
      action: "TASK_CREATED",
      entityType: "TASK",
    });

    await logger.log({
      firmId: "firm-beta",
      actorId: "u2",
      action: "TASK_CREATED",
      entityType: "TASK",
    });

    const alphaEvents = await logger.getEvents("firm-alpha");
    const betaEvents = await logger.getEvents("firm-beta");

    expect(alphaEvents.length).toBe(1);
    expect(alphaEvents[0].firmId).toBe("firm-alpha");

    expect(betaEvents.length).toBe(1);
    expect(betaEvents[0].firmId).toBe("firm-beta");
  });

  test("durable audit append retries a contested position and signs event metadata", async () => {
    const events: any[] = [];
    const collection = {
      findOne: async () => events.at(-1) ?? null,
      async insertOne(event: any) {
        if (events.some((existing) => existing.sequence === event.sequence)) {
          throw Object.assign(new Error("position occupied"), { code: 11000, keyPattern: { sequence: 1 } });
        }
        events.push(event);
      },
    };
    const first = new AuditLogger(collection);
    const second = new AuditLogger(collection);
    await Promise.all([first, second].map((logger, index) => logger.log({
      firmId: "firm-test", action: "TASK_CREATED", entityType: "TASK",
      details: { clientId: "synthetic-client", title: "Task " + index },
    })));
    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(events[1].prevHash).toBe(events[0].sha256Hash);
    expect(AuditModel.computeSequencedHash(events[1])).toBe(events[1].sha256Hash);
    expect(AuditModel.computeSequencedHash({
      ...events[1], metadata: { ...events[1].metadata, title: "Altered value" },
    })).not.toBe(events[1].sha256Hash);
  });

  test("verification detects modified entries and a missing tail against the stored checkpoint", async () => {
    const make = (sequence: number, prevHash: string | null) => {
      const event = { ...makePersistedEvent({ firmId: "firm-a", action: "TASK_CREATED", entityType: "TASK",
        details: { clientId: "client-a", title: "Private description" }, afterSnapshot: { notes: "Private record" },
      }), chainVersion: 2, sequence, prevHash };
      return { ...event, sha256Hash: AuditModel.computeSequencedHash(event) };
    };
    const first = make(1, null);
    const second = make(2, first.sha256Hash);
    expect(publicAuditEvent(first).metadata).toEqual({ clientId: "client-a" });
    expect(first.afterSnapshot).toBeNull();
    const heads = { findOne: async () => ({ sequence: 2, sha256Hash: second.sha256Hash }) };
    const source = (entries: any[]) => ({
      countDocuments: async () => 1,
      find: () => {
        const cursor = {
          sort: () => cursor, limit: () => cursor, close: async () => {},
          async *[Symbol.asyncIterator]() { yield* entries; },
        };
        return cursor;
      },
    });
    await expect(verifyAuditLedger(source([first, second]), heads, "firm-a", {}))
      .resolves.toMatchObject({ status: "VERIFIED", checked: 2, unsequenced: 1 });
    await expect(verifyAuditLedger(source([first]), heads, "firm-a", {}))
      .resolves.toMatchObject({ status: "BROKEN", reason: "CHECKPOINT_MISMATCH" });
    await expect(verifyAuditLedger(source([first, { ...second, action: "ALTERED" }]), heads, "firm-a", {}))
      .resolves.toMatchObject({ status: "BROKEN", firstInvalidSequence: 2 });
    await expect(verifyAuditLedger(source([first, second]), { findOne: async () => null }, "firm-a", {}))
      .resolves.toMatchObject({ status: "UNANCHORED", checked: 2 });
  });
});
