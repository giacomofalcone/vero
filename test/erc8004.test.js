import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import {
  interopAddress,
  registrationKey,
  agentRegistryId,
  registrationKeysIn,
  registrationFile,
  AGENT_DISPLAY_NAME,
} from '../src/erc8004.js'

const MAINNET_REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'
const SEPOLIA_REGISTRY = '0x8004A818BFB912233c491871b3d84c89A494BD9e'
const MAINNET_INTEROP = '0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432'

test('ERC-7930 address of the mainnet registry (ENSIP-25 example)', () => {
  assert.equal(interopAddress(1, MAINNET_REGISTRY), MAINNET_INTEROP)
})

test('ENSIP-25 key for agent 167 (ENSIP-25 example)', () => {
  assert.equal(registrationKey(1, MAINNET_REGISTRY, 167), `agent-registration[${MAINNET_INTEROP}][167]`)
})

test('ERC-7930 address of USDC on Base (ENSIP-31 example)', () => {
  assert.equal(
    interopAddress(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'),
    '0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  )
})

test('ERC-7930 on Sepolia: 3-byte chain id (11155111 = 0xaa36a7)', () => {
  assert.equal(interopAddress(11155111, SEPOLIA_REGISTRY), '0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e')
})

test('ERC-7930 rejects what is not an address or a chain id', () => {
  assert.throws(() => interopAddress(1, '0x1234'))
  assert.throws(() => interopAddress(0, MAINNET_REGISTRY))
})

test('registry id as written in registration files', () => {
  assert.equal(agentRegistryId(1, MAINNET_REGISTRY.toLowerCase()), `eip155:1:${MAINNET_REGISTRY}`)
})

test('agentIds cited in a text with keys of this registry', () => {
  const other = interopAddress(11155111, SEPOLIA_REGISTRY)
  const text = [
    `Registered as agent-registration[${MAINNET_INTEROP}][167] and agent-registration[${MAINNET_INTEROP}][0].`,
    `Again agent-registration[${MAINNET_INTEROP}][167].`, // duplicate
    `agent-registration[${other}][5]`, // another registry (Sepolia)
    `agent-registration[${MAINNET_INTEROP.toUpperCase().replace('0X', '0x')}][6]`, // not lowercase: another record
    `agent-registration[${MAINNET_INTEROP}][007]`, // leading zeros
    `agent-registration[${MAINNET_INTEROP}][abc]`, // not a number
    `agent-registration[${MAINNET_INTEROP}][]`, // empty
    `agent-registration[0x1234][8]`, // malformed registry
  ].join(' ')
  assert.deepEqual(registrationKeysIn(text, 1, MAINNET_REGISTRY), ['167', '0'])
  assert.deepEqual(registrationKeysIn(text, 11155111, SEPOLIA_REGISTRY), ['5'])
  assert.deepEqual(registrationKeysIn(undefined, 1, MAINNET_REGISTRY), [])
})

const RECORDS = {
  description: 'Vero checks official channels.',
  'agent-endpoint[mcp]': 'https://vero.example/api/mcp',
  'agent-endpoint[web]': 'https://vero.example',
}
const REGISTRY = { chainId: 1, address: MAINNET_REGISTRY }

test('registration file from the ENS records, without agentIds', () => {
  assert.deepEqual(registrationFile({ name: 'verocheck.eth', records: RECORDS, registry: REGISTRY }), {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: AGENT_DISPLAY_NAME,
    description: 'Vero checks official channels.',
    image: 'https://vero.example/vero-agent.png',
    services: [
      { name: 'MCP', endpoint: 'https://vero.example/api/mcp', version: LATEST_PROTOCOL_VERSION },
      { name: 'web', endpoint: 'https://vero.example' },
      { name: 'ENS', endpoint: 'verocheck.eth', version: 'v1' },
    ],
    x402Support: false,
    active: true,
    registrations: [],
  })
})

test('registration file with an agentId; a service without its record is left out', () => {
  const records = { description: RECORDS.description, 'agent-endpoint[web]': RECORDS['agent-endpoint[web]'] }
  const file = registrationFile({ name: 'verocheck.eth', records, agentIds: ['167'], registry: REGISTRY })
  assert.deepEqual(file.services.map((s) => s.name), ['web', 'ENS'])
  assert.deepEqual(file.registrations, [{ agentId: 167, agentRegistry: `eip155:1:${MAINNET_REGISTRY}` }])
})

test('registration file image: from an https agent-endpoint[web] only, without a double slash', () => {
  const image = (web) => registrationFile({ name: 'verocheck.eth', records: { 'agent-endpoint[web]': web }, registry: REGISTRY }).image
  assert.equal(image('https://vero.example/'), 'https://vero.example/vero-agent.png')
  assert.equal(image('https://vero.example/app//'), 'https://vero.example/app/vero-agent.png')
  assert.equal(image('http://vero.example'), undefined)
  assert.equal(image('not a url'), undefined)
  const file = registrationFile({ name: 'verocheck.eth', records: { description: 'x' }, registry: REGISTRY })
  assert.equal('image' in file, false)
})
