// The verdict: compare the channels in a message with an organization's ENS records.
// Plain deterministic code decides (rules in CLAUDE.md §5); an LLM never can.
import { getRecords } from './ens.js'
import { extract, normalizeHost, normalizePhone, normalizeIban } from './extract.js'

// The ENS name whose `verified-orgs` record lists the organizations Vero trusts.
export const REGISTRY = 'vero.eth'

const list = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean)
const compact = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const LABEL = { sms: 'SMS sender', domain: 'website', email: 'email address', phone: 'phone number', iban: 'IBAN' }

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

// Which organization the message claims to come from: its name in the text,
// its SMS sender, or one of its domains. orgs = [{ name, records }].
export function findOrg(text, channels, orgs) {
  const words = compact(text)
  const hosts = [...channels.domains, ...channels.emails.map((e) => e.split('@')[1])]
  return orgs.find(({ records }) =>
    (records.display && words.includes(compact(records.display))) ||
    channels.senders.some((s) => list(records.sms).some((o) => compact(o) === compact(s))) ||
    hosts.some((h) => list(records.domains).some((d) => domainMatches(h, normalizeHost(d))))
  ) || null
}

// org = { name, records } or null; verified = ENS names in `verified-orgs`.
export function verify({ channels, asks = [], org, verified = [] }) {
  if (!org) {
    return { verdict: 'caution', org: null, checks: [], forbidden: [], reasons: ['Could not tell which organization this message claims to come from.'] }
  }
  const r = org.records
  const domains = list(r.domains).map(normalizeHost).filter(Boolean)
  const phones = list(r.phone).map(normalizePhone).filter(Boolean)
  const ibans = list(r.iban).map(normalizeIban)
  const senders = list(r.sms).map(compact)

  const checks = [
    ...channels.senders.map((value) => ({ type: 'sms', value, ok: senders.includes(compact(value)) })),
    ...channels.domains.map((value) => ({ type: 'domain', value, ok: domains.some((d) => domainMatches(value, d)) })),
    ...channels.emails.map((value) => ({ type: 'email', value, ok: domains.some((d) => domainMatches(value.split('@')[1], d)) })),
    ...channels.phones.map((value) => ({ type: 'phone', value, ok: phones.some((p) => phoneMatches(value, p)) })),
    ...channels.ibans.map((value) => ({ type: 'iban', value, ok: ibans.includes(value) })),
  ]
  const neverAsks = list(r['never-asks']).map((s) => s.toLowerCase())
  const forbidden = asks.filter((ask) => neverAsks.includes(ask))
  const isVerified = verified.includes(org.name)
  const name = r.display || org.name

  const reasons = checks.map((c) => c.ok
    ? `The ${LABEL[c.type]} ${c.value} is official.`
    : `The ${LABEL[c.type]} ${c.value} is not in ${name}'s official records.`)
  for (const ask of forbidden) reasons.push(`${name} says it will never ask for: ${ask}.`)
  if (!isVerified) reasons.push(`${org.name} is not in Vero's list of verified organizations.`)
  if (checks.length === 0) reasons.push('No phone number, link, email, IBAN or sender to check.')

  let verdict = 'official'
  if (checks.some((c) => !c.ok) || forbidden.length > 0) verdict = 'not-official'
  else if (!isVerified || checks.length === 0) verdict = 'caution'
  return { verdict, org: org.name, checks, forbidden, reasons }
}

// Read everything live from ENS and check a message. orgName forces the organization.
export async function checkMessage(text, { org: orgName } = {}) {
  const registry = await getRecords(REGISTRY, ['verified-orgs'])
  const verified = list(registry['verified-orgs']).map((n) => n.toLowerCase())
  const names = orgName ? [orgName.toLowerCase()] : verified
  const orgs = await Promise.all(names.map(async (name) => ({ name, records: await getRecords(name) })))
  const { asks, ...channels } = extract(text)
  const org = orgName ? orgs[0] : findOrg(text, channels, orgs)
  return { ...verify({ channels, asks, org, verified }), channels, asks }
}
