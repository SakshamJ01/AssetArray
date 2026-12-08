import { vaultExportFileName } from "../../services/vaultFileName";

export type VaultPdfSelection = {
  name: string;
  size: number;
  read: () => Promise<Uint8Array>;
};

export async function pickNativeVaultPdf(_limit: number, _signal: AbortSignal): Promise<VaultPdfSelection | null> {
  throw new Error("The native PDF picker is unavailable.");
}

export async function exportVaultPdf(title: string, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  if (signal.aborted) return;
  const href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  try {
    link.href = href;
    link.download = vaultExportFileName(title);
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
}
