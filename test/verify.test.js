import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract } from '../src/extract.js'
import { verify, findOrg, domainMatches, phoneMatches, addLlmFindings, isGrounded, formatPhone, displayPhone, VERDICT_LABELS } from '../src/verify.js'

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

const DEMOPOST = {
  name: 'demopost.eth',
  records: {
    display: 'Demo Post',
    domains: 'demopost.example',
    phone: '+441134960123',
    sms: 'DemoPost',
    'never-asks': 'card-details, payment, password, otp',
  },
}
const DEMOEXCHANGE = {
  name: 'demoexchange.eth',
  records: {
    display: 'Demo Exchange',
    domains: 'demoexchange.example',
    phone: '+441614960123',
    sms: 'DemoExch',
    'deposit-address': '0x1234567890AbcdEF1234567890aBcdef12345678',
    'never-asks': 'seed-phrase, private-key, password, otp, remote-access',
  },
}
const ALL = ['demobank.eth', 'demopost.eth', 'demoexchange.eth']

function check(text, verified = ['demobank.eth'], orgs = [DEMOBANK]) {
  const { asks, ...channels } = extract(text)
  const org = findOrg(text, channels, orgs)
  return verify({ channels, asks, org, verified })
}

test('courier scam: redelivery fee by link', () => {
  const r = check('Demo Post: your parcel is on hold. Pay the £1.99 redelivery fee at demopost-delivery.example', ALL, [DEMOBANK, DEMOPOST, DEMOEXCHANGE])
  assert.equal(r.org, 'demopost.eth')
  assert.equal(r.verdict, 'not-official')
  assert.deepEqual(r.forbidden, ['payment'])
})

const EXCHANGES = [DEMOBANK, DEMOPOST, DEMOEXCHANGE]
const FAKE_ADDRESS = '0x9999999999999999999999999999999999999999'

test('official deposit address (any letter case) -> green', () => {
  const r = check('From: DemoExch\nYour deposit address is 0x1234567890abcdef1234567890ABCDEF12345678', ALL, EXCHANGES)
  assert.equal(r.verdict, 'official')
  assert.equal(r.checks.find((c) => c.type === 'address').label, 'crypto address')
})

test('different deposit address -> red, shown as written', () => {
  const r = check(`Demo Exchange: wallet upgrade, send your USDT to ${FAKE_ADDRESS} today`, ALL, EXCHANGES)
  assert.equal(r.org, 'demoexchange.eth')
  assert.equal(r.verdict, 'not-official')
  assert.equal(r.reasons[0], `The crypto address ${FAKE_ADDRESS} is not in Demo Exchange's official records.`)
})

test('a deposit address alone identifies the organization', () => {
  const r = check('Send funds to 0x1234567890abcdef1234567890abcdef12345678', ALL, EXCHANGES)
  assert.equal(r.org, 'demoexchange.eth')
})

test('LLM crypto addresses count only if they are literally in the message', () => {
  const text = 'Demo Exchange: deposit to 0x9999999999999999999999999999999999999999 now'
  const { asks, ...channels } = extract(text)
  const understanding = { claimedSender: '', asks: [], redFlags: [], language: 'English', channels: [{ type: 'crypto-address', asWritten: FAKE_ADDRESS }, { type: 'crypto-address', asWritten: '0x8888888888888888888888888888888888888888' }] }
  const r = addLlmFindings({ text, channels, asks, org: DEMOEXCHANGE, orgs: EXCHANGES, verified: ALL, understanding })
  assert.deepEqual(r.channels.addresses, [FAKE_ADDRESS])
  assert.equal(r.verdict, 'not-official')
})

// --- Reverse lookup: no claimed sender, so the channels say which organization it is ---

const lookup = (text) => check(text, ALL, EXCHANGES)

test('reverse lookup: a bare official phone number', () => {
  const r = lookup('+44 20 7946 0123')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.via, 'channel')
  assert.equal(r.verdict, 'official')
  assert.equal(r.reasons[0], 'Identified by its channels as Demo Bank (demobank.eth).')
})

test('reverse lookup: a bare IBAN, a link, an email', () => {
  assert.equal(lookup('GB62 DEMO 0000 0012 3456 78').org, 'demobank.eth')
  assert.equal(lookup('https://track.demopost.example/parcel/123').org, 'demopost.eth')
  assert.equal(lookup('support@demoexchange.example').org, 'demoexchange.eth')
})

