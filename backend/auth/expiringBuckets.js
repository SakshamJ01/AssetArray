function createExpiringBuckets({ capacity, sweepIntervalMs, clock = Date.now }) {
  const buckets = new Map();
  let nextSweep = 0;

  function get(key, now = clock()) {
    const bucket = buckets.get(key);
    if (bucket && bucket.expiresAt <= now) {
      buckets.delete(key);
      return undefined;
    }
    return bucket;
  }

  return {
    get,
    set(key, value) {
      const now = clock();
      if (now >= nextSweep) {
        for (const [storedKey, bucket] of buckets) {
          if (bucket.expiresAt <= now) buckets.delete(storedKey);
        }
        nextSweep = now + sweepIntervalMs;
      }
      if (!get(key, now) && buckets.size >= capacity) return false;
      buckets.set(key, value);
      return true;
    },
    delete(key) {
      buckets.delete(key);
    },
  };
}

function createRateLimiter({ windowMs, limit, capacity = 10000, clock = Date.now }) {
  if (!Number.isSafeInteger(windowMs) || windowMs <= 0 || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error("Rate limit configuration must use positive integers.");
  }
  const buckets = createExpiringBuckets({ capacity, sweepIntervalMs: Math.min(windowMs, 1000), clock });
  return (key) => {
    const now = clock();
    const bucket = buckets.get(key, now);
    const expiresAt = bucket?.expiresAt ?? now + windowMs;
    const count = bucket?.count ?? 0;
    if (count >= limit || !buckets.set(key, { count: count + 1, expiresAt })) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((expiresAt - now) / 1000)) };
    }
    return { allowed: true };
  };
}

module.exports = { createExpiringBuckets, createRateLimiter };
