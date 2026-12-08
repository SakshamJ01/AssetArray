import { normalizeBackendEndpoint } from "./backendEndpoint";

export const OFFLINE_CACHE_SCOPE = "offline-v2";

export function accountCacheScope(endpoint: string, user: { firmId?: string; id: string }): string {
  if (!user.firmId?.trim() || !user.id?.trim()) {
    throw new Error("A verified firm and user are required to open the account cache.");
  }
  return encodeURIComponent(JSON.stringify([normalizeBackendEndpoint(endpoint), user.firmId, user.id]));
}

export function scopedCacheKey(key: string, scope: string): string {
  return `${key}:account:${scope}`;
}
