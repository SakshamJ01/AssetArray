import * as SecureStore from "expo-secure-store";
import { decryptPayload, encryptPayload, newPinSalt } from "../../services/pinCrypto";

const keyName = "asset_array_roster_quarantine_v1";
let keyCreation: Promise<string> | null = null;

function deviceKey(): Promise<string> {
  if (!keyCreation) {
    keyCreation = (async () => {
      const existing = await SecureStore.getItemAsync(keyName);
      if (existing) return existing;
      const value = newPinSalt() + newPinSalt();
      await SecureStore.setItemAsync(keyName, value);
      if (await SecureStore.getItemAsync(keyName) !== value) throw new Error("The local recovery key was not saved.");
      return value;
    })().finally(() => { keyCreation = null; });
  }
  return keyCreation;
}

export async function sealQuarantine(scope: string, value: string): Promise<string> {
  return encryptPayload({ scope, value }, await deviceKey());
}

export async function openQuarantine(scope: string, ciphertext: string): Promise<string> {
  const key = await SecureStore.getItemAsync(keyName);
  if (!key) throw new Error("The local recovery key is missing.");
  const payload = decryptPayload<{ scope: string; value: string }>(ciphertext, key);
  if (payload.scope !== scope || typeof payload.value !== "string") throw new Error("Invalid encrypted roster quarantine.");
  return payload.value;
}
