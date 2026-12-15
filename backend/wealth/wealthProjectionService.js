const crypto = require("node:crypto");
const { readFixedIncomeTerms } = require("../portfolios/fixedIncomeTerms");
const { createClientAccess, clientAccessFilter, validResourceId } = require("../auth/clientAccess");
const {
  TIMEZONE_DEFAULT,
  FINANCIAL_EVENT_TYPES,
  FINANCIAL_EVENT_STATUSES,
  isValidDateStr,
  isValidTimezone,
  normalizeLeadDays,
  hasDemoOrTestProvenance,
} = require("../crm/crmModels");

const PORTFOLIO_EVENT_TOPIC = "portfolio.event.changed.v1";
const DECIMAL_RE = /^([+-]?)(\d{1,18})(?:\.(\d{1,12}))?(?:e([+-]?\d{1,2}))?$/i;
const DECIMAL_SCALE = 12;
const SOURCE_EVENT_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

function httpError(status, code, message, fieldErrors) {
  return Object.assign(new Error(message), { status, code, ...(fieldErrors ? { fieldErrors } : {}) });
}

function decimalUnits(value) {
  if (value === null || value === undefined || value === "") return null;
  const raw = typeof value === "number" ? (Number.isFinite(value) ? String(value) : null) : value;
  if (typeof raw !== "string") return null;
  const match = DECIMAL_RE.exec(raw.trim());
  if (!match) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  const shift = DECIMAL_SCALE - fraction.length + Number(exponent);
  if (shift < 0 || shift > 30) return null;
  return BigInt(sign + whole + fraction) * 10n ** BigInt(shift);
}

function decimalText(units) {
  if (units === null) return null;
  const absolute = (units < 0n ? -units : units).toString().padStart(DECIMAL_SCALE + 1, "0");
  const fraction = absolute.slice(-DECIMAL_SCALE).replace(/0+$/, "");
  return (units < 0n ? "-" : "") + absolute.slice(0, -DECIMAL_SCALE) + (fraction ? "." + fraction : "");
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function parseLimit(raw, defaultVal = 50, maxVal = 200) {
  if (raw === undefined || raw === null || raw === "") return defaultVal;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw httpError(400, "VALIDATION_ERROR", "limit must be a positive integer.");
  }
  return Math.min(n, maxVal);
}

function encodeCursor(eventDate, sourceEventId) {
  return Buffer.from(JSON.stringify([eventDate ?? "", sourceEventId ?? ""]), "utf8").toString("base64url");
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[1] === "string") {
      return { eventDate: String(parsed[0] ?? ""), sourceEventId: parsed[1] };
    }
  } catch {
    // Fall through
  }
  throw httpError(400, "VALIDATION_ERROR", "Invalid pagination cursor.");
}

function hasUsableFixedIncomeTerms(holdings) {
  if (!Array.isArray(holdings)) return false;
  for (const h of holdings) {
    if (!h || h.assetClass !== "Bonds") continue;
    const terms = readFixedIncomeTerms(h.fixedIncomeTerms);
    if (terms.status === "VERIFIED" || terms.status === "RECORDED") {
      if (terms.maturityDate || (Array.isArray(terms.schedule) && terms.schedule.length > 0)) {
        return true;
      }
    }
  }
  return false;
}

