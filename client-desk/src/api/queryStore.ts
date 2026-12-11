// Scoped in-memory cache + draft store.
// Never persists private API responses or credentials to localStorage/sessionStorage.

interface CacheEntry<T> {
  scopeKey: string;
  value: T;
  updatedAt: number;
}

const queryCache = new Map<string, CacheEntry<unknown>>();
const draftStore = new Map<string, unknown>();
const listeners = new Set<() => void>();

let currentScopeKey = "anonymous";

export function buildScopeKey(firmId?: string | null, userId?: string | null): string {
  if (!firmId || !userId) return "anonymous";
  return `${firmId}:${userId}`;
}

export function getCurrentScopeKey(): string {
  return currentScopeKey;
}

export function setScopeIdentity(firmId?: string | null, userId?: string | null): boolean {
  const nextScope = buildScopeKey(firmId, userId);
  if (nextScope !== currentScopeKey) {
    clearAllCachesAndDrafts();
    currentScopeKey = nextScope;
    return true;
  }
  return false;
}

export function clearAllCachesAndDrafts(): void {
  queryCache.clear();
  draftStore.clear();
  currentScopeKey = "anonymous";
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors during teardown
    }
  }
}

export function subscribeCacheClear(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCachedQuery<T>(key: string, scopeKey = currentScopeKey): T | undefined {
  const entry = queryCache.get(`${scopeKey}::${key}`);
  if (!entry || entry.scopeKey !== scopeKey) return undefined;
  return entry.value as T;
}

export function setCachedQuery<T>(key: string, value: T, scopeKey = currentScopeKey): void {
  if (scopeKey === "anonymous") return;
  queryCache.set(`${scopeKey}::${key}`, {
    scopeKey,
    value,
    updatedAt: Date.now(),
  });
}

export function invalidateQueryPrefix(prefix: string, scopeKey = currentScopeKey): void {
  const fullPrefix = `${scopeKey}::${prefix}`;
  for (const k of queryCache.keys()) {
    if (k.startsWith(fullPrefix)) {
      queryCache.delete(k);
    }
  }
}

export function getDraft<T>(draftKey: string): T | undefined {
  if (currentScopeKey === "anonymous") return undefined;
  return draftStore.get(`${currentScopeKey}::${draftKey}`) as T | undefined;
}

export function setDraft<T>(draftKey: string, value: T): void {
  if (currentScopeKey === "anonymous") return;
  draftStore.set(`${currentScopeKey}::${draftKey}`, value);
}

export function clearDraft(draftKey: string): void {
  draftStore.delete(`${currentScopeKey}::${draftKey}`);
}

export function __getDebugCountsForTest(): { cacheSize: number; draftSize: number } {
  return { cacheSize: queryCache.size, draftSize: draftStore.size };
}
