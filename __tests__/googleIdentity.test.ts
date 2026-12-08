const { generateKeyPairSync, sign } = require("node:crypto");
const { OAuth2Client } = require("../backend/node_modules/google-auth-library");
const { verifyGoogleIdToken, validateGoogleClaims, registeredGoogleEmail } = require("../backend/auth/googleIdentity");

const audience = "synthetic-assetarray.apps.googleusercontent.com";
const claims = () => ({
  sub: "fixture-google-id", email: "ADVISOR@example.invalid", email_verified: true,
  aud: audience, iss: "https://accounts.google.com", iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 180,
});

test("rejects missing or expired timestamps, wrong issuer and audience, and unverified addresses", () => {
  for (const changed of [
    { aud: "different-client" }, { iss: "https://example.invalid" }, { email_verified: false },
    { exp: undefined }, { exp: Math.floor(Date.now() / 1000) }, { sub: "" },
  ]) expect(() => validateGoogleClaims({ ...claims(), ...changed }, audience)).toThrow();
  expect(validateGoogleClaims(claims(), audience)).toEqual({ googleId: "fixture-google-id", email: "advisor@example.invalid" });
  expect(registeredGoogleEmail({ username: "legacy@example.invalid" })).toBe("legacy@example.invalid");
  expect(registeredGoogleEmail({ email: "actual@example.invalid", username: "other@example.invalid" })).toBe("actual@example.invalid");
});

test("the Google SDK verifies a token signature before the binding receives claims", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "qa-key", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims())).toString("base64url");
  const input = header + "." + payload;
  const signature = sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  const certs = jest.spyOn(OAuth2Client.prototype, "getFederatedSignonCertsAsync").mockResolvedValue({
    certs: { "qa-key": publicKey.export({ type: "spki", format: "pem" }) },
    format: "PEM",
  });
  try {
    await expect(verifyGoogleIdToken(input + "." + signature, audience)).resolves.toMatchObject({ googleId: "fixture-google-id" });
    await expect(verifyGoogleIdToken(input + "." + Buffer.from("wrong").toString("base64url"), audience)).rejects.toThrow();
  } finally {
    certs.mockRestore();
  }
});
