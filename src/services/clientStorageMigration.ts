import { scopedCacheKey } from "./accountCache";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Client } from "../types/wealth";
import {
  filterSyntheticClients,
  isLegacyTestClient,
  partitionSyntheticClients,
} from "./syntheticClients";

/**
 * Versioned client-state migration for browser persistence.
 *
 * History:
 *  - v1 (legacy): a bare JSON array of clients stored under CLIENTS_KEY.
 *                 Includes pre-V4 manual UAT records and automated E2E records.
 *  - v2 (current): an envelope `{ schemaVersion, clients, migratedAt }`.
 *                 Synthetic aggregates and legacy test records are quarantined
 *                 out of the active roster on read.
 *
 * Goals:
 *  - Detect legacy / pre-V4 / test state.
 *  - Migrate legitimate records forward untouched.
 *  - Quarantine clearly identified test/synthetic state (never blind erasure).
 *  - Guarantee a brand-new public user can never inherit old test client state.
 */

export const CLIENTS_SCHEMA_VERSION = 2;

const CLIENTS_KEY = "asset_array_clients";
const CLIENTS_QUARANTINE_KEY = "asset_array_clients_quarantine";
const SCHEMA_VERSION_KEY = "asset_array_clients_schema_version";

type LegacyEnvelope = Client[];
type CurrentEnvelope = {
  schemaVersion: number;
  clients: Client[];
  migratedAt: string;
};
type StoredShape = LegacyEnvelope | CurrentEnvelope | null;

export type MigrationResult = {
  clients: Client[];
  schemaVersion: number;
  quarantined: Client[];
  didMigrate: boolean;
};

function isEnvelope(value: StoredShape): value is CurrentEnvelope {
  return (
    !!value &&
    !Array.isArray(value) &&
    typeof (value as CurrentEnvelope).schemaVersion === "number" &&
    Array.isArray((value as CurrentEnvelope).clients)
  );
}

export class ClientRosterStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClientRosterStorageError";
  }
}

function parseRoster(raw: string): Exclude<StoredShape, null> {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new ClientRosterStorageError("The saved client roster is unreadable. The original data is still in local storage.");
  }
  if (value && typeof value === "object" && !Array.isArray(value) &&
      "schemaVersion" in value && typeof value.schemaVersion === "number" &&
      value.schemaVersion > CLIENTS_SCHEMA_VERSION) {
    throw new ClientRosterStorageError("This client roster requires a newer version of Asset Array.");
  }
  const parsed = value as StoredShape;
  const records = Array.isArray(parsed) ? parsed : isEnvelope(parsed) ? parsed.clients : null;
  if (!records || records.some(client => !client || typeof client !== "object" ||
      typeof client.id !== "string" || !client.id.trim() || typeof client.name !== "string" ||
      ["portfolio", "watchlist", "updateHistory"].some(key =>
        Object.prototype.hasOwnProperty.call(client, key) && !Array.isArray(client[key as keyof Client])))) {
    throw new ClientRosterStorageError("The saved client roster contains invalid records. The original data is still in local storage.");
  }
  return parsed as Exclude<StoredShape, null>;
}

async function writeVerified(key: string, value: string) {
  await AsyncStorage.setItem(key, value);
  if (await AsyncStorage.getItem(key) !== value) throw new ClientRosterStorageError("Local storage did not confirm the client roster write.");
}

async function appendQuarantine(synthetic: Client[], key: string) {
  if (!synthetic.length) return;
  const raw = await AsyncStorage.getItem(key);
  const existing: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(existing)) throw new ClientRosterStorageError("The saved roster quarantine could not be read.");
  const known = new Set(existing.map(item => JSON.stringify(item)));
  const merged = [...existing];
  for (const record of synthetic) {
    const serialized = JSON.stringify(record);
    if (known.has(serialized)) continue;
    known.add(serialized);
    merged.push(record);
  }
  if (merged.length !== existing.length) await writeVerified(key, JSON.stringify(merged));
}

/**
 * Pure migration core. Operates on an already-parsed payload so it is fully
 * unit-testable with no storage dependency.
 *
 * - Synthetic aggregates are always removed from the roster and quarantined.
 * - Legacy test records are quarantined only when migrating from a legacy
 *   (unversioned) store, i.e. pre-V4 state. Versioned current stores have
 *   already been cleaned, so their records are trusted as real user data.
 */
