// Web API, written as standard Request -> Response handlers so the same code runs
// on Vercel (api/*.js) and in the local server (server.js).
import { client, getRecords } from './ens.js'
import { ORGS_NET, IDENTITY_NET } from './network.js'
import { checkMessage, verifiedOrganizations } from './check.js'
import { llmAvailable } from './llm.js'
import { list, askText, displayPhone, agentEndpoints, neverAsksReminder } from './verify.js'
import { LIMITS, countCheck, takeLlmBudget } from './limits.js'
import { createStore } from './store.js'
import { registrationKey, registrationKeysIn, registrationFile } from './erc8004.js'
import { verifyAgentIdentity } from './identity.js'

// Shared with src/mcp.js: the site and the MCP tool count checks against the same per-IP limits.
export const store = createStore()

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

// Vercel puts the client IP first in x-forwarded-for; the local server sets it from the socket.
export const clientIp =(request) => (request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim()

// POST /api/check  { "message": "..." }
export async function handleCheck(request) {
  let body
  try {
    body = await request.json()
  } catch {
    return json({ error: 'Send JSON: { "message": "..." }' }, 400)
  }
  const message = typeof body?.message === 'string' ? body.message.trim() : ''
  if (!message) return json({ error: 'Paste a message to check.' }, 400)
  if (message.length > LIMITS.maxMessageChars) {
    return json({ error: `The message is too long (max ${LIMITS.maxMessageChars} characters).` }, 413)
  }

  try {
    const ipLimit = await countCheck(store, clientIp(request)) // null, 'minute' or 'day'
    const result = await checkMessage(message, {
      contacts: true,
      useLlm: !ipLimit,
      allowLlm: () => takeLlmBudget(store),
      cache: store,
      cacheSeconds: LIMITS.cacheSeconds,
      store,
    })
    if (ipLimit && result.llm === 'off') result.llm = `limited-${ipLimit}`
    const resolver = result.org ? await client.getEnsResolver({ name: result.org }) : null
    return json(toView(result, resolver))
  } catch (e) {
    console.error('check failed:', e)
    return json({ error: 'Could not read the official records right now. Please try again.' }, 502)
  }
}

// GET /api/orgs  the organizations Vero can check: [{ name, display }], read live from ENS
// (src/check.js). If ENS can't be read: 503, never a partial list.
// options: only for tests (fixed records, see verifiedOrganizations).
export async function handleOrgs(options = {}) {
  try {
    const orgs = await verifiedOrganizations({ store, ...options })
    return Response.json(orgs, { headers: { 'cache-control': 'public, max-age=60' } })
  } catch (e) {
    console.error('orgs read failed:', e)
    return json({ error: 'Could not read the list of organizations right now. Please try again.' }, 503)
  }
}

// GET /api/health  what this deployment is using. Never shows secrets, only whether they are set.
export async function handleHealth() {
  await store.get('health') // never throws: if Redis fails, the fallback answers and kind says so
  return json({
    store: store.kind, // 'redis' online; 'memory' = Upstash variables missing; 'memory-fallback' = Redis not answering
    storeOk: store.kind !== 'memory-fallback',
    llm: llmAvailable() ? 'configured' : 'missing',
    networks: { orgs: ORGS_NET.name, identity: IDENTITY_NET.name },
  })
}

// GET /api/agent  how AI agents find Vero: its ENS name (from the configuration) and its
// ENSIP-26 endpoints, read live from ENS. If ENS can't be read, the name alone.
// erc8004: its ERC-8004 identity checked in both directions (src/identity.js; never throws),
// null if the name cites no registration.
export async function handleAgent() {
  const agent = { name: IDENTITY_NET.agentName, network: IDENTITY_NET.label, explorer: IDENTITY_NET.explorer, mcp: null, web: null, erc8004: null }
  const [records, identity] = await Promise.all([
    getRecords(agent.name, ['agent-endpoint[mcp]', 'agent-endpoint[web]']).catch((e) => {
      console.error('agent records read failed:', e)
      return {}
    }),
    verifyAgentIdentity(agent.name),
  ])
  agent.mcp = records['agent-endpoint[mcp]'] || null
  agent.web = records['agent-endpoint[web]'] || null
  agent.erc8004 = identity
  return json(agent)
}

// GET /.well-known/agent-registration.json  Vero's ERC-8004 registration file, built from the
// live ENS records of its agent name. An agentId cited in agent-context goes in "registrations"
// only if its ENSIP-25 record is set (non-empty) on the name. If ENS can't be read: 503, never
// a partial file.
export async function handleRegistration() {
  const name = IDENTITY_NET.agentName
  const chainId = IDENTITY_NET.chain.id
  const registry = IDENTITY_NET.contracts.agentRegistry
  try {
    const records = await getRecords(name, ['description', 'agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[web]'])
    const cited = registrationKeysIn(records['agent-context'], chainId, registry)
    const links = cited.length ? await getRecords(name, cited.map((id) => registrationKey(chainId, registry, id))) : {}
    const agentIds = cited.filter((id) => links[registrationKey(chainId, registry, id)])
    const file = registrationFile({ name, records, agentIds, registry: { chainId, address: registry } })
    return Response.json(file, {
      headers: { 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' },
    })
  } catch (e) {
    console.error('registration records read failed:', e)
    return json({ error: 'Could not read the ENS records right now. Please try again.' }, 503)
  }
}

// Discreet note when there is no AI explanation, by cause (result.llm).
const UNAVAILABLE = "Short explanation: the full one isn't available right now, try again later. The verdict isn't affected: it comes from the official records."
const NOTES = {
  'limited-minute': "Short explanation for now. Try again in a minute for the full one. The verdict isn't affected: it comes from the official records.",
  'limited-day': "Short explanation: full explanations are paused for today. The verdict isn't affected: it comes from the official records.",
  off: UNAVAILABLE,
  error: UNAVAILABLE,
}

// What the page shows. Everything except `explanation` is produced by code.
export function toView(result, resolverAddress = null) {
  const records = result.orgRecords
  if (result.contacts) return contactsView(result, resolverAddress)
  return {
    verdict: result.verdict,
    org: result.org,
    orgDisplay: result.orgDisplay,
    via: result.via,
    text: result.explanation || summary(result),
    reasons: result.reasons,
    officialChannels: records ? officialChannels(records) : [],
    resolverUrl: resolverAddress ? `${ORGS_NET.explorer}/address/${resolverAddress}` : null,
    note: NOTES[result.llm] || null,
  }
}

// The contacts card (a company name was typed): its official channels, no verdict.
// Built from the same trusted records as the verdict view, so nothing still in its cooling-off shows.
function contactsView(result, resolverAddress) {
  const records = result.orgRecords
  const neverAsks = list(records['never-asks']).map((t) => t.toLowerCase())
  return {
    kind: 'contacts',
    org: result.org,
    orgDisplay: result.orgDisplay,
    officialChannels: officialChannels(records).filter(({ label }) => label !== 'Never asks for'),
    reminder: neverAsksReminder(result.orgDisplay, neverAsks),
    resolverUrl: resolverAddress ? `${ORGS_NET.explorer}/address/${resolverAddress}` : null,
  }
}

// Deterministic main text, used when there is no AI explanation.
export function summary(result) {
  const name = result.orgDisplay
  const advice = "Don't reply, call or click anything in it."
  if (!result.org) return result.reasons.join(' ')
  if (result.verdict === 'official') return [`The channels in this message are ${name}'s official channels.`, result.reminder].filter(Boolean).join(' ')
  if (result.verdict === 'not-official') {
    const first = result.checks.some((c) => !c.ok)
      ? `This message doesn't use ${name}'s official channels.`
      : `This message asks for something ${name} never asks for.`
    return `${first} ${advice}`
  }
  return `Vero can't confirm this message. ${result.cautions?.[0] || ''}`.trim()
}

const groupIban = (iban) => iban.replace(/\s/g, '').replace(/(.{4})(?=.)/g, '$1 ')

// The organization's official channels as label/value rows, read live from its ENS records.
export function officialChannels(records) {
  const rows = [
    ['Website', list(records.domains).join(', ')],
    ['Phone', list(records.phone).map(displayPhone).join(', ')],
    ['SMS sender', list(records.sms).join(', ')],
    ['IBAN', list(records.iban).map(groupIban).join(', ')],
    ['Crypto deposit', list(records['deposit-address']).join(', ')],
    ...agentEndpoints(records).map(({ protocol, url }) => [`AI agent (${protocol})`, url]),
    ['Never asks for', list(records['never-asks']).map((t) => askText(t.toLowerCase())).join(', ')],
  ]
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value }))
}
