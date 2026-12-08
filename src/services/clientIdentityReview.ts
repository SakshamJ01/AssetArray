import type { Client } from "../types/wealth";
import { isLegacyTestClient, isSyntheticClient } from "./syntheticClients";

type IdentityField = "name" | "email" | "phone";
export type ClientIdentity = { id: string; name: string; email?: string | null; phone?: string | null };
export type ClientIdentityLink = { id: string; deviceClientId: string; clientId: string | null };
export type ClientIdentitySnapshot = {
  clients: (ClientIdentity & { version: number })[];
  links: ClientIdentityLink[];
  canManageLinks: boolean;
};
export type ClientIdentityLinkInput = { deviceClientId: string; clientId: string; expectedVersion: number; reviewConfirmed: true };
export type ClientIdentityBackfill = { deviceClientId: string; name: string; email: string | null; phone: string | null; reviewConfirmed: true };
export type ClientIdentityChange = ClientIdentityLinkInput | { removeLinkId: string } | { backfill: ClientIdentityBackfill };

type ReviewStatus = "Match" | "Different identity fields" | "Device only" | "Server only" | "Duplicate ID" | "Invalid ID";

export type IdentityReviewRow = {
  id: string;
  name: string;
  status: ReviewStatus;
  differences?: IdentityField[];
};

const identityFields: IdentityField[] = ["name", "email", "phone"];

export function compareIdentityFields(device: ClientIdentity, server: ClientIdentity) {
  return identityFields.filter(field => (device[field] ?? "").trim() !== (server[field] ?? "").trim());
}

function byExactId(identities: readonly ClientIdentity[]) {
  const byId = new Map<string, ClientIdentity[]>();
  for (const identity of identities) {
    const records = byId.get(identity.id) ?? [];
    records.push(identity);
    byId.set(identity.id, records);
  }
  return byId;
}

export function reviewableClients(localClients: readonly Client[]) {
  return localClients.filter(client => !isSyntheticClient(client) && !isLegacyTestClient(client));
}

export function reviewClientIdentities(localClients: readonly Client[], serverClients: readonly ClientIdentity[]) {
  const device = byExactId(reviewableClients(localClients));
  const server = byExactId(serverClients);
  const rows: IdentityReviewRow[] = [];
  for (const id of new Set([...device.keys(), ...server.keys()])) {
    const deviceRecords = device.get(id) ?? [];
    const serverRecords = server.get(id) ?? [];
    const name = (deviceRecords[0] ?? serverRecords[0]).name;
    if (!id.trim() || id.length > 200) {
      rows.push({ id, name, status: "Invalid ID" });
    } else if (deviceRecords.length > 1 || serverRecords.length > 1) {
      rows.push({ id, name, status: "Duplicate ID" });
    } else if (!deviceRecords.length || !serverRecords.length) {
      rows.push({ id, name, status: deviceRecords.length ? "Device only" : "Server only" });
    } else {
      const [deviceIdentity] = deviceRecords;
      const [serverIdentity] = serverRecords;
      const differences = compareIdentityFields(deviceIdentity, serverIdentity);
      rows.push({ id, name, status: differences.length ? "Different identity fields" : "Match", differences });
    }
  }
  return rows;
}
