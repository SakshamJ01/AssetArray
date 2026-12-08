import CryptoJS from "crypto-js";
import { Buffer } from "buffer";

/**
 * Core-integrity PIN crypto (3.3.x).
 * Replaces SHA256(pin) / AES(passphrase=pin) with PBKDF2 + random salt/IV.
 * Backward compatible: can still decrypt legacy AES(pin) payloads.
 */

const PBKDF2_ITERATIONS = 100000;
const KEY_SIZE_WORDS = 256 / 32;

export type PinKdfParams = {
  saltHex: string;
  iterations: number;
};

export function newPinSalt(): string {
  return CryptoJS.lib.WordArray.random(16).toString(CryptoJS.enc.Hex);
}

export function derivePinKey(pin: string, saltHex: string, iterations = PBKDF2_ITERATIONS): string {
  const salt = CryptoJS.enc.Hex.parse(saltHex);
  return CryptoJS.PBKDF2(pin, salt, { keySize: KEY_SIZE_WORDS, iterations }).toString(CryptoJS.enc.Hex);
}

export function buildOwnerId(pin: string, saltHex?: string): string {
  // Owner ID is a non-secret identifier. When a salt is available it is bound
  // into the hash; legacy callers without salt keep the old derivation.
  const material = saltHex ? `${saltHex}:${pin}` : pin;
  return CryptoJS.SHA256(material).toString().slice(0, 24);
}

type VersionedEnvelope = {
  v: 1;
  salt: string;
  iv: string;
  ct: string;
  iter: number;
};

type AuthenticatedEnvelope = Omit<VersionedEnvelope, "v"> & { v: 2; mac: string };

function backupKeys(pin: string, salt: string) {
  const root = CryptoJS.PBKDF2(pin, CryptoJS.enc.Hex.parse(salt), {
    keySize: KEY_SIZE_WORDS,
    iterations: PBKDF2_ITERATIONS,
  });
  return {
    encryption: CryptoJS.HmacSHA256("AssetArray backup v2 encryption", root),
    authentication: CryptoJS.HmacSHA256("AssetArray backup v2 authentication", root),
  };
}

function envelopeMac(
  envelope: Omit<AuthenticatedEnvelope, "mac">,
  key: ReturnType<typeof CryptoJS.HmacSHA256>,
): string {
  return CryptoJS.HmacSHA256(
    JSON.stringify([envelope.v, envelope.salt, envelope.iv, envelope.ct, envelope.iter]), key,
  ).toString(CryptoJS.enc.Hex);
}

export function encryptPayload(payload: unknown, pin: string, saltHex?: string): string {
  const salt = saltHex || newPinSalt();
  if (!/^[a-f0-9]{32}$/i.test(salt)) throw new Error("Invalid backup encryption salt.");
  const keys = backupKeys(pin, salt);
  const iv = CryptoJS.lib.WordArray.random(16);
  const encrypted = CryptoJS.AES.encrypt(JSON.stringify(payload), keys.encryption, { iv });
  const envelope: Omit<AuthenticatedEnvelope, "mac"> = {
    v: 2,
    salt,
    iv: iv.toString(CryptoJS.enc.Hex),
    ct: encrypted.ciphertext.toString(CryptoJS.enc.Base64),
    iter: PBKDF2_ITERATIONS,
  };
  const mac = envelopeMac(envelope, keys.authentication);
  return `AA2.${Buffer.from(JSON.stringify({ ...envelope, mac })).toString("base64")}`;
}

