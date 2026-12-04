// Web API, written as standard Request -> Response handlers so the same code runs
// on Vercel (api/*.js) and in the local server (server.js).
import { client } from './ens.js'
import { ORGS_NET, IDENTITY_NET } from './network.js'
import { checkMessage } from './check.js'
import { llmAvailable } from './llm.js'
import { list, askText, displayPhone } from './verify.js'
import { LIMITS, countCheck, takeLlmBudget } from './limits.js'
import { createStore } from './store.js'

const store = createStore()

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

// Vercel puts the client IP first in x-forwarded-for; the local server sets it from the socket.
const clientIp = (request) => (request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim()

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
    const withinLimits = await countCheck(store, clientIp(request))
    const result = await checkMessage(message, {
      useLlm: withinLimits,
      allowLlm: () => takeLlmBudget(store),
      cache: store,
      cacheSeconds: LIMITS.cacheSeconds,
    })
    if (!withinLimits && result.llm === 'off') result.llm = 'limited'
    const resolver = result.org ? await client.getEnsResolver({ name: result.org }) : null
    return json(toView(result, resolver))
  } catch (e) {
    console.error('check failed:', e)
    return json({ error: 'Could not read the official records right now. Please try again.' }, 502)
  }
}

// GET /api/health  what this deployment is using. Never shows secrets, only whether they are set.
export async function handleHealth() {
  let storeOk = true
  try {
    await store.get('health')
  } catch {
    storeOk = false
  }
  return json({
    store: store.kind, // 'redis' online; 'memory' means the Upstash variables are missing
    storeOk,
    llm: llmAvailable() ? 'configured' : 'missing',
    networks: { orgs: ORGS_NET.name, identity: IDENTITY_NET.name },
  })
}

const NOTES = {
  off: 'AI explanation not available. The verdict comes from the comparison with the official records.',
  limited: 'AI explanation paused: usage limit reached. The verdict comes from the comparison with the official records.',
  error: 'AI explanation unavailable right now. The verdict comes from the comparison with the official records.',
}

// What the page shows. Everything except `explanation` is produced by code.
export function toView(result, resolverAddress = null) {
  const records = result.orgRecords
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
  return `Vero can't confirm this message. ${result.reasons.find((r) => !r.startsWith('Identified')) || ''}`.trim()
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
    ['Never asks for', list(records['never-asks']).map((t) => askText(t.toLowerCase())).join(', ')],
  ]
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value }))
}
