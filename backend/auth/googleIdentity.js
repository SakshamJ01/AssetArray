const { OAuth2Client } = require("google-auth-library");

const googleIssuer = new Set(["accounts.google.com", "https://accounts.google.com"]);
const client = new OAuth2Client();

function normalizeGoogleEmail(input) {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function validateGoogleClaims(payload, audience, now = Math.floor(Date.now() / 1000)) {
  if (!audience || payload?.aud !== audience) throw new Error("Token audience mismatch.");
  if (!googleIssuer.has(payload.iss)) throw new Error("Invalid token issuer.");
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now) throw new Error("Google ID token has expired.");
  if (typeof payload.sub !== "string" || !/^[\w-]{1,255}$/.test(payload.sub)) throw new Error("Google subject is invalid.");
  const email = normalizeGoogleEmail(payload.email);
  if (!email || payload.email_verified !== true) throw new Error("Google account email must be verified.");
  return { googleId: payload.sub, email };
}

async function verifyGoogleIdToken(idToken, audience) {
  const ticket = await client.verifyIdToken({ idToken, audience });
  return validateGoogleClaims(ticket.getPayload(), audience);
}

function registeredGoogleEmail(user) {
  return normalizeGoogleEmail(user?.email || user?.username);
}

function isGoogleCredential(value) {
  return typeof value === "string" && value.length <= 8192 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value);
}

module.exports = { verifyGoogleIdToken, validateGoogleClaims, registeredGoogleEmail, isGoogleCredential };
