import { Buffer } from "buffer";

function openKeys(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("asset-array-device-keys", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("The local recovery key store is unavailable."));
  });
}

async function deviceKey(create: boolean): Promise<CryptoKey> {
  const candidate = create ? await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]) : null;
  const db = await openKeys();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("keys", create ? "readwrite" : "readonly");
      const store = transaction.objectStore("keys");
      const request = store.get("roster-quarantine-v1");
      let key: CryptoKey | null;
      request.onsuccess = () => {
        key = request.result ?? candidate;
        if (!request.result && key) store.add(key, "roster-quarantine-v1");
      };
      transaction.oncomplete = () => key ? resolve(key) : reject(new Error("The local recovery key is missing."));
      transaction.onabort = () => reject(new Error("The local recovery key transaction failed."));
    });
  } finally {
    db.close();
  }
}

export async function sealQuarantine(scope: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(scope) },
    await deviceKey(true), new TextEncoder().encode(value),
  );
  return [Buffer.from(iv).toString("base64"), Buffer.from(ct).toString("base64")].join(".");
}

export async function openQuarantine(scope: string, value: string): Promise<string> {
  const [nonce, ciphertext, extra] = value.split(".");
  if (!nonce || !ciphertext || extra !== undefined) throw new Error("Invalid encrypted roster quarantine.");
  const iv = Uint8Array.from(Buffer.from(nonce, "base64"));
  if (iv.length !== 12) throw new Error("Invalid encrypted roster quarantine.");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(scope) },
    await deviceKey(false), Uint8Array.from(Buffer.from(ciphertext, "base64")),
  );
  return new TextDecoder().decode(plain);
}
