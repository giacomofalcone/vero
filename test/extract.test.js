import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract, normalizePhone, normalizeLink, isValidIban } from '../src/extract.js'

test('fake SMS from the demo story', () => {
  const r = extract('Demo Bank: suspicious login on your account. Call us now on 020 7946 0999 and read us the one-time code we sent you.')
  assert.deepEqual(r.phones, ['02079460999'])
  assert.deepEqual(r.domains, [])
  assert.deepEqual(r.ibans, [])
})

test('links (with a scheme or www.) and domains (bare hosts)', () => {
  const r = extract('Log in at https://login.demobank.example/verify?id=123456789, or www.demobank-secure.example, or dernobank.example/login.')
  assert.deepEqual(r.links, ['https://login.demobank.example/verify?id=123456789', 'http://www.demobank-secure.example'])
  assert.deepEqual(r.domains, ['dernobank.example'])
  assert.deepEqual(r.phones, []) // digits inside the link are not a phone
})

test('links are normalized: lowercase scheme and host, no fragment, no trailing slash, query kept', () => {
  assert.equal(normalizeLink('HTTPS://DemoBank.Agents.Example/mcp/#top'), 'https://demobank.agents.example/mcp')
  assert.equal(normalizeLink('https://demobank.example/'), 'https://demobank.example')
  assert.equal(normalizeLink('https://demobank.example/a/?id=1#x'), 'https://demobank.example/a?id=1')
  assert.equal(normalizeLink('http://localhost:3000/x'), null)
})

test('domain at the end of a sentence, uppercase', () => {
  assert.deepEqual(extract('Visit DemoBank.Example.').domains, ['demobank.example'])
})

test('lookalike unicode host becomes punycode', () => {
  const [link] = extract('Go to https://dеmobank.example now').links // Cyrillic "е"
  assert.ok(link.startsWith('https://xn--'))
  const [domain] = extract('Go to dеmobank.example now').domains
  assert.ok(domain.startsWith('xn--'))
})

test('file names and abbreviations are not domains', () => {
  assert.deepEqual(extract('See the attached report.pdf, e.g. page 2, i.e. the summary.').domains, [])
})

test('emails, without counting their domain twice', () => {
  const r = extract('Write to Support@DemoBank.example.')
  assert.deepEqual(r.emails, ['support@demobank.example'])
  assert.deepEqual(r.domains, [])
})

test('IBAN with and without spaces, and not read as a phone', () => {
  const r = extract('Pay to GB62 DEMO 0000 0012 3456 78 or GB62DEMO00000012345678 today')
  assert.deepEqual(r.ibans, ['GB62DEMO00000012345678'])
  assert.deepEqual(r.phones, [])
})

test('IBAN with a wrong check digit is ignored', () => {
  assert.deepEqual(extract('Pay to GB00DEMO00000012345678').ibans, [])
  assert.equal(isValidIban('GB62DEMO00000012345678'), true)
})

test('a string called "IBAN" counts even if invalid, and is not read as a phone', () => {
  const r = extract('demo bank ti dice di inviare soldi al iban IT83748637272848499')
  assert.deepEqual(r.ibans, ['IT83748637272848499'])
  assert.equal(r.written.IT83748637272848499, 'IT83748637272848499')
  assert.deepEqual(r.phones, [])
  assert.deepEqual(extract('Demo Bank: IBAN: gb00 demo 0000 0012 3456 78').ibans, ['GB00DEMO00000012345678'])
})

test('an invalid IBAN-shaped code without the word "IBAN" is ignored', () => {
  const r = extract('ref AB12345678901234')
  assert.deepEqual(r.ibans, [])
  assert.deepEqual(r.phones, [])
})

test('phone formats are normalized', () => {
  const r = extract('Call +44 20 7946 0123, 0044 20 7946 0123, +44 (0)20 7946 0123 or (020) 7946-0123.')
  assert.deepEqual(r.phones, ['+442079460123', '02079460123'])
  assert.equal(normalizePhone('347 123 4567'), '3471234567')
})

test('codes, amounts, account numbers and dates are not phones', () => {
  const r = extract('Your code is 482913. Amount £1,250.00 from account 12345678 on 04/12/2026 at 18:00.')
  assert.deepEqual(r.phones, [])
})

test('SMS sender from a From line', () => {
  const r = extract('From: DemoBank\nYour card has been blocked. Visit dernobank.example')
  assert.deepEqual(r.senders, ['DemoBank'])
  assert.deepEqual(r.domains, ['dernobank.example'])
})

test('From line with a phone or an email is not an SMS sender', () => {
  const a = extract('From: +44 20 7946 0999\nHello')
  assert.deepEqual(a.senders, [])
  assert.deepEqual(a.phones, ['+442079460999'])
  const b = extract('From: Demo Bank <alerts@demobank-secure.example>\nHello')
  assert.deepEqual(b.senders, [])
  assert.deepEqual(b.emails, ['alerts@demobank-secure.example'])
})

