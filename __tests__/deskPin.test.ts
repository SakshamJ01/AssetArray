import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createDeskPinVerifier, deskPinStorageKey, isEnrollableDeskPin, matchesDeskPin, parseDeskPinVerifier,
} from "../src/services/deskPin";

test("enrollment rejects placeholder and common PINs, and persists only a salted verifier", () => {
  for (const invalid of ["0000", "111111", "1234", "12ab", "1234567", "345"]) {
    expect(isEnrollableDeskPin(invalid)).toBe(false);
  }
  const verifier = createDeskPinVerifier("5728");
  const parsed = parseDeskPinVerifier(JSON.stringify(verifier));
  expect(parsed).toEqual(verifier);
  expect(parsed).not.toHaveProperty("pin");
  expect(verifier.digest).toHaveLength(64);
  expect(verifier.biometricEnabled).toBe(false);
  expect(matchesDeskPin("5728", verifier)).toBe(true);
  expect(matchesDeskPin("5729", verifier)).toBe(false);
});

test("account lock storage keys are separate and compatible with SecureStore", () => {
  const first = deskPinStorageKey("host:firm-a:user-a");
  expect(first).toMatch(/^[a-z0-9_.-]+$/);
  expect(first).not.toBe(deskPinStorageKey("host:firm-a:user-b"));
  expect(() => parseDeskPinVerifier("0000")).toThrow(/unreadable/);
});

test("password and Google sign-in both stop at the desk lock", () => {
  const source = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
  expect(source).not.toMatch(/set(?:StoredPin|SecureItem)\([^\n]*"0000"/);
  expect(source.match(/await acceptDeskSignIn\(session, endpoint\)/g)).toHaveLength(2);
  expect(source).toContain("if (!isUnlocked || !deskPinVerifier)");
  expect(source).not.toContain("<InvestorPortalScreen");
});
