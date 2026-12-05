import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkMessage } from '../src/check.js'
import { coolingOff } from '../src/history.js'
import { toView } from '../src/api.js'
import { toolOutput } from '../src/mcp.js'
import { explainFacts } from '../src/llm.js'

// Fake records and histories instead of ENS: no network. Times in seconds.
const NOW = 1_800_000_000
const H = 3600
const OLD = NOW - 100 * H
const REAL_IBAN = 'GB62DEMO00000012345678'
const FAKE_IBAN = 'GB04DEMO00000087654321' // added by a "stolen key" 1 hour ago
const RESOLVER = '0x00000000000000000000000000000000000000aa'

const WRITES = {
  'vero.eth': [
    { key: 'verified-orgs', value: 'demobank.eth, demopost.eth', time: OLD },
    { key: 'verified-orgs', value: 'demobank.eth, demopost.eth, demoexchange.eth', time: NOW - 1 * H },
  ],
  'demobank.eth': [
    { key: 'display', value: 'Demo Bank', time: OLD },
    { key: 'domains', value: 'demobank.example', time: OLD },
    { key: 'sms', value: 'DemoBank', time: OLD },
    { key: 'phone', value: '+442079460123', time: OLD },
    { key: 'phone', value: '+442079460123, +442079460124', time: NOW - 25 * H },
    { key: 'iban', value: REAL_IBAN, time: OLD },
    { key: 'iban', value: `${REAL_IBAN}, ${FAKE_IBAN}`, time: NOW - 1 * H },
    { key: 'never-asks', value: 'password, pin, otp', time: OLD },
    { key: 'never-asks', value: 'password, pin', time: NOW - 1 * H },
    { key: 'agent-endpoint[mcp]', value: 'https://demobank.agents.example/mcp', time: NOW - 1 * H }, // first write
    { key: 'notice', value: 'Branches close early today.', time: NOW - 1 * H },
  ],
  'demopost.eth': [
    { key: 'display', value: 'Demo Post', time: OLD },
    { key: 'domains', value: 'demopost.example', time: OLD },
    { key: 'iban', value: FAKE_IBAN, time: NOW - 1 * H }, // a key Demo Post never had
  ],
  'demoexchange.eth': [
    { key: 'display', value: 'Demo Exchange', time: OLD },
    { key: 'domains', value: 'demoexchange.example', time: OLD },
  ],
}

// The live records: the last value of each key.
const latest = (writes) => Object.fromEntries(writes.map((w) => [w.key, w.value]))

const history = (name, writes = WRITES, resolverAt = OLD) =>
  ({ resolver: RESOLVER, resolvers: [{ resolver: RESOLVER, time: resolverAt }], writes: writes[name] ?? [] })

// writes: the logs (default WRITES); live: changes to the live records; resolverAt: when the resolver was set.
function run(text, { writes = WRITES, live = {}, resolverAt = OLD, ...options } = {}) {
  const readRecords = async (name, keys) => {
    const records = { ...latest(writes[name] ?? []), ...live[name] }
    return keys ? Object.fromEntries(Object.entries(records).filter(([k]) => keys.includes(k))) : records
  }
  const readHistory = async (name) => history(name, writes, resolverAt)
  return checkMessage(text, { useLlm: false, readRecords, readHistory, now: NOW, ...options })
}
const withWrites = (name, change) => ({ ...WRITES, [name]: change(WRITES[name]) })

test('coolingOff: base = per key, the last value written before 24 hours ago', () => {
  const { base, changes } = coolingOff(WRITES['demobank.eth'], NOW)
  assert.equal(base.iban, REAL_IBAN)
  assert.equal(base.phone, '+442079460123, +442079460124') // changed 25 hours ago: settled
  assert.equal('agent-endpoint[mcp]' in base, false) // first write 1 hour ago: not in the base
  assert.deepEqual(changes.map((c) => c.key), ['iban', 'never-asks', 'agent-endpoint[mcp]', 'notice'])
})

