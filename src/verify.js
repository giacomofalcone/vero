// The verdict: compare the channels in a message with an organization's ENS records.
// Plain deterministic code decides (rules in CLAUDE.md §2 and §5); an LLM never can.
import { normalizeHost, normalizePhone, normalizeIban, isValidIban, findAsks } from './extract.js'

// The ENS name whose `verified-orgs` record lists the organizations Vero trusts.
export const REGISTRY = 'vero.eth'

// What the user sees. Never "safe": Vero only says whether the channels are official.
export const VERDICT_LABELS = { official: '🟢 Official channels', 'not-official': '🔴 Not official', caution: '🟡 Caution' }
const RANK = { official: 0, caution: 1, 'not-official': 2 } // higher = more alarming

export const list = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean)
const compact = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const union = (a, b) => [...new Set([...a, ...b])]
export const CHANNEL_LABELS = { sms: 'SMS sender', domain: 'website', email: 'email address', phone: 'phone number', iban: 'IBAN', address: 'crypto address' }
const ADDRESS = /^0x[0-9a-f]{40}$/i
const NEVER_ASKS_TEXT = {
  password: 'your password',
  pin: 'your PIN',
  otp: 'one-time codes',
  'remote-access': 'remote access to your device',
  crypto: 'crypto payments',
  'seed-phrase': 'your seed phrase (recovery words)',
  'private-key': 'your private key',
  'card-details': 'your card details',
  payment: 'payments through a message or link',
}

// Same domain or a subdomain of it: login.demobank.example ✓, demobank-secure.example ✗.
export function domainMatches(host, official) {
  return host === official || host.endsWith(`.${official}`)
}

// Both normalized. "02079460123" (national) matches "+442079460123" (international).
export function phoneMatches(phone, official) {
  if (phone === official) return true
  if (phone.startsWith('+') || !official.startsWith('+')) return false
  const national = phone.startsWith('0') ? phone.slice(1) : phone
  const prefix = official.length - national.length // "+" and a 1-3 digit country code
  return official.endsWith(national) && prefix >= 2 && prefix <= 4
}

// "Demo Bank never asks for your PIN, one-time codes or crypto payments."
export function neverAsksReminder(name, neverAsks) {
  const items = neverAsks.map((token) => NEVER_ASKS_TEXT[token] || token)
  if (items.length === 0) return null
  const text = items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`
  return `${name} never asks for ${text}.`
}

// Which organization the message claims to come from: its name in the text,
// its SMS sender, or one of its domains. orgs = [{ name, records }].
export function findOrg(text, channels, orgs) {
  const words = compact(text)
  const hosts = [...channels.domains, ...channels.emails.map((e) => e.split('@')[1])]
  const addresses = channels.addresses || []
  return orgs.find(({ records }) =>
    (records.display && words.includes(compact(records.display))) ||
    channels.senders.some((s) => list(records.sms).some((o) => compact(o) === compact(s))) ||
    hosts.some((h) => list(records.domains).some((d) => domainMatches(h, normalizeHost(d)))) ||
    addresses.some((a) => list(records['deposit-address']).some((o) => o.toLowerCase() === a))
  ) || null
}

// org = { name, records } or null; verified = ENS names in `verified-orgs`.
export function verify({ channels, asks = [], org, verified = [] }) {
  if (!org) {
    return {
      verdict: 'caution', org: null, orgDisplay: null, checks: [], forbidden: [], reminder: null,
      reasons: ['Could not tell which organization this message claims to come from.'],
    }
  }
  const r = org.records
  const domains = list(r.domains).map(normalizeHost).filter(Boolean)
  const phones = list(r.phone).map(normalizePhone).filter(Boolean)
  const ibans = list(r.iban).map(normalizeIban)
  const senders = list(r.sms).map(compact)
  const addresses = list(r['deposit-address']).map((a) => a.toLowerCase())

  // value = normalized (compared), shown = as written in the message (displayed).
  // Lookalike unicode domains also show their punycode form, so they don't look like the real one.
  const written = channels.written || {}
  const check = (type, value, ok) => {
    const raw = written[value] ?? value
    const shown = value.includes('xn--') && raw !== value ? `${raw} (${value})` : raw
    return { type, label: CHANNEL_LABELS[type], value, shown, ok }
  }
  const checks = [
    ...channels.senders.map((v) => check('sms', v, senders.includes(compact(v)))),
    ...channels.domains.map((v) => check('domain', v, domains.some((d) => domainMatches(v, d)))),
    ...channels.emails.map((v) => check('email', v, domains.some((d) => domainMatches(v.split('@')[1], d)))),
    ...channels.phones.map((v) => check('phone', v, phones.some((p) => phoneMatches(v, p)))),
    ...channels.ibans.map((v) => check('iban', v, ibans.includes(v))),
    ...(channels.addresses || []).map((v) => check('address', v, addresses.includes(v))),
  ]
  const neverAsks = list(r['never-asks']).map((s) => s.toLowerCase())
  const forbidden = asks.filter((ask) => neverAsks.includes(ask))
  const isVerified = verified.includes(org.name)
  const name = r.display || org.name

  const reasons = checks.map((c) => c.ok
    ? `The ${c.label} ${c.shown} is official.`
    : `The ${c.label} ${c.shown} is not in ${name}'s official records.`)
  for (const ask of forbidden) reasons.push(`${name} says it will never ask for: ${ask}.`)
  if (!isVerified) reasons.push(`${org.name} is not in Vero's list of verified organizations.`)
  if (checks.length === 0) reasons.push('No phone number, link, email, IBAN, crypto address or sender to check.')

  let verdict = 'official'
  if (checks.some((c) => !c.ok) || forbidden.length > 0) verdict = 'not-official'
  else if (!isVerified || checks.length === 0) verdict = 'caution'
  return { verdict, org: org.name, orgDisplay: name, checks, forbidden, reminder: neverAsksReminder(name, neverAsks), reasons }
}

