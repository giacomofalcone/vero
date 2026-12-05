import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract } from '../src/extract.js'
import { findOrg, verify } from '../src/verify.js'
import { toView, officialChannels, summary, handleHealth } from '../src/api.js'

const DEMOBANK = {
  name: 'demobank.eth',
  records: {
    display: 'Demo Bank',
    domains: 'demobank.example',
    phone: '+442079460123',
    sms: 'DemoBank',
    iban: 'GB62DEMO00000012345678',
    'never-asks': 'password, pin, otp',
    'agent-endpoint[mcp]': 'https://demobank.agents.example/mcp',
  },
}

function codeOnly(text, verified = ['demobank.eth']) {
  const { asks, ...channels } = extract(text)
  const org = findOrg(text, channels, [DEMOBANK])
  return { ...verify({ channels, asks, org, verified }), explanation: null, orgRecords: org?.records ?? null, llm: 'off' }
}

test('official channels are shown as label/value rows, formatted for reading', () => {
  assert.deepEqual(officialChannels(DEMOBANK.records), [
    { label: 'Website', value: 'demobank.example' },
    { label: 'Phone', value: '+44 20 7946 0123' },
    { label: 'SMS sender', value: 'DemoBank' },
    { label: 'IBAN', value: 'GB62 DEMO 0000 0012 3456 78' },
    { label: 'AI agent (MCP)', value: 'https://demobank.agents.example/mcp' },
    { label: 'Never asks for', value: 'your password, your PIN, one-time codes' },
  ])
})

test('without the AI: deterministic main text and a discreet note', () => {
  const view = toView(codeOnly('Demo Bank: call 020 7946 0999 now'), '0x0000000000000000000000000000000000000001')
  assert.equal(view.verdict, 'not-official')
  assert.equal(view.text, "This message doesn't use Demo Bank's official channels. Don't reply, call or click anything in it.")
  assert.match(view.note, /isn't available right now/)
  assert.equal(view.resolverUrl, 'https://sepolia.etherscan.io/address/0x0000000000000000000000000000000000000001')
})

test('green summary reminds what the organization never asks for', () => {
  assert.equal(summary(codeOnly('From: DemoBank\nSee https://demobank.example')),
    "The channels in this message are Demo Bank's official channels. Demo Bank never asks for your password, your PIN or one-time codes.")
})

test('yellow without organization: no official channels section', () => {
  const view = toView(codeOnly('07700 900123'))
  assert.equal(view.verdict, 'caution')
  assert.deepEqual(view.officialChannels, [])
  assert.match(view.text, /not proof of a scam/)
})

test('health says what the deployment uses, never the secrets themselves', async () => {
  const health = await (await handleHealth()).json()
  assert.equal(health.store, 'memory') // no Upstash variables in tests
  assert.equal(health.storeOk, true)
  assert.match(health.llm, /^(configured|missing)$/)
  assert.deepEqual(health.networks, { orgs: 'sepolia', identity: 'mainnet' })
})

test('the note says why the AI explanation is missing', () => {
  const note = (llm) => toView({ ...codeOnly('Demo Bank: call 020 7946 0999 now'), llm }).note
  assert.equal(note('limited-minute'), "Short explanation for now. Try again in a minute for the full one. The verdict isn't affected: it comes from the official records.")
  assert.equal(note('limited-day'), "Short explanation: full explanations are paused for today. The verdict isn't affected: it comes from the official records.")
  const unavailable = "Short explanation: the full one isn't available right now, try again later. The verdict isn't affected: it comes from the official records."
  assert.equal(note('error'), unavailable)
  assert.equal(note('off'), unavailable)
})

test('the AI explanation is the main text when present', () => {
  const view = toView({ ...codeOnly('Demo Bank: call 020 7946 0999 now'), explanation: 'Plain words.', llm: 'used' })
  assert.equal(view.text, 'Plain words.')
  assert.equal(view.note, null)
})