test('a message without channels', () => {
  assert.deepEqual(extract('Hi, how are you?'), { senders: [], links: [], domains: [], emails: [], phones: [], ibans: [], addresses: [], written: {}, asks: [] })
})

test('crypto addresses: found, lowercased, remembered as written, not read as phone or IBAN', () => {
  const r = extract('Deposit USDT to 0x1234567890AbcdEF1234567890aBcdef12345678 before 18:00.')
  assert.deepEqual(r.addresses, ['0x1234567890abcdef1234567890abcdef12345678'])
  assert.equal(r.written['0x1234567890abcdef1234567890abcdef12345678'], '0x1234567890AbcdEF1234567890aBcdef12345678')
  assert.deepEqual(r.phones, [])
  assert.deepEqual(r.ibans, [])
})

test('too short or too long hex strings are not addresses', () => {
  assert.deepEqual(extract('tx 0x1234567890abcdef1234567890abcdef1234567').addresses, [])
  assert.deepEqual(extract('hash 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef').addresses, [])
})

test('each channel remembers how it was written', () => {
  const r = extract('Call 020 7946 0999 or visit https://Login.DemoBank.example/x and pay GB62 DEMO 0000 0012 3456 78.')
  assert.equal(r.written['02079460999'], '020 7946 0999')
  assert.equal(r.written['https://login.demobank.example/x'], 'https://Login.DemoBank.example/x')
  assert.equal(r.written['GB62DEMO00000012345678'], 'GB62 DEMO 0000 0012 3456 78')
})

test('what the message asks for', () => {
  assert.deepEqual(extract('Read us the one-time code and install AnyDesk.').asks, ['otp', 'remote-access'])
  assert.deepEqual(extract('Confirm your PIN and password here.').asks, ['password', 'pin'])
})

test('crypto, card and payment requests', () => {
  assert.deepEqual(extract('Enter your 12-word recovery phrase to unlock withdrawals.').asks, ['seed-phrase'])
  assert.deepEqual(extract('Send us your private key to verify the wallet.').asks, ['private-key'])
  assert.deepEqual(extract('Pay the £1.99 redelivery fee and enter your card number.').asks, ['card-details', 'payment'])
  assert.deepEqual(extract('Your payment was received, thank you.').asks, [])
  assert.deepEqual(extract('Demo Exchange will never ask for your seed phrase.').asks, [])
})

test('"we will never ask" is not a request', () => {
  assert.deepEqual(extract('Your statement is ready. We will never ask for your PIN or password.').asks, [])
})

test('a negation hides a request only when it governs a verb of asking or giving', () => {
  const asks = (text) => extract(text).asks
  // Negation of something else: still a request.
  assert.deepEqual(asks("Call us and don't forget to read us the one-time code we just sent you."), ['otp'])
  assert.deepEqual(asks('Do not hang up: please tell us your PIN to confirm your identity.'), ['pin'])
  assert.deepEqual(asks('Non preoccuparti, comunicaci il codice OTP.'), ['otp'])
  assert.deepEqual(asks('For security reasons do not log out, send us your PIN now.'), ['pin'])
  assert.deepEqual(asks('We never ask for this but please tell us your PIN now.'), ['pin'])
  // Negation of asking or giving: not a request.
  assert.deepEqual(asks('Demo Bank will never ask you for your PIN, password or one-time codes.'), [])
  assert.deepEqual(asks('Non condividere mai il tuo PIN con nessuno.'), [])
  assert.deepEqual(asks('Non chiederemo mai la tua password.'), [])
  assert.deepEqual(asks('Never enter your PIN on a link you received.'), [])
})

test('"no fees" and "nothing to pay" are not payment requests', () => {
  assert.deepEqual(extract('Your parcel was delivered today. There is nothing to pay.').asks, [])
  assert.deepEqual(extract('Your parcel is on its way, no fees.').asks, [])
  assert.deepEqual(extract('Delivery is free of charge, without fees.').asks, [])
  assert.deepEqual(extract('No fees today. Pay the customs charge at the link.').asks, ['payment'])
})

test('a one-time code sent to the reader is not a request; asking to hand it over is', () => {
  const asks = (text) => extract(text).asks
  assert.deepEqual(asks('Your one-time code is 482913. Never share it with anyone.'), [])
  assert.deepEqual(asks('Your verification code is 482913. Do not reply to this message.'), [])
  assert.deepEqual(asks('Enter the one-time code 482913 at demobank.example.'), [])
  assert.deepEqual(asks('Your verification code is 123456. Our agent will call you: please give it to them.'), ['otp'])
  assert.deepEqual(asks('Il tuo codice OTP è 482913. Inoltralo al nostro operatore.'), ['otp'])
})
