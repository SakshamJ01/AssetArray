import type { AdvisorMessage, Client, Goal, VaultDocument } from "../types/wealth";
import releaseContract from "../../backend/releaseContract.json";

export type BackupScope = { ownerId: string; firmId: string };
export type BackupWorkspace = {
  clients: Client[];
  marketMessage: string;
  goals: Goal[];
  advisorMessages: AdvisorMessage[];
  vaultDocuments: VaultDocument[];
};

function records(value: unknown, stringFields: readonly string[]): boolean {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  return value.every((item) => {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id.trim() || ids.has(item.id)) {
      return false;
    }
    ids.add(item.id);
    return stringFields.every((field) => typeof item[field] === "string");
  });
}

export function createBackupManifest(scope: BackupScope, workspace: BackupWorkspace) {
  return {
    app: "Asset Array",
    schemaVersion: releaseContract.schemas.workspaceBackup,
    ...scope,
    exportedAt: new Date().toISOString(),
    ...workspace,
  };
}

type RestorableWorkspace = Pick<BackupWorkspace, "clients"> &
  Partial<Omit<BackupWorkspace, "clients">>;

export function readBackupManifest(value: unknown, scope: BackupScope): RestorableWorkspace {
  if (!value || typeof value !== "object") throw new Error("Invalid backup manifest.");
  const data = value as Record<string, unknown>;
  if (data.app !== "Asset Array" || !records(data.clients, []) ||
      (data.schemaVersion !== undefined && data.schemaVersion !== 1 && data.schemaVersion !== 2)) {
    throw new Error("Invalid backup manifest.");
  }
  if (data.schemaVersion !== undefined && (data.ownerId !== scope.ownerId || data.firmId !== scope.firmId)) {
    throw new Error("This backup belongs to another account.");
  }
  const roster = {
    clients: data.clients as Client[],
    marketMessage: typeof data.marketMessage === "string" ? data.marketMessage : undefined,
  };
  if (data.schemaVersion !== 2) return roster;
  if (typeof data.marketMessage !== "string" ||
      !records(data.goals, ["title", "goalType", "targetAmount", "currentAmount", "targetYear", "monthlyContribution", "priority"]) ||
      !records(data.advisorMessages, ["clientName", "title", "body", "date", "status"]) ||
      !records(data.vaultDocuments, ["clientName", "fileName", "category", "date", "status"])) {
    throw new Error("Backup workspace records are incomplete or invalid.");
  }
  return {
    ...roster,
    goals: data.goals as Goal[],
    advisorMessages: data.advisorMessages as AdvisorMessage[],
    vaultDocuments: data.vaultDocuments as VaultDocument[],
  };
}
