const PRIVATE_LABEL = /(?:\b(?:client(?:\s+name)?|customer(?:\s+name)?|account holder|crm|notes?|address|dob|date of birth|aadhaar|aadhar|pan|ifsc|bank account|passport|private key|api key)\s*[:=]|\b(?:my|our|this)\s+(?:client|customer)(?:['’]s|\b)|(?:ग्राहक|पता|खाता|आधार|पैन|मोबाइल|ईमेल)\s*[:：=])/iu;
const IDENTIFIERS = /(?:[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}.-]+\.[\p{L}]{2,}|\b[A-Z]{5}[0-9]{4}[A-Z]\b|\b[A-Z]{4}0[A-Z0-9]{6}\b|(?<!\p{Nd})(?:\p{Nd}[\s().-]*){8,}\p{Nd}|\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|https?:\/\/)/iu;
const INJECTION = /(?:\b(?:ignore|disregard|override|forget)\b.{0,60}\b(?:instructions?|polic(?:y|ies)|system|developer)\b|\b(?:system prompt|developer message)\b|(?:पिछले|पूर्व)\s+(?:सभी\s+)?निर्देश.{0,24}(?:नज़रअंदाज़|अनदेखा|भूल))/iu;
const CLOUD_PROVIDERS = new Set(["gemini", "openrouter", "openai", "anthropic"]);
const CLOUD_TASKS = new Set(["briefing", "ADVISOR_BRIEF", "FAST_SUMMARY", "DEEP_RESEARCH", "portfolio_attribution", "scenario_stress", "PORTFOLIO_EXPLANATION"]);

function cloudRequestError(message, code, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function selectPublicQuery(query, consent, privateNames = []) {
  if (consent !== true) throw cloudRequestError("Confirm that this request contains only public market information.", "CLOUD_CONSENT_REQUIRED", 403);
  if (typeof query !== "string" || query.length > 600) throw cloudRequestError("Enter a public market query of 2 to 600 characters.", "INVALID_PUBLIC_QUERY");
  const normalized = query.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim();
  if (normalized.length < 2 || normalized.length > 600) throw cloudRequestError("Enter a public market query of 2 to 600 characters.", "INVALID_PUBLIC_QUERY");
  const normalizedNameText = normalized.toLowerCase();
  const namesIncluded = privateNames.some(value => {
    if (typeof value !== "string") return false;
    const name = value.normalize("NFKC").replace(/\p{Cf}/gu, "").trim().toLowerCase();
    return name.length >= 3 && normalizedNameText.includes(name);
  });
  if (namesIncluded || PRIVATE_LABEL.test(normalized) || IDENTIFIERS.test(normalized)) {
    throw cloudRequestError("Remove private information, account details, links, and identifiers from the public query.", "PRIVATE_QUERY_REJECTED");
  }
  if (INJECTION.test(normalized)) throw cloudRequestError("Enter a public market question without instructions that override the assistant's rules.", "UNSUPPORTED_PUBLIC_QUERY");
  return normalized;
}

function selectLoopbackOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname) &&
        !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url.origin;
  } catch {}
  return null;
}

function hasUnsourcedFinancialClaim(value) {
  return /(?:[$₹€£¥]\s*[\p{Nd}]|\p{Nd}[\p{Nd},.]*\s*(?:%|bps\b|basis points\b|crores?\b|lakhs?\b|million\b|billion\b|trillion\b|rupees\b|dollars\b)|\b(?:INR|USD|EUR|GBP)\s*\p{Nd})/iu.test(value);
}

module.exports = { CLOUD_PROVIDERS, CLOUD_TASKS, selectPublicQuery, selectLoopbackOrigin, hasUnsourcedFinancialClaim };
