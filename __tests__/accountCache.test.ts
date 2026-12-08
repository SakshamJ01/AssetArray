import { accountCacheScope, OFFLINE_CACHE_SCOPE, scopedCacheKey } from "../src/services/accountCache";
import { DEFAULT_BACKEND_ENDPOINT } from "../src/services/backendEndpoint";

test("switching users and firms selects separate caches without opening legacy data", () => {
  const scope = (firmId: string, id: string) => accountCacheScope(DEFAULT_BACKEND_ENDPOINT, { firmId, id });
  for (const key of ["clients", "goals", "messages", "vault", "market"]) {
    const data = new Map([[key, "unattributed legacy data"]]);
    const a = scopedCacheKey(key, scope("firm-a", "advisor-a"));
    data.set(a, "advisor A");
    expect(data.get(scopedCacheKey(key, scope("firm-a", "advisor-b")))).toBeUndefined();
    expect(data.get(scopedCacheKey(key, scope("firm-b", "advisor-a")))).toBeUndefined();
    expect(data.get(scopedCacheKey(key, OFFLINE_CACHE_SCOPE))).toBeUndefined();
    expect(data.get(scopedCacheKey(key, scope("firm-a", "advisor-a")))).toBe("advisor A");
    expect(data.get(key)).toBe("unattributed legacy data");
  }
});

test("an identity without a firm cannot select an authenticated cache", () => {
  expect(() => accountCacheScope(DEFAULT_BACKEND_ENDPOINT, { id: "advisor-a" })).toThrow(/firm/);
});
