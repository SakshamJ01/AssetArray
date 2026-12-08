import { createBackupManifest, readBackupManifest } from "../src/services/backupManifest";
import { decryptPayload, encryptPayload } from "../src/services/pinCrypto";
import { recoverInterruptedRestore, saveWithRestoreJournal } from "../src/services/restoreJournal";
import { prepareLegacyBackup } from "../src/services/legacyBackupMigration";

const scope = { ownerId: "owner-a", firmId: "firm-a" };

test("encrypted workspace backup restores all supported fields and rejects another firm", () => {
  const workspace = {
    clients: [],
    marketMessage: "Synthetic note",
    goals: [{
      id: "goal-1", title: "Retirement", goalType: "Retirement" as const, targetAmount: "500",
      currentAmount: "10", targetYear: "2040", monthlyContribution: "2", priority: "Core" as const,
    }],
    advisorMessages: [{
      id: "msg-1", clientName: "Test", title: "Hello", body: "Synthetic", date: "2026-01-01", status: "Pending" as const,
    }],
    vaultDocuments: [{
      id: "vault-1", clientName: "Test", fileName: "report.pdf", category: "Report" as const,
      date: "2026-01-01", status: "Stored" as const,
    }],
  };
  const passphrase = "synthetic backup phrase only";
  const encrypted = encryptPayload(createBackupManifest(scope, workspace), passphrase);
  const decoded = decryptPayload(encrypted, passphrase);
  expect(readBackupManifest(decoded, scope)).toEqual(workspace);
  expect(() => readBackupManifest(decoded, { ...scope, firmId: "firm-b" })).toThrow(/another account/);
  expect(() => readBackupManifest({ ...createBackupManifest(scope, workspace), goals: null }, scope))
    .toThrow(/incomplete or invalid/);
});

test("legacy roster-only backups do not supply replacement goals, messages or vault records", () => {
  const roster = { clients: [], marketMessage: "Old" };
  expect(readBackupManifest({ app: "Asset Array", ...roster }, scope)).toEqual(roster);
});

test("legacy backup migration re-encrypts an owned roster and retains roster-only restore behavior", () => {
  const oldPin = "4827";
  const passphrase = "synthetic replacement backup";
  const oldCiphertext = encryptPayload({
    app: "Asset Array", clients: [
      { id: "real", name: "Synthetic legitimate client" },
      { id: "sample", name: "E2E_TEST Fixture" },
    ],
  }, oldPin);
  const result = prepareLegacyBackup(oldCiphertext, oldPin, passphrase, scope);
  expect(result.clientCount).toBe(1);
  expect(result.ciphertext).not.toBe(oldCiphertext);
  const manifest = decryptPayload(result.ciphertext, passphrase);
  expect(readBackupManifest(manifest, scope)).toEqual({ clients: [{ id: "real", name: "Synthetic legitimate client" }] });
  expect(() => readBackupManifest(manifest, { ...scope, ownerId: "another-user" })).toThrow(/another account/);
  expect(() => decryptPayload(result.ciphertext, oldPin)).toThrow();
});

function memoryStorage(data = new Map<string, string>()) {
  return {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => { data.set(key, value); },
    removeItem: async (key: string) => { data.delete(key); },
  };
}

test("failed and interrupted restores roll back the full local workspace", async () => {
  const storage = memoryStorage(new Map([["roster", "original"], ["message", "old"]]));
  const keys = ["roster", "message"];
  await expect(saveWithRestoreJournal(storage, "journal", keys, async () => {
    await storage.setItem("roster", "partially-restored");
    throw new Error("storage rejected restore");
  })).rejects.toThrow("storage rejected restore");
  expect(await storage.getItem("roster")).toBe("original");
  expect(await storage.getItem("journal")).toBeNull();

  await storage.setItem("journal", JSON.stringify(["original", "old"]));
  await storage.setItem("message", "interrupted edit");
  await recoverInterruptedRestore(storage, "journal", keys);
  expect(await storage.getItem("message")).toBe("old");
  expect(await storage.getItem("journal")).toBeNull();
});

test("restore never starts before its recovery journal is confirmed", async () => {
  const storage = memoryStorage(new Map([["roster", "original"]]));
  jest.spyOn(storage, "setItem").mockResolvedValueOnce(undefined);
  const save = jest.fn();
  await expect(saveWithRestoreJournal(storage, "journal", ["roster"], save)).rejects.toThrow("did not confirm");
  expect(save).not.toHaveBeenCalled();
  expect(await storage.getItem("roster")).toBe("original");
});
