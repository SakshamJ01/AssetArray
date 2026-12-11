const crypto = require("node:crypto");
const {
  TIMEZONE_DEFAULT,
  PENDING_TASK_STATUSES,
  normalizeEmail,
  normalizePhone,
  hasDemoOrTestProvenance,
} = require("./crmModels");
const { reconcileLinkedPortfolioEvent } = require("./outboxWorker");

const LINK_SCOPES = ["EVENT_DATES", "MINIMAL_LABELS", "SUMMARY"];
const ACTIVE_LINK_STATUSES = ["PENDING_SYNC", "ACTIVE", "STALE", "ERROR"];

function httpError(status, code, message, fieldErrors) {
  return Object.assign(new Error(message), { status, code, ...(fieldErrors ? { fieldErrors } : {}) });
}

function assertExpectedVersion(expectedVersion, fieldName = "expectedVersion") {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw httpError(400, "VALIDATION_ERROR", `${fieldName} must be a non-negative integer.`, {
      [fieldName]: "Must be a non-negative integer.",
    });
  }
}

function validateLinkScopes(rawScopes) {
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw httpError(400, "VALIDATION_ERROR", "scopes must be a non-empty array of supported scopes.", {
      scopes: "Select at least one scope (EVENT_DATES, MINIMAL_LABELS, SUMMARY).",
    });
  }
  const unique = [];
  const seen = new Set();
  for (const raw of rawScopes) {
    if (typeof raw !== "string") {
      throw httpError(400, "VALIDATION_ERROR", "Each scope must be a string.");
    }
    const clean = raw.trim().toUpperCase();
    if (!LINK_SCOPES.includes(clean)) {
      throw httpError(400, "VALIDATION_ERROR", `Unsupported link scope '${raw}'.`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      unique.push(clean);
    }
  }
  return unique;
}

