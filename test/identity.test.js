import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyAgentIdentity, verifyFromRegistry, fileProblems } from '../src/identity.js'
import { registrationKey, registrationFile } from '../src/erc8004.js'

// Fake reads: no network. One agent (7) registered for vero.eth, everything consistent.
const REGISTRY = { chainId: 1, address: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' }
const OWNER = '0x9Af0E8f0017100524a7B25AB2966259e0698e24a'
const STRANGER = '0x0000000000000000000000000000000000000001'
const NAME = 'vero.eth'
const MCP = 'https://vero.example/api/mcp'
const URI = 'https://vero.example/.well-known/agent-registration.json'
const KEY = registrationKey(REGISTRY.chainId, REGISTRY.address, 7)

function world(change = {}) {
  const records = {
    'agent-context': `Vero checks channels. ERC-8004 identity (ENSIP-25): ${KEY} in the IdentityRegistry on Ethereum.`,
    'agent-endpoint[mcp]': MCP,
    [KEY]: '1',
    ...change.records,
  }
  const file = change.file || registrationFile({ name: NAME, records: { 'agent-endpoint[mcp]': MCP }, agentIds: ['7'], registry: REGISTRY })
  return {
    registry: REGISTRY,
    text: async (name, key) => (name === NAME ? records[key] || '' : ''),
    tokenURI: async (id) => (String(id) === '7' ? change.uri || URI : Promise.reject(new Error('ERC721NonexistentToken'))),
    ownerOf: async () => change.agentOwner || OWNER,
    nameOwner: async (label) => (label === 'vero' ? OWNER : STRANGER),
    fetchFile: change.fetchFile || (async () => structuredClone(file)),
  }
}

const failed = (result) => result.checks.filter((c) => !c.ok)

test('everything consistent -> verified, three checks', async () => {
  const result = await verifyAgentIdentity(NAME, world())
  assert.equal(result.verified, true)
  assert.equal(result.agentId, '7')
  assert.equal(result.agentRegistry, `eip155:1:${REGISTRY.address}`)
  assert.deepEqual(result.checks.map((c) => c.ok), [true, true, true])
  assert.equal(result.checks[0].label, 'vero.eth confirms it (ENSIP-25)')
})

test('no registration cited in agent-context -> null', async () => {
  assert.equal(await verifyAgentIdentity(NAME, world({ records: { 'agent-context': 'Vero checks channels.' } })), null)
})

test('empty ENSIP-25 record -> not verified', async () => {
  const result = await verifyAgentIdentity(NAME, world({ records: { [KEY]: '' } }))
  assert.equal(result.verified, false)
  assert.deepEqual(failed(result).map((c) => c.label), ['vero.eth confirms it (ENSIP-25)'])
  assert.match(failed(result)[0].reason, /is not set on vero\.eth/)
})

test('file pointing to another ENS name -> not verified', async () => {
  const file = registrationFile({ name: 'impostor.eth', records: { 'agent-endpoint[mcp]': MCP }, agentIds: ['7'], registry: REGISTRY })
  const result = await verifyAgentIdentity(NAME, world({ file }))
  assert.equal(result.verified, false)
  assert.match(failed(result)[0].reason, /names no ENS service vero\.eth/)
})

test('different MCP endpoint in the file -> not verified', async () => {
  const file = registrationFile({ name: NAME, records: { 'agent-endpoint[mcp]': 'https://evil.example/mcp' }, agentIds: ['7'], registry: REGISTRY })
  const result = await verifyAgentIdentity(NAME, world({ file }))
  assert.equal(result.verified, false)
  assert.match(failed(result)[0].reason, /MCP endpoint is not https:\/\/vero\.example\/api\/mcp/)
})

test('agent not listed in the file\'s registrations -> not verified', async () => {
  const file = registrationFile({ name: NAME, records: { 'agent-endpoint[mcp]': MCP }, agentIds: [], registry: REGISTRY })
  const result = await verifyAgentIdentity(NAME, world({ file }))
  assert.match(failed(result)[0].reason, /doesn't list agent 7/)
})

test('different owner -> not verified', async () => {
  const result = await verifyAgentIdentity(NAME, world({ agentOwner: STRANGER }))
  assert.equal(result.verified, false)
  assert.deepEqual(failed(result).map((c) => c.label), ['same owner'])
})

test('file unreachable -> not verified, with the reason, no exception', async () => {
  const result = await verifyAgentIdentity(NAME, world({ fetchFile: async () => { throw new Error('timeout') } }))
  assert.equal(result.verified, false)
  assert.match(failed(result)[0].reason, /could not download .*timeout/)
})

test('tokenURI not https -> not verified', async () => {
  const result = await verifyAgentIdentity(NAME, world({ uri: 'http://vero.example/file.json' }))
  assert.match(failed(result)[0].reason, /not https/)
})

test('ENS unreadable -> not verified, no exception', async () => {
  const deps = { ...world(), text: async () => { throw new Error('RPC down') } }
  const result = await verifyAgentIdentity(NAME, deps)
  assert.equal(result.verified, false)
  assert.equal(result.agentId, null)
  assert.match(result.checks[0].reason, /RPC down/)
})

test('from the registry: file -> ENS name -> MCP endpoint from the ENS record', async () => {
  const result = await verifyFromRegistry('7', world())
  assert.equal(result.verified, true)
  assert.equal(result.name, NAME)
  assert.equal(result.endpoint, MCP)
})

test('from the registry: MCP in the file differs from the ENS record -> not verified', async () => {
  const result = await verifyFromRegistry('7', world({ records: { 'agent-endpoint[mcp]': 'https://other.example/mcp' } }))
  assert.equal(result.verified, false)
  assert.match(failed(result)[0].reason, /MCP endpoint is not https:\/\/other\.example\/mcp/)
})

test('from the registry: name without the ENSIP-25 record, unknown agent, bad id', async () => {
  assert.equal((await verifyFromRegistry('7', world({ records: { [KEY]: '' } }))).verified, false)
  const unknown = await verifyFromRegistry('8', world())
  assert.equal(unknown.verified, false)
  assert.match(unknown.checks[0].reason, /ERC721NonexistentToken/)
  assert.equal((await verifyFromRegistry('abc', world())).verified, false)
})

test('file problems, all at once', () => {
  const problems = fileProblems({}, { name: NAME, mcp: '', agentId: '7', agentRegistry: 'eip155:1:0x00' })
  assert.equal(problems.length, 4)
})