function deriveEventsFromFixedIncomeHoldings(portfolio, nowIso) {
  const holdings = Array.isArray(portfolio?.holdings) ? portfolio.holdings : [];
  const seenIds = new Set();
  const duplicateIds = new Set();
  for (const h of holdings) {
    const hid = typeof h?.id === "string" ? h.id.trim() : "";
    if (!hid) continue;
    if (seenIds.has(hid)) duplicateIds.add(hid);
    seenIds.add(hid);
  }

  const events = [];
  const revision = Number.isInteger(portfolio.version) && portfolio.version > 0 ? portfolio.version : 1;
  const sourceAsOf = portfolio.updatedAt || portfolio.createdAt || nowIso;

  for (const holding of holdings) {
    const hid = typeof holding?.id === "string" ? holding.id.trim() : "";
    if (!hid || duplicateIds.has(hid) || holding.assetClass !== "Bonds") continue;
    const terms = readFixedIncomeTerms(holding.fixedIncomeTerms);
    if (terms.status !== "VERIFIED" && terms.status !== "RECORDED") continue;

    const instrumentRef = sha256Hex(JSON.stringify([portfolio.id, hid]));
    const instrumentLabel =
      typeof holding.assetName === "string" && holding.assetName.trim()
        ? holding.assetName.trim().slice(0, 160)
        : typeof holding.ticker === "string" && holding.ticker.trim()
        ? holding.ticker.trim().slice(0, 80)
        : null;
    const isVerified = terms.status === "VERIFIED";
    const provenance = isVerified ? "ADVISER_VERIFIED" : "INSTRUMENT_TERMS_RECORDED";
    const dateTimezone = terms.calendarTimeZone || TIMEZONE_DEFAULT;
    const sourceVerifiedOn = isVerified ? terms.verificationDate || null : null;

    if (terms.maturityDate) {
      const sourceEventId = sha256Hex(JSON.stringify([instrumentRef, "MATURITY", "maturity"]));
      events.push({
        schemaVersion: 1,
        type: PORTFOLIO_EVENT_TOPIC,
        eventId: sourceEventId,
        firmId: portfolio.firmId,
        wealthClientId: portfolio.clientId,
        portfolioId: portfolio.id,
        sourceEventId,
        sourceRevision: revision,
        instrumentRef,
        instrumentLabel,
        kind: "MATURITY",
        eventDate: terms.maturityDate,
        dateTimezone,
        sourceVerifiedOn,
        status: isVerified ? "CONFIRMED" : "ESTIMATED",
        sourceAsOf,
        occurredAt: sourceAsOf,
        provenance,
        reminderOffsets: [],
      });
    }

    for (const coupon of terms.schedule || []) {
      const sourceEventId = sha256Hex(JSON.stringify([instrumentRef, "COUPON_DUE", coupon.id]));
      let status = "ESTIMATED";
      if (coupon.status === "CANCELLED") status = "CANCELLED";
      else if (isVerified && coupon.status === "CONFIRMED") status = "CONFIRMED";

      events.push({
        schemaVersion: 1,
        type: PORTFOLIO_EVENT_TOPIC,
        eventId: sourceEventId,
        firmId: portfolio.firmId,
        wealthClientId: portfolio.clientId,
        portfolioId: portfolio.id,
        sourceEventId,
        sourceRevision: revision,
        instrumentRef,
        instrumentLabel,
        kind: "COUPON_DUE",
        eventDate: coupon.paymentDate,
        dateTimezone,
        sourceVerifiedOn,
        status,
        sourceAsOf,
        occurredAt: sourceAsOf,
        provenance,
        reminderOffsets: [],
      });
    }
  }

  return events;
}

function toPublicEventProjection(ev) {
  return {
    schemaVersion: ev.schemaVersion || 1,
    type: ev.type || PORTFOLIO_EVENT_TOPIC,
    eventId: ev.eventId || ev.sourceEventId,
    firmId: ev.firmId,
    wealthClientId: ev.wealthClientId,
    portfolioId: ev.portfolioId,
    sourceEventId: ev.sourceEventId,
    sourceRevision: ev.sourceRevision || 1,
    instrumentRef: ev.instrumentRef || null,
    instrumentLabel: ev.instrumentLabel || null,
    kind: ev.kind,
    eventDate: ev.eventDate,
    dateTimezone: ev.dateTimezone || TIMEZONE_DEFAULT,
    sourceVerifiedOn: ev.sourceVerifiedOn || null,
    status: ev.status,
    sourceAsOf: ev.sourceAsOf || ev.occurredAt || null,
    occurredAt: ev.occurredAt || null,
    provenance: ev.provenance || "ADVISER_VERIFIED",
    reminderOffsets: Array.isArray(ev.reminderOffsets) ? ev.reminderOffsets : [],
  };
}

