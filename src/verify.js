// The verdict: compare the channels in a message with an organization's ENS records.
// Plain deterministic code decides (rules in CLAUDE.md §2 and §5); an LLM never can.
import { extract, normalizeHost, normalizeLink, linkHost, normalizePhone, normalizeIban, isValidIban, findAsks } from './extract.js'

// The ENS name whose `verified-orgs` record lists the organizations Vero trusts.
export const REGISTRY = 'vero.eth'

// What the user sees. Never "safe": Vero only says whether the channels are official.
export const VERDICT_LABELS = { official: '🟢 Official channels', 'not-official': '🔴 Not official', caution: '🟡 Caution' }
const RANK = { official: 0, caution: 1, 'not-official': 2 } // higher = more alarming

export const CHANNEL_LABELS = { sms: 'SMS sender', link: 'link', domain: 'website', email: 'email address', phone: 'phone number', iban: 'IBAN', address: 'crypto address' }
// Channel kinds: key in the channels object -> type.
const KINDS = { senders: 'sms', links: 'link', domains: 'domain', emails: 'email', phones: 'phone', ibans: 'iban', addresses: 'address' }
const KEY_OF = Object.fromEntries(Object.entries(KINDS).map(([key, type]) => [type, key]))
const ADDRESS = /^0x[0-9a-f]{40}$/i

export const list = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean)
const compact = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const union = (a, b) => [...new Set([...a, ...b])]
const channelList = (channels) => Object.entries(KINDS).flatMap(([key, type]) => (channels[key] || []).map((value) => ({ type, value })))

// never-asks tokens in plain words.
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
export const askText = (token) => NEVER_ASKS_TEXT[token] || token.replaceAll('-', ' ')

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

// Display only (comparisons always use the normalized form): "+442079460123" -> "+44 20 7946 0123".
// Knows UK numbers (the demo uses UK numbers reserved for fiction); returns null otherwise.
export function formatPhone(normalized) {
  const uk = normalized.match(/^\+44(\d{10})$/)
  if (!uk) return null
  const n = uk[1]
  if (/^2/.test(n)) return `+44 ${n.slice(0, 2)} ${n.slice(2, 6)} ${n.slice(6)}` // 20 7946 0123
  if (/^(?:1\d1|11\d)/.test(n)) return `+44 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}` // 113 496 0123
  return `+44 ${n.slice(0, 4)} ${n.slice(4)}` // 7700 900123
}

// A phone number for people to read: formatted if possible, otherwise as given.
export const displayPhone = (value) => {
  const normalized = normalizePhone(value)
  return (normalized && formatPhone(normalized)) || value
}

// The organization's official AI agents, from its ENSIP-26 records `agent-endpoint[<protocol>]`:
// [{ protocol: 'MCP', url: 'https://demobank.agents.example/mcp' }] (url as written in the record).
export function agentEndpoints(records) {
  return Object.entries(records)
    .filter(([key, value]) => key.startsWith('agent-endpoint[') && value.trim())
    .map(([key, value]) => ({ protocol: key.slice('agent-endpoint['.length, -1).toUpperCase(), url: value.trim() }))
}

// The agent endpoint identical to this (normalized) link, or undefined.
const matchingAgent = (link, records) => agentEndpoints(records).find(({ url }) => normalizeLink(url) === link)

// Is this (normalized) channel one of the organization's official ones?
// A link is official on an official domain (subdomains included), or anywhere if it is
// identical to one of its agent endpoints (agents often run on shared platforms).
export function isOfficial(type, value, records) {
  switch (type) {
    case 'sms': return list(records.sms).some((o) => compact(o) === compact(value))
    case 'link': return isOfficial('domain', linkHost(value), records) || Boolean(matchingAgent(value, records))
    case 'domain': return list(records.domains).some((d) => { const h = normalizeHost(d); return Boolean(h) && domainMatches(value, h) })
    case 'email': return isOfficial('domain', value.split('@')[1], records)
    case 'phone': return list(records.phone).some((p) => { const n = normalizePhone(p); return Boolean(n) && phoneMatches(value, n) })
    case 'iban': return list(records.iban).some((i) => normalizeIban(i) === value)
    case 'address': return list(records['deposit-address']).some((a) => a.toLowerCase() === value)
    default: return false
  }
}

