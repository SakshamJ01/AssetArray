const { PortfolioModel } = require("../../portfolios/portfolioModel");
const { parseStatementRows, statementFingerprint } = require("./statementRows");

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const resolutions = ["KEEP_EXISTING", "USE_STATEMENT_VALUES"];
const holdingTicker = holding => typeof holding?.ticker === "string" ? holding.ticker.trim().toUpperCase() : "";
const values = holding => ({
  quantity: PortfolioModel.finiteNumberOrNull(holding?.quantity),
  currentValue: PortfolioModel.finiteNumberOrNull(holding?.currentValue),
  investedValue: PortfolioModel.finiteNumberOrNull(holding?.investedValue),
});

function indexHoldings(holdings) {
  const byTicker = new Map();
  const idCounts = new Map();
  for (const holding of holdings) {
    const ticker = holdingTicker(holding);
    const matches = byTicker.get(ticker) ?? [];
    matches.push(holding);
    byTicker.set(ticker, matches);
    idCounts.set(holding?.id, (idCounts.get(holding?.id) ?? 0) + 1);
  }
  return { byTicker, idCounts };
}

function replacementIssue(matches, row, idCounts) {
  const [holding] = matches;
  if (matches.length !== 1 || typeof holding?.id !== "string" || !holding.id.trim() || idCounts.get(holding.id) !== 1) {
    return "More than one position matches this symbol, or its stored holding ID is unavailable.";
  }
  if (holding.assetClass !== row.assetClass || holding.currency !== row.currency) {
    return "The statement and stored holding must have the same asset class and currency.";
  }
  const oldDate = holding.acquisitionDate || holding.acquiredAt;
  if (row.acquisitionDate && oldDate && String(oldDate).slice(0, 10) !== row.acquisitionDate) {
    return "The statement and stored acquisition dates differ.";
  }
  if ((row.quantity === 0 && (row.currentValue !== 0 || row.investedValue !== 0)) ||
      (row.quantity > 0 && ![row.currentValue / row.quantity, row.investedValue / row.quantity].every(Number.isFinite))) {
    return "The statement quantity and values cannot be used together.";
  }
  const stored = values(holding);
  if (holding.taxLots != null && (!Array.isArray(holding.taxLots) || holding.taxLots.length > 0) &&
      (stored.quantity !== row.quantity || stored.investedValue !== row.investedValue)) {
    return "Reconcile the stored tax lots before changing quantity or invested value.";
  }
  return null;
}

