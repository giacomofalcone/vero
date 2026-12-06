// Check a message end to end, reading everything live from ENS:
// extract the channels, compute the verdict, then (if available) let the LLM add alarm signals
// and explain the result. If the LLM is missing, limited or fails, the code's verdict is returned.
import { createHash } from 'node:crypto'
import { getRecords } from './ens.js'
import { extract, mentionsOtp } from './extract.js'
import { readHistory as readEnsHistory, coolingOffFor, verifiedOrgsAt } from './history.js'
import { REGISTRY, list, findOrg, findClaimedOrg, verify, addLlmFindings, isGrounded, displayPhone, trustedRecords } from './verify.js'
import { llmAvailable, understand, explain } from './llm.js'

// Options:
//   org        force the organization: an ENS name ("demobank.eth") or the name it claims ("Demo Bank").
//              Never replaced by another organization: if the name matches no verified one -> caution.
//   contacts   true -> a text that is exactly an organization's name gives a contacts card
//              ({ contacts: true, ... }, no verdict) instead of a verdict. Only the site passes it.
//   useLlm     false -> deterministic verdict only
//   allowLlm   async () => boolean, asked right before spending LLM calls (global budget)
//   cache      store with get/set; results are keyed by the message AND the records read now,
//              so a changed record never serves an old verdict
//   store      store for the records history cache (src/history.js); memory by default
//   readRecords  async (name, keys?) => records; reads ENS by default (tests pass fixed records)
//   readHistory  async (name) => writes [{ key, value, time, ... }]; reads ENS by default
//   now        current time in seconds (tests)
// result.llm: 'used' | 'off' (no key or disabled) | 'limited-day' (global daily budget used up) | 'error'.
// result.orgRecords: the identified organization's records that may be shown as official: without
//   values added during the cooling-off (24 hours); null if its history couldn't be read.
// result.orgVerified: whether that organization is in `verified-orgs` (since before the cooling-off).
export async function checkMessage(text, options = {}) {
  const result = await check(text, options)
  return { ...result, orgVerified: Boolean(result.org) && result.verifiedOrgs.includes(result.org) }
}

// The organizations Vero can check now: [{ name, display }], read live, sorted by display name.
// Only those in `verified-orgs` since before the cooling-off; display = its `display` record, or
// the ENS name. Throws if ENS or the verified-orgs history can't be read: never a partial list.
// Options as in checkMessage: store, readRecords, readHistory, now.
export async function verifiedOrganizations({
  store, readRecords = getRecords, readHistory = (name) => readEnsHistory(name, store), now = Math.floor(Date.now() / 1000),
} = {}) {
  const registry = await readRecords(REGISTRY, ['verified-orgs'])
  const cooling = coolingOffFor(registry, await readHistory(REGISTRY), now)
  if (!cooling) throw new Error('the history of verified-orgs could not be read completely')
  const { verified } = verifiedOrgsAt(registry['verified-orgs'], cooling)
  const orgs = await Promise.all(verified.map(async (name) => {
    const { display } = await readRecords(name, ['display'])
    return { name, display: display?.trim() || name }
  }))
  return orgs.sort((a, b) => a.display.localeCompare(b.display))
}

// "  Demo  Bank. " -> "demo bank"
const cleanName = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[\s.,;:!?]+$/, '')

// The organization whose display name, SMS sender or ENS name is exactly the whole text, or null.
function findNamed(text, orgs) {
  const wanted = cleanName(text)
  if (!wanted) return null
  for (const org of orgs) {
    const { display, sms } = org.records
    if (org.name === wanted) return { org, matched: 'ens', wanted }
    if (display && cleanName(display) === wanted) return { org, matched: 'display', wanted }
    if (list(sms).some((s) => cleanName(s) === wanted)) return { org, matched: 'sms', wanted }
  }
  return null
}

// The contacts card, only if the normal check would show this organization's channels as official:
// verified (since before the cooling-off), history read, no recent resolver change, and the name
// it was found by is not new. Otherwise null (normal flow, with the reason).
function contactsCard({ org, matched, wanted }, history, verified) {
  const cooling = history.records[org.name]
  if (history.unavailable || !cooling || cooling.resolverSince != null || !verified.includes(org.name)) return null
  const records = trustedRecords(org.records, cooling)
  if (!records) return null
  if (matched === 'display' && cleanName(cooling.base.display || '') !== cleanName(org.records.display)) return null
  if (matched === 'sms' && !list(records.sms).some((s) => cleanName(s) === wanted)) return null // a new sender
  return { contacts: true, org: org.name, orgDisplay: org.records.display || org.name, orgRecords: records }
}