// "Demo Bank never asks for your PIN, one-time codes or crypto payments."
export function neverAsksReminder(name, neverAsks) {
  const items = neverAsks.map(askText)
  if (items.length === 0) return null
  const text = items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`
  return `${name} never asks for ${text}.`
}

// How a channel appears in the message. Lookalike unicode domains also show their punycode
// form, so they don't look identical to the real one. Phone numbers written without spaces
// ("+442079460999") are formatted for reading.
function shownValue(written, value, type) {
  const raw = written?.[value] ?? value
  if (type === 'phone' && /^\+?\d+$/.test(raw)) return formatPhone(value) || raw
  return value.includes('xn--') && raw !== value ? `${raw} (${value})` : raw
}

// Which organization the message is about. orgs = [{ name, records }].
// 1. The one it claims to be: its name in the text, or its SMS sender.
// 2. Otherwise (reverse lookup): the one owning most of the message's channels.
// Returns { name, records, via: 'name' | 'channel' } or null.
export function findOrg(text, channels, orgs) {
  const words = compact(text)
  const claimed = orgs.find(({ records }) =>
    (records.display && words.includes(compact(records.display))) ||
    channels.senders.some((s) => isOfficial('sms', s, records)))
  if (claimed) return { ...claimed, via: 'name' }
  return findOrgByChannels(channels, orgs)
}

// The organization a caller names (e.g. the MCP tool's `organization`): exactly its display name
// or one of its SMS senders, ignoring case, spaces and punctuation. "Demo Bank Ltd." is not "Demo Bank".
export function findClaimedOrg(claim, orgs) {
  const wanted = compact(claim)
  const org = wanted && orgs.find(({ records }) =>
    compact(records.display || '') === wanted || list(records.sms).some((s) => compact(s) === wanted))
  return org ? { ...org, via: 'name' } : null
}

export function findOrgByChannels(channels, orgs) {
  const all = channelList(channels)
  let best = null
  let bestCount = 0
  for (const org of orgs) {
    const count = all.filter(({ type, value }) => isOfficial(type, value, org.records)).length
    if (count > bestCount) [best, bestCount] = [org, count]
  }
  return best ? { ...best, via: 'channel' } : null
}

// org = { name, records, via } or null; verified = ENS names in `verified-orgs`.
export function verify({ channels, asks = [], org, verified = [] }) {
  const all = channelList(channels)
  if (!org) {
    const shown = all.map(({ type, value }) => shownValue(channels.written, value, type))
    const reasons = shown.length === 0
      ? ['Could not tell which organization this message claims to come from.']
      : [
          `Not an official channel of any organization Vero can check: ${shown.join(', ')}.`,
          'This is not proof of a scam: Vero can only check organizations that publish their official channels in ENS.',
        ]
    return { verdict: 'caution', org: null, orgDisplay: null, via: null, checks: [], forbidden: [], reminder: null, reasons }
  }

  const r = org.records
  const name = r.display || org.name
  const checks = all.map(({ type, value }) => ({
    type, label: CHANNEL_LABELS[type], value, shown: shownValue(channels.written, value, type), ok: isOfficial(type, value, r),
  }))
  const neverAsks = list(r['never-asks']).map((s) => s.toLowerCase())
  const forbidden = asks.filter((ask) => neverAsks.includes(ask))
  const isVerified = verified.includes(org.name)

  const reasons = []
  if (org.via === 'channel') reasons.push(`Identified by its channels as ${name} (${org.name}).`)
  for (const c of checks) {
    const agent = c.type === 'link' && matchingAgent(c.value, r)
    if (agent) reasons.push(`The link ${c.shown} is ${name}'s official AI agent endpoint (${agent.protocol}).`)
    else reasons.push(c.ok ? `The ${c.label} ${c.shown} is official.` : `The ${c.label} ${c.shown} is not in ${name}'s official records.`)
  }
  for (const ask of forbidden) reasons.push(`${name} never asks for ${askText(ask)}, but this message does.`)
  if (!isVerified) reasons.push(`${org.name} is not in Vero's list of verified organizations.`)
  if (checks.length === 0) reasons.push('No phone number, link, email, IBAN, crypto address or sender to check.')

  let verdict = 'official'
  if (checks.some((c) => !c.ok) || forbidden.length > 0) verdict = 'not-official'
  else if (!isVerified || checks.length === 0) verdict = 'caution'
  return {
    verdict, org: org.name, orgDisplay: name, via: org.via || 'name', checks, forbidden,
    reminder: neverAsksReminder(name, neverAsks), reasons,
  }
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
// A "domain" with a scheme is a link, as in extract(). A host that is the host of a link
// (the code's or the LLM's) is not a website of its own: otherwise the shared platform
// hosting an official agent endpoint would turn it red.
export function acceptLlmChannels(text, llmChannels, codeLinks = []) {
  const found = { links: [], domains: [], emails: [], phones: [], ibans: [], addresses: [], written: {} }
  const add = (key, value, asWritten) => {
    found[key].push(value)
    found.written[value] ??= asWritten.trim()
  }
  for (const { type, asWritten } of llmChannels) {
    if (!asWritten || !text.includes(asWritten)) continue
    const value = deobfuscate(asWritten)
    if (type === 'domain' && /^https?:\/\//i.test(value)) {
      const link = normalizeLink(value)
      if (link) add('links', link, asWritten)
    } else if (type === 'domain') {
      const host = normalizeHost(value.split(/[/?#]/)[0])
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
  const linkHosts = [...codeLinks, ...found.links].map(linkHost)
  found.domains = found.domains.filter((host) => !linkHosts.includes(host))
  return found
}

// Fixed rule: the LLM can only add alarm signals. Its channels, requests and claimed sender
// are added to the code's, and the verdict is computed again by verify(). If that would be
// more favorable than the code's own verdict, the code's result is kept unchanged.
// Red flags become extra warnings and never change the color.
export function addLlmFindings({ text, channels, asks, org, orgs, verified, understanding }) {
  const base = verify({ channels, asks, org, verified })
  const extra = acceptLlmChannels(text, understanding.channels, channels.links)
  const mergedChannels = {
    senders: channels.senders,
    links: union(channels.links || [], extra.links),
    domains: union(channels.domains, extra.domains),
    emails: union(channels.emails, extra.emails),
    phones: union(channels.phones, extra.phones),
    ibans: union(channels.ibans, extra.ibans),
    addresses: union(channels.addresses || [], extra.addresses),
    written: { ...extra.written, ...channels.written },
  }
  const mergedAsks = union(asks, understanding.asks)
  const claimed = compact(understanding.claimedSender)
  const claimedOrg = claimed && orgs.find(({ records }) => records.display && claimed.includes(compact(records.display)))
  const mergedOrg = org || (claimedOrg && { ...claimedOrg, via: 'name' }) || findOrg(text, mergedChannels, orgs)
  const merged = verify({ channels: mergedChannels, asks: mergedAsks, org: mergedOrg, verified })

  const chosen = RANK[merged.verdict] >= RANK[base.verdict]
    ? { ...merged, channels: mergedChannels, asks: mergedAsks }
    : { ...base, channels, asks }
  // Don't repeat as a warning a request already reported as forbidden (e.g. "Requests PIN").
  const redFlags = understanding.redFlags.filter((flag) => !findAsks(flag).some((a) => chosen.forbidden.includes(a)))
  const warnings = redFlags.map((flag) => `Warning sign: ${flag}.`)
  return { ...chosen, redFlags, reasons: [...chosen.reasons, ...warnings] }
}

// The LLM may only use facts from the message and the ENS records. Every channel written in its
// explanation must be one of the message's channels or an official channel of the organization;
// anything else was invented, and the explanation must be dropped.
// Naming just the host of a link (from the message or an official agent endpoint) is grounded too.
export function isGrounded(explanation, messageChannels, records) {
  const { asks, written, ...found } = extract(explanation)
  const agentLinks = records ? agentEndpoints(records).map(({ url }) => normalizeLink(url)).filter(Boolean) : []
  const linkHosts = [...(messageChannels.links || []), ...agentLinks].map(linkHost)
  return channelList(found).every(({ type, value }) =>
    (messageChannels[KEY_OF[type]] || []).includes(value) ||
    (type === 'domain' && linkHosts.includes(value)) ||
    (Boolean(records) && isOfficial(type, value, records)))
}
