import { getDocumentAsync } from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { isAvailableAsync, shareAsync } from "expo-sharing";
import { newPinSalt } from "../../services/pinCrypto";
import { vaultExportFileName } from "../../services/vaultFileName";
import type { VaultPdfSelection } from "./vaultFileTransfer";

function comparablePath(path: string) {
  return path.replace(/\/+$/, "");
}

export async function pickNativeVaultPdf(limit: number, signal: AbortSignal): Promise<VaultPdfSelection | null> {
  if (signal.aborted) return null;
  // Expo SDK 54 copies the selection into the app's private DocumentPicker cache.
  const result = await getDocumentAsync({ type: "application/pdf", multiple: false, copyToCacheDirectory: true });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) return null;
  const file = new File(asset.uri);
  const pickerCache = new Directory(Paths.cache, "DocumentPicker");
  if (comparablePath(file.parentDirectory.uri) !== comparablePath(pickerCache.uri)) {
    throw new Error("The PDF picker did not provide a private temporary file.");
  }
  try {
    if (signal.aborted) return null;
    const size = file.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > limit || (asset.size !== undefined && asset.size > limit)) {
      throw new Error("Choose a readable PDF of up to 1 MB.");
    }
    const bytes = await file.bytes();
    if (signal.aborted) return null;
    if (bytes.length !== size) throw new Error("The PDF changed while it was being read. Pick it again.");
    return { name: asset.name, size: bytes.length, read: async () => bytes };
  } finally {
    if (file.exists) file.delete();
  }
}

let clearedExportCache = false;

export async function exportVaultPdf(title: string, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  if (signal.aborted) return;
  if (!await isAvailableAsync()) throw new Error("The device could not open a PDF export sheet.");
  if (signal.aborted) return;
  const root = new Directory(Paths.cache, "assetarray-vault-exports");
  if (!clearedExportCache) {
    // Remove only our prior-process exports before creating this process's first handoff.
    if (root.exists) root.delete();
    clearedExportCache = true;
  }
  const temporary = new Directory(root, newPinSalt());
  try {
    temporary.create({ intermediates: true });
    const file = new File(temporary, vaultExportFileName(title));
    file.create();
    file.write(bytes);
    if (file.size !== bytes.length) throw new Error("The temporary PDF export could not be verified.");
    if (!signal.aborted) {
      await shareAsync(file.uri, { mimeType: "application/pdf", UTI: "com.adobe.pdf", dialogTitle: "Export PDF" });
    }
  } finally {
    if (temporary.exists) temporary.delete();
  }
}
