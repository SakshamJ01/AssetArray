import AsyncStorage from "@react-native-async-storage/async-storage";
import { getInitialSampleDocuments } from "../src/hooks/useDocumentVault";
import { documentVaultKey, listVaultDocuments, removeVaultPdf, saveVaultPdf, vaultPdfBytes } from "../src/services/documentVault";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("../src/platform/storage/quarantineCipher", () => {
  const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
  const key = randomBytes(32);
  return {
    sealQuarantine: async (scope: string, value: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(scope));
      return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
    },
    openQuarantine: async (scope: string, value: string) => {
      const raw = Buffer.from(value, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12))
        .setAAD(Buffer.from(scope)).setAuthTag(raw.subarray(-16));
      return Buffer.concat([cipher.update(raw.subarray(12, -16)), cipher.final()]).toString("utf8");
    },
  };
});

const pdf = Buffer.from("%PDF-1.7\n% Synthetic content\n%%EOF\n");
const account = "firm-1-account-a";
const sharedLocalId = "same-client-id";
const record = { scope: account, clientId: sharedLocalId, bytes: pdf, name: "Private title", notes: "Private note", category: "legal" as const };

beforeEach(async () => { await AsyncStorage.clear(); });

test("sample references carry no bytes or verification", () => {
  const documents = getInitialSampleDocuments(sharedLocalId);
  expect(documents).toHaveLength(2);
  expect(documents.every(row => row.status === "pending_review" && !row.contentBase64)).toBe(true);
});

test("vault stores encrypted PDF bytes by account and client, with no legacy borrowing", async () => {
  await AsyncStorage.setItem("ASSETARRAY_DOCS_" + sharedLocalId, JSON.stringify(getInitialSampleDocuments(sharedLocalId)));
  await expect(listVaultDocuments(account, sharedLocalId)).resolves.toEqual([]);
  const [saved] = await saveVaultPdf(record);
  const key = documentVaultKey(account, sharedLocalId);
  const encrypted = (await AsyncStorage.getItem(key))!;
  expect(encrypted).toMatch(/^AV1\./);
  expect(encrypted).not.toContain(record.name);
  expect(encrypted).not.toContain(pdf.toString("base64"));
  expect(await listVaultDocuments(account, sharedLocalId)).toEqual([saved]);
  expect(Buffer.from(vaultPdfBytes(saved))).toEqual(pdf);
  const otherAccount = "firm-1-account-b";
  expect(await listVaultDocuments(otherAccount, sharedLocalId)).toEqual([]);
  expect(await listVaultDocuments(account, "other-client")).toEqual([]);
  await AsyncStorage.setItem(documentVaultKey(otherAccount, sharedLocalId), encrypted);
  await expect(listVaultDocuments(otherAccount, sharedLocalId)).rejects.toThrow();
  expect(await removeVaultPdf(account, sharedLocalId, saved.id)).toEqual([]);
});

test("invalid, unsupported, and failed uploads do not produce stored records", async () => {
  await expect(saveVaultPdf({ ...record, scope: "offline-v2" })).rejects.toThrow(/Sign in/);
  await expect(saveVaultPdf({ ...record, bytes: Buffer.from("<html>not a PDF</html>") })).rejects.toThrow("valid PDF");
  await expect(saveVaultPdf({ ...record, category: "kyc" })).rejects.toThrow("available document category");
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("Quota exceeded"));
  await expect(saveVaultPdf(record)).rejects.toThrow("Quota exceeded");
  expect(await listVaultDocuments(account, sharedLocalId)).toEqual([]);
  await Promise.all([saveVaultPdf(record), saveVaultPdf({ ...record, name: "Another PDF" })]);
  expect(await listVaultDocuments(account, sharedLocalId)).toHaveLength(2);
});
