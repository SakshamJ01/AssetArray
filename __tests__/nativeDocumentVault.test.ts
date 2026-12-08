import { Paths, Directory, File } from "expo-file-system";
import { getDocumentAsync } from "expo-document-picker";
import { shareAsync } from "expo-sharing";
import { storageService } from "../src/platform/storage/storage";
import { vaultRecordStorage } from "../src/platform/storage/vaultRecordStorage.native";
import { pickNativeVaultPdf, exportVaultPdf } from "../src/platform/storage/vaultFileTransfer.native";
import { documentVaultKey, listVaultDocuments, saveVaultPdf, vaultPdfBytes } from "../src/services/documentVault";

jest.mock("../src/platform/storage/storage", () => {
  const pointers = new Map<string, string>();
  return { storageService: {
    getItem: jest.fn(async (key: string) => pointers.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => { pointers.set(key, value); }),
    removeItem: jest.fn(async (key: string) => { pointers.delete(key); }),
  } };
});
jest.mock("expo-file-system", () => {
  const files = new Map<string, string | Uint8Array>();
  const folders = new Set<string>();
  const join = (segments: any[]) => segments.map(part => (typeof part === "string" ? part : part.uri).replace(/\/$/, "")).join("/");
  class Directory {
    uri: string;
    constructor(...parts: any[]) { this.uri = join(parts); }
    get exists() { return folders.has(this.uri); }
    create() { folders.add(this.uri); }
    delete() {
      for (const key of files.keys()) if (key.startsWith(this.uri + "/")) files.delete(key);
      folders.delete(this.uri);
    }
    list() { return [...files.keys()].filter(key => key.startsWith(this.uri + "/")).map(key => new File(key)); }
  }
  class File {
    uri: string;
    constructor(...parts: any[]) { this.uri = join(parts); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf("/"))); }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.length ?? 0; }
    create() { files.set(this.uri, ""); }
    write(content: string | Uint8Array) { files.set(this.uri, content); }
    text() {
      if (!files.has(this.uri)) throw new Error("Missing generation");
      return Promise.resolve(String(files.get(this.uri)));
    }
    bytes() { return Promise.resolve(files.get(this.uri)); }
    delete() { files.delete(this.uri); }
  }
  return { Directory, File, Paths: { document: new Directory("file:///docs"), cache: new Directory("file:///cache") } };
});
jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("expo-sharing", () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn() }));
jest.mock("../src/platform/storage/vaultRecordStorage", () => require("../src/platform/storage/vaultRecordStorage.native"));
jest.mock("../src/platform/storage/quarantineCipher", () => require("../src/platform/storage/quarantineCipher.native"));
jest.mock("expo-secure-store", () => {
  const keys = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => keys.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { keys.set(key, value); },
  };
});

const pdf = Uint8Array.from(Buffer.from("%PDF-1.7\nSynthetic PDF\n%%EOF\n"));
const vaultDir = () => new Directory(Paths.document, "assetarray-encrypted-vault");
const alive = () => new AbortController().signal;

test("native vault moves only a verified encrypted generation into use and preserves it after a failed replacement", async () => {
  const key = "vault-synthetic-account";
  const inline = "AV1.legacy-encrypted-fixture";
  await storageService.setItem(key, inline);
  await expect(vaultRecordStorage.getItem(key)).resolves.toBe(inline);
  const current = "AV1." + "a".repeat(2_700_000);
  await vaultRecordStorage.setItem(key, current);
  expect(await storageService.getItem(key)).toBeNull();
  expect(await storageService.getItem(key + ":native-file")).toMatch(/^[a-f0-9]{32}$/);
  expect(vaultDir().list()).toHaveLength(1);
  await expect(vaultRecordStorage.getItem(key)).resolves.toBe(current);
  jest.mocked(storageService.setItem).mockRejectedValueOnce(new Error("Pointer write failed"));
  await expect(vaultRecordStorage.setItem(key, "AV1.failed")).rejects.toThrow("Pointer write failed");
  expect(vaultDir().list()).toHaveLength(1);
  await expect(vaultRecordStorage.getItem(key)).resolves.toBe(current);
  await vaultRecordStorage.setItem(key, "AV1.replacement");
  expect(vaultDir().list()).toHaveLength(1);
  await expect(vaultRecordStorage.getItem(key)).resolves.toBe("AV1.replacement");
  await expect(vaultRecordStorage.getItem("different-account")).resolves.toBeNull();
});

test("native picker reads and clears only its own app cache copy", async () => {
  const pickerDir = new Directory(Paths.cache, "DocumentPicker");
  const file = new File(pickerDir, "fixture.pdf");
  file.create();
  file.write(pdf);
  const asset = { name: "fixture.pdf", uri: file.uri, size: pdf.length, lastModified: 0 };
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [asset] });
  const selection = await pickNativeVaultPdf(1024, alive());
  expect(await selection?.read()).toEqual(pdf);
  expect(file.exists).toBe(false);
  file.create();
  file.write(pdf);
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [asset] });
  await expect(pickNativeVaultPdf(1, alive())).rejects.toThrow(/up to 1 MB/);
  expect(file.exists).toBe(false);
  const original = new File(Paths.document, "source.pdf");
  original.create();
  original.write(pdf);
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [{ ...asset, name: "source.pdf", uri: original.uri }] });
  await expect(pickNativeVaultPdf(1024, alive())).rejects.toThrow(/private temporary file/);
  expect(original.exists).toBe(true);
});

test("native export preserves PDF bytes through explicit handoff and removes the temporary file on success or failure", async () => {
  let sharedUri = "";
  jest.mocked(shareAsync).mockImplementationOnce(async uri => {
    sharedUri = uri;
    expect(uri).toMatch(/\/unsafe_name\.pdf$/);
    expect(await new File(uri).bytes()).toEqual(pdf);
  });
  await exportVaultPdf("unsafe/name.pdf", pdf, alive());
  expect(new File(sharedUri).exists).toBe(false);
  jest.mocked(shareAsync).mockImplementationOnce(async uri => {
    sharedUri = uri;
    throw new Error("Native sheet failed");
  });
  await expect(exportVaultPdf("report", pdf, alive())).rejects.toThrow("Native sheet failed");
  expect(new File(sharedUri).exists).toBe(false);
  const controller = new AbortController();
  controller.abort();
  await exportVaultPdf("report", pdf, controller.signal);
  expect(shareAsync).toHaveBeenCalledTimes(2);
});

test("native vault encrypts the actual PDF and rejects copying its ciphertext to another account", async () => {
  const record = { scope: "account-A", clientId: "same-id", name: "Synthetic private PDF", category: "legal" as const, notes: "", bytes: pdf };
  const [saved] = await saveVaultPdf(record);
  const sealed = (await vaultRecordStorage.getItem(documentVaultKey(record.scope, record.clientId)))!;
  expect(sealed).toMatch(/^AV1\./);
  expect(sealed).not.toContain(record.name);
  expect(sealed).not.toContain(Buffer.from(pdf).toString("base64"));
  const [read] = await listVaultDocuments(record.scope, record.clientId);
  expect(read.id).toBe(saved.id);
  expect(vaultPdfBytes(read)).toEqual(pdf);
  await vaultRecordStorage.setItem(documentVaultKey("account-B", record.clientId), sealed);
  await expect(listVaultDocuments("account-B", record.clientId)).rejects.toThrow();
}, 15000);
