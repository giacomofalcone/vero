import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract, mentionsOtp } from '../src/extract.js'
import { verify, findOrg, findClaimedOrg, lookalikeForm, editDistance, domainMatches, phoneMatches, addLlmFindings, isGrounded, formatPhone, displayPhone, VERDICT_LABELS } from '../src/verify.js'
import { explainFacts } from '../src/llm.js'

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
    'agent-endpoint[mcp]': 'https://demobank.agents.example/mcp',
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
  return verify({ channels, asks, org, verified, otpMentioned: mentionsOtp(text) })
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
  assert.deepEqual(r.checks, [{ type: 'phone', label: 'phone number', value: '02079460999', shown: '020 7946 0999', ok: false, recent: false, addedAt: null, official: false }])
  assert.deepEqual(r.forbidden, ['otp'])
  assert.equal(r.reasons[0], "The phone number 020 7946 0999 is not in Demo Bank's official records.")
})

test('the SMS sender is called "SMS sender"', () => {
  const r = check('From: DemoBank\nSee https://demobank.example')
  assert.equal(r.reasons[0], 'The SMS sender DemoBank is official.')
})

test('lookalike unicode link is shown with its punycode form', () => {
  const r = check('Demo Bank: log in at https://dеmobank.example') // Cyrillic "е"
  assert.equal(r.verdict, 'not-official')
  assert.match(r.checks[0].shown, /^https:\/\/dеmobank\.example \(https:\/\/xn--.+\)$/)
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

test('an IBAN called "IBAN" but invalid: red, with the reason', () => {
  const r = check('demo bank ti dice di inviare soldi al iban IT83748637272848499')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.verdict, 'not-official')
  assert.ok(r.reasons.includes("The IBAN IT83748637272848499 is not in Demo Bank's official records, and it isn't even a valid IBAN."))
  const r2 = check('Demo Bank: IBAN: GB00DEMO00000012345678')
  assert.equal(r2.verdict, 'not-official')
  assert.ok(r2.reasons.includes("The IBAN GB00DEMO00000012345678 is not in Demo Bank's official records, and it isn't even a valid IBAN."))
  const ok = check('Demo Bank: IBAN: GB62 DEMO 0000 0012 3456 78')
  assert.equal(ok.verdict, 'official')
  assert.ok(!ok.reasons.some((reason) => reason.includes('valid IBAN')))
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

// --- The organization's official AI agent as a channel (agent-endpoint records) ---

const AGENT = 'https://demobank.agents.example/mcp'

test('link on an official domain -> green', () => {
  const r = check('Demo Bank: log in at https://login.demobank.example/account?id=7')
  assert.equal(r.verdict, 'official')
  assert.equal(r.reasons[0], 'The link https://login.demobank.example/account?id=7 is official.')
})

test("link identical to the organization's agent endpoint -> green, even on a shared platform", () => {
  const r = check(`Demo Bank: talk to our assistant at ${AGENT}`)
  assert.equal(r.verdict, 'official')
  assert.deepEqual(r.checks.map((c) => [c.type, c.value, c.ok]), [['link', AGENT, true]])
  assert.equal(r.reasons[0], `The link ${AGENT} is Demo Bank's official AI agent endpoint (MCP).`)
  assert.equal(check('Demo Bank: HTTPS://DemoBank.Agents.Example/mcp/').verdict, 'official') // same link, normalized
})

test('same platform, different path or lookalike host -> red', () => {
  assert.equal(check('Demo Bank: https://demobank.agents.example/mcp-v2').verdict, 'not-official')
  assert.equal(check('Demo Bank: https://demobank-support.agents.example/mcp').verdict, 'not-official')
  assert.equal(check('Demo Bank: demobank.agents.example').verdict, 'not-official') // the platform host alone is not official
})

test('an agent endpoint alone identifies the organization', () => {
  const r = lookup(AGENT)
  assert.equal(r.org, 'demobank.eth') // "demobank" is in the URL, so it is found by name
  assert.equal(r.verdict, 'official')
  // An endpoint without the name in it: found by reverse lookup on the agent-endpoint record.
  const post = { ...DEMOPOST, records: { ...DEMOPOST.records, 'agent-endpoint[a2a]': 'https://agents.example/p/7f3a' } }
  const viaChannel = check('https://agents.example/p/7f3a', ALL, [DEMOBANK, post, DEMOEXCHANGE])
  assert.equal(viaChannel.org, 'demopost.eth')
  assert.equal(viaChannel.via, 'channel')
  assert.equal(viaChannel.verdict, 'official')
  assert.equal(viaChannel.reasons[1], "The link https://agents.example/p/7f3a is Demo Post's official AI agent endpoint (A2A).")
})

test('LLM path keeps the links: an official agent endpoint stays green', () => {
  // Without links in the merged channels there would be nothing to check -> caution.
  const r = checkWithLlm(`Demo Bank: ${AGENT}`, {})
  assert.deepEqual(r.channels.links, [AGENT])
  assert.equal(r.verdict, 'official')
})

test('LLM "domain" that is a link, or the host of a link, is not a separate website', () => {
  const r = checkWithLlm(`Demo Bank: ${AGENT}`, {
    channels: [{ type: 'domain', asWritten: 'demobank.agents.example' }, { type: 'domain', asWritten: AGENT }],
  })
  assert.deepEqual(r.channels.domains, [])
  assert.deepEqual(r.channels.links, [AGENT])
  assert.equal(r.verdict, 'official')
})

test('LLM finds an obfuscated link the code missed -> it is a link, and red', () => {
  const r = checkWithLlm('Demo Bank: unlock your card at hxxps://dernobank[.]example/unlock', {
    channels: [{ type: 'domain', asWritten: 'hxxps://dernobank[.]example/unlock' }],
  })
  assert.deepEqual(r.channels.links, ['https://dernobank.example/unlock'])
  assert.equal(r.verdict, 'not-official')
})

test("explanation naming the host of a message link is grounded; another host is not", () => {
  const { asks, ...channels } = extract(`Demo Bank: ${AGENT}`)
  assert.ok(isGrounded("This uses Demo Bank's official AI agent on demobank.agents.example.", channels, DEMOBANK.records))
  assert.ok(isGrounded(`Demo Bank's official agent is ${AGENT}.`, channels, DEMOBANK.records))
  assert.ok(!isGrounded('Use demobank-help.agents.example instead.', channels, DEMOBANK.records))
})

test('a claimed name must match exactly', () => {
  assert.equal(findClaimedOrg('Demo Bank', EXCHANGES).name, 'demobank.eth')
  assert.equal(findClaimedOrg('demobank', EXCHANGES).name, 'demobank.eth') // SMS sender
  assert.equal(findClaimedOrg('Demo Bank Ltd.', EXCHANGES), null)
  assert.equal(findClaimedOrg('', EXCHANGES), null)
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

// --- Lookalike names: "DernoBank", "Dem0 Post", "demobank-secure.example" ---

test('lookalike sender and domain -> red against the imitated organization', () => {
  const r = lookup('From: DernoBank\nYour account is locked. Log in at dernobank.example')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.via, 'lookalike')
  assert.equal(r.verdict, 'not-official')
  assert.equal(r.reasons[0], '"DernoBank" looks like Demo Bank\'s name but isn\'t it: a common trick in impersonation scams.')
})

test('lookalike domain without a name -> red', () => {
  const r = lookup('Log in at demobank-secure.example to keep your account')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.verdict, 'not-official')
})

test('digit lookalike in a link -> red against Demo Post', () => {
  const r = lookup('https://dem0post.example/pay')
  assert.equal(r.org, 'demopost.eth')
  assert.equal(r.via, 'lookalike')
  assert.equal(r.verdict, 'not-official')
})

test('Cyrillic lookalike sender', () => {
  const r = lookup('From: Dеmo Bank\nYour card is blocked.')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.via, 'lookalike')
  assert.equal(r.verdict, 'not-official')
})

test('one swapped letter in the text -> red against Demo Bank', () => {
  const r = lookup('Demo Bnak: call +44 20 7946 0999')
  assert.equal(r.org, 'demobank.eth')
  assert.equal(r.via, 'lookalike')
  assert.equal(r.verdict, 'not-official')
  assert.ok(r.reasons[0].startsWith('"Demo Bnak" looks like Demo Bank\'s name'))
})

test('lookalike only in the text, nothing to check -> caution with the reason', () => {
  const r = lookup('Dem0 Bank: we miss you!')
  assert.equal(r.via, 'lookalike')
  assert.equal(r.verdict, 'caution')
  assert.ok(r.reasons[0].startsWith('"Dem0 Bank" looks like'))
})

test('lookalike name with only official channels -> green, no extra reason', () => {
  const r = lookup('Dem0 Bank: call us on 020 7946 0123')
  assert.equal(r.verdict, 'official')
  assert.ok(!r.reasons.some((reason) => reason.includes('looks like')))
})

test('unchanged: the real name, a bare official number, an unrelated message', () => {
  const real = lookup('From: DemoBank\nYour statement is ready at https://login.demobank.example.')
  assert.equal(real.verdict, 'official')
  assert.equal(real.via, 'name')
  const called = lookup('Demo Bank called me')
  assert.equal(called.verdict, 'caution')
  assert.equal(called.via, 'name')
  const bare = lookup('+44 20 7946 0123')
  assert.equal(bare.via, 'channel')
  assert.equal(bare.verdict, 'official')
  const mum = lookup('Hello mum, call me')
  assert.equal(mum.org, null)
  assert.equal(mum.verdict, 'caution')
})

test('lookalike normalization and edit distance', () => {
  assert.equal(lookalikeForm('Dеm0 Bаnk'), 'demobank') // Cyrillic е and а
  assert.equal(lookalikeForm('DernoBank'), 'demobank')
  assert.equal(lookalikeForm('$uper vveb'), 'superweb')
  assert.equal(editDistance('demobnak', 'demobank'), 1)
  assert.equal(editDistance('demobank', 'demopost'), 4)
})

test('explainFacts: has_unofficial_channel tells a wrong channel apart from a forbidden request', () => {
  const wrongPhone = check('Demo Bank: call us now on 020 7946 0999 and read us the one-time code we sent you.')
  assert.equal(wrongPhone.verdict, 'not-official')
  assert.equal(explainFacts(wrongPhone, {}).has_unofficial_channel, true)

  const onlyAsk = check('Demo Bank: call us on +44 20 7946 0123 and read us the one-time code we just sent you.')
  assert.equal(onlyAsk.verdict, 'not-official')
  assert.equal(explainFacts(onlyAsk, {}).has_unofficial_channel, false)

  const noChannels = check('Demo Bank: read us the one-time code we sent you.')
  assert.equal(explainFacts(noChannels, {}).has_unofficial_channel, false)
})

test('two organizations named: the sender, else the first name in the text', () => {
  const first = check('DemoPost: your new Demo Bank card is on its way. Track it at demopost.example', ALL, EXCHANGES)
  assert.equal(first.org, 'demopost.eth')
  assert.equal(first.verdict, 'official')

  const parcel = check('DemoPost: your new Demo Bank card is on its way. Track your parcel at demopost.example', ALL, EXCHANGES)
  assert.equal(parcel.org, 'demopost.eth')
  assert.equal(parcel.verdict, 'official')

  // The sender wins over a name written earlier in the text.
  const sender = check('From: DemoPost\nYour new Demo Bank card is on its way. Track it at demopost.example', ALL, EXCHANGES)
  assert.equal(sender.org, 'demopost.eth')
  assert.equal(sender.verdict, 'official')

  // Order of the list doesn't matter.
  const reversed = check('Demo Bank: we sent your new card with Demo Post. Details at demobank.example', ALL, [DEMOPOST, DEMOEXCHANGE, DEMOBANK])
  assert.equal(reversed.org, 'demobank.eth')
})

test('requests: verdicts without AI on official channels', () => {
  const ORGS = [DEMOBANK, DEMOPOST, DEMOEXCHANGE]
  const verdict = (text) => check(text, ALL, ORGS).verdict
  // Asking for a secret through an official number is still red.
  assert.equal(verdict("Demo Bank: call us on +44 20 7946 0123 and don't forget to read us the one-time code we just sent you."), 'not-official')
  assert.equal(verdict('Demo Bank security team, +44 20 7946 0123. Do not hang up: please tell us your PIN to confirm your identity.'), 'not-official')
  assert.equal(verdict('Demo Bank: non preoccuparti, comunicaci il codice OTP al 020 7946 0123.'), 'not-official')
  assert.equal(verdict('Demo Bank: for security reasons do not log out, send us your PIN now at +44 20 7946 0123'), 'not-official')
  assert.equal(verdict('Demo Bank: your verification code is 123456. Our agent will call you from +44 20 7946 0123: please give it to them.'), 'not-official')
  // A code sent to the reader, a promise not to ask, "nothing to pay": not requests.
  assert.equal(verdict('DemoBank: your one-time code is 482913. Never share it with anyone.'), 'caution')
  assert.equal(verdict("DemoBank: your code is 123456. Don't give it to anyone, not even us."), 'caution')
  assert.equal(verdict('DemoBank: enter the code 482913 at demobank.example to confirm your login'), 'official')
  assert.equal(verdict('Demo Bank will never ask you for your PIN, password or one-time codes. Statement at demobank.example'), 'official')
  assert.equal(verdict('DemoPost: your parcel was delivered today. There is nothing to pay. Track it at demopost.example'), 'official')
  assert.equal(verdict('DemoPost: your parcel is on its way, no fees. Details: demopost.example'), 'official')
})

test('a secret the organization does not list in never-asks: never green', () => {
  const ORGS = [DEMOBANK, DEMOPOST, DEMOEXCHANGE]
  const r = check('Demo Bank: your card is blocked. Call +44 20 7946 0123 and confirm your card number and CVV.', ALL, ORGS)
  assert.equal(r.verdict, 'caution')
  assert.ok(r.reasons.includes('This message asks for your card details. Before you give it, contact Demo Bank through its official channels.'))
  assert.equal(check('Demo Bank: your card has been blocked. Call us on +44 20 7946 0123 and confirm your card number, expiry date and CVV.', ALL, ORGS).verdict, 'caution')
  // Listed in never-asks: red, as before.
  assert.equal(check('Demo Post: confirm your card number at demopost.example', ALL, ORGS).verdict, 'not-official')
  // An unofficial channel stays red.
  assert.equal(check('Demo Bank: call +44 20 7946 0999 and confirm your card number.', ALL, ORGS).verdict, 'not-official')
  // Payment is not a secret: an organization may ask for it.
  assert.equal(check('Demo Bank: please pay your invoice to IBAN GB62 DEMO 0000 0012 3456 78', ALL, ORGS).verdict, 'official')
})

test('a one-time code named without a verb that hands it over: never green', () => {
  const ORGS = [DEMOBANK, DEMOPOST, DEMOEXCHANGE]
  const OTP_MENTION = 'This message mentions a one-time code. Never read it out or share it with anyone.'
  const caution = [
    'Demo Bank: to stop the transfer, call +44 20 7946 0123 and confirm the one-time code we just sent you.',
    'Demo Bank: call us on +44 20 7946 0123. Our agent will need the security code we texted you.',
    'DemoBank: your one-time code is 482913. Never share it with anyone.',
    'Demo Bank: call +44 20 7946 0123 and enter the verification code we sent you when the agent asks.',
    'Demo Bank: call +44 20 7946 0123 and have your one-time code ready.',
    'Demo Bank: we are calling you from +44 20 7946 0123, please confirm the OTP to our operator.',
  ]
  for (const text of caution) {
    const r = check(text, ALL, ORGS)
    assert.equal(r.verdict, 'caution', text)
    assert.ok(r.reasons.includes(OTP_MENTION), text)
  }
  // Negated: doesn't count.
  assert.equal(check('DemoBank: your monthly statement is ready at demobank.example. We will never ask for your one-time code.', ALL, ORGS).verdict, 'official')
  // "the code" alone is not a one-time code.
  assert.equal(check('DemoBank: enter the code 482913 at demobank.example to confirm your login', ALL, ORGS).verdict, 'official')
  // Already a request: red as before, no extra reason.
  const asked = check('Demo Bank: call +44 20 7946 0123 and read us the one-time code we sent you.', ALL, ORGS)
  assert.equal(asked.verdict, 'not-official')
  assert.equal(asked.reasons.includes(OTP_MENTION), false)
  // An unofficial channel stays red.
  assert.equal(check('Demo Bank: call 020 7946 0999 and confirm the one-time code we sent you.', ALL, ORGS).verdict, 'not-official')
})
