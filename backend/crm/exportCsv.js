const FORMULA_PREFIX_RE = /^(?:[\s\t\r\n]*[=+\-@]|[\t\r\n])/;

function escapeCsvCell(value) {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsvLine(cells) {
  return cells.map(escapeCsvCell).join(",");
}

const EXPORT_SCHEMAS = {
  CLIENTS: {
    filename: "clients-export.csv",
    headers: ["id", "displayName", "phone", "email", "city", "segment", "lifecycleStatus", "priority", "preferredChannel", "contactConsent", "lastContactAt", "tags"],
    mapRow: (r) => [
      r.id,
      r.displayName,
      r.phone || "",
      r.email || "",
      r.city || "",
      r.segment || "",
      r.lifecycleStatus || "",
      r.priority || "",
      r.preferredChannel || "",
      r.contactConsent ? "true" : "false",
      r.lastContactAt || "",
      Array.isArray(r.tags) ? r.tags.join("; ") : "",
    ],
  },
  TASKS: {
    filename: "tasks-export.csv",
    headers: ["id", "clientId", "clientDisplayName", "title", "type", "priority", "dueDate", "status", "source", "completedAt", "outcome"],
    mapRow: (r) => [
      r.id,
      r.clientId,
      r.clientDisplayName || "",
      r.title,
      r.type || "",
      r.priority || "",
      r.dueDate || "",
      r.status || "",
      r.source || "",
      r.completedAt || "",
      r.outcome || "",
    ],
  },
  OPPORTUNITIES: {
    filename: "opportunities-export.csv",
    headers: ["id", "clientId", "clientDisplayName", "productCategory", "stage", "indicatedAmount", "currency", "outcomeReason", "updatedAt"],
    mapRow: (r) => [
      r.id,
      r.clientId,
      r.clientDisplayName || "",
      r.productCategory || "",
      r.stage || "",
      r.indicatedAmount || "",
      r.currency || "INR",
      r.outcomeReason || "",
      r.updatedAt || "",
    ],
  },
  MATURITIES: {
    filename: "maturities-export.csv",
    headers: ["id", "clientId", "clientDisplayName", "type", "instrumentLabel", "eventDate", "timezone", "status", "origin", "provenance"],
    mapRow: (r) => [
      r.id,
      r.clientId,
      r.clientDisplayName || "",
      r.type || "",
      r.instrumentLabel || "",
      r.eventDate || "",
      r.timezone || "Asia/Kolkata",
      r.status || "",
      r.origin || "",
      r.provenance || "",
    ],
  },
};

function buildCsvExport(kind, rows) {
  const schema = EXPORT_SCHEMAS[kind];
  if (!schema) {
    throw Object.assign(new Error("Unsupported export kind."), { status: 400, code: "VALIDATION_ERROR" });
  }
  const lines = [toCsvLine(schema.headers), ...rows.map((r) => toCsvLine(schema.mapRow(r)))];
  return {
    filename: schema.filename,
    contentType: "text/csv; charset=utf-8",
    csv: lines.join("\r\n"),
    rowCount: rows.length,
  };
}

module.exports = {
  escapeCsvCell,
  toCsvLine,
  EXPORT_SCHEMAS,
  buildCsvExport,
};