function createCrmIntegrationService({
  dbManager,
  auditedCommit,
  auditLogger,
  crmAccess,
  wealthProjectionService,
}) {
  function col(name) {
    const c = dbManager.getCollection(name);
    if (!c) {
      throw httpError(503, "DB_UNAVAILABLE", "Database storage is unavailable.");
    }
    return c;
  }

  function optCol(name) {
    return dbManager.getCollection(name) || null;
  }

  async function withMutation(mutation, describeEvent) {
    if (auditedCommit) {
      return auditedCommit(mutation, describeEvent);
    }
    const result = await mutation(null);
    if (result && auditLogger) {
      const ev = describeEvent(result);
      const events = Array.isArray(ev) ? ev : [ev];
      for (const item of events) {
        await auditLogger.log(item);
      }
    }
    return result;
  }

  function actorAudit(req, action, entityType, entityId, extra = {}) {
    return {
      firmId: req.tenant.firmId,
      actorId: req.user.id,
      actorUsername: req.user.username,
      actorRole: req.user.role,
      action,
      entityType,
      entityId,
      ...extra,
    };
  }

  async function readWorkspaceSettings(firmId, firmObj, session) {
    const settingsCol = optCol("crmWorkspaceSettings");
    const existing = settingsCol
      ? await settingsCol.findOne({ firmId }, { session, projection: { _id: 0 } })
      : null;
    if (existing) return existing;
    const firmsCol = optCol("firms");
    const firm = firmObj || (firmsCol ? await firmsCol.findOne({ id: firmId }, { session, projection: { _id: 0, name: 1 } }) : null);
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

  async function pullAllEventsForPortfolio(req, portfolioId) {
    const all = [];
    let cursor = null;
    let asOf = null;
    for (let page = 0; page < 50; page++) {
      const res = await wealthProjectionService.getPortfolioEventProjection(req, portfolioId, {
        ...(cursor ? { cursor } : {}),
        limit: 200,
      });
      asOf = res.asOf || asOf;
      if (Array.isArray(res.items)) {
        all.push(...res.items);
      }
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return { asOf, events: all };
  }

  async function listLinkCandidates(req, crmClientId, query = {}) {
    await crmAccess.assertClientAccess(req, crmClientId);
    const firmId = req.tenant.firmId;
    const [{ items: wealthCandidates }, existingLinks] = await Promise.all([
      wealthProjectionService.listPortfolioCandidates(req, { clientRef: query.clientRef }),
      col("crmPortfolioLinks")
        .find(
          { firmId, crmClientId, status: { $in: ACTIVE_LINK_STATUSES } },
          { projection: { _id: 0, id: 1, portfolioId: 1, status: 1, scopes: 1, lastSyncedAt: 1 } },
        )
        .toArray(),
    ]);

    const linkByPortfolioId = new Map(existingLinks.map((l) => [l.portfolioId, l]));
    const items = wealthCandidates.map((candidate) => {
      const existing = linkByPortfolioId.get(candidate.portfolioId);
      return {
        ...candidate,
        alreadyLinked: Boolean(existing),
        alreadyLinkedToClient: Boolean(existing),
        existingLinkId: existing?.id || null,
        existingLinkStatus: existing?.status || null,
      };
    });

    return { clientId: crmClientId, items };
  }

  async function createPortfolioLink(req, crmClientId, body = {}) {
    const data = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const { wealthClientId, portfolioId, consentRef } = data;
    if (!crmAccess.validResourceId(wealthClientId)) {
      throw httpError(400, "VALIDATION_ERROR", "wealthClientId is required.", { wealthClientId: "Required." });
    }
    if (!crmAccess.validResourceId(portfolioId)) {
      throw httpError(400, "VALIDATION_ERROR", "portfolioId is required.", { portfolioId: "Required." });
    }
    const scopes = validateLinkScopes(data.scopes);
    if (typeof consentRef === "string" && /[\r\n\x00-\x1f\x7f]/.test(consentRef)) {
      throw httpError(400, "VALIDATION_ERROR", "consentRef must not contain control characters.", {
        consentRef: "Invalid characters.",
      });
    }
    const cleanConsentRef = typeof consentRef === "string" ? consentRef.trim() : "";
    if (!cleanConsentRef || cleanConsentRef.length > 200) {
      throw httpError(400, "VALIDATION_ERROR", "consentRef is required (1..200 characters).", {
        consentRef: "Required.",
      });
    }

    const firmId = req.tenant.firmId;
    const crmClient = await crmAccess.assertClientAccess(req, crmClientId);
    const { portfolio } = await wealthProjectionService.verifyPortfolioLinkAccess(req, {
      wealthClientId: wealthClientId.trim(),
      portfolioId: portfolioId.trim(),
    });

    const linksCol = col("crmPortfolioLinks");
    const existingActive = await linksCol.findOne(
      {
        firmId,
        crmClientId,
        portfolioId: portfolio.id,
        status: { $in: ACTIVE_LINK_STATUSES },
      },
      { projection: { _id: 0 } },
    );
    if (existingActive) {
      throw httpError(409, "LINK_ALREADY_EXISTS", "An active portfolio link already exists for this client and portfolio.");
    }

    const now = new Date().toISOString();
    const safePortfolioName =
      (typeof portfolio.name === "string" && portfolio.name.trim()) ||
      [portfolio.mandateType, portfolio.custodianType].filter(Boolean).join(" · ") ||
      portfolio.id;

    const pendingLink = {
      id: crypto.randomUUID(),
      firmId,
      crmClientId,
      wealthClientId: portfolio.clientId,
      portfolioId: portfolio.id,
      portfolioName: String(safePortfolioName).slice(0, 160),
      currency: typeof portfolio.currency === "string" ? portfolio.currency : null,
      scopes,
      consentRef: cleanConsentRef,
      status: "PENDING_SYNC",
      linkedBy: req.user.id,
      linkedAt: now,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
      lastSyncedAt: null,
      lastError: null,
      sourceVersion: Number.isInteger(portfolio.version) ? portfolio.version : 0,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    try {
      await withMutation(
        async (session) => {
          const dup = await linksCol.findOne(
            { firmId, crmClientId, portfolioId: portfolio.id, status: { $in: ACTIVE_LINK_STATUSES } },
            { session, projection: { _id: 1 } },
          );
          if (dup) {
            throw httpError(409, "LINK_ALREADY_EXISTS", "An active portfolio link already exists for this client and portfolio.");
          }
          await linksCol.insertOne({ ...pendingLink }, { session });
          return pendingLink;
        },
        (saved) =>
          actorAudit(req, "CRM_PORTFOLIO_LINK_CREATED", "CRM_PORTFOLIO_LINK", saved.id, {
            afterSnapshot: saved,
            metadata: {
              clientId: crmClientId,
              wealthClientId: saved.wealthClientId,
              portfolioId: saved.portfolioId,
              scopes: saved.scopes,
            },
          }),
      );
    } catch (err) {
      if (err?.code === 11000) {
        throw httpError(409, "LINK_ALREADY_EXISTS", "An active portfolio link already exists for this client and portfolio.");
      }
      throw err;
    }

    let eventsSynced = 0;
    let syncError = null;
    let finalLink = pendingLink;
    const syncNow = new Date().toISOString();

    if (scopes.includes("EVENT_DATES")) {
      try {
        const pulled = await pullAllEventsForPortfolio(req, portfolio.id);
        finalLink = await withMutation(
          async (session) => {
            const freshLink = await linksCol.findOne(
              { firmId, id: pendingLink.id },
              { session, projection: { _id: 0 } },
            );
            if (!freshLink || freshLink.status !== "PENDING_SYNC" || freshLink.version !== pendingLink.version) {
              throw httpError(
                409,
                "INVALID_LINK_STATE",
                "Portfolio link was modified or revoked while syncing.",
              );
            }
            const settings = await readWorkspaceSettings(firmId, req.firm, session);
            for (const ev of pulled.events) {
              const res = await reconcileLinkedPortfolioEvent({
                dbManager,
                link: pendingLink,
                crmClient,
                eventPayload: ev,
                settings,
                actorUserId: req.user.id,
                nowIso: syncNow,
                session,
              });
              if (res.applied) eventsSynced++;
            }
            const patch = {
              status: "ACTIVE",
              lastSyncedAt: syncNow,
              lastError: null,
              updatedAt: syncNow,
            };
            const upd = await linksCol.updateOne(
              { firmId, id: pendingLink.id, version: pendingLink.version },
              { $set: patch, $inc: { version: 1 } },
              { session },
            );
            if (upd.matchedCount !== 1) {
              throw httpError(
                409,
                "INVALID_LINK_STATE",
                "Portfolio link was modified or revoked while syncing.",
              );
            }
            return { ...pendingLink, ...patch, version: pendingLink.version + 1 };
          },
          (saved) =>
            actorAudit(req, "CRM_PORTFOLIO_LINK_SYNCED", "CRM_PORTFOLIO_LINK", saved.id, {
              afterSnapshot: saved,
              metadata: { clientId: crmClientId, eventsSynced },
            }),
        );
      } catch (err) {
        if (err?.code === "INVALID_LINK_STATE") {
          throw err;
        }
        syncError = err?.message || "Initial portfolio event pull failed.";
        const failStatus = err?.status === 422 ? "ERROR" : "STALE";
        finalLink = await withMutation(
          async (session) => {
            const freshLink = await linksCol.findOne(
              { firmId, id: pendingLink.id },
              { session, projection: { _id: 0 } },
            );
            if (!freshLink || freshLink.status !== "PENDING_SYNC" || freshLink.version !== pendingLink.version) {
              throw httpError(
                409,
                "INVALID_LINK_STATE",
                "Portfolio link was modified or revoked while syncing.",
              );
            }
            const patch = {
              status: failStatus,
              lastError: String(syncError).slice(0, 500),
              updatedAt: syncNow,
            };
            const upd = await linksCol.updateOne(
              { firmId, id: pendingLink.id, version: pendingLink.version },
              { $set: patch, $inc: { version: 1 } },
              { session },
            );
            if (upd.matchedCount !== 1) {
              throw httpError(
                409,
                "INVALID_LINK_STATE",
                "Portfolio link was modified or revoked while syncing.",
              );
            }
            return { ...pendingLink, ...patch, version: pendingLink.version + 1 };
          },
          (saved) =>
            actorAudit(req, "CRM_PORTFOLIO_LINK_SYNC_FAILED", "CRM_PORTFOLIO_LINK", saved.id, {
              afterSnapshot: saved,
              metadata: { clientId: crmClientId, status: failStatus, error: syncError },
            }),
        );
      }
    } else {
      finalLink = await withMutation(
        async (session) => {
          const freshLink = await linksCol.findOne(
            { firmId, id: pendingLink.id },
            { session, projection: { _id: 0 } },
          );
          if (!freshLink || freshLink.status !== "PENDING_SYNC" || freshLink.version !== pendingLink.version) {
            throw httpError(
              409,
              "INVALID_LINK_STATE",
              "Portfolio link was modified or revoked while syncing.",
            );
          }
          const patch = {
            status: "ACTIVE",
            lastSyncedAt: syncNow,
            lastError: null,
            updatedAt: syncNow,
          };
          const upd = await linksCol.updateOne(
            { firmId, id: pendingLink.id, version: pendingLink.version },
            { $set: patch, $inc: { version: 1 } },
            { session },
          );
          if (upd.matchedCount !== 1) {
            throw httpError(
              409,
              "INVALID_LINK_STATE",
              "Portfolio link was modified or revoked while syncing.",
            );
          }
          return { ...pendingLink, ...patch, version: pendingLink.version + 1 };
        },
        (saved) =>
          actorAudit(req, "CRM_PORTFOLIO_LINK_SYNCED", "CRM_PORTFOLIO_LINK", saved.id, {
            afterSnapshot: saved,
            metadata: { clientId: crmClientId, eventsSynced: 0 },
          }),
      );
    }

    return {
      link: finalLink,
      eventsSynced,
      ...(syncError ? { syncError } : {}),
    };
  }

  async function getPortfolioLink(req, linkId) {
    if (!crmAccess.validResourceId(linkId)) {
      throw httpError(404, "NOT_FOUND", "Portfolio link not found.");
    }
    const firmId = req.tenant.firmId;
    const link = await col("crmPortfolioLinks").findOne({ firmId, id: linkId }, { projection: { _id: 0 } });
    if (!link) {
      throw httpError(404, "NOT_FOUND", "Portfolio link not found.");
    }
    await crmAccess.assertClientAccess(req, link.crmClientId);
    const events = await col("crmFinancialEvents")
      .find({ firmId, linkId: link.id }, { projection: { _id: 0 } })
      .sort({ eventDate: 1 })
      .toArray();
    return { link, events };
  }

  async function revokePortfolioLink(req, linkId, body = {}) {
    assertExpectedVersion(body.expectedVersion);
    const reason =
      typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : "Revoked by adviser";
    const firmId = req.tenant.firmId;
    const now = new Date().toISOString();

    return withMutation(
      async (session) => {
        if (!crmAccess.validResourceId(linkId)) {
          throw httpError(404, "NOT_FOUND", "Portfolio link not found.");
        }
        const linksCol = col("crmPortfolioLinks");
        const current = await linksCol.findOne({ firmId, id: linkId }, { session, projection: { _id: 0 } });
        if (!current) {
          throw httpError(404, "NOT_FOUND", "Portfolio link not found.");
        }
        await crmAccess.assertClientAccess(req, current.crmClientId, { session });
        if (current.version !== body.expectedVersion) {
          throw httpError(409, "VERSION_CONFLICT", "Portfolio link was modified by another request.");
        }
        if (current.status === "REVOKED") {
          throw httpError(409, "INVALID_LINK_STATE", "Portfolio link is already revoked.");
        }

        const patch = {
          status: "REVOKED",
          revokedAt: now,
          revokedBy: req.user.id,
          revokeReason: reason,
          updatedAt: now,
        };
        const upd = await linksCol.updateOne(
          { firmId, id: linkId, version: body.expectedVersion },
          { $set: patch, $inc: { version: 1 } },
          { session },
        );
        if (upd.matchedCount !== 1) {
          throw httpError(409, "VERSION_CONFLICT", "Portfolio link was modified by another request.");
        }

        const taskRes = await col("crmTasks").updateMany(
          {
            firmId,
            linkId: current.id,
            source: "FINANCIAL_EVENT",
            status: { $in: PENDING_TASK_STATUSES },
          },
          {
            $set: {
              status: "CANCELLED",
              cancelledReason: `Portfolio link revoked: ${reason}`,
              sourceCancelled: true,
              updatedAt: now,
            },
            $inc: { version: 1 },
          },
          { session },
        );

        const eventRes = await col("crmFinancialEvents").updateMany(
          {
            firmId,
            linkId: current.id,
            origin: "ASSETARRAY_LINKED",
            status: { $ne: "CANCELLED" },
          },
          {
            $set: {
              status: "CANCELLED",
              cancelReason: `Portfolio link revoked: ${reason}`,
              updatedAt: now,
            },
            $inc: { version: 1 },
          },
          { session },
        );

        return {
          link: { ...current, ...patch, version: current.version + 1 },
          cancelledTasksCount: taskRes.modifiedCount || 0,
          cancelledEventsCount: eventRes.modifiedCount || 0,
        };
      },
      (res) =>
        actorAudit(req, "CRM_PORTFOLIO_LINK_REVOKED", "CRM_PORTFOLIO_LINK", linkId, {
          reason,
          afterSnapshot: res.link,
          metadata: {
            clientId: res.link.crmClientId,
            portfolioId: res.link.portfolioId,
            cancelledTasksCount: res.cancelledTasksCount,
            cancelledEventsCount: res.cancelledEventsCount,
          },
        }),
    );
  }

  async function getClientPortfolioSummary(req, crmClientId, query = {}) {
    await crmAccess.assertClientAccess(req, crmClientId);
    const firmId = req.tenant.firmId;
    const links = await col("crmPortfolioLinks")
      .find(
        { firmId, crmClientId, status: { $in: ACTIVE_LINK_STATUSES } },
        { projection: { _id: 0 } },
      )
      .sort({ linkedAt: -1 })
      .toArray();

    let filtered = links;
    if (query.linkId) {
      filtered = filtered.filter((l) => l.id === String(query.linkId));
    }
    if (query.portfolioId) {
      filtered = filtered.filter((l) => l.portfolioId === String(query.portfolioId));
    }

    if (filtered.length === 0) {
      throw httpError(404, "NOT_FOUND", "No active portfolio link found for this client.");
    }

    const targetLink = filtered.find((l) => Array.isArray(l.scopes) && l.scopes.includes("SUMMARY")) || filtered[0];
    if (!Array.isArray(targetLink.scopes) || !targetLink.scopes.includes("SUMMARY")) {
      throw httpError(403, "SCOPE_DENIED", "Portfolio link does not grant SUMMARY scope.");
    }

    try {
      await wealthProjectionService.verifyPortfolioLinkAccess(req, {
        wealthClientId: targetLink.wealthClientId,
        portfolioId: targetLink.portfolioId,
      });
    } catch (err) {
      if (err?.status === 503) {
        return {
          available: false,
          stale: true,
          linkStatus: targetLink.status,
          lastSyncedAt: targetLink.lastSyncedAt || null,
          lastError: err.message || "Wealth store unavailable.",
          summary: null,
        };
      }
      throw err;
    }

    if (targetLink.status === "STALE" || targetLink.status === "ERROR") {
      return {
        available: false,
        stale: true,
        linkStatus: targetLink.status,
        lastSyncedAt: targetLink.lastSyncedAt || null,
        lastError: targetLink.lastError || null,
        summary: null,
      };
    }

    try {
      const summary = await wealthProjectionService.getPortfolioSummaryProjection(req, targetLink.portfolioId);
      return {
        available: true,
        stale: false,
        linkStatus: targetLink.status,
        lastSyncedAt: targetLink.lastSyncedAt || summary.asOf || null,
        lastError: null,
        summary: {
          ...summary,
          ...(targetLink.portfolioName ? { portfolioName: targetLink.portfolioName } : {}),
        },
      };
    } catch (err) {
      if (err?.status === 503) {
        return {
          available: false,
          stale: true,
          linkStatus: targetLink.status,
          lastSyncedAt: targetLink.lastSyncedAt || null,
          lastError: err.message || "Wealth store unavailable.",
          summary: null,
        };
      }
      throw err;
    }
  }

  async function resyncPortfolioLink(req, linkId) {
    if (!crmAccess.validResourceId(linkId)) {
      throw httpError(404, "NOT_FOUND", "Portfolio link not found.");
    }
    const firmId = req.tenant.firmId;
    const linksCol = col("crmPortfolioLinks");
    const current = await linksCol.findOne({ firmId, id: linkId }, { projection: { _id: 0 } });
    if (!current) {
      throw httpError(404, "NOT_FOUND", "Portfolio link not found.");
    }
    const crmClient = await crmAccess.assertClientAccess(req, current.crmClientId);

    if (current.status === "REVOKED" || current.status === "DENIED") {
      throw httpError(
        409,
        "INVALID_LINK_STATE",
        `Cannot resync a ${current.status.toLowerCase()} portfolio link.`,
      );
    }

    const now = new Date().toISOString();
    try {
      await wealthProjectionService.verifyPortfolioLinkAccess(req, {
        wealthClientId: current.wealthClientId,
        portfolioId: current.portfolioId,
      });
    } catch (err) {
      if (err?.status === 403 || err?.status === 404) {
        const deniedOutcome = await withMutation(
          async (session) => {
            const patch = {
              status: "DENIED",
              lastError: err.message || "Wealth portfolio access revoked.",
              updatedAt: now,
            };
            const upd = await linksCol.updateOne(
              { firmId, id: current.id, version: current.version },
              { $set: patch, $inc: { version: 1 } },
              { session },
            );
            if (upd.matchedCount !== 1) {
              throw httpError(409, "VERSION_CONFLICT", "Portfolio link changed concurrently.");
            }
            const taskRes = await col("crmTasks").updateMany(
              {
                firmId,
                linkId: current.id,
                source: "FINANCIAL_EVENT",
                status: { $in: PENDING_TASK_STATUSES },
              },
              {
                $set: {
                  status: "CANCELLED",
                  cancelledReason: "Wealth portfolio access revoked",
                  sourceCancelled: true,
                  updatedAt: now,
                },
                $inc: { version: 1 },
              },
              { session },
            );
            const eventRes = await col("crmFinancialEvents").updateMany(
              {
                firmId,
                linkId: current.id,
                origin: "ASSETARRAY_LINKED",
                status: { $ne: "CANCELLED" },
              },
              {
                $set: {
                  status: "CANCELLED",
                  cancelReason: "Wealth portfolio access revoked",
                  updatedAt: now,
                },
                $inc: { version: 1 },
              },
              { session },
            );
            return {
              link: { ...current, ...patch, version: current.version + 1 },
              cancelledTasksCount: taskRes.modifiedCount || 0,
              cancelledEventsCount: eventRes.modifiedCount || 0,
            };
          },
          (res) =>
            actorAudit(req, "CRM_PORTFOLIO_LINK_DENIED", "CRM_PORTFOLIO_LINK", current.id, {
              afterSnapshot: res.link,
              metadata: {
                clientId: current.crmClientId,
                portfolioId: current.portfolioId,
                cancelledTasksCount: res.cancelledTasksCount,
                cancelledEventsCount: res.cancelledEventsCount,
              },
            }),
        );
        throw Object.assign(
          httpError(403, "WEALTH_ACCESS_DENIED", "Wealth access to this portfolio was revoked."),
          { link: deniedOutcome.link },
        );
      }

      if (err?.status === 503) {
        await withMutation(
          async (session) => {
            const upd = await linksCol.updateOne(
              { firmId, id: current.id, version: current.version },
              { $set: { status: "STALE", lastError: err.message || "Wealth store unavailable.", updatedAt: now }, $inc: { version: 1 } },
              { session },
            );
            if (upd.matchedCount !== 1) {
              throw httpError(409, "VERSION_CONFLICT", "Portfolio link changed concurrently.");
            }
            return { id: current.id };
          },
          () =>
            actorAudit(req, "CRM_PORTFOLIO_LINK_SYNC_FAILED", "CRM_PORTFOLIO_LINK", current.id, {
              metadata: { clientId: current.crmClientId, status: "STALE", error: err.message },
            }),
        );
      }
      throw err;
    }

    let eventsSynced = 0;
    try {
      const pulled = current.scopes.includes("EVENT_DATES")
        ? await pullAllEventsForPortfolio(req, current.portfolioId)
        : { events: [] };

      const updatedLink = await withMutation(
        async (session) => {
          const settings = await readWorkspaceSettings(firmId, req.firm, session);
          for (const ev of pulled.events) {
            const res = await reconcileLinkedPortfolioEvent({
              dbManager,
              link: current,
              crmClient,
              eventPayload: ev,
              settings,
              actorUserId: req.user.id,
              nowIso: now,
              session,
            });
            if (res.applied) eventsSynced++;
          }
          const patch = {
            status: "ACTIVE",
            lastSyncedAt: now,
            lastError: null,
            updatedAt: now,
          };
          const upd = await linksCol.updateOne(
            { firmId, id: current.id, version: current.version },
            { $set: patch, $inc: { version: 1 } },
            { session },
          );
          if (upd.matchedCount !== 1) {
            throw httpError(409, "VERSION_CONFLICT", "Portfolio link changed concurrently.");
          }
          return { ...current, ...patch, version: current.version + 1 };
        },
        (saved) =>
          actorAudit(req, "CRM_PORTFOLIO_LINK_RESYNCED", "CRM_PORTFOLIO_LINK", saved.id, {
            afterSnapshot: saved,
            metadata: { clientId: current.crmClientId, eventsSynced },
          }),
      );

      return { link: updatedLink, eventsSynced };
    } catch (err) {
      if (err?.status === 503 || err?.status === 422) {
        const failStatus = err.status === 422 ? "ERROR" : "STALE";
        await withMutation(
          async (session) => {
            const upd = await linksCol.updateOne(
              { firmId, id: current.id, version: current.version },
              {
                $set: { status: failStatus, lastError: String(err.message || "Resync failed").slice(0, 500), updatedAt: now },
                $inc: { version: 1 },
              },
              { session },
            );
            if (upd.matchedCount !== 1) {
              throw httpError(409, "VERSION_CONFLICT", "Portfolio link changed concurrently.");
            }
            return { id: current.id };
          },
          () =>
            actorAudit(req, "CRM_PORTFOLIO_LINK_SYNC_FAILED", "CRM_PORTFOLIO_LINK", current.id, {
              metadata: { clientId: current.crmClientId, status: failStatus, error: err.message },
            }),
        );
      }
      throw err;
    }
  }

  async function getCrosswalkPreview(req) {
    const firmId = req.tenant.firmId;
    const clientsCol = optCol("clients");
    const identityLinksCol = optCol("clientIdentityLinks");
    const portfoliosCol = optCol("portfolios");
    const crmClientsCol = col("crmClients");
    const crmLinksCol = col("crmPortfolioLinks");

    const [wealthClients, identityLinks, portfolios, crmClients, crmPortfolioLinks] = await Promise.all([
      clientsCol ? clientsCol.find({ firmId }, { projection: { _id: 0, id: 1, name: 1, email: 1, phone: 1, identityImport: 1, status: 1 } }).toArray() : [],
      identityLinksCol ? identityLinksCol.find({ firmId }, { projection: { _id: 0, id: 1, userId: 1, deviceClientId: 1, clientId: 1, createdAt: 1 } }).toArray() : [],
      portfoliosCol ? portfoliosCol.find({ firmId }, { projection: { _id: 0, id: 1, clientId: 1, name: 1, mandateType: 1, custodianType: 1, currency: 1 } }).toArray() : [],
      crmClientsCol.find({ firmId }, { projection: { _id: 0, id: 1, displayName: 1, normalizedEmail: 1, normalizedPhone: 1, externalRef: 1, archivedAt: 1 } }).toArray(),
      crmLinksCol.find({ firmId }, { projection: { _id: 0 } }).toArray(),
    ]);

    const wealthById = new Map(wealthClients.map((c) => [c.id, c]));
    const portfolioById = new Map(portfolios.map((p) => [p.id, p]));
    const portfoliosByClientId = new Map();
    for (const p of portfolios) {
      const arr = portfoliosByClientId.get(p.clientId) || [];
      arr.push(p.id);
      portfoliosByClientId.set(p.clientId, arr);
    }

    const crmById = new Map(crmClients.map((c) => [c.id, c]));
    const crmByExternalRef = new Map();
    const crmByEmail = new Map();
    const crmByPhone = new Map();
    const duplicateExternalRefs = new Set();

    for (const c of crmClients) {
      if (c.externalRef) {
        if (crmByExternalRef.has(c.externalRef)) duplicateExternalRefs.add(c.externalRef);
        const list = crmByExternalRef.get(c.externalRef) || [];
        list.push(c);
        crmByExternalRef.set(c.externalRef, list);
      }
      if (c.normalizedEmail) {
        const list = crmByEmail.get(c.normalizedEmail) || [];
        list.push(c);
        crmByEmail.set(c.normalizedEmail, list);
      }
      if (c.normalizedPhone) {
        const list = crmByPhone.get(c.normalizedPhone) || [];
        list.push(c);
        crmByPhone.set(c.normalizedPhone, list);
      }
    }

    const activeLinks = crmPortfolioLinks.filter((l) => ACTIVE_LINK_STATUSES.includes(l.status));
    const linkedWealthClientIds = new Set(activeLinks.map((l) => l.wealthClientId));
    const linkedCrmClientIds = new Set(activeLinks.map((l) => l.crmClientId));

    const conflicts = [];
    for (const ref of duplicateExternalRefs) {
      conflicts.push({
        type: "DUPLICATE_EXTERNAL_REF",
        externalRef: ref,
        crmClientIds: (crmByExternalRef.get(ref) || []).map((c) => c.id),
      });
    }

    const linkedPairs = activeLinks.map((link) => {
      const crmClient = crmById.get(link.crmClientId);
      const wealthClient = wealthById.get(link.wealthClientId);
      const portfolio = portfolioById.get(link.portfolioId);
      const isOrphan = !crmClient || !wealthClient || !portfolio || portfolio.clientId !== link.wealthClientId;
      if (isOrphan) {
        conflicts.push({
          type: "ORPHAN_PORTFOLIO_LINK",
          linkId: link.id,
          crmClientId: link.crmClientId,
          wealthClientId: link.wealthClientId,
          portfolioId: link.portfolioId,
        });
      }
      return {
        linkId: link.id,
        status: link.status,
        crmClientId: link.crmClientId,
        crmDisplayName: crmClient?.displayName || null,
        wealthClientId: link.wealthClientId,
        wealthName: wealthClient?.name || null,
        portfolioId: link.portfolioId,
        scopes: link.scopes,
        integrity: isOrphan ? "ORPHAN_TARGET" : "VALID",
      };
    });

    const identityBackfills = identityLinks.map((il) => {
      const wealthClient = wealthById.get(il.clientId);
      const isOrphan = !wealthClient;
      if (isOrphan) {
        conflicts.push({
          type: "ORPHAN_IDENTITY_LINK",
          identityLinkId: il.id,
          deviceClientId: il.deviceClientId,
          wealthClientId: il.clientId,
        });
      }
      return {
        identityLinkId: il.id,
        deviceClientId: il.deviceClientId,
        wealthClientId: il.clientId,
        wealthName: wealthClient?.name || null,
        linkedInCrm: linkedWealthClientIds.has(il.clientId),
        integrity: isOrphan ? "ORPHAN_TARGET" : "VALID",
      };
    });

    const unlinkedWealthClients = wealthClients
      .filter((wc) => !linkedWealthClientIds.has(wc.id))
      .map((wc) => {
        const nEmail = normalizeEmail(wc.email || "");
        const nPhone = normalizePhone(wc.phone || "");
        const candidateMatches = new Map();
        for (const match of crmByExternalRef.get(wc.id) || []) {
          candidateMatches.set(match.id, { crmClientId: match.id, displayName: match.displayName, matchReason: "EXTERNAL_REF" });
        }
        if (wc.identityImport?.deviceClientId) {
          for (const match of crmByExternalRef.get(wc.identityImport.deviceClientId) || []) {
            if (!candidateMatches.has(match.id)) {
              candidateMatches.set(match.id, { crmClientId: match.id, displayName: match.displayName, matchReason: "DEVICE_EXTERNAL_REF" });
            }
          }
        }
        if (nEmail) {
          for (const match of crmByEmail.get(nEmail) || []) {
            if (!candidateMatches.has(match.id)) {
              candidateMatches.set(match.id, { crmClientId: match.id, displayName: match.displayName, matchReason: "EMAIL" });
            }
          }
        }
        if (nPhone) {
          for (const match of crmByPhone.get(nPhone) || []) {
            if (!candidateMatches.has(match.id)) {
              candidateMatches.set(match.id, { crmClientId: match.id, displayName: match.displayName, matchReason: "PHONE" });
            }
          }
        }
        return {
          wealthClientId: wc.id,
          name: wc.name,
          portfolioIds: portfoliosByClientId.get(wc.id) || [],
          isDemoOrTest: hasDemoOrTestProvenance(wc.id) || hasDemoOrTestProvenance(wc.name),
          candidateMatches: [...candidateMatches.values()],
          reviewStatus: "REVIEW_REQUIRED",
        };
      });

    const unlinkedCrmClients = crmClients
      .filter((cc) => !linkedCrmClientIds.has(cc.id))
      .map((cc) => ({
        crmClientId: cc.id,
        displayName: cc.displayName,
        externalRef: cc.externalRef || null,
        archived: cc.archivedAt != null,
      }));

    const snapshotForChecksum = {
      firmId,
      linkedPairs: linkedPairs.map((p) => [p.linkId, p.crmClientId, p.wealthClientId, p.portfolioId, p.status]),
      identityBackfills: identityBackfills.map((i) => [i.identityLinkId, i.deviceClientId, i.wealthClientId]),
      unlinkedWealthIds: unlinkedWealthClients.map((u) => u.wealthClientId).sort(),
      unlinkedCrmIds: unlinkedCrmClients.map((u) => u.crmClientId).sort(),
    };
    const checksum = crypto.createHash("sha256").update(JSON.stringify(snapshotForChecksum)).digest("hex");

    const rows = [];
    const matchedCrmIds = new Set();

    for (const pair of linkedPairs) {
      if (pair.integrity === "VALID") {
        rows.push({
          category: "ALREADY_LINKED",
          wealthClientId: pair.wealthClientId,
          wealthClientName: pair.wealthName,
          crmClientId: pair.crmClientId,
          crmClientName: pair.crmDisplayName,
          portfolioIds: [pair.portfolioId],
          reason: `Active portfolio link (${pair.status})`,
        });
      }
    }

    for (const conflict of conflicts) {
      rows.push({
        category: "CONFLICT",
        wealthClientId: conflict.wealthClientId || null,
        wealthClientName: conflict.wealthClientId ? (wealthById.get(conflict.wealthClientId)?.name || null) : null,
        crmClientId: conflict.crmClientId || (conflict.crmClientIds ? conflict.crmClientIds[0] : null),
        crmClientName: conflict.crmClientId ? (crmById.get(conflict.crmClientId)?.displayName || null) : null,
        portfolioIds: conflict.portfolioId ? [conflict.portfolioId] : [],
        reason:
          conflict.type === "DUPLICATE_EXTERNAL_REF"
            ? `Duplicate externalRef '${conflict.externalRef}' across CRM clients`
            : conflict.type === "ORPHAN_IDENTITY_LINK"
            ? "Orphan device identity link missing wealth client"
            : "Orphan portfolio link pointing to missing wealth or CRM target",
      });
    }

    let exactExternalRefMatches = 0;
    let contactCandidates = 0;
    let wealthOnly = 0;

    for (const wc of unlinkedWealthClients) {
      const extMatch = wc.candidateMatches.find((m) => m.matchReason === "EXTERNAL_REF" || m.matchReason === "DEVICE_EXTERNAL_REF");
      const contactMatch = wc.candidateMatches.find((m) => m.matchReason === "EMAIL" || m.matchReason === "PHONE");
      if (extMatch) {
        exactExternalRefMatches++;
        matchedCrmIds.add(extMatch.crmClientId);
        rows.push({
          category: "EXACT_EXTERNAL_REF",
          wealthClientId: wc.wealthClientId,
          wealthClientName: wc.name,
          crmClientId: extMatch.crmClientId,
          crmClientName: extMatch.displayName,
          portfolioIds: wc.portfolioIds,
          reason: `Matched by ${extMatch.matchReason.toLowerCase().replace(/_/g, " ")} (review required)`,
        });
      } else if (contactMatch) {
        contactCandidates++;
        matchedCrmIds.add(contactMatch.crmClientId);
        rows.push({
          category: "CONTACT_CANDIDATE",
          wealthClientId: wc.wealthClientId,
          wealthClientName: wc.name,
          crmClientId: contactMatch.crmClientId,
          crmClientName: contactMatch.displayName,
          portfolioIds: wc.portfolioIds,
          reason: `Candidate match by normalized ${contactMatch.matchReason.toLowerCase()} (review required)`,
        });
      } else {
        wealthOnly++;
        rows.push({
          category: "WEALTH_ONLY",
          wealthClientId: wc.wealthClientId,
          wealthClientName: wc.name,
          crmClientId: null,
          crmClientName: null,
          portfolioIds: wc.portfolioIds,
          reason: wc.isDemoOrTest ? "Synthetic/demo wealth record only" : "Wealth client with no CRM link or contact match",
        });
      }
    }

    let crmOnly = 0;
    for (const cc of unlinkedCrmClients) {
      if (!matchedCrmIds.has(cc.crmClientId)) {
        crmOnly++;
        rows.push({
          category: "CRM_ONLY",
          wealthClientId: null,
          wealthClientName: null,
          crmClientId: cc.crmClientId,
          crmClientName: cc.displayName,
          portfolioIds: [],
          reason: "CRM client without active portfolio link",
        });
      }
    }

    return {
      dryRun: true,
      readOnly: true,
      firmId,
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      checksum,
      counts: {
        alreadyLinked: linkedPairs.filter((p) => p.integrity === "VALID").length,
        exactExternalRefMatches,
        contactCandidates,
        wealthOnly,
        crmOnly,
        conflicts: conflicts.length,
      },
      rows,
      summary: {
        wealthClientsCount: wealthClients.length,
        crmClientsCount: crmClients.length,
        portfoliosCount: portfolios.length,
        identityLinksCount: identityLinks.length,
        activePortfolioLinksCount: activeLinks.length,
        unlinkedWealthClientsCount: unlinkedWealthClients.length,
        unlinkedCrmClientsCount: unlinkedCrmClients.length,
        conflictsCount: conflicts.length,
      },
      linkedPairs,
      identityBackfills,
      unlinkedWealthClients,
      unlinkedCrmClients,
      conflicts,
    };
  }

  return {
    listLinkCandidates,
    createPortfolioLink,
    getPortfolioLink,
    revokePortfolioLink,
    getClientPortfolioSummary,
    resyncPortfolioLink,
    getCrosswalkPreview,
  };
}

module.exports = {
  LINK_SCOPES,
  ACTIVE_LINK_STATUSES,
  createCrmIntegrationService,
};