function applyStatementValues(holding, row) {
  return {
    ...holding, ...values(row),
    buyPrice: row.quantity > 0 ? row.investedValue / row.quantity : null,
    currentPrice: row.quantity > 0 ? row.currentValue / row.quantity : null,
  };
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
        const { byTicker, idCounts } = indexHoldings(portfolio.holdings);
        const startedAt = new Date().toISOString();
        const collisions = records.filter(row => byTicker.has(row.ticker)).map(row => {
          const matches = byTicker.get(row.ticker);
          const replacementBlockedReason = replacementIssue(matches, row, idCounts);
          return {
            tenantId: user.firmId, jobId, discrepancyId: jobId + ":" + row.ticker,
            entity: { portfolioId, clientId: portfolio.clientId, symbol: row.ticker },
            type: "DUPLICATE_RECORD", status: "OPEN", detectedAt: startedAt,
            severity: "MEDIUM", source: sourceType,
            expected: matches.length === 1 ? values(matches[0]) : {},
            observed: values(row),
            ...(replacementBlockedReason ? { replacementBlockedReason } : { replaceTargetId: matches[0].id }),
          };
        });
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
      if (review.some(item => item.status !== "RESOLVED" || !resolutions.includes(item.resolution))) {
        fail(409, "Resolve every reconciliation item before committing.");
      }
      const reviewed = new Map(review.map(item => [item.entity.symbol, item]));
      if (reviewed.size !== review.length) fail(409, "Duplicate reconciliation items. Create a new preview.");
      const portfolioScope = { firmId: user.firmId, id: job.portfolioId };
      const portfolio = await portfolios.findOne(portfolioScope, { session });
      if (!portfolio || portfolio.clientId !== job.clientId || portfolioVersion(portfolio) !== job.expectedVersion) {
        fail(409, "Portfolio changed after preview. Create a new preview before committing.");
      }
      if (!Array.isArray(portfolio.holdings) || portfolio.holdings.some(holding => holding?.currency !== portfolio.currency) ||
          job.records.some(row => row.currency !== portfolio.currency)) {
        fail(409, "The portfolio currency or holdings changed after review. Create a new preview.");
      }
      const { byTicker, idCounts } = indexHoldings(portfolio.holdings);
      const replacements = new Map();
      const added = [];
      let skippedCount = 0;
      for (const row of job.records) {
        const decision = reviewed.get(row.ticker);
        const matches = byTicker.get(row.ticker) ?? [];
        if (!decision) {
          const id = "import_" + jobId + "_" + row.ticker;
          if (matches.length || idCounts.has(id)) fail(409, "A holding changed after review. Create a new preview.");
          added.push({ ...row, id });
        } else if (decision.resolution === "KEEP_EXISTING") {
          skippedCount++;
        } else {
          const [holding] = matches;
          const issue = replacementIssue(matches, row, idCounts);
          if (issue || holding.id !== decision.replaceTargetId ||
              Object.entries(values(holding)).some(([field, value]) => decision.expected[field] !== value)) {
            fail(409, issue || "The reviewed holding changed. Create a new preview.");
          }
          replacements.set(holding.id, applyStatementValues(holding, row));
        }
      }
      const updatedCount = replacements.size;
      const completedAt = new Date().toISOString();
      const changed = added.length > 0 || updatedCount > 0;
      const committedVersion = job.expectedVersion + (changed ? 1 : 0);
      if (changed) {
        const holdings = [...portfolio.holdings.map(holding => replacements.get(holding.id) ?? holding), ...added];
        const projected = PortfolioModel.sanitize({ ...portfolio, holdings }, user.firmId);
        const write = await portfolios.updateOne({ ...portfolioScope, version: versionFilter(portfolio) }, {
          $set: {
            holdings, version: committedVersion, updatedAt: completedAt,
            holdingsCurrentValue: projected.holdingsCurrentValue, totalValue: projected.totalValue,
            investedValue: projected.investedValue, unrealizedPnl: projected.unrealizedPnl, unrealizedPnlPct: projected.unrealizedPnlPct,
          },
        }, { session });
        if (!write.matchedCount) fail(409, "Portfolio changed after preview.");
      }
      const update = { status: "COMPLETED", completedAt, committedVersion, addedCount: added.length, updatedCount, skippedCount };
      const stored = await jobs.updateOne({ ...scope, status: "PENDING_REVIEW" }, { $set: update }, { session });
      if (!stored.matchedCount) fail(409, "Ingestion job changed.");
      return { ...job, ...update };
    }, job => event(user, "INGESTION_COMMITTED", "INGESTION_JOB", jobId, {
      clientId: job.clientId, portfolioId: job.portfolioId, committedVersion: job.committedVersion,
      addedCount: job.addedCount, skippedCount: job.skippedCount, updatedCount: job.updatedCount,
    }));
    return result || getJob(user, jobId);
  }

  async function resolve(user, discrepancyId, note, resolution = "KEEP_EXISTING") {
    if (typeof note !== "string" || !note.trim() || note.length > 2000) fail(400, "A resolution note is required.");
    if (!resolutions.includes(resolution)) fail(400, "Choose how to reconcile the holding.");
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
      if (existing.status === "RESOLVED") {
        if (existing.resolution !== resolution) fail(409, "This conflict already has a different resolution. Create a new preview to change it.");
        return false;
      }
      if (resolution === "USE_STATEMENT_VALUES") {
        if (!existing.replaceTargetId) fail(409, existing.replacementBlockedReason || "Create a new preview to review a replacement.");
        const job = await getJob(user, existing.jobId, session);
        if (!job || job.status !== "PENDING_REVIEW") fail(409, "Only a pending statement preview can replace holdings.");
        const portfolio = await getPortfolio(user, job.portfolioId, session);
        if (portfolioVersion(portfolio) !== job.expectedVersion) fail(409, "Portfolio changed after preview. Create a new preview.");
      }
      const changes = {
        status: "RESOLVED", resolution, resolutionNote: note.trim(),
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