// "hxxps://dernobank[.]example/x" -> "https://dernobank.example/x"; "info(at)x.example" -> "info@x.example"
function deobfuscate(s) {
  return s.trim()
    .replace(/^hxxp/i, 'http')
    .replace(/\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*/gi, '.')
    .replace(/\s*[[({]\s*(?:@|at)\s*[\])}]\s*/gi, '@')
}

// Channels found by the LLM count only if they literally appear in the message,
// and only after the same normalization and validation as the code's own channels.
export function acceptLlmChannels(text, llmChannels) {
  const found = { domains: [], emails: [], phones: [], ibans: [], addresses: [], written: {} }
  const add = (key, value, asWritten) => {
    found[key].push(value)
    found.written[value] ??= asWritten.trim()
  }
  for (const { type, asWritten } of llmChannels) {
    if (!asWritten || !text.includes(asWritten)) continue
    const value = deobfuscate(asWritten)
    if (type === 'domain') {
      const host = normalizeHost(value.replace(/^https?:\/\//i, '').split(/[/?#]/)[0])
      if (host) add('domains', host, asWritten)
    } else if (type === 'email' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
      add('emails', value.toLowerCase(), asWritten)
    } else if (type === 'phone') {
      const phone = normalizePhone(value.replace(/[./]/g, ' '))
      if (phone) add('phones', phone, asWritten)
    } else if (type === 'iban') {
      const iban = normalizeIban(value)
      if (isValidIban(iban)) add('ibans', iban, asWritten)
    } else if (type === 'crypto-address' && ADDRESS.test(value)) {
      add('addresses', value.toLowerCase(), asWritten)
    }
  }
  return found
}

// Fixed rule: the LLM can only add alarm signals. Its channels, requests and claimed sender
// are added to the code's, and the verdict is computed again by verify(). If that would be
// more favorable than the code's own verdict, the code's result is kept unchanged.
// Red flags become extra warnings and never change the color.
export function addLlmFindings({ text, channels, asks, org, orgs, verified, understanding }) {
  const base = verify({ channels, asks, org, verified })
  const extra = acceptLlmChannels(text, understanding.channels)
  const mergedChannels = {
    senders: channels.senders,
    domains: union(channels.domains, extra.domains),
    emails: union(channels.emails, extra.emails),
    phones: union(channels.phones, extra.phones),
    ibans: union(channels.ibans, extra.ibans),
    addresses: union(channels.addresses || [], extra.addresses),
    written: { ...extra.written, ...channels.written },
  }
  const mergedAsks = union(asks, understanding.asks)
  const claimed = compact(understanding.claimedSender)
  const mergedOrg = org ||
    (claimed && orgs.find(({ records }) => records.display && claimed.includes(compact(records.display)))) ||
    findOrg(text, mergedChannels, orgs)
  const merged = verify({ channels: mergedChannels, asks: mergedAsks, org: mergedOrg, verified })

  const chosen = RANK[merged.verdict] >= RANK[base.verdict]
    ? { ...merged, channels: mergedChannels, asks: mergedAsks }
    : { ...base, channels, asks }
  // Don't repeat as a warning a request already reported as forbidden (e.g. "Requests PIN").
  const redFlags = understanding.redFlags.filter((flag) => !findAsks(flag).some((a) => chosen.forbidden.includes(a)))
  const warnings = redFlags.map((flag) => `Warning sign: ${flag}.`)
  return { ...chosen, redFlags, reasons: [...chosen.reasons, ...warnings] }
}