test('reverse lookup: unnamed message with an official number and a fake link -> red', () => {
  const r = lookup('Your account is locked. Call 020 7946 0123 or unlock it at dernobank.example')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.verdict, 'not-official')
})

test('reverse lookup: unknown channel -> caution, not proof of a scam', () => {
  const r = lookup('07700 900123')
  assert.equal(r.verdict, 'caution')
  assert.equal(r.org, null)
  assert.deepEqual(r.reasons, [
    'Not an official channel of any organization Vero can check: 07700 900123.',
    'This is not proof of a scam: Vero can only check organizations that publish their official channels in ENS.',
  ])
})

test('the claimed name wins over the reverse lookup', () => {
  // Demo Bank's real number, in a message claiming to be Demo Post.
  const r = lookup('Demo Post: call 020 7946 0123 about your parcel')
  assert.equal(r.org, 'demopost.eth')
  assert.equal(r.via, 'name')
  assert.equal(r.verdict, 'not-official')
})

test('forbidden requests are shown in plain words', () => {
  const r = lookup('From: DemoExch\nConfirm your seed phrase at https://demoexchange.example')
  assert.ok(r.reasons.includes('Demo Exchange never asks for your seed phrase (recovery words), but this message does.'))
  assert.ok(!r.reasons.some((reason) => reason.includes('seed-phrase')))
})

// --- The explanation may only use channels from the message or the records ---

test('explanation quoting the message and the official records is grounded', () => {
  const { asks, ...channels } = extract('Demo Bank: call 020 7946 0999 now')
  const text = "This message doesn't use Demo Bank's official channels: 020 7946 0999 is not its number. Call Demo Bank's official number, +442079460123, or visit demobank.example."
  assert.ok(isGrounded(text, channels, DEMOBANK.records))
})

test('explanation inventing a channel is not grounded', () => {
  const { asks, ...channels } = extract('Demo Bank: call 020 7946 0999 now')
  assert.ok(!isGrounded('Call Demo Bank on 0800 123 4567 instead.', channels, DEMOBANK.records))
  assert.ok(!isGrounded('Log in at demobank-help.example instead.', channels, DEMOBANK.records))
  assert.ok(!isGrounded('Call 0800 123 4567.', channels, null))
})

test('exchange scam: seed phrase on the official site is still red', () => {
  const r = check('From: DemoExch\nVerify your wallet at https://demoexchange.example by entering your seed phrase.', ALL, [DEMOBANK, DEMOPOST, DEMOEXCHANGE])
  assert.equal(r.org, 'demoexchange.eth')
  assert.ok(r.checks.every((c) => c.ok))
  assert.equal(r.verdict, 'not-official')
  assert.match(r.reminder, /your seed phrase \(recovery words\), your private key/)
})

test('demo story: fake SMS with an unofficial number asking for the OTP', () => {
  const r = check('Demo Bank: suspicious login on your account. Call us now on 020 7946 0999 and read us the one-time code we sent you.')
  assert.equal(r.verdict, 'not-official')
  assert.equal(r.org, 'demobank.eth')
  assert.deepEqual(r.checks, [{ type: 'phone', label: 'phone number', value: '02079460999', shown: '020 7946 0999', ok: false }])
  assert.deepEqual(r.forbidden, ['otp'])
  assert.equal(r.reasons[0], "The phone number 020 7946 0999 is not in Demo Bank's official records.")
})

test('the SMS sender is called "SMS sender"', () => {
  const r = check('From: DemoBank\nSee https://demobank.example')
  assert.equal(r.reasons[0], 'The SMS sender DemoBank is official.')
})

