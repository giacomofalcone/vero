import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract } from '../src/extract.js'
import { findOrg, verify } from '../src/verify.js'
import { LIMITS } from '../src/limits.js'
import { handleMcp, toolOutput, TOOL_NAME } from '../src/mcp.js'

const DEMOBANK = {
  name: 'demobank.eth',
  records: {
    display: 'Demo Bank',
    domains: 'demobank.example',
    phone: '+442079460123',
    sms: 'DemoBank',
    iban: 'GB62DEMO00000012345678',
    'never-asks': 'password, pin, otp',
  },
}

function codeOnly(text, verified = ['demobank.eth']) {
  const { asks, ...channels } = extract(text)
  const org = findOrg(text, channels, [DEMOBANK])
  const result = verify({ channels, asks, org, verified })
  return { ...result, orgRecords: org?.records ?? null, orgVerified: Boolean(result.org) && verified.includes(result.org) }
}

const rpc = (body, accept = 'application/json, text/event-stream') => handleMcp(new Request('http://localhost/api/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
}))

test('tools/list returns verify_counterparty with its schemas, no initialize needed', async () => {
  const response = await rpc({ method: 'tools/list' })
  assert.equal(response.status, 200)
  const { result } = await response.json()
  assert.equal(result.tools.length, 1)
  const tool = result.tools[0]
  assert.equal(tool.name, TOOL_NAME)
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.match(tool.description, /BEFORE you pay/)
  assert.deepEqual(tool.inputSchema.required, ['counterparty'])
  assert.equal(tool.inputSchema.properties.counterparty.maxLength, LIMITS.maxMessageChars)
  assert.ok(tool.inputSchema.properties.organization)
  assert.deepEqual(tool.outputSchema.properties.verdict.enum, ['official', 'not-official', 'caution'])
})

test('clients that do not accept JSON and event streams get 406', async () => {
  const response = await rpc({ method: 'tools/list' }, 'application/json')
  assert.equal(response.status, 406)
})

test('not official: checks, forbidden requests and where to find the real records', () => {
  const result = codeOnly('Demo Bank: call 020 7946 0999 and read us the one-time code')
  const output = toolOutput(result, '0x0000000000000000000000000000000000000001')
  assert.equal(output.verdict, 'not-official')
  assert.deepEqual(output.organization, { ens: 'demobank.eth', name: 'Demo Bank', verified: true, identifiedBy: 'name' })
  assert.deepEqual(output.checks, [{ type: 'phone', value: '02079460999', official: false, recentlyAdded: false }])
  assert.deepEqual(output.forbiddenRequests, ['one-time codes'])
  assert.equal(output.summary, "This message doesn't use Demo Bank's official channels. Don't reply, call or click anything in it.")
  assert.deepEqual(output.officialChannels[1], { label: 'Phone', value: '+44 20 7946 0123' })
  assert.equal(output.recordsUrl, 'https://sepolia.etherscan.io/address/0x0000000000000000000000000000000000000001')
  assert.equal(output.network, 'sepolia')
})

test('official channel found by reverse lookup', () => {
  const output = toolOutput(codeOnly('GB62 DEMO 0000 0012 3456 78'))
  assert.equal(output.verdict, 'official')
  assert.equal(output.organization.identifiedBy, 'channel')
  assert.deepEqual(output.checks, [{ type: 'iban', value: 'GB62DEMO00000012345678', official: true, recentlyAdded: false }])
})

test('an invalid IBAN called "IBAN": not official, checked as an IBAN', () => {
  const output = toolOutput(codeOnly('demo bank ti dice di inviare soldi al iban IT83748637272848499'))
  assert.equal(output.verdict, 'not-official')
  assert.deepEqual(output.checks, [{ type: 'iban', value: 'IT83748637272848499', official: false, recentlyAdded: false }])
})

test('no organization: caution, no official channels, no records link', () => {
  const output = toolOutput(codeOnly('07700 900123'))
  assert.equal(output.verdict, 'caution')
  assert.equal(output.organization, null)
  assert.deepEqual(output.officialChannels, [])
  assert.equal(output.recordsUrl, null)
  assert.match(output.summary, /not proof of a scam/)
})
