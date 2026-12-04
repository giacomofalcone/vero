// Small key-value store for counters and cache.
// Online: Upstash Redis (shared by every server instance), when its environment variables are set.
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
  const redis = new Redis({ url, token })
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

// Upstash's own variable names, or the ones the Vercel integration may set.
export function createStore(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN
  return url && token ? redisStore(url, token) : memoryStore()
}
