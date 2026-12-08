/**
 * AssetArray 4.0 — Idempotent V3.3 -> V4 Data Migration Service
 * Deterministically transitions standalone 3.3.x records into the default
 * firm tenant without data loss, downtime, or duplicate generation.
 */

const { FirmModel } = require("../firms/firmModel");
const { normalizeRole } = require("../auth/rbac");

const DEFAULT_FIRM_ID = "firm_default_practice";
const DEFAULT_FIRM_NAME = "Primary Advisory Practice";

async function migrateOwnedRecords(collection, ownerField, resolveFirm, { uniqueOwner = false } = {}) {
  let migrated = 0;
  let unresolved = 0;
  const records = await collection.find({ firmId: null }, { projection: { [ownerField]: 1 } }).toArray();
  for (const record of records) {
    const ownerId = record[ownerField];
    const firmId = await resolveFirm(ownerId);
    const scope = { firmId, [ownerField]: ownerId };
    if (!firmId || (uniqueOwner && await collection.findOne(scope, { projection: { _id: 1 } }))) {
      unresolved++;
      continue;
    }
    try {
      const result = await collection.updateOne(
        { _id: record._id, firmId: null, [ownerField]: ownerId }, { $set: { firmId } },
      );
      migrated += result.modifiedCount;
    } catch (error) {
      if (!uniqueOwner || error.code !== 11000) throw error;
      unresolved++;
    }
  }
  return { migrated, unresolved };
}

class MigrationService {
  /**
   * Executes idempotent migration on the target database collections.
   */
  static async runMigration(db) {
    const report = {
      timestamp: new Date().toISOString(),
      defaultFirmCreated: false,
      usersMigrated: 0,
      syncRecordsMigrated: 0,
      tasksMigrated: 0,
      activitiesMigrated: 0,
      decisionsMigrated: 0,
      recordsPendingOwnershipReview: 0,
      errors: [],
    };

    if (!db) {
      report.errors.push("Database instance not provided.");
      return report;
    }

    try {
      const firmsCol = db.collection("firms");
      const usersCol = db.collection("users");
      const syncCol = db.collection("encrypted_sync_blobs");
      const tasksCol = db.collection("advisor_tasks");
      const activityCol = db.collection("advisor_activity");
      const decisionsCol = db.collection("advisor_decisions");

      // 1. Ensure Default Firm Tenant Exists
      const existingFirm = await firmsCol.findOne({ id: DEFAULT_FIRM_ID });
      if (!existingFirm) {
        const defaultFirm = FirmModel.sanitize({
          id: DEFAULT_FIRM_ID,
          name: DEFAULT_FIRM_NAME,
          sebiRegistrationNo: "INA000000000",
          riaLicense: "SEBI-RIA-INSTITUTIONAL",
          status: "ACTIVE",
          tier: "INSTITUTIONAL_CORE",
        });
        try {
          await firmsCol.insertOne(defaultFirm);
          report.defaultFirmCreated = true;
        } catch (error) {
          if (error.code !== 11000 || !await firmsCol.findOne({ id: DEFAULT_FIRM_ID })) throw error;
        }
      }

      // 2. Migrate Legacy Users without firmId or with lowercase roles
      const usersToMigrate = await usersCol.find({
        $or: [
          { firmId: { $exists: false } },
          { firmId: null },
          { role: "advisor" },
          { role: "admin" },
        ],
      }).toArray();

      for (const user of usersToMigrate) {
        const updatedFirmId = user.firmId || DEFAULT_FIRM_ID;
        const normalizedRole = normalizeRole(user.role);
        await usersCol.updateOne(
          { _id: user._id },
          {
            $set: {
              firmId: updatedFirmId,
              role: normalizedRole,
              status: user.status || (user.active !== false ? "ACTIVE" : "SUSPENDED"),
              updatedAt: new Date().toISOString(),
            },
          }
        );
        report.usersMigrated++;
      }

      const ownerFirms = new Map();
      const firmIds = new Set((await firmsCol.find({}, { projection: { id: 1 } }).toArray()).map(firm => firm.id));
      async function resolveFirm(ownerId) {
        if (typeof ownerId !== "string" || !ownerId.trim()) return null;
        if (!ownerFirms.has(ownerId)) {
          const user = await usersCol.findOne({ id: ownerId }, { projection: { firmId: 1 } });
          ownerFirms.set(ownerId, user && firmIds.has(user.firmId) ? user.firmId : null);
        }
        return ownerFirms.get(ownerId);
      }
      for (const [collection, field, counter, options] of [
        [syncCol, "ownerId", "syncRecordsMigrated", { uniqueOwner: true }],
        [tasksCol, "userId", "tasksMigrated"],
        [activityCol, "userId", "activitiesMigrated"],
        [decisionsCol, "userId", "decisionsMigrated"],
      ]) {
        const { migrated, unresolved } = await migrateOwnedRecords(collection, field, resolveFirm, options);
        report[counter] = migrated;
        report.recordsPendingOwnershipReview += unresolved;
      }

      return report;
    } catch (err) {
      report.errors.push(err.message);
      return report;
    }
  }
}

module.exports = {
  MigrationService,
  DEFAULT_FIRM_ID,
  DEFAULT_FIRM_NAME,
};
