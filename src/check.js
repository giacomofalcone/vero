// Check a message end to end, reading everything live from ENS:
// extract the channels, compute the verdict, then (if available) let the LLM add alarm signals
// and explain the result. If the LLM is missing, limited or fails, the code's verdict is returned.
import { createHash } from 'node:crypto'
import { getRecords } from './ens.js'
import { extract } from './extract.js'
import { REGISTRY, list, findOrg, verify, addLlmFindings, isGrounded, displayPhone } from './verify.js'
import { llmAvailable, understand, explain } from './llm.js'

// Options:
//   org        force the organization (ENS name)
//   useLlm     false -> deterministic verdict only
//   allowLlm   async () => boolean, asked right before spending LLM calls (global budget)
//   cache      store with get/set; results are keyed by the message AND the records read now,
//              so a changed record never serves an old verdict
// result.llm: 'used' | 'off' (no key or disabled) | 'limited-day' (global daily budget used up) | 'error'.
// result.orgRecords: the identified organization's records (for showing its official channels).
export async function checkMessage(text, { org: orgName, useLlm = true, allowLlm = async () => true, cache = null, cacheSeconds = 600 } = {}) {
  const registry = await getRecords(REGISTRY, ['verified-orgs'])
  const verified = list(registry['verified-orgs']).map((n) => n.toLowerCase())
  const names = orgName ? [orgName.toLowerCase()] : verified
  const orgs = await Promise.all(names.map(async (name) => ({ name, records: await getRecords(name) })))
  const { asks, ...channels } = extract(text)
  const org = orgName ? { ...orgs[0], via: 'name' } : findOrg(text, channels, orgs)
  const recordsOf = (name) => orgs.find((o) => o.name === name)?.records ?? null

  const codeOnly = { ...verify({ channels, asks, org, verified }), channels, asks, redFlags: [], explanation: null, orgRecords: org?.records ?? null }

  const key = cache && `check:${createHash('sha256').update(JSON.stringify([text, verified, orgs])).digest('hex')}`
  if (cache) {
    const hit = await cache.get(key)
    if (hit) return { ...hit, cached: true }
  }
  if (!useLlm || !llmAvailable()) return { ...codeOnly, llm: 'off' }
  if (!(await allowLlm())) return { ...codeOnly, llm: 'limited-day' }

  try {
    const understanding = await understand(text)
    const result = addLlmFindings({ text, channels, asks, org, orgs, verified, understanding })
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
