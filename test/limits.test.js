import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryStore, createStore, withFallback } from '../src/store.js'
import { LIMITS, countCheck, takeLlmBudget } from '../src/limits.js'

test('per-IP limit: 5 checks per minute, then the minute limit; other IPs unaffected', async () => {
  const store = memoryStore()
  const results = []
  for (let i = 0; i < LIMITS.checksPerMinutePerIp + 1; i++) results.push(await countCheck(store, '203.0.113.7'))
  assert.deepEqual(results, [null, null, null, null, null, 'minute'])
  assert.equal(await countCheck(store, '203.0.113.8'), null)
})

test('per-IP daily limit wins over the minute limit', async () => {
  const over = (key) => (key.startsWith('rl:d:') ? LIMITS.checksPerDayPerIp + 1 : LIMITS.checksPerMinutePerIp + 1)
  assert.equal(await countCheck({ incr: async (key) => over(key) }, '203.0.113.7'), 'day')
  assert.equal(await countCheck({ incr: async (key) => (key.startsWith('rl:d:') ? 1 : over(key)) }, '203.0.113.7'), 'minute')
})

// A Redis that fails every call (outage or free quota used up), counting how often it is tried.
function brokenRedis() {
  const broken = { kind: 'redis', calls: 0 }
  for (const method of ['incr', 'get', 'set']) {
    broken[method] = async () => {
      broken.calls++
      throw new Error('ERR max requests limit exceeded')
    }
  }
  return broken
}

test('if Redis fails, memory takes over: limits and cache keep working', async () => {
  const redis = brokenRedis()
  const store = withFallback(redis, { log: () => {} })
  const results = []
  for (let i = 0; i < LIMITS.checksPerMinutePerIp + 1; i++) results.push(await countCheck(store, '203.0.113.7'))
  assert.deepEqual(results, [null, null, null, null, null, 'minute'])
  await store.set('k', 'v', 60)
  assert.equal(await store.get('k'), 'v')
  assert.equal(store.kind, 'memory-fallback')
  assert.equal(redis.calls, 2) // the first check's two counters; then Redis is left alone for a while
})

test('after the pause, Redis is tried again', async () => {
  const redis = brokenRedis()
  const store = withFallback(redis, { retryAfterMs: 10, log: () => {} })
  await store.get('k')
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(store.kind, 'redis')
  redis.get = async () => 'from redis'
  assert.equal(await store.get('k'), 'from redis')
})

test('global LLM budget: 2 calls per check, 500 per day', async () => {
  const store = memoryStore()
  let allowed = 0
  while (await takeLlmBudget(store)) allowed++
  assert.equal(allowed, LIMITS.llmCallsPerDay / LIMITS.llmCallsPerCheck)
})

test('memory store values expire', async () => {
  const store = memoryStore()
  await store.set('k', { a: 1 }, 0.01)
  assert.deepEqual(await store.get('k'), { a: 1 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(await store.get('k'), null)
})

test('Redis only when configured', () => {
  assert.equal(createStore({}).kind, 'memory')
  assert.equal(createStore({ UPSTASH_REDIS_REST_URL: 'https://x.upstash.io', UPSTASH_REDIS_REST_TOKEN: 't' }).kind, 'redis')
  assert.equal(createStore({ KV_REST_API_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: 't' }).kind, 'redis')
})