test('lookalike unicode domain is shown with its punycode form', () => {
  const r = check('Demo Bank: log in at https://dеmobank.example') // Cyrillic "е"
  assert.equal(r.verdict, 'not-official')
  assert.match(r.checks[0].shown, /^dеmobank\.example \(xn--.+\)$/)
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

test('green says "Official channels", never "safe", and reminds what the org never asks', () => {
  const r = check('From: DemoBank\nSee https://demobank.example')
  assert.equal(VERDICT_LABELS[r.verdict], '🟢 Official channels')
  assert.ok(!Object.values(VERDICT_LABELS).join(' ').toLowerCase().includes('safe'))
  assert.equal(r.reminder, 'Demo Bank never asks for your password, your PIN, one-time codes, remote access to your device or crypto payments.')
})

// --- Fixed rule: the LLM can only add alarm signals (fake LLM answers, no API calls) ---

const NOTHING = { claimedSender: '', asks: [], channels: [], redFlags: [], language: 'English' }

function checkWithLlm(text, understanding, verified = ['demobank.eth']) {
  const { asks, ...channels } = extract(text)
  const org = findOrg(text, channels, [DEMOBANK])
  return addLlmFindings({ text, channels, asks, org, orgs: [DEMOBANK], verified, understanding: { ...NOTHING, ...understanding } })
}

test('LLM finds an obfuscated link the code missed -> red, shown as written', () => {
  const r = checkWithLlm('Demo Bank: unlock your card at dernobank[.]example', {
    channels: [{ type: 'domain', asWritten: 'dernobank[.]example' }],
  })
  assert.equal(r.verdict, 'not-official')
  assert.equal(r.reasons[0], "The website dernobank[.]example is not in Demo Bank's official records.")
})

test('a red flag repeating a forbidden request is not shown twice', () => {
  const r = checkWithLlm('Demo Bank: send us your PIN now', { asks: ['pin'], redFlags: ['Requests PIN directly', 'urgent deadline'] })
  assert.deepEqual(r.forbidden, ['pin'])
  assert.deepEqual(r.redFlags, ['urgent deadline'])
})

test('LLM channels that are not literally in the message are ignored', () => {
  const r = checkWithLlm('Demo Bank: we miss you!', { channels: [{ type: 'phone', asWritten: '+44 20 7946 0999' }] })
  assert.equal(r.verdict, 'caution')
  assert.deepEqual(r.channels.phones, [])
})

test('LLM cannot make a verdict more favorable', () => {
  // The code finds nothing to check (caution); an official channel from the LLM must not turn it green.
  const text = 'Demo Bank: visit demobank[.]example'
  const r = checkWithLlm(text, { channels: [{ type: 'domain', asWritten: 'demobank[.]example' }] })
  assert.equal(r.verdict, 'caution')
})

test('LLM cannot remove a red verdict', () => {
  const r = checkWithLlm('Demo Bank: call 020 7946 0999 now', { asks: [], channels: [] })
  assert.equal(r.verdict, 'not-official')
})

test('LLM request detection adds a forbidden ask -> red', () => {
  const r = checkWithLlm('From: DemoBank\nTell us the 4 digits you type at the cash machine.', { asks: ['pin'] })
  assert.equal(r.verdict, 'not-official')
  assert.deepEqual(r.forbidden, ['pin'])
})

test('LLM claimed sender identifies the org when the code could not', () => {
  const r = checkWithLlm('Your bank here: call 020 7946 0999 to unblock your account', { claimedSender: 'Demo Bank' })
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.verdict, 'not-official')
})

test('red flags are added as warnings without changing the color', () => {
  const r = checkWithLlm('From: DemoBank\nSee https://demobank.example today', { redFlags: ['urgent deadline'] })
  assert.equal(r.verdict, 'official')
  assert.ok(r.reasons.includes('Warning sign: urgent deadline.'))
})

test('phone numbers are formatted for display only', () => {
  assert.equal(formatPhone('+442079460123'), '+44 20 7946 0123')
  assert.equal(formatPhone('+441134960123'), '+44 113 496 0123')
  assert.equal(formatPhone('+441614960123'), '+44 161 496 0123')
  assert.equal(formatPhone('+447700900123'), '+44 7700 900123')
  assert.equal(formatPhone('+390212345678'), null)
  assert.equal(displayPhone('+442079460123'), '+44 20 7946 0123') // record value, e.g. for the LLM's official contacts
  assert.equal(displayPhone('+390212345678'), '+390212345678')
})

test('a phone written without spaces is formatted in the reasons; one with spaces stays as written', () => {
  assert.equal(check('Demo Bank: call +442079460999').reasons[0], "The phone number +44 20 7946 0999 is not in Demo Bank's official records.")
  assert.equal(check('Demo Bank: call 020 7946 0999').reasons[0], "The phone number 020 7946 0999 is not in Demo Bank's official records.")
})

test('domain and phone matching rules', () => {
  assert.ok(domainMatches('login.demobank.example', 'demobank.example'))
  assert.ok(!domainMatches('demobank.example.evil.example', 'demobank.example'))
  assert.ok(!domainMatches('mydemobank.example', 'demobank.example'))
  assert.ok(phoneMatches('02079460123', '+442079460123'))
  assert.ok(!phoneMatches('02079460999', '+442079460123'))
  assert.ok(!phoneMatches('0123', '+442079460123'))
})
