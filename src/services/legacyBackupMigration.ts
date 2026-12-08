import { createBackupManifest, readBackupManifest, type BackupScope } from "./backupManifest";
import { decryptPayload, encryptPayload } from "./pinCrypto";
import { isLegacyTestClient, isSyntheticClient } from "./syntheticClients";

export function prepareLegacyBackup(ciphertext: string, oldPin: string, newPassphrase: string, scope: BackupScope) {
  const decoded = decryptPayload<unknown>(ciphertext, oldPin);
  const backup = readBackupManifest(decoded, scope);
  const clients = backup.clients.filter(client => !isSyntheticClient(client) && !isLegacyTestClient(client));
  if (clients.some(client => typeof client.name !== "string")) throw new Error("The older backup contains unreadable client records.");
  const manifest = backup.goals && backup.advisorMessages && backup.vaultDocuments
    ? createBackupManifest(scope, {
      clients, marketMessage: backup.marketMessage ?? "", goals: backup.goals,
      advisorMessages: backup.advisorMessages, vaultDocuments: backup.vaultDocuments,
    })
    // A roster-only source cannot replace the workspace's goals, messages, or vault.
    : { app: "Asset Array", schemaVersion: 1, ...scope, clients, marketMessage: backup.marketMessage };
  return { ciphertext: encryptPayload(manifest, newPassphrase), clientCount: clients.length };
}