test('a first write 1 hour ago is new like any other -> caution', async () => {
  const r = await run('Demo Bank agent: https://demobank.agents.example/mcp')
  assert.equal(r.verdict, 'caution')
  assert.match(r.reasons[0], /^The AI agent endpoint \(MCP\) https:\/\/demobank.agents.example\/mcp was added to Demo Bank's records 1 hour ago/)
})

test('IBAN added 1 hour ago -> caution, saying when', async () => {
  const r = await run(`Demo Bank: please pay to ${FAKE_IBAN}`)
  assert.equal(r.verdict, 'caution')
  assert.equal(r.checks[0].recent, true)
  assert.ok(r.reasons.includes("The IBAN GB04DEMO00000087654321 was added to Demo Bank's records 1 hour ago. New official channels are treated with caution for 24 hours."))
})

test('a new key (an IBAN added to Demo Post) -> caution', async () => {
  const r = await run(`Demo Post: pay the fee to ${FAKE_IBAN}`)
  assert.equal(r.org, 'demopost.eth')
  assert.equal(r.verdict, 'caution')
  assert.equal(r.orgRecords.iban, undefined)
})

test("old logs lost: only the attacker's write is left -> caution, never official", async () => {
  const writes = withWrites('demobank.eth', (w) => w.filter((x) => !(x.key === 'iban' && x.time === OLD)))
  for (const iban of [REAL_IBAN, FAKE_IBAN]) {
    const r = await run(`Demo Bank: our IBAN is ${iban}`, { writes })
    assert.equal(r.verdict, 'caution', iban)
  }
})

test('the old value in the same record stays official -> green', async () => {
  const r = await run(`Demo Bank: our IBAN is ${REAL_IBAN}`)
  assert.equal(r.verdict, 'official')
})

test('value added 25 hours ago -> green', async () => {
  const r = await run('Demo Bank: call us on +44 20 7946 0124')
  assert.equal(r.verdict, 'official')
})

test('IBAN replaced and restored within 24 hours -> the real one is green', async () => {
  const writes = withWrites('demobank.eth', (w) => [
    ...w.filter((x) => x.key !== 'iban'),
    { key: 'iban', value: REAL_IBAN, time: OLD },
    { key: 'iban', value: FAKE_IBAN, time: NOW - 5 * H },
    { key: 'iban', value: REAL_IBAN, time: NOW - 1 * H },
  ])
  const real = await run(`Demo Bank: our IBAN is ${REAL_IBAN}`, { writes })
  assert.equal(real.verdict, 'official')
  const fake = await run(`Demo Bank: our IBAN is ${FAKE_IBAN}`, { writes })
  assert.equal(fake.verdict, 'not-official')
})

test('last value in the logs differs from the live value -> caution, history incomplete', async () => {
  const r = await run(`Demo Bank: our IBAN is ${REAL_IBAN}`, { live: { 'demobank.eth': { iban: REAL_IBAN } } })
  assert.equal(r.verdict, 'caution')
  assert.ok(r.reasons.includes("Vero couldn't read the history of these records right now."))
  assert.equal(r.orgRecords, null)
})

test('a never-asks entry removed 1 hour ago still counts', async () => {
  const r = await run('Demo Bank: read us the one-time code we sent you')
  assert.equal(r.verdict, 'not-official')
  assert.deepEqual(r.forbidden, ['otp'])
  assert.match(r.reminder, /one-time codes/)
})

test('organization added to verified-orgs 1 hour ago -> caution; one in the list 24 hours ago is verified', async () => {
  const exchange = await run('Demo Exchange: log in at https://demoexchange.example')
  assert.equal(exchange.verdict, 'caution')
  assert.equal(exchange.orgVerified, false)
  assert.ok(exchange.reasons.includes("demoexchange.eth was added to Vero's list of verified organizations 1 hour ago. New organizations are treated with caution for 24 hours."))
  const bank = await run('Demo Bank: see https://demobank.example')
  assert.equal(bank.orgVerified, true)
})

test('recognized by a display name set 1 hour ago -> caution', async () => {
  const writes = withWrites('demobank.eth', (w) => [...w, { key: 'display', value: 'Demo Bank Plc', time: NOW - 1 * H }])
  const r = await run('Demo Bank Plc: see https://demobank.example', { writes })
  assert.equal(r.verdict, 'caution')
  assert.ok(r.reasons.includes('The name "Demo Bank Plc" was added to demobank.eth\'s records 1 hour ago. New names are treated with caution for 24 hours.'))
  // Recognized by its (old) SMS sender instead: the new display doesn't matter.
  const sms = await run('From: DemoBank\nSee https://demobank.example', { writes })
  assert.equal(sms.verdict, 'official')
})

test('resolver set 1 hour ago -> caution, and nothing shown as official', async () => {
  const r = await run(`Demo Bank: our IBAN is ${REAL_IBAN}`, { resolverAt: NOW - 1 * H })
  assert.equal(r.verdict, 'caution')
  assert.equal(r.orgRecords, null)
  assert.ok(r.reasons.some((reason) => reason.startsWith("demobank.eth's records are on a resolver set 1 hour ago.")))
  assert.equal(toolOutput(r).checks[0].official, false)
  assert.equal(explainFacts(r, {}).channels[0].official, false)
})

test('a value in its cooling-off is never shown as official (page, MCP tool, records for the LLM)', async () => {
  const r = await run(`Demo Bank: please pay to ${FAKE_IBAN}`)
  assert.equal(r.orgRecords.iban, REAL_IBAN)
  assert.equal(r.orgRecords['agent-endpoint[mcp]'], undefined)
  assert.equal(r.orgRecords['never-asks'], 'password, pin, otp')
  assert.equal(r.orgRecords.notice, 'Branches close early today.') // not a channel: unchanged
  const page = toView(r)
  const tool = toolOutput(r)
  for (const shown of [page.officialChannels, tool.officialChannels]) {
    assert.deepEqual(shown.find((row) => row.label === 'IBAN'), { label: 'IBAN', value: 'GB62 DEMO 0000 0012 3456 78' })
    assert.equal(shown.some((row) => row.label.startsWith('AI agent')), false)
  }
  assert.deepEqual(tool.checks, [{ type: 'iban', value: FAKE_IBAN, official: false, recentlyAdded: true }])
  assert.match(page.text, /was added to Demo Bank's records 1 hour ago/)
})

test('history unreadable -> caution, never green, and nothing shown as official', async () => {
  const fail = async () => { throw new Error('RPC down') }
  const r = await run(`Demo Bank: our IBAN is ${REAL_IBAN}`, { readHistory: fail })
  assert.equal(r.verdict, 'caution')
  assert.ok(r.reasons.includes("Vero couldn't read the history of these records right now."))
  assert.equal(r.orgRecords, null)
  assert.deepEqual(toView(r).officialChannels, [])

  // The channel is in the records, but nothing presents it as official: not the MCP tool, not the LLM's facts.
  assert.equal(r.checks[0].ok, true)
  assert.deepEqual(toolOutput(r).checks, [{ type: 'iban', value: REAL_IBAN, official: false, recentlyAdded: false }])
  assert.equal(explainFacts(r, {}).channels[0].official, false)

  // Only the organization's history unreadable (verified-orgs fine): same.
  const orgOnly = await run(`Demo Bank: our IBAN is ${REAL_IBAN}`, { readHistory: async (name) => (name === 'vero.eth' ? history(name) : fail()) })
  assert.equal(orgOnly.verdict, 'caution')
  assert.deepEqual(toolOutput(orgOnly).checks, [{ type: 'iban', value: REAL_IBAN, official: false, recentlyAdded: false }])
  assert.equal(explainFacts(orgOnly, {}).channels[0].official, false)

  // Red still wins.
  const red = await run('Demo Bank: call 020 7946 0999', { readHistory: fail })
  assert.equal(red.verdict, 'not-official')
})
