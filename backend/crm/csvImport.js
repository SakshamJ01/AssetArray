const { createHash } = require("node:crypto");
const {
  CLIENT_LIFECYCLE_STATUSES,
  CLIENT_PRIORITIES,
  PREFERRED_CHANNELS,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  normalizeTags,
} = require("./crmModels");

const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_CSV_ROWS = 5000;

const HEADER_ALIASES = {
  displayname: "displayName",
  name: "displayName",
  clientname: "displayName",
  fullname: "displayName",
  phone: "phone",
  mobile: "phone",
  phonenumber: "phone",
  contact: "phone",
  email: "email",
  emailaddress: "email",
  city: "city",
  location: "city",
  segment: "segment",
  tier: "segment",
  tags: "tags",
  lifecyclestatus: "lifecycleStatus",
  stage: "lifecycleStatus",
  status: "lifecycleStatus",
  priority: "priority",
  preferredchannel: "preferredChannel",
  channel: "preferredChannel",
  preferredcontacttime: "preferredContactTime",
  contactconsent: "contactConsent",
  consent: "contactConsent",
  externalref: "externalRef",
  notes: "notes",
  note: "notes",
};

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseCsvMatrix(rawText) {
  if (typeof rawText !== "string") {
    throw Object.assign(new Error("csvText must be a string."), { status: 400, code: "VALIDATION_ERROR" });
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_CSV_BYTES) {
    throw Object.assign(new Error("CSV payload exceeds 5 MB limit."), { status: 413, code: "PAYLOAD_TOO_LARGE" });
  }
  const text = stripBom(rawText);
  if (!text.trim()) {
    throw Object.assign(new Error("CSV file is empty."), { status: 400, code: "VALIDATION_ERROR" });
  }

  const rows = [];
  let currentRow = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      if (rows.length > MAX_CSV_ROWS + 1) {
        throw Object.assign(new Error(`CSV exceeds maximum ${MAX_CSV_ROWS} data rows.`), {
          status: 400,
          code: "CSV_ROW_LIMIT_EXCEEDED",
        });
      }
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      if (rows.length > MAX_CSV_ROWS + 1) {
        throw Object.assign(new Error(`CSV exceeds maximum ${MAX_CSV_ROWS} data rows.`), {
          status: 400,
          code: "CSV_ROW_LIMIT_EXCEEDED",
        });
      }
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw Object.assign(new Error("Malformed CSV: unterminated quoted field."), {
      status: 400,
      code: "CSV_MALFORMED",
    });
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  const nonEmptyRows = rows.filter((row) => row.some((cell) => cell.trim() !== ""));
  if (nonEmptyRows.length < 2) {
    throw Object.assign(new Error("CSV must include a header row and at least one data row."), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  }
  const dataRowCount = nonEmptyRows.length - 1;
  if (dataRowCount > MAX_CSV_ROWS) {
    throw Object.assign(new Error(`CSV exceeds maximum ${MAX_CSV_ROWS} data rows.`), {
      status: 400,
      code: "CSV_ROW_LIMIT_EXCEEDED",
    });
  }

  const headers = nonEmptyRows[0].map((h) => h.trim());
  const dataRows = nonEmptyRows.slice(1);
  return { headers, dataRows };
}

const ALLOWED_IMPORT_TARGET_FIELDS = new Set([
  "displayName",
  "phone",
  "email",
  "city",
  "segment",
  "tags",
  "lifecycleStatus",
  "priority",
  "preferredChannel",
  "preferredContactTime",
  "contactConsent",
  "notes",
  "externalRef",
]);

function inferColumnMapping(headers, explicitMapping) {
  if (explicitMapping !== undefined && explicitMapping !== null) {
    if (typeof explicitMapping !== "object" || Array.isArray(explicitMapping)) {
      throw Object.assign(new Error("mapping must be an object."), { status: 400, code: "VALIDATION_ERROR" });
    }
    for (const [colHeader, rawTarget] of Object.entries(explicitMapping)) {
      if (rawTarget === null || rawTarget === undefined) continue;
      if (typeof rawTarget !== "string") {
        throw Object.assign(new Error(`Invalid mapping target for '${colHeader}'.`), {
          status: 400,
          code: "VALIDATION_ERROR",
        });
      }
      const target = rawTarget.trim();
      if (!target) continue;
      if (!ALLOWED_IMPORT_TARGET_FIELDS.has(target)) {
        throw Object.assign(new Error(`Invalid mapping target '${target}'.`), {
          status: 400,
          code: "VALIDATION_ERROR",
        });
      }
    }
  }

  const mapping = {};
  for (const header of headers) {
    if (explicitMapping && Object.prototype.hasOwnProperty.call(explicitMapping, header)) {
      const rawTarget = explicitMapping[header];
      if (rawTarget === null || rawTarget === undefined) {
        continue;
      }
      const target = rawTarget.trim();
      if (target) {
        Object.defineProperty(mapping, header, {
          value: target,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      continue;
    }
    const compact = header.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (Object.prototype.hasOwnProperty.call(HEADER_ALIASES, compact)) {
      Object.defineProperty(mapping, header, {
        value: HEADER_ALIASES[compact],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return mapping;
}

function computeCsvDigest(csvText) {
  return createHash("sha256").update(csvText, "utf8").digest("hex");
}

function parseBooleanCell(raw) {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") {
    if (raw === 1) return true;
    if (raw === 0) return false;
    throw Object.assign(new Error(`Invalid contactConsent value '${String(raw)}'.`), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  }
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (["opted_in", "true", "yes", "y", "1"].includes(lower)) return true;
    if (["opted_out", "unknown", "false", "no", "n", "0", ""].includes(lower)) return false;
  }
  throw Object.assign(new Error(`Invalid contactConsent value '${String(raw)}'.`), {
    status: 400,
    code: "VALIDATION_ERROR",
  });
}

function evaluateImportRows({ headers, dataRows, mapping, existingClients }) {
  const byPhone = new Map();
  const byEmail = new Map();
  const byName = new Map();

  for (const client of existingClients) {
    if (client.normalizedPhone) {
      const list = byPhone.get(client.normalizedPhone) || [];
      list.push(client);
      byPhone.set(client.normalizedPhone, list);
    }
    if (client.normalizedEmail) {
      const list = byEmail.get(client.normalizedEmail) || [];
      list.push(client);
      byEmail.set(client.normalizedEmail, list);
    }
    if (client.normalizedName) {
      const list = byName.get(client.normalizedName) || [];
      list.push(client);
      byName.set(client.normalizedName, list);
    }
  }

  const evaluated = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  dataRows.forEach((cells, idx) => {
    const rowId = `row_${idx + 1}`;
    const raw = {};
    const record = Object.create(null);
    headers.forEach((h, colIdx) => {
      const val = cells[colIdx] !== undefined ? String(cells[colIdx]).trim() : "";
      Object.defineProperty(raw, h, {
        value: val,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const target = Object.prototype.hasOwnProperty.call(mapping, h) ? mapping[h] : undefined;
      if (target && ALLOWED_IMPORT_TARGET_FIELDS.has(target) && val !== "") {
        record[target] = val;
      }
    });

    const errors = [];
    const displayName = typeof record.displayName === "string" ? record.displayName.trim() : "";
    if (!displayName || displayName.length > 160) {
      errors.push("displayName is required and must be <= 160 characters.");
    }

    const phone = record.phone ? String(record.phone).trim().slice(0, 40) : null;
    const email = record.email ? String(record.email).trim().slice(0, 254) : null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push("Invalid email format.");
    }

    const lifecycleStatus = record.lifecycleStatus ? record.lifecycleStatus.toUpperCase() : "LEAD";
    if (!CLIENT_LIFECYCLE_STATUSES.includes(lifecycleStatus)) {
      errors.push(`Invalid lifecycleStatus '${record.lifecycleStatus}'.`);
    }

    const priority = record.priority ? record.priority.toUpperCase() : "MEDIUM";
    if (!CLIENT_PRIORITIES.includes(priority)) {
      errors.push(`Invalid priority '${record.priority}'.`);
    }

    const preferredChannel = record.preferredChannel ? record.preferredChannel.toUpperCase() : "CALL";
    if (!PREFERRED_CHANNELS.includes(preferredChannel)) {
      errors.push(`Invalid preferredChannel '${record.preferredChannel}'.`);
    }

    let contactConsent = true;
    if (record.contactConsent !== undefined) {
      try {
        contactConsent = parseBooleanCell(record.contactConsent);
      } catch (err) {
        errors.push(err.message || `Invalid contactConsent '${record.contactConsent}'.`);
        contactConsent = false;
      }
    }

    const nName = normalizeName(displayName);
    const nPhone = normalizePhone(phone || "");
    const nEmail = normalizeEmail(email || "");

    const candidateMap = new Map();
    if (nPhone && byPhone.has(nPhone)) {
      for (const c of byPhone.get(nPhone)) candidateMap.set(c.id, { id: c.id, displayName: c.displayName, reason: "PHONE_MATCH" });
    }
    if (nEmail && byEmail.has(nEmail)) {
      for (const c of byEmail.get(nEmail)) candidateMap.set(c.id, { id: c.id, displayName: c.displayName, reason: "EMAIL_MATCH" });
    }
    if (nName && byName.has(nName)) {
      for (const c of byName.get(nName)) {
        if (!candidateMap.has(c.id)) {
          candidateMap.set(c.id, { id: c.id, displayName: c.displayName, reason: "NAME_MATCH" });
        }
      }
    }

    const duplicateCandidates = [...candidateMap.values()];
    if (errors.length) errorCount++;
    else if (duplicateCandidates.length) duplicateCount++;
    else validCount++;

    evaluated.push({
      rowId,
      rowNumber: idx + 1,
      raw,
      normalized: {
        displayName,
        phone,
        email,
        city: record.city ? record.city.slice(0, 80) : null,
        segment: record.segment ? record.segment.slice(0, 60) : null,
        tags: record.tags ? normalizeTags(record.tags.split(/[;|,]/)) : [],
        lifecycleStatus,
        priority,
        preferredChannel,
        preferredContactTime: record.preferredContactTime ? record.preferredContactTime.slice(0, 80) : null,
        contactConsent,
        externalRef: record.externalRef ? record.externalRef.slice(0, 120) : null,
        notes: record.notes ? record.notes.slice(0, 4000) : "",
      },
      duplicateCandidates,
      errors,
      suggestedAction: errors.length ? "ERROR" : duplicateCandidates.length ? "SKIP" : "CREATE",
    });
  });

  return {
    rows: evaluated,
    summary: {
      totalRows: evaluated.length,
      validCount,
      duplicateCount,
      errorCount,
    },
  };
}

module.exports = {
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  ALLOWED_IMPORT_TARGET_FIELDS,
  parseCsvMatrix,
  inferColumnMapping,
  computeCsvDigest,
  parseBooleanCell,
  evaluateImportRows,
};