export function migrateClientPayload(
  parsed: StoredShape,
  options: { trustVersioned?: boolean } = {}
): MigrationResult {
  const trustVersioned = options.trustVersioned !== false;

  if (parsed == null) {
    return { clients: [], schemaVersion: CLIENTS_SCHEMA_VERSION, quarantined: [], didMigrate: false };
  }

  const wasVersioned = isEnvelope(parsed);
  const rawClients: Client[] = wasVersioned
    ? (parsed as CurrentEnvelope).clients
    : (parsed as LegacyEnvelope);

  const array = Array.isArray(rawClients) ? rawClients : [];

  // Synthetic aggregates can never be roster members, regardless of version.
  const { real, synthetic } = partitionSyntheticClients(array);

  let quarantined = synthetic;
  let trusted = real;

  if (!wasVersioned || !trustVersioned) {
    // Legacy unversioned store: quarantine known legacy test records too.
    const keep: Client[] = [];
    for (const client of real) {
      if (isLegacyTestClient(client)) quarantined.push(client);
      else keep.push(client);
    }
    trusted = keep;
  }

  const didMigrate =
    quarantined.length > 0 || !wasVersioned || (wasVersioned && (parsed as CurrentEnvelope).schemaVersion !== CLIENTS_SCHEMA_VERSION);

  return {
    clients: trusted,
    schemaVersion: CLIENTS_SCHEMA_VERSION,
    quarantined,
    didMigrate,
  };
}

/**
 * Read, migrate, and re-persist the client roster.
 *
 * Preserve unreadable data in place, and verify quarantine before replacing the
 * active roster. A retry after interruption reuses the existing quarantine.
 */
export async function loadAndMigrateClients(scope?: string): Promise<MigrationResult> {
  const rosterKey = scope ? scopedCacheKey(CLIENTS_KEY, scope) : CLIENTS_KEY;
  const quarantineKey = scope ? scopedCacheKey(CLIENTS_QUARANTINE_KEY, scope) : CLIENTS_QUARANTINE_KEY;
  try {
    const raw = await AsyncStorage.getItem(rosterKey);
    if (raw === null) return migrateClientPayload(null);
    const result = migrateClientPayload(parseRoster(raw));
    if (result.didMigrate) {
      await appendQuarantine(result.quarantined, quarantineKey);
      if (await AsyncStorage.getItem(rosterKey) !== raw) {
        throw new ClientRosterStorageError("The client roster changed during migration. Retry from the latest saved copy.");
      }
      await writeVerified(rosterKey, encodeRoster(result.clients));
    }
    return result;
  } catch (error) {
    if (error instanceof ClientRosterStorageError) throw error;
    throw new ClientRosterStorageError("The client roster could not be loaded or migrated. Check that this browser allows local storage, then try again.");
  }
}

function encodeRoster(clients: Client[]): string {
  const envelope: CurrentEnvelope = { schemaVersion: CLIENTS_SCHEMA_VERSION, clients, migratedAt: new Date().toISOString() };
  return JSON.stringify(envelope);
}

/**
 * Persist clients using the current versioned envelope. Synthetic aggregates
 * are stripped first so they can never be written into the roster store.
 */
export async function persistMigratedClients(clients: Client[], scope?: string): Promise<void> {
  const clean = filterSyntheticClients(clients);
  const key = scope ? scopedCacheKey(CLIENTS_KEY, scope) : CLIENTS_KEY;
  const existing = await AsyncStorage.getItem(key);
  if (existing !== null) parseRoster(existing);
  const encoded = encodeRoster(clean);
  parseRoster(encoded);
  await writeVerified(key, encoded);
}

/**
 * Narrowly scoped reset of the client roster store only. Used by the
 * "Forgot PIN? Reset App Lock" flow. Does NOT clear unrelated application state.
 */
export async function resetClientStorage(): Promise<void> {
  await AsyncStorage.removeItem(CLIENTS_KEY).catch(() => undefined);
  await AsyncStorage.removeItem(SCHEMA_VERSION_KEY).catch(() => undefined);
}

export { CLIENTS_KEY, CLIENTS_QUARANTINE_KEY };
