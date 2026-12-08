/**
 * AssetArray 4.0 — Multi-Tenant Database Layer & Indexing
 * Establishes MongoDB connections and creates multi-tenant compound indexes.
 */

const { MongoClient } = require("mongodb");

class DatabaseManager {
  constructor(uri, dbName) {
    this.uri = uri || "mongodb://127.0.0.1:27017";
    this.dbName = dbName || "asset_array";
    this.client = null;
    this.db = null;
    this.isConnected = false;
    this.supportsTransactions = false;
    this.collections = {};
  }

  async connect() {
    if (this.isConnected && this.db) return this.db;

    this.client = new MongoClient(this.uri, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 30000,
    });

    try {
      await this.client.connect();
      this.db = this.client.db(this.dbName);
      const topology = await this.db.command({ hello: 1 });
      this.supportsTransactions = topology.logicalSessionTimeoutMinutes != null &&
        (Boolean(topology.setName) || topology.msg === "isdbgrid");

      // Register all canonical collections
      this.collections = {
        firms: this.db.collection("firms"),
        users: this.db.collection("users"),
        sessions: this.db.collection("refresh_sessions"),
        rateLimits: this.db.collection("rate_limit_buckets"),
        clients: this.db.collection("clients"),
        clientIdentityLinks: this.db.collection("client_identity_links"),
        portfolioEventProjections: this.db.collection("portfolio_event_projections"),
        households: this.db.collection("households"),
        portfolios: this.db.collection("portfolios"),
        sync: this.db.collection("encrypted_sync_blobs"),
        broadcasts: this.db.collection("broadcast_campaigns"),
        auditEvents: this.db.collection("audit_events"),
        auditHeads: this.db.collection("audit_heads"),
        legacyAudit: this.db.collection("audit_logs"),
        aiResearch: this.db.collection("ai_research_history"),
        workflowTasks: this.db.collection("workflow_tasks"),
        workflowMeetings: this.db.collection("workflow_meetings"),
        workflowDecisions: this.db.collection("workflow_decisions"),
        workflowReports: this.db.collection("workflow_reports"),
        statementImports: this.db.collection("statement_imports"),
        statementDiscrepancies: this.db.collection("statement_discrepancies"),
        advisorTasks: this.db.collection("advisor_tasks"),
        advisorActivity: this.db.collection("advisor_activity"),
        advisorDecisions: this.db.collection("advisor_decisions"),
      };

      await this.ensureIndexes();
      this.isConnected = true;
      return this.db;
    } catch (err) {
      this.isConnected = false;
      this.supportsTransactions = false;
      this.db = null;
      this.collections = {};
      const failedClient = this.client;
      this.client = null;
      if (failedClient) await failedClient.close().catch(() => {});
      throw err;
    }
  }

  async ensureIndexes() {
    if (!this.db) return;

    await Promise.all([
        // Firms
        this.collections.firms.createIndex({ id: 1 }, { unique: true }),
        this.collections.firms.createIndex({ sebiRegistrationNo: 1 }, { sparse: true }),

        // Users: Scoped by firm and unique by username
        this.collections.users.createIndex({ id: 1 }, { unique: true }),
        this.collections.users.createIndex({ username: 1 }, { unique: true }),
        this.collections.users.createIndex({ firmId: 1, id: 1 }),
        this.collections.users.createIndex({ firmId: 1, role: 1 }),
        this.collections.users.createIndex({ googleId: 1 }, {
          unique: true, partialFilterExpression: { googleId: { $type: "string", $gt: "" } },
        }),

        // Refresh Sessions
        this.collections.sessions.createIndex({ id: 1 }, { unique: true }),
        this.collections.sessions.createIndex({ userId: 1 }),
        this.collections.sessions.createIndex({ expiresAt: 1 }),
        this.collections.rateLimits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),

        // Clients: Partitioned by firmId
        this.collections.clients.createIndex({ firmId: 1, id: 1 }, { unique: true }),
        this.collections.clients.createIndex({ firmId: 1, assignedUserIds: 1 }),
        this.collections.clients.createIndex({ firmId: 1, householdId: 1 }),
        this.collections.clients.createIndex({ firmId: 1, pan: 1 }, { sparse: true }),
        this.collections.clients.createIndex(
          { firmId: 1, "identityImport.userId": 1, "identityImport.deviceClientId": 1 },
          { unique: true, partialFilterExpression: { "identityImport.deviceClientId": { $type: "string" } } },
        ),
        this.collections.clientIdentityLinks.createIndex({ firmId: 1, userId: 1, deviceClientId: 1 }, { unique: true }),
        this.collections.clientIdentityLinks.createIndex({ firmId: 1, userId: 1, clientId: 1 }, { unique: true }),
        this.collections.portfolioEventProjections.createIndex({ firmId: 1, userId: 1, linkId: 1, sourceEventId: 1 }, { unique: true }),

        // Households: Partitioned by firmId
        this.collections.households.createIndex({ firmId: 1, id: 1 }, { unique: true }),
        this.collections.households.createIndex({ firmId: 1, primaryClientId: 1 }),

        // Portfolios: Partitioned by firmId
        this.collections.portfolios.createIndex({ firmId: 1, id: 1 }, { unique: true }),
        this.collections.portfolios.createIndex({ firmId: 1, clientId: 1 }),
        this.collections.portfolios.createIndex({ firmId: 1, householdId: 1 }),

        // Sync: Partitioned by firmId and ownerId
        this.collections.sync.createIndex({ firmId: 1, ownerId: 1 }, { unique: true }).catch(error => {
          if (![85, 86].includes(error.code)) throw error;
          return this.collections.sync.createIndex(
            { firmId: 1, ownerId: 1 }, { unique: true, name: "sync_unique_firm_owner" },
          );
        }),
        this.collections.sync.createIndex({ ownerId: 1 }).catch(async error => {
          if (![85, 86].includes(error.code)) throw error;
          const indexes = await this.collections.sync.indexes();
          if (!indexes.some(index => index.name === "ownerId_1" && index.key.ownerId === 1 &&
            Object.keys(index.key).length === 1 && !index.partialFilterExpression)) throw error;
        }),

        // Audit Events: Partitioned by firmId and indexed by timestamp
        this.collections.auditEvents.createIndex({ firmId: 1, timestamp: -1 }),
        this.collections.auditEvents.createIndex({ firmId: 1, entityType: 1, entityId: 1 }),
        this.collections.auditEvents.createIndex({ firmId: 1, actorId: 1 }),
        this.collections.auditEvents.createIndex({ id: 1 }, { unique: true }),
        this.collections.auditEvents.createIndex(
          { firmId: 1, chainVersion: 1, sequence: 1 },
          { unique: true, partialFilterExpression: { chainVersion: 2 } },
        ),

        // Legacy Collections
        this.collections.broadcasts.createIndex({ campaignId: 1 }, { unique: true }),
        this.collections.broadcasts.createIndex({ firmId: 1, createdAt: -1 }),
        this.collections.broadcasts.createIndex({ firmId: 1, createdById: 1, requestId: 1 }, {
          unique: true, partialFilterExpression: { requestId: { $type: "string" } },
        }),
        this.collections.aiResearch.createIndex({ userId: 1, timestamp: -1 }),
        this.collections.legacyAudit.createIndex({ firmId: 1, date: -1 }),
        this.collections.workflowTasks.createIndex({ tenantId: 1, taskId: 1 }, { unique: true }),
        this.collections.workflowTasks.createIndex({ tenantId: 1, reminderLinkId: 1, sourceEntityId: 1 },
          { partialFilterExpression: { source: "PORTFOLIO_DATE" } }),
        this.collections.workflowTasks.createIndex({ tenantId: 1, ownerUserId: 1, createdAt: -1 },
          { partialFilterExpression: { source: "PORTFOLIO_DATE" } }),
        this.collections.workflowTasks.createIndex({ tenantId: 1, createdAt: -1 }),
        this.collections.workflowMeetings.createIndex({ tenantId: 1, meetingId: 1 }, { unique: true }),
        this.collections.workflowMeetings.createIndex({ tenantId: 1, scheduledAt: -1 }),
        this.collections.workflowDecisions.createIndex({ tenantId: 1, decisionId: 1 }, { unique: true }),
        this.collections.workflowDecisions.createIndex({ tenantId: 1, createdAt: -1 }),
        this.collections.workflowReports.createIndex({ tenantId: 1, reportId: 1 }, { unique: true }),
        this.collections.workflowReports.createIndex({ tenantId: 1, createdAt: -1 }),
        this.collections.statementImports.createIndex({ tenantId: 1, jobId: 1 }, { unique: true }),
        this.collections.statementImports.createIndex({ tenantId: 1, portfolioId: 1, startedAt: -1 }),
        this.collections.statementDiscrepancies.createIndex({ tenantId: 1, discrepancyId: 1 }, { unique: true }),
        this.collections.statementDiscrepancies.createIndex({ tenantId: 1, jobId: 1, status: 1 }),
        this.collections.advisorTasks.createIndex({ firmId: 1, id: 1 }),
        this.collections.advisorActivity.createIndex({ firmId: 1, timestamp: -1 }),
        this.collections.advisorDecisions.createIndex({ firmId: 1, createdAt: -1 }),
    ]);
  }

  getCollection(name) {
    return this.collections[name] || (this.db ? this.db.collection(name) : null);
  }
}

module.exports = { DatabaseManager };
