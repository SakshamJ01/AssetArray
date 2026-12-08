type RestoreStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

async function verifyStoredValue(storage: RestoreStorage, key: string, expected: string | null) {
  if (await storage.getItem(key) !== expected) throw new Error("Local storage did not confirm the restore operation.");
}

export async function recoverInterruptedRestore(storage: RestoreStorage, journalKey: string, keys: readonly string[]) {
  const raw = await storage.getItem(journalKey);
  if (raw === null) return;
  const original: unknown = JSON.parse(raw);
  if (!Array.isArray(original) || original.length !== keys.length ||
      original.some((value) => value !== null && typeof value !== "string")) {
    throw new Error("The local restore journal is invalid.");
  }
  for (let i = 0; i < keys.length; i++) {
    const value: string | null = original[i];
    if (value === null) await storage.removeItem(keys[i]);
    else await storage.setItem(keys[i], value);
    await verifyStoredValue(storage, keys[i], value);
  }
  await storage.removeItem(journalKey);
  await verifyStoredValue(storage, journalKey, null);
}

export async function saveWithRestoreJournal(
  storage: RestoreStorage,
  journalKey: string,
  keys: readonly string[],
  save: () => Promise<void>,
) {
  await recoverInterruptedRestore(storage, journalKey, keys);
  const original = await Promise.all(keys.map((key) => storage.getItem(key)));
  const journal = JSON.stringify(original);
  await storage.setItem(journalKey, journal);
  await verifyStoredValue(storage, journalKey, journal);
  try {
    await save();
    await storage.removeItem(journalKey);
    await verifyStoredValue(storage, journalKey, null);
  } catch (error) {
    await recoverInterruptedRestore(storage, journalKey, keys);
    throw error;
  }
}
