/**
 * AssetArray 4.0 — Cryptographic Source Fingerprinting (Idempotency Engine)
 * Generates deterministic hashes for source data payloads to prevent duplicate ingestion.
 */

import CryptoJS from "crypto-js";
import { Buffer } from "buffer";

export function computeSourceFingerprint(
  tenantId: string,
  sourceType: string,
  rawContent: string | object
): string {
  const normalizedContent =
    typeof rawContent === "string"
      ? rawContent.trim()
      : JSON.stringify(rawContent);

  const hashInput = `${tenantId.trim()}::${sourceType.trim().toUpperCase()}::${normalizedContent}`;
  const bytes = CryptoJS.enc.Base64.parse(Buffer.from(hashInput, "utf8").toString("base64"));
  return CryptoJS.SHA256(bytes).toString(CryptoJS.enc.Hex);
}
