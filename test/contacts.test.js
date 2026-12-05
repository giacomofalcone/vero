import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkMessage } from '../src/check.js'
import { toView } from '../src/api.js'
import { toolOutput } from '../src/mcp.js'

// Fake records and histories instead of ENS: no network. Times in seconds.
const NOW = 1_800_000_000
const H = 3600
const OLD = NOW - 100 * H
const RESOLVER = '0x00000000000000000000000000000000000000aa'
const REAL_IBAN = 'GB62DEMO00000012345678'
const NEW_IBAN = 'GB04DEMO00000087654321'

const WRITES = {
  'vero.eth': [{ key: 'verified-orgs', value: 'demobank.eth, demopost.eth', time: OLD }],
  'demobank.eth': [
    { key: 'display', value: 'Demo Bank', time: OLD },
    { key: 'domains', value: 'demobank.example', time: OLD },
    { key: 'sms', value: 'DemoBank', time: OLD },
    { key: 'phone', value: '+442079460123', time: OLD },
    { key: 'iban', value: REAL_IBAN, time: OLD },
    { key: 'iban', value: `${REAL_IBAN}, ${NEW_IBAN}`, time: NOW - 1 * H }, // new: cooling-off
    { key: 'never-asks', value: 'password, pin, otp', time: OLD },
  ],
  'demopost.eth': [
    { key: 'display', value: 'Demo Post', time: OLD },
    { key: 'domains', value: 'demopost.example', time: OLD },
  ],
}

const latest = (writes) => Object.fromEntries(writes.map((w) => [w.key, w.value]))

function run(text, { writes = WRITES, resolverAt = OLD, ...options } = {}) {
  const readRecords = async (name, keys) => {
    const records = latest(writes[name] ?? [])
    return keys ? Object.fromEntries(Object.entries(records).filter(([k]) => keys.includes(k))) : records
  }
  const readHistory = async (name) => ({
    resolver: RESOLVER, resolvers: [{ resolver: RESOLVER, time: resolverAt }], writes: writes[name] ?? [],
  })
  const allowLlm = async () => { throw new Error('the contacts card must not use the LLM budget') }
  return checkMessage(text, { contacts: true, readRecords, readHistory, allowLlm, now: NOW, ...options })
}

test('without the contacts option, "Demo Bank" gets a normal verdict with checks', async () => {
  const r = await run('Demo Bank', { contacts: false, useLlm: false })
  assert.notEqual(r.contacts, true)
  assert.equal(r.verdict, 'caution')
  assert.ok(Array.isArray(r.checks))
})

test('the MCP tool output on "Demo Bank" does not fail', async () => {
  const r = await run('Demo Bank', { contacts: false, useLlm: false })
  const out = toolOutput(r)
  assert.equal(out.verdict, 'caution')
  assert.equal(out.organization.ens, 'demobank.eth')
})

for (const text of ['Demo Bank', 'demo bank', 'DemoBank', 'demobank.eth', '  Demo   Bank!  ']) {
  test(`"${text}" -> contacts card`, async () => {
    const r = await run(text)
    assert.equal(r.contacts, true)
    assert.equal(r.org, 'demobank.eth')
    assert.equal(r.verdict, undefined)
    assert.equal(r.llm, 'off')
  })
}

for (const text of ['Demo Bank Ltd.', 'Demo Bank called me', 'Demo Bank 2']) {
  test(`"${text}" -> normal flow`, async () => {
    const r = await run(text)
    assert.notEqual(r.contacts, true)
    assert.ok(r.verdict)
  })
}

test('a value in its cooling-off is not in the card', async () => {
  const view = toView(await run('Demo Bank'))
  assert.equal(view.kind, 'contacts')
  const shown = JSON.stringify(view)
  assert.ok(shown.includes('GB62 DEMO 0000 0012 3456 78'))
  assert.ok(!shown.includes('GB04'))
  assert.match(view.reminder, /^Demo Bank never asks for your password, your PIN or one-time codes\.$/)
  assert.ok(!view.officialChannels.some((c) => c.label === 'Never asks for'))
})

test('organization added to verified-orgs 1 hour ago -> normal flow, caution', async () => {
  const writes = { ...WRITES, 'vero.eth': [{ key: 'verified-orgs', value: 'demopost.eth', time: OLD }, { key: 'verified-orgs', value: 'demobank.eth, demopost.eth', time: NOW - H }] }
  const r = await run('Demo Bank', { writes })
  assert.notEqual(r.contacts, true)
  assert.equal(r.verdict, 'caution')
})

test('new resolver, new display name or unreadable history -> normal flow', async () => {
  assert.notEqual((await run('Demo Bank', { resolverAt: NOW - H })).contacts, true)

  const renamed = { ...WRITES, 'demobank.eth': [...WRITES['demobank.eth'], { key: 'display', value: 'Demo Bank Plc', time: NOW - H }] }
  assert.notEqual((await run('Demo Bank Plc', { writes: renamed })).contacts, true)
  assert.equal((await run('DemoBank', { writes: renamed })).contacts, true) // the sender is old

  const r = await checkMessage('Demo Bank', {
    contacts: true,
    readRecords: async (name) => latest(WRITES[name] ?? []),
    readHistory: async () => { throw new Error('logs unavailable') },
    now: NOW,
  })
  assert.notEqual(r.contacts, true)
  assert.equal(r.verdict, 'caution')
})

test('an organization that is not verified is never a card', async () => {
  const writes = { ...WRITES, 'vero.eth': [{ key: 'verified-orgs', value: 'demopost.eth', time: OLD }] }
  assert.notEqual((await run('demobank.eth', { writes })).contacts, true)
})
