// Small key-value store for counters and cache.
// Online: Upstash Redis (shared by every server instance), when its environment variables are set.
// If Redis stops answering (outage, free quota used up), memory takes over so the site keeps working.
// Locally: memory (reset when the server restarts).
import { Redis } from '@upstash/redis'

export function memoryStore() {
  const data = new Map()
  const live = (key) => {
    const entry = data.get(key)
    if (entry && entry.expires <= Date.now()) data.delete(key)
    return data.get(key)
  }
  return {
    kind: 'memory',
    async incr(key, ttlSeconds, by = 1) {
      const entry = live(key)
      const value = (entry?.value ?? 0) + by
      data.set(key, { value, expires: entry?.expires ?? Date.now() + ttlSeconds * 1000 })
      return value
    },
    async get(key) {
      return live(key)?.value ?? null
    },
    async set(key, value, ttlSeconds) {
      data.set(key, { value, expires: Date.now() + ttlSeconds * 1000 })
    },
  }
}

export function redisStore(url, token) {
  // Fail fast: one retry and 2 s per request, then the fallback answers.
  const redis = new Redis({ url, token, retry: { retries: 1, backoff: () => 100 }, signal: () => AbortSignal.timeout(2000) })
  return {
    kind: 'redis',
    async incr(key, ttlSeconds, by = 1) {
      const value = await redis.incrby(key, by)
      if (value === by) await redis.expire(key, ttlSeconds) // first increment: start the window
      return value
    },
    async get(key) {
      return redis.get(key)
    },
    async set(key, value, ttlSeconds) {
      await redis.set(key, value, { ex: ttlSeconds })
    },
  }
}

// Uses `primary` while it works. After an error, memory answers for retryAfterMs, then primary is tried again.
// kind is 'memory-fallback' while memory is answering in its place.
export function withFallback(primary, { retryAfterMs = 60_000, log = console.error } = {}) {
  const backup = memoryStore()
  let downUntil = 0
  const call = (method) => async (...args) => {
    if (Date.now() >= downUntil) {
      try {
        return await primary[method](...args)
      } catch (e) {
        downUntil = Date.now() + retryAfterMs
        log(`store: ${primary.kind} failed (${e.message}); using memory for ${retryAfterMs / 1000} s`)
      }
    }
    return backup[method](...args)
  }
  return {
    get kind() {
      return Date.now() < downUntil ? 'memory-fallback' : primary.kind
    },
    incr: call('incr'),
    get: call('get'),
    set: call('set'),
  }
}

// Upstash's own variable names, or the ones the Vercel integration may set.
export function createStore(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN
  return url && token ? withFallback(redisStore(url, token)) : memoryStore()
}
