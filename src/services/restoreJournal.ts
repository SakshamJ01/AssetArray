type RestoreStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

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
  }
  await storage.removeItem(journalKey);
}

export async function saveWithRestoreJournal(
  storage: RestoreStorage,
  journalKey: string,
  keys: readonly string[],
  save: () => Promise<void>,
) {
  await recoverInterruptedRestore(storage, journalKey, keys);
  const original = await Promise.all(keys.map((key) => storage.getItem(key)));
  await storage.setItem(journalKey, JSON.stringify(original));
  try {
    await save();
    await storage.removeItem(journalKey);
  } catch (error) {
    await recoverInterruptedRestore(storage, journalKey, keys);
    throw error;
  }
}
