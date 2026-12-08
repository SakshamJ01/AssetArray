const { PortfolioModel } = require("../../portfolios/portfolioModel");
const { parseStatementRows, statementFingerprint } = require("./statementRows");

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function createImportService({ getDb, commit, access }) {
  function stores() {
    const db = getDb();
    if (!db) fail(503, "Statement import storage is unavailable.");
    return db;
  }

  const event = (user, action, entityType, entityId, details) => ({
    firmId: user.firmId, actorId: user.id, action, entityType, entityId, details,
  });
  const portfolioVersion = row => Number.isSafeInteger(row.version) ? row.version : 0;
  const versionFilter = row => row.version === undefined ? { $exists: false } : row.version;
  const context = user => ({ user, tenant: { firmId: user.firmId } });

  async function getPortfolio(user, id, session) {
    const portfolio = await stores().portfolios.findOne({ id, firmId: user.firmId }, { session });
    if (!portfolio) fail(404, "Portfolio not found.");
    await access?.checkExisting(context(user), portfolio, session, "Portfolio not found.");
    return portfolio;
  }

  async function getJob(user, jobId, session) {
    const job = await stores().jobs.findOne({ tenantId: user.firmId, jobId }, { session, projection: { _id: 0 } });
    if (job) await access?.checkExisting(context(user), job, session, "Ingestion job not found.");
    return job;
  }

  async function stage(user, jobId, input) {
    const { rawInput, portfolioId, expectedVersion, sourceType, sourceName = sourceType } = input;
    if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{8,120}$/.test(jobId) ||
        typeof portfolioId !== "string" || !portfolioId.trim() || portfolioId.length > 200 ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= Number.MAX_SAFE_INTEGER ||
        !["MANUAL_GRID", "BROKER_CSV", "STATEMENT_TEXT", "CAMS_CAS", "KFINTECH_CAS", "NSDL_CAS", "CDSL_CAS"].includes(sourceType) ||
        typeof sourceName !== "string" || sourceName.length > 250 ||
        !Array.isArray(rawInput) || rawInput.length < 1 || rawInput.length > 500) {
      fail(400, "Supply a unique Idempotency-Key, a portfolio revision, and 1 to 500 mapped statement rows.");
    }
    const { jobs, discrepancies } = stores();
    const scope = { tenantId: user.firmId, jobId };
    const fingerprint = statementFingerprint(input);
    const readExisting = async () => {
      const existing = await getJob(user, jobId);
      if (existing && existing.provenance.fingerprint !== fingerprint) fail(409, "Import key already belongs to another request.");
      return existing;
    };
    const prior = await readExisting();
    if (prior) return { job: prior, replayed: true };
    try {
      const job = await commit(async session => {
        const portfolio = await getPortfolio(user, portfolioId, session);
        if (portfolioVersion(portfolio) !== expectedVersion) fail(409, "Portfolio changed. Review the latest revision.");
        if (!/^[A-Z]{3}$/.test(portfolio.currency ?? "") || !Array.isArray(portfolio.holdings) ||
            portfolio.holdings.some(holding => holding?.currency !== portfolio.currency)) {
          fail(409, "Record a consistent currency on the portfolio and its holdings before importing.");
        }
        const { records, errors } = parseStatementRows(rawInput, portfolio.currency);
        const existing = new Map(portfolio.holdings.filter(holding => typeof holding.ticker === "string")
          .map(holding => [holding.ticker.trim().toUpperCase(), holding]));
        const startedAt = new Date().toISOString();
        const collisions = records.filter(row => existing.has(row.ticker)).map(row => ({
          tenantId: user.firmId, jobId, discrepancyId: jobId + ":" + row.ticker,
          entity: { portfolioId, clientId: portfolio.clientId, symbol: row.ticker },
          type: "DUPLICATE_RECORD", status: "OPEN", detectedAt: startedAt,
          severity: "MEDIUM", source: sourceType,
          expected: { quantity: existing.get(row.ticker).quantity, currentValue: existing.get(row.ticker).currentValue },
          observed: { quantity: row.quantity, currentValue: row.currentValue },
        }));
        const result = {
          ...scope, portfolioId, clientId: portfolio.clientId, expectedVersion, sourceType, sourceName,
          status: errors.length ? "FAILED" : "PENDING_REVIEW",
          startedAt, createdBy: user.id, records, errors,
          recordCounts: {
            totalRaw: rawInput.length, accepted: records.length, rejected: errors.length,
            unmapped: errors.filter(issue => issue.code === "UNMAPPED_FIELDS").length,
          },
          provenance: { fingerprint, createdBy: user.id }, discrepancyCount: collisions.length,
        };
        await jobs.insertOne({ ...result }, { session, ignoreUndefined: true });
        if (collisions.length) await discrepancies.insertMany(collisions, { session, ignoreUndefined: true });
        return result;
      }, job => event(user, "INGESTION_PREVIEWED", "INGESTION_JOB", jobId, {
        clientId: job.clientId, portfolioId, status: job.status, recordCounts: job.recordCounts, discrepancyCount: job.discrepancyCount,
      }));
      return { job, replayed: false };
    } catch (error) {
      if (error.code !== 11000 || !error.keyPattern?.jobId) throw error;
      const existing = await readExisting();
      if (!existing) throw error;
      return { job: existing, replayed: true };
    }
  }

  async function apply(user, jobId) {
    const { jobs, discrepancies, portfolios } = stores();
    const scope = { tenantId: user.firmId, jobId };
    const result = await commit(async session => {
      const job = await getJob(user, jobId, session);
      if (!job) fail(404, "Ingestion job not found.");
      if (job.status === "COMPLETED") return false;
      if (job.status !== "PENDING_REVIEW") fail(409, "Only validated statement previews can be committed.");
      const review = await discrepancies.find(scope, { session }).toArray();
      if (review.some(item => item.status !== "RESOLVED" || item.resolution !== "KEEP_EXISTING")) {
        fail(409, "Resolve every reconciliation item before committing.");
      }
      const skipped = new Set(review.map(item => item.entity.symbol));
      const portfolioScope = { firmId: user.firmId, id: job.portfolioId };
      const portfolio = await portfolios.findOne(portfolioScope, { session });
      if (!portfolio || portfolio.clientId !== job.clientId || portfolioVersion(portfolio) !== job.expectedVersion) {
        fail(409, "Portfolio changed after preview. Create a new preview before committing.");
      }
      const added = job.records.filter(holding => !skipped.has(holding.ticker)).map(holding => ({
        ...holding, id: "import_" + jobId + "_" + holding.ticker,
      }));
      const completedAt = new Date().toISOString();
      const committedVersion = job.expectedVersion + (added.length ? 1 : 0);
      if (added.length) {
        const projected = PortfolioModel.sanitize({ ...portfolio, holdings: [...portfolio.holdings, ...added] }, user.firmId);
        const write = await portfolios.updateOne({ ...portfolioScope, version: versionFilter(portfolio) }, {
          $push: { holdings: { $each: added } },
          $set: {
            version: committedVersion, updatedAt: completedAt,
            holdingsCurrentValue: projected.holdingsCurrentValue, totalValue: projected.totalValue,
            investedValue: projected.investedValue, unrealizedPnl: projected.unrealizedPnl, unrealizedPnlPct: projected.unrealizedPnlPct,
          },
        }, { session });
        if (!write.matchedCount) fail(409, "Portfolio changed after preview.");
      }
      const update = { status: "COMPLETED", completedAt, committedVersion, addedCount: added.length, skippedCount: skipped.size };
      const stored = await jobs.updateOne({ ...scope, status: "PENDING_REVIEW" }, { $set: update }, { session });
      if (!stored.matchedCount) fail(409, "Ingestion job changed.");
      return { ...job, ...update };
    }, job => event(user, "INGESTION_COMMITTED", "INGESTION_JOB", jobId, {
      clientId: job.clientId, portfolioId: job.portfolioId, committedVersion: job.committedVersion,
      addedCount: job.addedCount, skippedCount: job.skippedCount,
    }));
    return result || getJob(user, jobId);
  }

  async function resolve(user, discrepancyId, note) {
    if (typeof note !== "string" || !note.trim() || note.length > 2000) fail(400, "A resolution note is required.");
    const { discrepancies } = stores();
    const scope = { tenantId: user.firmId, discrepancyId };
    const read = async session => {
      const existing = await discrepancies.findOne(scope, { session, projection: { _id: 0 } });
      if (!existing) fail(404, "Discrepancy not found.");
      await access?.checkExisting(context(user), existing.entity || {}, session, "Discrepancy not found.");
      return existing;
    };
    const updated = await commit(async session => {
      const existing = await read(session);
      if (existing.status === "RESOLVED") return false;
      const changes = {
        status: "RESOLVED", resolution: "KEEP_EXISTING", resolutionNote: note.trim(),
        resolvedBy: user.id, resolvedAt: new Date().toISOString(),
      };
      const saved = await discrepancies.updateOne({ ...scope, status: "OPEN" }, { $set: changes }, { session });
      if (!saved.matchedCount) fail(409, "Discrepancy changed.");
      return { ...existing, ...changes };
    }, row => event(user, "RECONCILIATION_RESOLVED", "DISCREPANCY", discrepancyId, {
      clientId: row.entity.clientId, jobId: row.jobId, portfolioId: row.entity.portfolioId, resolution: row.resolution,
    }));
    return updated || read();
  }

  return {
    stage, apply, resolve, getJob,
    async listTargets(user, clientId) {
      const { firmId } = user;
      const { portfolios, clients } = stores();
      const filters = clientId === undefined ? {} : { clientId };
      const scoped = access ? await access.scopeFilters(context(user), filters) : filters;
      const candidates = await portfolios.find({ ...scoped, firmId }, {
        projection: { _id: 0, id: 1, clientId: 1, currency: 1, version: 1 },
      }).sort({ clientId: 1, id: 1 }).limit(200).toArray();
      const clientIds = [...new Set(candidates.map(row => row.clientId).filter(id => typeof id === "string"))];
      if (!clientIds.length) return [];
      const names = await clients.find({ firmId, id: { $in: clientIds } }, {
        projection: { _id: 0, id: 1, name: 1 },
      }).toArray();
      const byId = new Map(names.map(row => [row.id, row.name]));
      return candidates.filter(row => byId.has(row.clientId)).map(row => ({
        ...row, clientName: byId.get(row.clientId), version: portfolioVersion(row),
      }));
    },
    async listJobs(user, portfolioId) {
      const portfolio = await getPortfolio(user, portfolioId);
      return stores().jobs.find({ tenantId: user.firmId, portfolioId, clientId: portfolio.clientId }, {
        projection: { _id: 0, jobId: 1, status: 1, startedAt: 1, recordCounts: 1 },
      }).sort({ startedAt: -1, jobId: -1 }).limit(20).toArray();
    },
    async listDiscrepancies(user, filter) {
      const job = filter.jobId ? await getJob(user, filter.jobId) : null;
      if (filter.jobId && !job) fail(404, "Ingestion job not found.");
      const { clientId } = !job && access ? await access.scopeFilters(context(user), {}) : {};
      return stores().discrepancies.find({
        ...filter, tenantId: user.firmId,
        ...(job ? { "entity.portfolioId": job.portfolioId, "entity.clientId": job.clientId }
          : clientId !== undefined ? { "entity.clientId": clientId } : {}),
      }, { projection: { _id: 0 } }).sort({ detectedAt: -1, discrepancyId: 1 }).limit(filter.jobId ? 500 : 100).toArray();
    },
  };
}

module.exports = { createImportService };
