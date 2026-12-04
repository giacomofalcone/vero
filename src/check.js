// Check a message end to end, reading everything live from ENS:
// extract the channels, compute the verdict, then (if available) let the LLM add alarm signals
// and explain the result. If the LLM is missing or fails, the code's verdict is returned as is.
import { getRecords } from './ens.js'
import { extract } from './extract.js'
import { REGISTRY, list, findOrg, verify, addLlmFindings, isGrounded, displayPhone } from './verify.js'
import { llmAvailable, understand, explain } from './llm.js'

// orgName forces the organization; useLlm: false gives the deterministic verdict only.
// result.llm: 'used' | 'off' (no key or disabled) | 'error' (failed or rejected, code-only text).
export async function checkMessage(text, { org: orgName, useLlm = true } = {}) {
  const registry = await getRecords(REGISTRY, ['verified-orgs'])
  const verified = list(registry['verified-orgs']).map((n) => n.toLowerCase())
  const names = orgName ? [orgName.toLowerCase()] : verified
  const orgs = await Promise.all(names.map(async (name) => ({ name, records: await getRecords(name) })))
  const { asks, ...channels } = extract(text)
  const org = orgName ? { ...orgs[0], via: 'name' } : findOrg(text, channels, orgs)

  const codeOnly = { ...verify({ channels, asks, org, verified }), channels, asks, redFlags: [], explanation: null }
  if (!useLlm || !llmAvailable()) return { ...codeOnly, llm: 'off' }

  try {
    const understanding = await understand(text)
    const result = addLlmFindings({ text, channels, asks, org, orgs, verified, understanding })
    const records = orgs.find((o) => o.name === result.org)?.records
    const contacts = records ? { phone: list(records.phone).map(displayPhone), website: list(records.domains) } : {}
    const explanation = await explain(text, result, understanding.language, contacts)
    if (!isGrounded(explanation, result.channels, records)) {
      return { ...result, explanation: null, llm: 'error', llmError: 'the explanation mentioned a channel that is not in the message or the records' }
    }
    return { ...result, explanation, llm: 'used' }
  } catch (e) {
    return { ...codeOnly, llm: 'error', llmError: e.message }
  }
}
