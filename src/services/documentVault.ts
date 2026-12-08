import { Buffer } from "buffer";
import { vaultRecordStorage } from "../platform/storage/vaultRecordStorage";
import { openQuarantine, sealQuarantine } from "../platform/storage/quarantineCipher";
import type { DocumentCategory, FiduciaryDocument } from "../types/wealth";
import { OFFLINE_CACHE_SCOPE, scopedCacheKey } from "./accountCache";
import { newPinSalt } from "./pinCrypto";

export const MAX_VAULT_PDF_BYTES = 1024 * 1024;
const MAX_VAULT_RECORD_BYTES = 3 * 1024 * 1024;
const prefix = "AV1.";
const fileCategories = new Set<DocumentCategory>(["statement", "tax", "legal", "ips", "general"]);

export function documentVaultKey(scope: string, clientId: string) {
  if (!scope.trim() || scope === OFFLINE_CACHE_SCOPE || !clientId.trim()) {
    throw new Error("Sign in and select a client to open the vault.");
  }
  return `${scopedCacheKey("asset_array_document_vault", scope)}:client:${encodeURIComponent(clientId)}`;
}

function validPdf(bytes: Uint8Array) {
  return bytes.length <= MAX_VAULT_PDF_BYTES && bytes.length > 12 &&
    /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(Buffer.from(bytes.subarray(0, 12)).toString("ascii")) &&
    /%%EOF\s*$/.test(Buffer.from(bytes.subarray(-128)).toString("ascii"));
}

export function vaultPdfBytes(record: FiduciaryDocument): Uint8Array<ArrayBuffer> {
  if (typeof record.contentBase64 !== "string" || record.contentBase64.length > Math.ceil(MAX_VAULT_PDF_BYTES / 3) * 4) {
    throw new Error("This record has no available PDF.");
  }
  const bytes = Uint8Array.from(Buffer.from(record.contentBase64, "base64"));
  if (!validPdf(bytes)) throw new Error("The saved PDF could not be read.");
  return bytes;
}

async function readVault(key: string, clientId: string) {
  const source = await vaultRecordStorage.getItem(key);
  if (source === null) return { source, documents: [] as FiduciaryDocument[] };
  if (!source.startsWith(prefix)) throw new Error("The saved vault requires recovery.");
  const documents: unknown = JSON.parse(await openQuarantine(key, source.slice(prefix.length)));
  if (!Array.isArray(documents) || documents.some(record => !record || record.clientId !== clientId ||
      typeof record.id !== "string" || typeof record.name !== "string" || !fileCategories.has(record.category))) {
    throw new Error("The saved vault could not be verified.");
  }
  return { source, documents: documents as FiduciaryDocument[] };
}

export async function listVaultDocuments(scope: string, clientId: string) {
  return (await readVault(documentVaultKey(scope, clientId), clientId)).documents;
}

const pendingWrites = new Map<string, Promise<unknown>>();

async function updateVault(scope: string, clientId: string, change: (documents: FiduciaryDocument[]) => FiduciaryDocument[]): Promise<FiduciaryDocument[]> {
  const key = documentVaultKey(scope, clientId);
  async function write() {
    const { documents, source } = await readVault(key, clientId);
    const updated = change(documents);
    const serialized = JSON.stringify(updated);
    const sealed = prefix + await sealQuarantine(key, serialized);
    if (sealed.length > MAX_VAULT_RECORD_BYTES) throw new Error("This client vault is full. Download and remove a file before adding another.");
    if (await vaultRecordStorage.getItem(key) !== source) throw new Error("The vault changed in another window. Retry the operation.");
    await vaultRecordStorage.setItem(key, sealed);
    if (await vaultRecordStorage.getItem(key) !== sealed) throw new Error("Local storage did not confirm the vault change.");
    return updated;
  }
  if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request(key, write);
  const pending = (pendingWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(write);
  pendingWrites.set(key, pending);
  return pending.finally(() => { if (pendingWrites.get(key) === pending) pendingWrites.delete(key); });
}

export async function saveVaultPdf(input: {
  scope: string; clientId: string; name: string; category: DocumentCategory; notes: string; bytes: Uint8Array;
}) {
  const { scope, clientId, category, bytes } = input;
  const name = input.name.trim();
  if (!name || name.length > 250 || input.notes.length > 2000 || !fileCategories.has(category)) {
    throw new Error("Enter a file title and select an available document category.");
  }
  if (!validPdf(bytes)) throw new Error("Choose a valid PDF of up to 1 MB.");
  const record: FiduciaryDocument = {
    id: `doc-${newPinSalt()}`, clientId, name, category, fileSizeFormatted: `${Math.ceil(bytes.length / 1024)} KB`,
    uploadedAt: new Date().toISOString(), mimeType: "application/pdf", status: "pending_review",
    notes: input.notes.trim() || undefined, contentBase64: Buffer.from(bytes).toString("base64"),
  };
  return updateVault(scope, clientId, documents => [record, ...documents]);
}

export function removeVaultPdf(scope: string, clientId: string, id: string) {
  return updateVault(scope, clientId, documents => documents.filter(record => record.id !== id));
}
