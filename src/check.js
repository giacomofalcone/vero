// Check a message end to end, reading everything live from ENS:
// extract the channels, compute the verdict, then (if available) let the LLM add alarm signals
// and explain the result. If the LLM is missing, limited or fails, the code's verdict is returned.
import { createHash } from 'node:crypto'
import { getRecords } from './ens.js'
import { extract } from './extract.js'
import { REGISTRY, list, findOrg, findClaimedOrg, verify, addLlmFindings, isGrounded, displayPhone } from './verify.js'
import { llmAvailable, understand, explain } from './llm.js'

// Options:
//   org        force the organization: an ENS name ("demobank.eth") or the name it claims ("Demo Bank").
//              Never replaced by another organization: if the name matches no verified one -> caution.
//   useLlm     false -> deterministic verdict only
//   allowLlm   async () => boolean, asked right before spending LLM calls (global budget)
//   cache      store with get/set; results are keyed by the message AND the records read now,
//              so a changed record never serves an old verdict
//   readRecords  async (name, keys?) => records; reads ENS by default (tests pass fixed records)
// result.llm: 'used' | 'off' (no key or disabled) | 'limited-day' (global daily budget used up) | 'error'.
// result.orgRecords: the identified organization's records (for showing its official channels).
// result.orgVerified: whether that organization is in `verified-orgs`.
export async function checkMessage(text, options = {}) {
  const result = await check(text, options)
  return { ...result, orgVerified: Boolean(result.org) && result.verifiedOrgs.includes(result.org) }
}

async function check(text, { org: orgName, useLlm = true, allowLlm = async () => true, cache = null, cacheSeconds = 600, readRecords = getRecords } = {}) {
  const registry = await readRecords(REGISTRY, ['verified-orgs'])
  const verified = list(registry['verified-orgs']).map((n) => n.toLowerCase())
  const claim = orgName?.trim().toLowerCase()
  const byEnsName = /^\S+\.\S+$/.test(claim || '') // "demobank.eth"; "Demo Bank Ltd." is a name
  const names = byEnsName ? [claim] : verified
  const orgs = await Promise.all(names.map(async (name) => ({ name, records: await readRecords(name) })))
  const { asks, ...channels } = extract(text)
  // A claimed name must be exactly an organization's display name or SMS sender.
  const org = !claim ? findOrg(text, channels, orgs)
    : byEnsName ? { ...orgs[0], via: 'name' }
    : findClaimedOrg(claim, orgs)
  const unknownClaim = Boolean(claim) && !org
  const recordsOf = (name) => orgs.find((o) => o.name === name)?.records ?? null

  const base = verify({ channels, asks, org, verified })
  if (unknownClaim) {
    base.reasons = [
      `"${orgName.trim()}" is not one of the organizations Vero can check (verified: ${verified.join(', ') || 'none'}).`,
      'This is not proof of a scam: Vero can only check organizations that publish their official channels in ENS.',
    ]
  }
  const codeOnly = { ...base, channels, asks, redFlags: [], explanation: null, orgRecords: org?.records ?? null, verifiedOrgs: verified }

  const key = cache && `check:${createHash('sha256').update(JSON.stringify([text, claim, verified, orgs])).digest('hex')}`
  if (cache) {
    const hit = await cache.get(key)
    if (hit) return { ...hit, cached: true }
  }
  // Unknown claimed organization: no LLM, so nothing can swap in another organization.
  if (!useLlm || !llmAvailable() || unknownClaim) return { ...codeOnly, llm: 'off' }
  if (!(await allowLlm())) return { ...codeOnly, llm: 'limited-day' }

  try {
    const understanding = await understand(text)
    const result = { ...addLlmFindings({ text, channels, asks, org, orgs, verified, understanding }), verifiedOrgs: verified }
    const records = recordsOf(result.org)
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
