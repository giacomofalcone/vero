import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryStore, createStore } from '../src/store.js'
import { LIMITS, countCheck, takeLlmBudget } from '../src/limits.js'

test('per-IP limit: 5 checks per minute, then blocked; other IPs unaffected', async () => {
  const store = memoryStore()
  const results = []
  for (let i = 0; i < LIMITS.checksPerMinutePerIp + 1; i++) results.push(await countCheck(store, '203.0.113.7'))
  assert.deepEqual(results, [true, true, true, true, true, false])
  assert.equal(await countCheck(store, '203.0.113.8'), true)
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