export function decryptPayload<T>(ciphertext: string, pin: string): T {
  if (ciphertext.startsWith("AA2.")) {
    const envelope = JSON.parse(Buffer.from(ciphertext.slice(4), "base64").toString("utf8")) as AuthenticatedEnvelope;
    const error = "Unable to authenticate backup. Check your PIN and cloud data.";
    if (!envelope || envelope.v !== 2 || envelope.iter !== PBKDF2_ITERATIONS ||
        !/^[a-f0-9]{32}$/i.test(envelope.salt) || !/^[a-f0-9]{32}$/i.test(envelope.iv) ||
        typeof envelope.ct !== "string" || !envelope.ct || !/^[a-f0-9]{64}$/.test(envelope.mac)) {
      throw new Error(error);
    }
    const keys = backupKeys(pin, envelope.salt);
    const expected = envelopeMac(envelope, keys.authentication);
    let difference = 0;
    for (let i = 0; i < expected.length; i++) {
      difference |= expected.charCodeAt(i) ^ envelope.mac.charCodeAt(i);
    }
    if (difference !== 0) throw new Error(error);
    const bytes = CryptoJS.AES.decrypt(
      CryptoJS.lib.CipherParams.create({ ciphertext: CryptoJS.enc.Base64.parse(envelope.ct) }),
      keys.encryption, { iv: CryptoJS.enc.Hex.parse(envelope.iv) },
    );
    return JSON.parse(bytes.toString(CryptoJS.enc.Utf8)) as T;
  }
  if (ciphertext.startsWith("AA1.")) {
    const envelope = JSON.parse(
      Buffer.from(ciphertext.slice(4), "base64").toString("utf8")
    ) as VersionedEnvelope;
    if (!envelope || envelope.v !== 1 || !envelope.salt || !envelope.iv || !envelope.ct ||
        (envelope.iter !== undefined && envelope.iter !== PBKDF2_ITERATIONS)) {
      throw new Error("Unable to decrypt backup. Check your PIN and cloud data.");
    }
    const key = CryptoJS.PBKDF2(pin, CryptoJS.enc.Hex.parse(envelope.salt), {
      keySize: KEY_SIZE_WORDS,
      iterations: envelope.iter || PBKDF2_ITERATIONS,
    });
    const bytes = CryptoJS.AES.decrypt(
      envelope.ct,
      key,
      { iv: CryptoJS.enc.Hex.parse(envelope.iv) } as never
    );
    const raw = bytes.toString(CryptoJS.enc.Utf8);
    if (!raw) throw new Error("Unable to decrypt backup. Check your PIN and cloud data.");
    return JSON.parse(raw) as T;
  }
  // Legacy fallback: raw AES passphrase payloads created before 3.3.x hardening.
  const bytes = CryptoJS.AES.decrypt(ciphertext, pin);
  const raw = bytes.toString(CryptoJS.enc.Utf8);
  if (!raw) throw new Error("Unable to decrypt backup. Check your PIN and cloud data.");
  return JSON.parse(raw) as T;
}

/**
 * Brute-force guard: attempt tracking with progressive delay + temporary lockout.
 * Stored in-memory per session; callers persist lockout metadata if needed.
 */
const attemptMap = new Map<string, { count: number; lockedUntil: number }>();
const MAX_ATTEMPTS = 5;
const LOCK_MS = 60_000;

export function pinAttemptKey(scope = "pin"): string {
  return scope;
}

export function isPinLocked(scope = "pin", now = Date.now()): boolean {
  const s = attemptMap.get(scope);
  return Boolean(s && s.lockedUntil > now);
}

export function recordPinFailure(scope = "pin", now = Date.now()): { count: number; lockedUntil: number } {
  const cur = attemptMap.get(scope) || { count: 0, lockedUntil: 0 };
  const count = cur.count + 1;
  const lockedUntil = count >= MAX_ATTEMPTS ? now + LOCK_MS * Math.pow(2, count - MAX_ATTEMPTS) : cur.lockedUntil;
  attemptMap.set(scope, { count, lockedUntil });
  return { count, lockedUntil };
}

export function clearPinFailures(scope = "pin"): void {
  attemptMap.delete(scope);
}

export function pinLockDelayMs(scope = "pin"): number {
  const s = attemptMap.get(scope);
  if (!s) return 0;
  if (s.lockedUntil > Date.now()) return s.lockedUntil - Date.now();
  // progressive delay: 500ms * failures, capped at 5s
  return Math.min(500 * s.count, 5000);
}
