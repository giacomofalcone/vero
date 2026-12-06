// The verdict: compare the channels in a message with an organization's ENS records.
// Plain deterministic code decides (rules in CLAUDE.md §2 and §5); an LLM never can.
import { domainToUnicode } from 'node:url'
import { extract, normalizeHost, normalizeLink, linkHost, normalizePhone, normalizeIban, isValidIban, askKeywords, mentionsOtp } from './extract.js'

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

// Cooling-off: anything not in the records COOLING_OFF_HOURS ago is not trusted yet (no exceptions).
export const COOLING_OFF_HOURS = 24
const COOLING_TEXT = `treated with caution for ${COOLING_OFF_HOURS} hours`

// Record keys that hold channels: the channel type of their values and how to normalize one.
// Other records (display, description, notice, agent-context...) are never channels.
const RECORD_CHANNELS = {
  domains: { type: 'domain', normalize: normalizeHost },
  phone: { type: 'phone', normalize: normalizePhone },
  sms: { type: 'sms', normalize: (s) => s },
  iban: { type: 'iban', normalize: normalizeIban },
  'deposit-address': { type: 'address', normalize: (s) => s.toLowerCase() },
}
const recordChannel = (key) => RECORD_CHANNELS[key] || (key.startsWith('agent-endpoint[') ? { type: 'link', normalize: normalizeLink } : null)
// Keys whose changes matter for the verdict (cooling-off): channels and never-asks.
export const isChannelKey = (key) => key === 'never-asks' || Boolean(recordChannel(key))

// "12 minutes ago", "5 hours ago", "1 day ago"; "just now" under a minute or when unknown.
export function ago(seconds) {
  if (seconds == null || seconds < 60) return 'just now'
  const [n, unit] = seconds < 3600 ? [seconds / 60, 'minute'] : seconds < 86400 ? [seconds / 3600, 'hour'] : [seconds / 86400, 'day']
  const count = Math.floor(n)
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`
}

// When a channel became official after the base, replaying the changes. null if unknown
// (e.g. written seconds ago, not in the history read yet).
function addedAt(type, value, { base, changes }) {
  const state = { ...base }
  for (const change of changes) {
    state[change.key] = change.value
    if (isOfficial(type, value, state)) return change.time
  }
  return null
}

const neverAsksOf = (...records) => union(...records.map((r) => list(r?.['never-asks']).map((s) => s.toLowerCase())))

// The records as they may be shown as official (page, MCP tool, contacts for the LLM):
// without the channels added during the cooling-off, and with never-asks entries removed during it
// still listed. cooling = { base, changes, resolverSince } from src/history.js. Nothing is shown
// as official (null) if the history is unknown or the name moved to a new resolver recently
// (a resolver can be prepared in advance, with a history of its own).
export function trustedRecords(records, cooling) {
  if (!records || !cooling || cooling.resolverSince != null) return null
  const trusted = {}
  for (const [key, value] of Object.entries(records)) {
    const channel = recordChannel(key)
    if (!channel) {
      trusted[key] = value
      continue
    }
    const kept = list(value).filter((item) => {
      const normalized = channel.normalize(item)
      return Boolean(normalized) && isOfficial(channel.type, normalized, cooling.base)
    })
    if (kept.length > 0) trusted[key] = kept.join(', ')
  }
  const neverAsks = neverAsksOf(records, cooling.base)
  if (neverAsks.length > 0) trusted['never-asks'] = neverAsks.join(', ')
  return trusted
}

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
  return neverAsks.length === 0 ? null : `${name} never asks for ${joinOr(neverAsks.map(askText))}.`
}

// ['a', 'b', 'c'] -> "a, b or c"
const joinOr = (items) => items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`

// Secrets a message should never get without a check, even when the organization doesn't list them
// in `never-asks` (payment and crypto excluded: some organizations do ask for those).
const SENSITIVE_ASKS = ['password', 'pin', 'otp', 'card-details', 'seed-phrase', 'private-key', 'remote-access']
const OTP_MENTION = 'This message mentions a one-time code. Never read it out or share it with anyone.'

// How a channel appears in the message. Lookalike unicode domains also show their punycode
// form, so they don't look identical to the real one. Phone numbers written without spaces
// ("+442079460999") are formatted for reading.
function shownValue(written, value, type) {
  const raw = written?.[value] ?? value
  if (type === 'phone' && /^\+?\d+$/.test(raw)) return formatPhone(value) || raw
  return value.includes('xn--') && raw !== value ? `${raw} (${value})` : raw
}

// Which organization the message is about. orgs = [{ name, records }].
// 1. The one it claims to be: its SMS sender ("From:"); otherwise the one whose name comes first
//    in the text ("DemoPost: your new Demo Bank card…" is about Demo Post).
// 2. Otherwise, the one whose name it imitates ("DernoBank", "Dem0 Bank", "demobank-secure.example").
// 3. Otherwise (reverse lookup): the one owning most of the message's channels.
// Returns { name, records, via: 'name' | 'lookalike' | 'channel', matched? } or null.
// matched (via 'name'): 'sms' if one of its SMS senders matched, else 'display' (its name in the text);
// (via 'lookalike'): the imitating value as written.
export function findOrg(text, channels, orgs) {
  const bySender = orgs.find(({ records }) => channels.senders.some((s) => isOfficial('sms', s, records)))
  if (bySender) return { ...bySender, via: 'name', matched: 'sms' }
  const byName = firstNamed(compact(text), orgs)
  if (byName) return { ...byName, via: 'name', matched: 'display' }
  return findLookalikeOrg(text, channels, orgs) || findOrgByChannels(channels, orgs)
}

// The organization whose display name appears first in the (compacted) text; on a tie, the longer name.
function firstNamed(words, orgs) {
  let best = null
  for (const org of orgs) {
    const name = compact(org.records.display || '')
    const at = name ? words.indexOf(name) : -1
    if (at < 0) continue
    if (!best || at < best.at || (at === best.at && name.length > best.name.length)) best = { org, at, name }
  }
  return best?.org ?? null
}

// Characters that look like Latin letters (Cyrillic, Greek) or are used for them (0 -> o, @ -> a).
const LOOKALIKE_CHARS = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ӏ: 'l', ԛ: 'q', ԝ: 'w',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w',
  0: 'o', 1: 'l', 3: 'e', 5: 's', '@': 'a', $: 's',
}
// For comparing only: "Dеm0 Bank" (Cyrillic е) -> "demobank", "DernoBank" -> "demobank".
export function lookalikeForm(s) {
  return [...s.normalize('NFKC').toLowerCase()].map((ch) => LOOKALIKE_CHARS[ch] || ch).join('')
    .replaceAll('rn', 'm').replaceAll('vv', 'w')
    .replace(/[^\p{L}\p{N}]/gu, '')
}

