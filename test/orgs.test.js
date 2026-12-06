import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleOrgs } from '../src/api.js'

// Fake records and histories instead of ENS: no network. Times in seconds.
const NOW = 1_800_000_000
const H = 3600
const OLD = NOW - 100 * H
const RESOLVER = '0x00000000000000000000000000000000000000aa'

const WRITES = {
  'vero.eth': [
    { key: 'verified-orgs', value: 'demopost.eth, demobank.eth', time: OLD },
    { key: 'verified-orgs', value: 'demopost.eth, demobank.eth, demoexchange.eth', time: NOW - 1 * H },
  ],
  'demobank.eth': [{ key: 'display', value: 'Demo Bank', time: OLD }],
  'demopost.eth': [{ key: 'display', value: 'Demo Post', time: OLD }],
  'demoexchange.eth': [{ key: 'display', value: 'Demo Exchange', time: OLD }],
}
const latest = (writes) => Object.fromEntries(writes.map((w) => [w.key, w.value]))

const options = (overrides = {}) => ({
  now: NOW,
  readRecords: async (name, keys) => {
    const records = latest(WRITES[name] ?? [])
    return keys ? Object.fromEntries(Object.entries(records).filter(([k]) => keys.includes(k))) : records
  },
  readHistory: async (name) => ({ resolver: RESOLVER, resolvers: [{ resolver: RESOLVER, time: OLD }], writes: WRITES[name] ?? [] }),
  ...overrides,
})

test('GET /api/orgs: verified organizations only, sorted by display name, cached 60 s', async () => {
  const response = await handleOrgs(options())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60')
  // demoexchange.eth was added to verified-orgs 1 hour ago: not in the list yet.
  assert.deepEqual(await response.json(), [
    { name: 'demobank.eth', display: 'Demo Bank' },
    { name: 'demopost.eth', display: 'Demo Post' },
  ])
})

test('GET /api/orgs: no display record -> the ENS name', async () => {
  const readRecords = async (name, keys) => (name === 'vero.eth' ? options().readRecords(name, keys) : {})
  const response = await handleOrgs(options({ readRecords }))
  assert.deepEqual((await response.json()).map((o) => o.display), ['demobank.eth', 'demopost.eth'])
})

test('GET /api/orgs: ENS not answering -> 503, never a partial list', async () => {
  const down = await handleOrgs(options({ readRecords: async () => { throw new Error('RPC down') } }))
  assert.equal(down.status, 503)
  assert.ok((await down.json()).error)

  const oneOrgDown = await handleOrgs(options({
    readRecords: async (name, keys) => { if (name === 'demopost.eth') throw new Error('RPC down'); return options().readRecords(name, keys) },
  }))
  assert.equal(oneOrgDown.status, 503)

  const noHistory = await handleOrgs(options({ readHistory: async () => { throw new Error('logs RPC down') } }))
  assert.equal(noHistory.status, 503)
})
