import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkMessage } from '../src/check.js'

// Fixed records instead of ENS: no network.
const RECORDS = {
  'vero.eth': { 'verified-orgs': 'demobank.eth, demopost.eth' },
  'demobank.eth': { display: 'Demo Bank', domains: 'demobank.example', sms: 'DemoBank', 'agent-endpoint[mcp]': 'https://demobank.agents.example/mcp' },
  'demopost.eth': { display: 'Demo Post', domains: 'demopost.example', sms: 'DemoPost' },
}
const readRecords = async (name) => RECORDS[name] ?? {}
const run = (text, org) => checkMessage(text, { org, useLlm: false, readRecords })

test('organization given by name: checked against that one only', async () => {
  const r = await run('https://demobank.example', 'Demo Post')
  assert.equal(r.org, 'demopost.eth')
  assert.equal(r.verdict, 'not-official')
  assert.equal(r.orgVerified, true)
})

test('organization given by ENS name', async () => {
  const r = await run('https://demobank.agents.example/mcp', 'demobank.eth')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.verdict, 'official')
})

test('"Demo Bank Ltd." is not an ENS name and not Demo Bank -> caution, no other organization', async () => {
  const r = await run('https://demobank.example', 'Demo Bank Ltd.')
  assert.equal(r.verdict, 'caution')
  assert.equal(r.org, null)
  assert.equal(r.orgVerified, false)
  assert.equal(r.reasons[0], '"Demo Bank Ltd." is not one of the organizations Vero can check (verified: demobank.eth, demopost.eth).')
})