// Damerau-Levenshtein distance (optimal string alignment): edits, swaps of two neighbours included.
export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

// Names shorter than this can't be imitated by one edit or by being contained (too many false alarms).
const LOOKALIKE_MIN = 6

// The hosts of the message's links, websites and emails, readable (punycode back to unicode),
// with the way to tell whether each is one of an organization's official channels.
function messageHosts(channels) {
  return [
    ...(channels.links || []).map((link) => ({ host: linkHost(link), official: (r) => isOfficial('link', link, r) })),
    ...channels.domains.map((host) => ({ host, official: (r) => isOfficial('domain', host, r) })),
    ...channels.emails.map((email) => ({ host: email.split('@')[1], official: (r) => isOfficial('email', email, r) })),
  ].map(({ host, official }) => ({ host: domainToUnicode(host) || host, official }))
}

// The organization whose name (display or SMS sender) the message imitates, or null.
// Candidates: SMS senders, every label of a host except the TLD, and in the text every word and
// every pair of neighbouring words. A lookalike is not the real name, not an official channel, and:
// (a) the same name once lookalike characters are replaced, or (b) one edit away from it, or
// (c) senders and host labels only: contains it ("demobank-secure").
export function findLookalikeOrg(text, channels, orgs) {
  const words = text.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}@$]+|[^\p{L}\p{N}@$]+$/gu, '')).filter(Boolean)
  const candidates = [
    ...channels.senders.map((written) => ({ written, contains: true, official: (r) => isOfficial('sms', written, r) })),
    ...messageHosts(channels).flatMap(({ host, official }) =>
      host.split('.').slice(0, -1).map((written) => ({ written, contains: true, official }))),
    ...words.flatMap((word, i) => [word, ...(i + 1 < words.length ? [`${word} ${words[i + 1]}`] : [])])
      .map((written) => ({ written, contains: false, official: (r) => isOfficial('sms', written, r) })),
  ]
  for (const { written, contains, official } of candidates) {
    const form = lookalikeForm(written)
    if (!form) continue
    for (const org of orgs) {
      const names = [org.records.display, ...list(org.records.sms)].filter(Boolean)
      if (names.some((n) => compact(n) === compact(written)) || official(org.records)) continue
      const imitates = names.map(lookalikeForm).some((target) => target && (form === target ||
        (target.length >= LOOKALIKE_MIN && Math.abs(form.length - target.length) <= 1 && editDistance(form, target) === 1) ||
        (contains && target.length >= LOOKALIKE_MIN && form.includes(target))))
      if (imitates) return { ...org, via: 'lookalike', matched: written }
    }
  }
  return null
}

