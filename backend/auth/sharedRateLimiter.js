const { createHmac } = require("node:crypto");

function createSharedRateLimiter({ getCollection, secret, clock = Date.now }) {
  return async function consume({ namespace, key, windowMs, limit }) {
    const collection = getCollection();
    if (!collection) throw new Error("Rate limit storage is unavailable.");
    const now = clock();
    const windowEnd = (Math.floor(now / windowMs) + 1) * windowMs;
    const id = createHmac("sha256", secret)
      .update(JSON.stringify([namespace, key, windowEnd])).digest("hex");
    const update = [{
      $set: {
        count: { $min: [{ $add: [{ $ifNull: ["$count", 0] }, 1] }, limit + 1] },
        expiresAt: new Date(windowEnd),
      },
    }];
    const options = { returnDocument: "after", projection: { count: 1 }, maxTimeMS: 1500 };
    let bucket;
    try {
      bucket = await collection.findOneAndUpdate({ _id: id }, update, { ...options, upsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
      // Two instances may race to insert the same initial bucket.
      bucket = await collection.findOneAndUpdate({ _id: id }, update, options);
    }
    if (!bucket) throw new Error("Rate limit bucket is unavailable.");
    return { allowed: bucket.count <= limit, windowEnd, retryAfter: Math.max(1, Math.ceil((windowEnd - now) / 1000)) };
  };
}

module.exports = { createSharedRateLimiter };