function createWealthProjectionService({ dbManager, auditedCommit, auditLogger, clientAccess: providedClientAccess }) {
  const clientAccess = providedClientAccess || createClientAccess(dbManager);

  function col(name) {
    const c = dbManager.getCollection(name);
    if (!c) {
      throw httpError(503, "WEALTH_STORE_UNAVAILABLE", "Wealth storage is unavailable.");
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

  async function loadAuthorizedPortfolio(req, portfolioId, session) {
    if (!validResourceId(portfolioId)) {
      throw httpError(404, "NOT_FOUND", "Portfolio not found.");
    }
    const firmId = req.tenant?.firmId;
    if (!firmId) {
      throw httpError(403, "TENANT_REQUIRED", "Tenant context is required.");
    }
    const portfolio = await col("portfolios").findOne(
      { firmId, id: portfolioId },
      { session, projection: { _id: 0 } },
    );
    if (!portfolio || !validResourceId(portfolio.clientId)) {
      throw httpError(404, "NOT_FOUND", "Portfolio not found.");
    }
    await clientAccess.check(req, portfolio.clientId, {}, session);
    return portfolio;
  }

  async function verifyPortfolioLinkAccess(req, { wealthClientId, portfolioId }, session) {
    if (!validResourceId(wealthClientId) || !validResourceId(portfolioId)) {
      throw httpError(404, "NOT_FOUND", "Wealth client or portfolio not found.");
    }
    const firmId = req.tenant?.firmId;
    if (!firmId) {
      throw httpError(403, "TENANT_REQUIRED", "Tenant context is required.");
    }
    const client = await clientAccess.check(req, wealthClientId, {}, session);
    const portfolio = await col("portfolios").findOne(
      { firmId, id: portfolioId, clientId: wealthClientId },
      { session, projection: { _id: 0 } },
    );
    if (!portfolio) {
      throw httpError(404, "NOT_FOUND", "Authorized portfolio not found for this wealth client.");
    }
    return { client, portfolio };
  }

  async function listPortfolioCandidates(req, query = {}) {
    const firmId = req.tenant?.firmId;
    if (!firmId) {
      throw httpError(403, "TENANT_REQUIRED", "Tenant context is required.");
    }
    let clientRef = null;
    if (query.clientRef !== undefined && query.clientRef !== null && query.clientRef !== "") {
      if (typeof query.clientRef !== "string" || query.clientRef.length > 200) {
        throw httpError(400, "VALIDATION_ERROR", "clientRef must be a string <= 200 characters.");
      }
      clientRef = query.clientRef.trim();
    }

    const clientQuery = { firmId, ...clientAccessFilter(req) };
    const clients = await col("clients")
      .find(clientQuery, { projection: { _id: 0, id: 1, name: 1, email: 1, phone: 1 } })
      .toArray();
    if (clients.length === 0) {
      return { items: [] };
    }

    const identityLinksCol = optCol("clientIdentityLinks");
    const identityLinks = identityLinksCol
      ? await identityLinksCol
          .find({ firmId, userId: req.user.id }, { projection: { _id: 0, id: 1, clientId: 1, deviceClientId: 1 } })
          .toArray()
      : [];

    const reviewedByClientId = new Map();
    const deviceClientToServerIds = new Map();
    for (const link of identityLinks) {
      if (link.clientId && !reviewedByClientId.has(link.clientId)) {
        reviewedByClientId.set(link.clientId, link.id);
      }
      if (link.deviceClientId && link.clientId) {
        const list = deviceClientToServerIds.get(link.deviceClientId) || [];
        list.push(link.clientId);
        deviceClientToServerIds.set(link.deviceClientId, list);
      }
    }

    let matchedClients = clients;
    if (clientRef) {
      const lower = clientRef.toLowerCase();
      const mappedIds = new Set(deviceClientToServerIds.get(clientRef) || []);
      matchedClients = clients.filter((c) => {
        if (c.id === clientRef || mappedIds.has(c.id)) return true;
        if (typeof c.name === "string" && c.name.toLowerCase().includes(lower)) return true;
        if (typeof c.email === "string" && c.email.toLowerCase().includes(lower)) return true;
        if (typeof c.phone === "string" && c.phone.includes(clientRef)) return true;
        return false;
      });
    }

    if (matchedClients.length === 0) {
      return { items: [] };
    }

    const clientMap = new Map(matchedClients.map((c) => [c.id, c]));
    const portfolios = await col("portfolios")
      .find(
        { firmId, clientId: { $in: [...clientMap.keys()] } },
        {
          projection: {
            _id: 0,
            id: 1,
            clientId: 1,
            name: 1,
            mandateType: 1,
            custodianType: 1,
            currency: 1,
            holdings: 1,
            dataPrivacyMode: 1,
            updatedAt: 1,
            createdAt: 1,
          },
        },
      )
      .toArray();

    const nowIso = new Date().toISOString();
    const items = portfolios
      .filter((p) => clientMap.has(p.clientId))
      .map((p) => {
        const c = clientMap.get(p.clientId);
        const holdings = Array.isArray(p.holdings) ? p.holdings : [];
        const safeName =
          (typeof p.name === "string" && p.name.trim()) ||
          [p.mandateType, p.custodianType].filter(Boolean).join(" · ") ||
          p.id;
        return {
          wealthClientId: p.clientId,
          clientName: c?.name || "Client",
          portfolioId: p.id,
          portfolioName: String(safeName).slice(0, 160),
          currency: typeof p.currency === "string" && /^[A-Z]{3}$/.test(p.currency) ? p.currency : null,
          holdingsCount: holdings.length,
          hasFixedIncomeTerms: hasUsableFixedIncomeTerms(holdings),
          dataPrivacyMode: p.dataPrivacyMode || "DATA_MINIMIZED",
          reviewedLinkId: reviewedByClientId.get(p.clientId) || null,
          asOf: p.updatedAt || p.createdAt || nowIso,
        };
      })
      .sort((a, b) => a.clientName.localeCompare(b.clientName) || a.portfolioId.localeCompare(b.portfolioId));

    return { items };
  }

  async function getPortfolioEventProjection(req, portfolioId, query = {}) {
    const portfolio = await loadAuthorizedPortfolio(req, portfolioId);
    const firmId = req.tenant.firmId;
    const limit = parseLimit(query.limit, 50, 200);
    const cursor = decodeCursor(query.cursor);
    const nowIso = new Date().toISOString();

    const projectionsCol = optCol("portfolioEventProjections");
    const identityLinksCol = optCol("clientIdentityLinks");

    let portfolioFilter = { portfolioId: portfolio.id };
    if (identityLinksCol) {
      const clientPortfolioCount = await col("portfolios").countDocuments({ firmId, clientId: portfolio.clientId });
      const links = await identityLinksCol
        .find({ firmId, clientId: portfolio.clientId }, { projection: { _id: 0, id: 1 } })
        .toArray();
      const devicePortfolioIds = [];
      for (const link of links) {
        if (portfolio.identityLinkId === link.id || clientPortfolioCount === 1) {
          devicePortfolioIds.push(sha256Hex("device-portfolio:" + link.id));
        }
      }
      if (devicePortfolioIds.length > 0) {
        portfolioFilter = { portfolioId: { $in: [portfolio.id, ...devicePortfolioIds] } };
      }
    }

    const storedRows = projectionsCol
      ? await projectionsCol
          .find({ firmId, wealthClientId: portfolio.clientId, ...portfolioFilter }, { projection: { _id: 0 } })
          .toArray()
      : [];

    const mergedBySourceId = new Map();
    for (const derived of deriveEventsFromFixedIncomeHoldings(portfolio, nowIso)) {
      mergedBySourceId.set(derived.sourceEventId, toPublicEventProjection(derived));
    }
    for (const row of storedRows) {
      const pub = toPublicEventProjection({ ...row, portfolioId: portfolio.id });
      const existing = mergedBySourceId.get(pub.sourceEventId);
      if (!existing || pub.sourceRevision >= existing.sourceRevision) {
        mergedBySourceId.set(pub.sourceEventId, pub);
      }
    }

    const isProd = process.env.NODE_ENV === "production";
    let items = [...mergedBySourceId.values()]
      .filter((ev) => !(isProd && hasDemoOrTestProvenance(ev.provenance)))
      .sort((a, b) => {
        const cmp = String(a.eventDate || "").localeCompare(String(b.eventDate || ""));
        return cmp !== 0 ? cmp : String(a.sourceEventId).localeCompare(String(b.sourceEventId));
      });

    if (cursor) {
      items = items.filter(
        (ev) =>
          String(ev.eventDate || "") > cursor.eventDate ||
          (String(ev.eventDate || "") === cursor.eventDate && String(ev.sourceEventId) > cursor.sourceEventId),
      );
    }

    const hasMore = items.length > limit;
    const paged = hasMore ? items.slice(0, limit) : items;
    const last = paged[paged.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.eventDate, last.sourceEventId) : null;

    return {
      portfolioId: portfolio.id,
      wealthClientId: portfolio.clientId,
      asOf: portfolio.updatedAt || portfolio.createdAt || nowIso,
      items: paged,
      nextCursor,
    };
  }

  async function getPortfolioSummaryProjection(req, portfolioId) {
    const portfolio = await loadAuthorizedPortfolio(req, portfolioId);
    const holdings = Array.isArray(portfolio.holdings) ? portfolio.holdings : [];
    const holdingsCount = holdings.length;

    let knownValuedCount = 0;
    let unknownValuedCount = 0;
    let recordedSum = 0n;

    for (const holding of holdings) {
      const units = decimalUnits(holding?.currentValue);
      if (units === null) {
        unknownValuedCount++;
      } else {
        knownValuedCount++;
        recordedSum += units;
      }
    }

    let totalRecordedValue = null;
    if (holdingsCount === 0) {
      totalRecordedValue = "0";
    } else if (unknownValuedCount === 0) {
      totalRecordedValue = decimalText(recordedSum);
    }

    const cashUnits = decimalUnits(portfolio.cashBalance);
    const cashBalance = cashUnits === null ? null : decimalText(cashUnits);

    let dataQuality = "INSUFFICIENT_DATA";
    if (holdingsCount > 0 && unknownValuedCount === 0) {
      dataQuality = "COMPLETE";
    } else if (knownValuedCount > 0 && unknownValuedCount > 0) {
      dataQuality = "PARTIAL";
    }

    return {
      portfolioId: portfolio.id,
      wealthClientId: portfolio.clientId,
      holdingsCount,
      knownValuedCount,
      unknownValuedCount,
      totalRecordedValue,
      cashBalance,
      currency: typeof portfolio.currency === "string" && /^[A-Z]{3}$/.test(portfolio.currency) ? portfolio.currency : null,
      dataQuality,
      dataPrivacyMode: portfolio.dataPrivacyMode || "DATA_MINIMIZED",
      version: Number.isInteger(portfolio.version) && portfolio.version >= 0 ? portfolio.version : 0,
      asOf: portfolio.updatedAt || portfolio.createdAt || new Date().toISOString(),
    };
  }

  async function publishEventProjection(req, body = {}) {
    const firmId = req.tenant?.firmId;
    if (!firmId) {
      throw httpError(403, "TENANT_REQUIRED", "Tenant context is required.");
    }

    const data = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const {
      portfolioId,
      wealthClientId,
      sourceEventId,
      status,
      expectedRevision,
      sharingConfirmed,
      instrumentRef,
      instrumentLabel,
      kind,
      eventDate,
      dateTimezone,
      sourceVerifiedOn,
      sourceAsOf,
      provenance: rawProvenance,
      reminderOffsets: rawOffsets,
      linkId,
    } = data;

    if (sharingConfirmed !== true) {
      throw httpError(400, "VALIDATION_ERROR", "sharingConfirmed must be true.");
    }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw httpError(400, "VALIDATION_ERROR", "expectedRevision must be a non-negative integer.");
    }
    if (!validResourceId(portfolioId)) {
      throw httpError(400, "VALIDATION_ERROR", "portfolioId is required.");
    }
    if (typeof sourceEventId !== "string" || !SOURCE_EVENT_ID_RE.test(sourceEventId.trim())) {
      throw httpError(400, "VALIDATION_ERROR", "sourceEventId is invalid.");
    }
    const cleanSourceEventId = sourceEventId.trim();

    const normalizedStatus = typeof status === "string" ? status.trim().toUpperCase() : "";
    if (!FINANCIAL_EVENT_STATUSES.includes(normalizedStatus)) {
      throw httpError(400, "VALIDATION_ERROR", "Invalid event projection status.");
    }

    const provenance =
      typeof rawProvenance === "string" && rawProvenance.trim()
        ? rawProvenance.trim().slice(0, 60)
        : "ADVISER_VERIFIED";
    if (process.env.NODE_ENV === "production" && hasDemoOrTestProvenance(provenance)) {
      throw httpError(422, "UNTRUSTED_PROVENANCE", "Demo or test provenance events are rejected in production.");
    }

    let normalizedKind = null;
    let normalizedDate = null;
    let normalizedTz = TIMEZONE_DEFAULT;
    let normalizedInstrumentRef = null;
    let normalizedVerifiedOn = null;

    if (normalizedStatus !== "CANCELLED") {
      normalizedKind = typeof kind === "string" ? kind.trim().toUpperCase() : "";
      if (!FINANCIAL_EVENT_TYPES.includes(normalizedKind)) {
        throw httpError(400, "VALIDATION_ERROR", "Invalid financial event kind.");
      }
      if (!isValidDateStr(eventDate)) {
        throw httpError(400, "VALIDATION_ERROR", "eventDate must be a valid YYYY-MM-DD calendar date.");
      }
      normalizedDate = eventDate;
      normalizedTz = dateTimezone !== undefined && dateTimezone !== null && dateTimezone !== ""
        ? String(dateTimezone).trim()
        : TIMEZONE_DEFAULT;
      if (!isValidTimezone(normalizedTz)) {
        throw httpError(400, "VALIDATION_ERROR", "dateTimezone must be a valid IANA timezone.");
      }
      if (typeof instrumentRef === "string" && instrumentRef.trim()) {
        if (!SOURCE_EVENT_ID_RE.test(instrumentRef.trim())) {
          throw httpError(400, "VALIDATION_ERROR", "instrumentRef is invalid.");
        }
        normalizedInstrumentRef = instrumentRef.trim();
      } else {
        normalizedInstrumentRef = sha256Hex(JSON.stringify([portfolioId, cleanSourceEventId]));
      }
    } else {
      if (kind !== undefined) {
        normalizedKind = String(kind).trim().toUpperCase();
        if (!FINANCIAL_EVENT_TYPES.includes(normalizedKind)) {
          throw httpError(400, "VALIDATION_ERROR", "Invalid financial event kind.");
        }
      }
      if (eventDate !== undefined) {
        if (!isValidDateStr(eventDate)) {
          throw httpError(400, "VALIDATION_ERROR", "eventDate must be a valid YYYY-MM-DD calendar date.");
        }
        normalizedDate = eventDate;
      }
      if (dateTimezone !== undefined && dateTimezone !== null && dateTimezone !== "") {
        if (!isValidTimezone(String(dateTimezone).trim())) {
          throw httpError(400, "VALIDATION_ERROR", "dateTimezone must be a valid IANA timezone.");
        }
        normalizedTz = String(dateTimezone).trim();
      }
    }

    if (sourceVerifiedOn !== undefined && sourceVerifiedOn !== null && sourceVerifiedOn !== "") {
      if (!isValidDateStr(sourceVerifiedOn)) {
        throw httpError(400, "VALIDATION_ERROR", "sourceVerifiedOn must be a valid YYYY-MM-DD date.");
      }
      normalizedVerifiedOn = sourceVerifiedOn;
    }

    let normalizedLabel = undefined;
    if (instrumentLabel !== undefined) {
      normalizedLabel =
        typeof instrumentLabel === "string" && instrumentLabel.trim()
          ? instrumentLabel.trim().slice(0, 160)
          : null;
    }

    let reminderOffsets;
    if (rawOffsets !== undefined) {
      reminderOffsets = normalizeLeadDays(rawOffsets, []);
    }

    const projectionsCol = col("portfolioEventProjections");
    const outboxCol = optCol("crmOutboxEvents");
    const now = new Date().toISOString();
    const cleanSourceAsOf =
      typeof sourceAsOf === "string" && Number.isFinite(Date.parse(sourceAsOf))
        ? new Date(sourceAsOf).toISOString()
        : now;

    const outcome = await withMutation(
      async (session) => {
        const portfolio = await loadAuthorizedPortfolio(req, portfolioId, session);
        if (wealthClientId !== undefined && wealthClientId !== portfolio.clientId) {
          throw httpError(400, "VALIDATION_ERROR", "wealthClientId does not match the portfolio owner.");
        }

        const effectiveLinkId = typeof linkId === "string" && linkId.trim() ? linkId.trim() : portfolio.id;
        const query = { firmId, portfolioId: portfolio.id, sourceEventId: cleanSourceEventId };
        const current = await projectionsCol.findOne(query, { session, projection: { _id: 0 } });

        const currentRev = current?.sourceRevision ?? 0;
        if (currentRev !== expectedRevision) {
          throw httpError(409, "VERSION_CONFLICT", "Event projection changed concurrently. Refresh and retry.");
        }
        if (!current && normalizedStatus === "CANCELLED") {
          throw httpError(404, "NOT_FOUND", "Event projection not found.");
        }

        const nextOffsets = reminderOffsets !== undefined ? reminderOffsets : current?.reminderOffsets ?? [];
        const nextKind = normalizedKind || current?.kind;
        const nextDate = normalizedDate || current?.eventDate;
        const nextTz = dateTimezone !== undefined ? normalizedTz : current?.dateTimezone || normalizedTz;
        const nextInstrumentRef = normalizedInstrumentRef || current?.instrumentRef;
        const nextLabel = normalizedLabel !== undefined ? normalizedLabel : current?.instrumentLabel ?? null;
        const nextVerifiedOn = sourceVerifiedOn !== undefined ? normalizedVerifiedOn : current?.sourceVerifiedOn ?? null;

        let saved;
        if (current) {
          const patch = {
            kind: nextKind,
            instrumentRef: nextInstrumentRef,
            instrumentLabel: nextLabel,
            eventDate: nextDate,
            dateTimezone: nextTz,
            sourceVerifiedOn: nextVerifiedOn,
            status: normalizedStatus,
            sourceRevision: expectedRevision + 1,
            sourceAsOf: cleanSourceAsOf,
            occurredAt: now,
            provenance,
            reminderOffsets: nextOffsets,
          };
          const upd = await projectionsCol.updateOne(
            { ...query, sourceRevision: expectedRevision },
            { $set: patch },
            { session },
          );
          if (upd.matchedCount !== 1) {
            throw httpError(409, "VERSION_CONFLICT", "Event projection changed concurrently. Refresh and retry.");
          }
          saved = { ...current, ...patch };
        } else {
          saved = {
            schemaVersion: 1,
            type: PORTFOLIO_EVENT_TOPIC,
            eventId: crypto.randomUUID(),
            firmId,
            userId: req.user.id,
            linkId: effectiveLinkId,
            wealthClientId: portfolio.clientId,
            portfolioId: portfolio.id,
            sourceEventId: cleanSourceEventId,
            sourceRevision: 1,
            instrumentRef: nextInstrumentRef,
            instrumentLabel: nextLabel,
            kind: nextKind,
            eventDate: nextDate,
            dateTimezone: nextTz,
            sourceVerifiedOn: nextVerifiedOn,
            status: normalizedStatus,
            sourceAsOf: cleanSourceAsOf,
            occurredAt: now,
            provenance,
            reminderOffsets: nextOffsets,
          };
          try {
            await projectionsCol.insertOne({ ...saved }, { session });
          } catch (err) {
            if (err?.code === 11000) {
              throw httpError(409, "VERSION_CONFLICT", "Event projection changed concurrently. Refresh and retry.");
            }
            throw err;
          }
        }

        if (outboxCol) {
          const outboxEventId = crypto.randomUUID();
          await outboxCol.insertOne(
            {
              eventId: outboxEventId,
              topic: PORTFOLIO_EVENT_TOPIC,
              firmId,
              aggregateType: "PORTFOLIO_EVENT",
              aggregateId: saved.eventId,
              aggregateVersion: saved.sourceRevision,
              payload: {
                schemaVersion: 1,
                eventId: outboxEventId,
                type: PORTFOLIO_EVENT_TOPIC,
                firmId,
                wealthClientId: saved.wealthClientId,
                portfolioId: saved.portfolioId,
                sourceEventId: saved.sourceEventId,
                sourceRevision: saved.sourceRevision,
                kind: saved.kind,
                instrumentRef: saved.instrumentRef,
                instrumentLabel: saved.instrumentLabel || null,
                eventDate: saved.eventDate,
                dateTimezone: saved.dateTimezone,
                status: saved.status,
                sourceVerifiedOn: saved.sourceVerifiedOn || null,
                sourceAsOf: saved.sourceAsOf,
                occurredAt: saved.occurredAt,
                provenance: saved.provenance,
                reminderOffsets: saved.reminderOffsets,
              },
              occurredAt: now,
              state: "PENDING",
              attempts: 0,
              availableAt: now,
            },
            { session },
          );
        }

        return { saved, created: !current };
      },
      ({ saved }) => ({
        firmId,
        actorId: req.user.id,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        action: saved.status === "CANCELLED" ? "PORTFOLIO_EVENT_CANCELLED" : "PORTFOLIO_EVENT_PUBLISHED",
        entityType: "PORTFOLIO_EVENT",
        entityId: saved.eventId,
        metadata: {
          clientId: saved.wealthClientId,
          portfolioId: saved.portfolioId,
          kind: saved.kind,
          revision: saved.sourceRevision,
        },
      }),
    );

    return {
      created: outcome.created,
      event: toPublicEventProjection(outcome.saved),
    };
  }

  return {
    verifyPortfolioLinkAccess,
    listPortfolioCandidates,
    getPortfolioEventProjection,
    getPortfolioSummaryProjection,
    publishEventProjection,
  };
}

module.exports = {
  PORTFOLIO_EVENT_TOPIC,
  createWealthProjectionService,
  deriveEventsFromFixedIncomeHoldings,
};