async function check(text, {
  org: orgName, contacts = false, useLlm = true, allowLlm = async () => true, cache = null, cacheSeconds = 600, store,
  readRecords = getRecords, readHistory = (name) => readEnsHistory(name, store), now = Math.floor(Date.now() / 1000),
} = {}) {
  // The history couldn't be read -> null (caution), never an error for the whole check.
  const historyOf = async (name, records) => {
    try {
      return coolingOffFor(records, await readHistory(name), now)
    } catch (e) {
      console.error(`history of ${name} unavailable:`, e.shortMessage || e.message)
      return null
    }
  }

  const registry = await readRecords(REGISTRY, ['verified-orgs'])
  const listed = list(registry['verified-orgs']).map((n) => n.toLowerCase())
  const claim = orgName?.trim().toLowerCase()
  const byEnsName = /^\S+\.\S+$/.test(claim || '') // "demobank.eth"; "Demo Bank Ltd." is a name
  const names = byEnsName ? [claim] : listed
  const [orgs, registryCooling] = await Promise.all([
    Promise.all(names.map(async (name) => ({ name, records: await readRecords(name) }))),
    historyOf(REGISTRY, registry),
  ])
  // Organizations added to the list during the cooling-off are not verified yet.
  const { verified, added } = registryCooling ? verifiedOrgsAt(registry['verified-orgs'], registryCooling) : { verified: listed, added: {} }
  const history = { now, unavailable: !registryCooling, orgsAddedAt: added, records: {} }
  const loadHistory = async (name) => {
    const records = orgs.find((o) => o.name === name)?.records
    if (records && !(name in history.records)) history.records[name] = await historyOf(name, records)
  }

  // The whole text is just an organization's name: a contacts card, not a verdict (no LLM).
  // Only when the caller asks for it (the site): the CLI and the MCP tool always get a verdict.
  const named = contacts && !claim && findNamed(text, orgs)
  if (named) {
    await loadHistory(named.org.name)
    const card = contactsCard(named, history, verified)
    if (card) return { ...card, verifiedOrgs: verified, llm: 'off' }
  }

  const { asks, ...channels } = extract(text)
  // A claimed name must be exactly an organization's display name or SMS sender.
  const org = !claim ? findOrg(text, channels, orgs)
    : byEnsName ? { ...orgs[0], via: 'name', matched: 'ens' }
    : findClaimedOrg(claim, orgs)
  const unknownClaim = Boolean(claim) && !org
  if (org) await loadHistory(org.name)
  // Only what may be shown as official: never a value still in its cooling-off.
  const trustedOf = (name) => trustedRecords(orgs.find((o) => o.name === name)?.records, history.records[name])

  const base = verify({ channels, asks, org, verified, history, otpMentioned: mentionsOtp(text) })
  if (unknownClaim) {
    base.reasons = [
      `"${orgName.trim()}" is not one of the organizations Vero can check (verified: ${verified.join(', ') || 'none'}).`,
      'This is not proof of a scam: Vero can only check organizations that publish their official channels in ENS.',
    ]
  }
  const codeOnly = { ...base, channels, asks, redFlags: [], explanation: null, orgRecords: org ? trustedOf(org.name) : null, verifiedOrgs: verified }

  // `now` is left out so the cache works; the history decides which values are new.
  const key = cache && `check:${createHash('sha256').update(JSON.stringify([text, claim, listed, verified, added, orgs, history.records])).digest('hex')}`
  if (cache) {
    const hit = await cache.get(key)
    if (hit) return { ...hit, cached: true }
  }
  // Unknown claimed organization: no LLM, so nothing can swap in another organization.
  if (!useLlm || !llmAvailable() || unknownClaim) return { ...codeOnly, llm: 'off' }
  if (!(await allowLlm())) return { ...codeOnly, llm: 'limited-day' }

  try {
    const understanding = await understand(text)
    const findings = () => addLlmFindings({ text, channels, asks, org, orgs, verified, understanding, history })
    let found = findings()
    // The LLM's findings may point to another organization: read its history too, then decide again.
    if (found.org && !(found.org in history.records)) {
      await loadHistory(found.org)
      found = findings()
    }
    const result = { ...found, verifiedOrgs: verified }
    const records = result.org ? trustedOf(result.org) : null
    const contacts = records ? { phone: list(records.phone).map(displayPhone), website: list(records.domains) } : {}
    const explanation = await explain(text, result, understanding.language, contacts)
    if (!isGrounded(explanation, result.channels, records)) {
      return { ...result, explanation: null, orgRecords: records, llm: 'error', llmError: 'the explanation mentioned a channel that is not in the message or the records' }
    }
    const final = { ...result, explanation, orgRecords: records, llm: 'used' }
    if (cache) await cache.set(key, final, cacheSeconds)
    return final
  } catch (e) {
    return { ...codeOnly, llm: 'error', llmError: e.message }
  }
}