// The organization a caller names (e.g. the MCP tool's `organization`): exactly its display name
// or one of its SMS senders, ignoring case, spaces and punctuation. "Demo Bank Ltd." is not "Demo Bank".
export function findClaimedOrg(claim, orgs) {
  const wanted = compact(claim)
  const bySender = (records) => list(records.sms).some((s) => compact(s) === wanted)
  const org = wanted && orgs.find(({ records }) => compact(records.display || '') === wanted || bySender(records))
  return org ? { ...org, via: 'name', matched: bySender(org.records) ? 'sms' : 'display' } : null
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

// org = { name, records, via, matched } or null; verified = ENS names in `verified-orgs` (since before the cooling-off).
// history (cooling-off, built by src/check.js; left out only by tests of other rules):
//   { now, unavailable, orgsAddedAt: { name: time }, records: { name: { base, changes, resolverSince } | null } }
//   unavailable: the verified-orgs history couldn't be read; records[name] null: that org's couldn't.
//   orgsAddedAt: organizations added to verified-orgs during the cooling-off (not in `verified`).
// otpMentioned: the message names a one-time code outside a negation (mentionsOtp in src/extract.js).
export function verify({ channels, asks = [], org, verified = [], history = null, otpMentioned = false }) {
  const all = channelList(channels)
  if (!org) {
    const shown = all.map(({ type, value }) => shownValue(channels.written, value, type))
    const reasons = shown.length === 0
      ? ['Could not tell which organization this message claims to come from.']
      : [
          `Not an official channel of any organization Vero can check: ${shown.join(', ')}.`,
          'This is not proof of a scam: Vero can only check organizations that publish their official channels in ENS.',
        ]
    return { verdict: 'caution', org: null, orgDisplay: null, via: null, checks: [], forbidden: [], reminder: null, reasons, cautions: reasons }
  }

  const r = org.records
  const name = r.display || org.name
  const cooling = history?.records?.[org.name] ?? null
  const historyUnknown = Boolean(history) && (history.unavailable || !cooling)
  // The org's own history confirms its records (read, and not on a resolver set during the cooling-off).
  const confirmed = !history || (Boolean(cooling) && cooling.resolverSince == null)
  const checks = all.map(({ type, value }) => {
    const ok = isOfficial(type, value, r)
    // New: official now, but not in the base records (cooling-off).
    const recent = ok && Boolean(cooling) && !isOfficial(type, value, cooling.base)
    const added = recent ? addedAt(type, value, cooling) : null
    // ok: in the records now (a mismatch is red). official: also confirmed by the history, the only
    // value to show as "official" (MCP tool, facts for the LLM).
    return { type, label: CHANNEL_LABELS[type], value, shown: shownValue(channels.written, value, type), ok, recent, addedAt: added, official: ok && !recent && confirmed }
  })
  // A never-asks entry removed during the cooling-off still counts.
  const neverAsks = neverAsksOf(r, cooling?.base)
  const forbidden = asks.filter((ask) => neverAsks.includes(ask))
  const isVerified = verified.includes(org.name)
  const listedAt = history?.orgsAddedAt && org.name in history.orgsAddedAt ? history.orgsAddedAt[org.name] : undefined
  const since = (time) => ago(time == null ? null : history.now - time)

  const reasons = []
  const cautions = [] // the reasons that make it caution
  if (org.via === 'channel') reasons.push(`Identified by its channels as ${name} (${org.name}).`)
  for (const c of checks) {
    const agent = c.type === 'link' && matchingAgent(c.value, r)
    if (c.recent) {
      const what = agent ? `AI agent endpoint (${agent.protocol})` : c.label
      cautions.push(`The ${what} ${c.shown} was added to ${name}'s records ${since(c.addedAt)}. New official channels are ${COOLING_TEXT}.`)
      reasons.push(cautions.at(-1))
    } else if (agent) reasons.push(`The link ${c.shown} is ${name}'s official AI agent endpoint (${agent.protocol}).`)
    else if (c.ok) reasons.push(`The ${c.label} ${c.shown} is official.`)
    else {
      const invalid = c.type === 'iban' && !isValidIban(c.value) ? ", and it isn't even a valid IBAN" : ''
      reasons.push(`The ${c.label} ${c.shown} is not in ${name}'s official records${invalid}.`)
    }
  }
  for (const ask of forbidden) reasons.push(`${name} never asks for ${askText(ask)}, but this message does.`)
  // A secret the organization doesn't list in never-asks: never green.
  const unlisted = asks.filter((ask) => SENSITIVE_ASKS.includes(ask) && !neverAsks.includes(ask))
  if (unlisted.length > 0) {
    cautions.push(`This message asks for ${joinOr(unlisted.map(askText))}. Before you give ${unlisted.length === 1 ? 'it' : 'them'}, contact ${name} through its official channels.`)
  }
  // A one-time code named without a verb that hands it over ("confirm the code we sent you"): never green.
  if (otpMentioned && !asks.includes('otp')) cautions.push(OTP_MENTION)
  // Recognized by a name it didn't have before the cooling-off.
  if (cooling && org.matched === 'display' && compact(cooling.base.display || '') !== compact(r.display || '')) {
    const set = cooling.changes.filter((c) => c.key === 'display').at(-1)?.time
    cautions.push(`The name "${r.display}" was added to ${org.name}'s records ${since(set)}. New names are ${COOLING_TEXT}.`)
  }
  if (cooling?.resolverSince != null) {
    cautions.push(`${org.name}'s records are on a resolver set ${since(cooling.resolverSince)}. Records on a new resolver are ${COOLING_TEXT}.`)
  }
  if (!isVerified) {
    cautions.push(listedAt !== undefined
      ? `${org.name} was added to Vero's list of verified organizations ${since(listedAt)}. New organizations are ${COOLING_TEXT}.`
      : `${org.name} is not in Vero's list of verified organizations.`)
  }
  if (checks.length === 0) cautions.push('No phone number, link, email, IBAN, crypto address or sender to check.')
  if (historyUnknown) cautions.push("Vero couldn't read the history of these records right now.")
  reasons.push(...cautions.filter((c) => !reasons.includes(c)))

  let verdict = 'official'
  if (checks.some((c) => !c.ok) || forbidden.length > 0) verdict = 'not-official'
  else if (cautions.length > 0) verdict = 'caution'
  // Only as a warning: with all channels official (green) the name alone changes nothing.
  if (org.via === 'lookalike' && verdict !== 'official') {
    reasons.unshift(`"${org.matched}" looks like ${name}'s name but isn't it: a common trick in impersonation scams.`)
  }
  return {
    verdict, org: org.name, orgDisplay: name, via: org.via || 'name', checks, forbidden,
    reminder: neverAsksReminder(name, neverAsks), reasons, cautions,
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
export function addLlmFindings({ text, channels, asks, org, orgs, verified, understanding, history = null }) {
  const otpMentioned = mentionsOtp(text)
  const base = verify({ channels, asks, org, verified, history, otpMentioned })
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
  const mergedOrg = org || (claimedOrg && { ...claimedOrg, via: 'name', matched: 'display' }) || findOrg(text, mergedChannels, orgs)
  const merged = verify({ channels: mergedChannels, asks: mergedAsks, org: mergedOrg, verified, history, otpMentioned })

  const chosen = RANK[merged.verdict] >= RANK[base.verdict]
    ? { ...merged, channels: mergedChannels, asks: mergedAsks }
    : { ...base, channels, asks }
  // Don't repeat as a warning a request already reported as forbidden (e.g. "Requests PIN").
  const redFlags = understanding.redFlags.filter((flag) => !askKeywords(flag).some((a) => chosen.forbidden.includes(a)))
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
