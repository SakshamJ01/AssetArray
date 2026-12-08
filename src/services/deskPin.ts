import CryptoJS from "crypto-js";
import { derivePinKey, newPinSalt } from "./pinCrypto";

export type DeskPinVerifier = {
  version: 1;
  salt: string;
  digest: string;
  biometricEnabled: boolean;
};

export class UnreadableDeskLockError extends Error {}

export function deskPinStorageKey(scope: string): string {
  return "asset_array_desk_pin." + CryptoJS.SHA256(scope).toString();
}

export function isEnrollableDeskPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin) && !/^(\d)\1+$/.test(pin) &&
    !["0123", "1234", "12345", "123456", "4321", "654321"].includes(pin);
}

export function createDeskPinVerifier(pin: string): DeskPinVerifier {
  if (!isEnrollableDeskPin(pin)) throw new Error("Use 4 to 6 digits and avoid common PINs or repeated digits.");
  const salt = newPinSalt();
  return { version: 1, salt, digest: derivePinKey(pin, salt), biometricEnabled: false };
}

export function parseDeskPinVerifier(raw: string | null): DeskPinVerifier | null {
  if (raw === null) return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new UnreadableDeskLockError("The saved desk lock is unreadable.");
  }
  if (!value || value.version !== 1 || typeof value.salt !== "string" ||
      typeof value.digest !== "string" || !/^[a-f0-9]{32}$/.test(value.salt) ||
      !/^[a-f0-9]{64}$/.test(value.digest) || typeof value.biometricEnabled !== "boolean") {
    throw new UnreadableDeskLockError("The saved desk lock is unreadable.");
  }
  return {
    version: 1,
    salt: value.salt,
    digest: value.digest,
    biometricEnabled: value.biometricEnabled,
  };
}

export function matchesDeskPin(pin: string, verifier: DeskPinVerifier): boolean {
  if (!/^\d{4,6}$/.test(pin)) return false;
  const actual = derivePinKey(pin, verifier.salt);
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual.charCodeAt(i) ^ verifier.digest.charCodeAt(i);
  return difference === 0;
}
