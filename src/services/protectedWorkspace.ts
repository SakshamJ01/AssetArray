import AsyncStorage from "@react-native-async-storage/async-storage";
import { openQuarantine, sealQuarantine } from "../platform/storage/quarantineCipher";

const PREFIX = "AW1.";
const pending = new Map<string, Promise<void>>();

export async function unwrapWorkspaceValue(key: string, stored: string | null): Promise<string | null> {
  if (stored === null) return null;
  if (stored.startsWith(PREFIX)) return openQuarantine(key, stored.slice(PREFIX.length));
  if (/^AW\d+\./.test(stored)) throw new Error("The saved workspace requires a newer version of Asset Array.");
  return stored;
}

export function isProtectedWorkspaceValue(stored: string) {
  return stored.startsWith(PREFIX);
}

export async function wrapWorkspaceValue(key: string, value: string) {
  const ciphertext = PREFIX + await sealQuarantine(key, value);
  if (await unwrapWorkspaceValue(key, ciphertext) !== value) {
    throw new Error("The encrypted workspace copy could not be verified.");
  }
  return ciphertext;
}

export async function writeWorkspaceValue(key: string, value: string, expected?: string | null) {
  async function write() {
    const ciphertext = await wrapWorkspaceValue(key, value);
    if (expected !== undefined && await AsyncStorage.getItem(key) !== expected) {
      throw new Error("This workspace changed while saving. Retry from the latest saved copy.");
    }
    await AsyncStorage.setItem(key, ciphertext);
    if (await AsyncStorage.getItem(key) !== ciphertext) {
      throw new Error("Local storage did not confirm the workspace write.");
    }
  }
  if (typeof navigator !== "undefined" && navigator.locks) {
    await navigator.locks.request(key, write);
    return;
  }
  const operation = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(write);
  pending.set(key, operation);
  try {
    await operation;
  } finally {
    if (pending.get(key) === operation) pending.delete(key);
  }
}

export async function readAndProtectWorkspaceValue<T>(
  key: string, validate: (value: string) => T, empty: T,
): Promise<T> {
  const stored = await AsyncStorage.getItem(key);
  if (stored === null) return empty;
  const raw = await unwrapWorkspaceValue(key, stored);
  const data = validate(raw!);
  if (!isProtectedWorkspaceValue(stored)) await writeWorkspaceValue(key, raw!, stored);
  return data;
}

export function readWorkspaceRecords<T extends { id: string }>(key: string) {
  return readAndProtectWorkspaceValue<T[]>(key, raw => {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error("The saved workspace contains unreadable records.");
    }
    if (!Array.isArray(value) || value.some(item => !item || typeof item !== "object" ||
        typeof item.id !== "string" || !item.id.trim())) {
      throw new Error("The saved workspace contains unreadable records.");
    }
    return value as T[];
  }, []);
}
