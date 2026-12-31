function createIpRateLimiter({ limit, windowMs, message, maxKeys = 20_000, now = Date.now }) {
  const entries = new Map();
  let nextCleanup = 0;

  return (req, res, next) => {
    const time = now();
    if (time >= nextCleanup || entries.size >= maxKeys) {
      for (const [key, entry] of entries) {
        if (entry.resetAt <= time) entries.delete(key);
      }
      nextCleanup = time + windowMs;
    }

    let entry = entries.get(req.ip);
    if (!entry) {
      if (entries.size >= maxKeys) {
        res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
        res.set('RateLimit-Limit', String(limit));
        res.set('RateLimit-Remaining', '0');
        res.set('RateLimit-Reset', String(Math.ceil(windowMs / 1000)));
        return res.status(429).json({ error: message });
      }
      entry = { count: 0, resetAt: time + windowMs };
      entries.set(req.ip, entry);
    } else if (entry.resetAt <= time) {
      entry.count = 0;
      entry.resetAt = time + windowMs;
    }

    const reset = Math.max(1, Math.ceil((entry.resetAt - time) / 1000));
    res.set('RateLimit-Limit', String(limit));
    res.set('RateLimit-Remaining', String(Math.max(0, limit - entry.count - 1)));
    res.set('RateLimit-Reset', String(reset));
    if (entry.count >= limit) {
      res.set('Retry-After', String(reset));
      return res.status(429).json({ error: message });
    }
    entry.count += 1;
    return next();
  };
}

module.exports = { createIpRateLimiter };
