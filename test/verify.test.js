import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract } from '../src/extract.js'
import { verify, findOrg, domainMatches, phoneMatches } from '../src/verify.js'

// Same values as demobank.eth on Sepolia (the app itself always reads them live).
const DEMOBANK = {
  name: 'demobank.eth',
  records: {
    display: 'Demo Bank',
    domains: 'demobank.example',
    phone: '+442079460123',
    sms: 'DemoBank',
    iban: 'GB62DEMO00000012345678',
    'never-asks': 'password, pin, otp, remote-access, crypto',
  },
}

function check(text, verified = ['demobank.eth']) {
  const { asks, ...channels } = extract(text)
  const org = findOrg(text, channels, [DEMOBANK])
  return verify({ channels, asks, org, verified })
}

test('demo story: fake SMS with an unofficial number asking for the OTP', () => {
  const r = check('Demo Bank: suspicious login on your account. Call us now on 020 7946 0999 and read us the one-time code we sent you.')
  assert.equal(r.verdict, 'not-official')
  assert.equal(r.org, 'demobank.eth')
  assert.deepEqual(r.checks, [{ type: 'phone', value: '02079460999', ok: false }])
  assert.deepEqual(r.forbidden, ['otp'])
})

test('real message from official channels', () => {
  const r = check('From: DemoBank\nYour statement is ready at https://login.demobank.example. We will never ask for your PIN.')
  assert.equal(r.verdict, 'official')
  assert.ok(r.checks.every((c) => c.ok))
})

test('official phone, national and international format', () => {
  assert.equal(check('Demo Bank: call us on 020 7946 0123.').verdict, 'official')
  assert.equal(check('Demo Bank: call us on +44 20 7946 0123.').verdict, 'official')
})

test('lookalike domains are not official', () => {
  assert.equal(check('Demo Bank: your card is blocked, go to dernobank.example').verdict, 'not-official')
  assert.equal(check('Your card is blocked, go to https://demobank-secure.example/unlock').verdict, 'not-official')
})

test('emails are checked on their domain', () => {
  assert.equal(check('Demo Bank: write to support@demobank.example').verdict, 'official')
  assert.equal(check('Demo Bank: write to alerts@demobank-secure.example').verdict, 'not-official')
})

test('IBAN: official one passes, a different one does not', () => {
  assert.equal(check('Demo Bank: pay to GB62 DEMO 0000 0012 3456 78').verdict, 'official')
  assert.equal(check('Demo Bank: our IBAN changed, pay to GB52FAKE00000087654321').verdict, 'not-official')
})

test('official channel but a forbidden request', () => {
  const r = check('From: DemoBank\nPlease reply with your password.')
  assert.equal(r.verdict, 'not-official')
  assert.deepEqual(r.forbidden, ['password'])
})

test('nothing to check gives caution', () => {
  assert.equal(check('Demo Bank: we miss you!').verdict, 'caution')
})

test('organization not in verified-orgs gives caution', () => {
  const r = check('From: DemoBank\nSee https://demobank.example', [])
  assert.equal(r.verdict, 'caution')
})

test('unknown organization gives caution', () => {
  const r = check('Hi, this is your courier: pay the fee at parcel-fee.example')
  assert.equal(r.verdict, 'caution')
  assert.equal(r.org, null)
})

test('domain and phone matching rules', () => {
  assert.ok(domainMatches('login.demobank.example', 'demobank.example'))
  assert.ok(!domainMatches('demobank.example.evil.example', 'demobank.example'))
  assert.ok(!domainMatches('mydemobank.example', 'demobank.example'))
  assert.ok(phoneMatches('02079460123', '+442079460123'))
  assert.ok(!phoneMatches('02079460999', '+442079460123'))
  assert.ok(!phoneMatches('0123', '+442079460123'))
})
