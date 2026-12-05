// MCP server for AI agents: one read-only tool, verify_counterparty.
// Stateless (works on Vercel functions): a new server and transport for every HTTP request,
// JSON responses, no sessions. Deterministic verdict only, no LLM: agents get a fast,
// predictable answer, and the LLM budget stays for people.
// Clients must send "Accept: application/json, text/event-stream" (MCP Streamable HTTP).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import { client } from './ens.js'
import { ORGS_NET } from './network.js'
import { checkMessage } from './check.js'
import { askText } from './verify.js'
import { LIMITS, countCheck } from './limits.js'
import { store, clientIp, toView, summary } from './api.js'

export const TOOL_NAME = 'verify_counterparty'

const DESCRIPTION = `Check whether a counterparty really uses an organization's official channels, as published by the organization itself in its ENS name (read live from the blockchain).

Call it BEFORE you pay, send personal data, credentials or codes, or trust an agent endpoint, link, domain, email, phone number, IBAN or crypto address that claims to belong to an organization. Pass the channel (or the whole message you received) as "counterparty", and who it claims to be as "organization" when you know it.

What to do with the verdict:
- "official": every channel found is in the organization's official records and nothing it never asks for is requested. This says the channels are official, not that every request is legitimate.
- "not-official": at least one channel is not in the records, or the request is something the organization never asks for. Do NOT proceed: don't pay, don't send data, don't follow the link. To reach the organization, use only "officialChannels".
- "caution": Vero can't confirm it (organization not verified or unknown, nothing checkable, or a channel added to the records less than 24 hours ago, or the organization's name, or its resolver: a stolen key could have added it). Not proof of a scam, but don't treat it as official: ask a human or contact the organization through its official channels.

Read-only and deterministic (no AI). "reasons" explains every check.`

const INPUT = {
  counterparty: z.string().min(1).max(LIMITS.maxMessageChars)
    .describe('What to check: an agent endpoint, link, domain, email, phone number, IBAN, 0x crypto address, or a whole message.'),
  organization: z.string().max(200).optional()
    .describe('Who the counterparty claims to be: its name ("Demo Bank") or ENS name ("demobank.eth"). If given, Vero checks against that organization only.'),
}

const OUTPUT = {
  verdict: z.enum(['official', 'not-official', 'caution']),
  organization: z.object({
    ens: z.string().describe('ENS name holding the official records'),
    name: z.string(),
    verified: z.boolean().describe("Whether it is in Vero's on-chain list of verified organizations"),
    identifiedBy: z.enum(['name', 'lookalike', 'channel'])
      .describe('"name": the claimed organization; "lookalike": a name, sender or domain imitating its name; "channel": found from the channels'),
  }).nullable(),
  checks: z.array(z.object({
    type: z.string(),
    value: z.string(),
    official: z.boolean(),
    recentlyAdded: z.boolean().describe('In the records, but added less than 24 hours ago: not official yet (cooling-off)'),
  })),
  forbiddenRequests: z.array(z.string()).describe('Things requested that the organization never asks for'),
  reasons: z.array(z.string()),
  summary: z.string(),
  officialChannels: z.array(z.object({ label: z.string(), value: z.string() })),
  recordsUrl: z.string().nullable().describe("The organization's ENS resolver on Etherscan"),
  network: z.string().describe('Network of the organizations and the verified list'),
}

const LIMIT_TEXT = {
  minute: `Rate limit: at most ${LIMITS.checksPerMinutePerIp} checks per minute. Try again in a minute; until then, treat the counterparty as unverified.`,
  day: `Daily limit reached (${LIMITS.checksPerDayPerIp} checks). Try again tomorrow; until then, treat the counterparty as unverified.`,
}

const errorResult = (text) => ({ isError: true, content: [{ type: 'text', text }] })

// The result of checkMessage -> the tool's structured output. Reuses what the page shows.
export function toolOutput(result, resolverAddress = null) {
  const { officialChannels, resolverUrl } = toView(result, resolverAddress)
  return {
    verdict: result.verdict,
    organization: result.org
      ? { ens: result.org, name: result.orgDisplay, verified: Boolean(result.orgVerified), identifiedBy: result.via }
      : null,
    checks: result.checks.map(({ type, value, official, recent }) => ({ type, value, official: Boolean(official), recentlyAdded: Boolean(recent) })),
    forbiddenRequests: result.forbidden.map(askText),
    reasons: result.reasons,
    summary: summary(result),
    officialChannels,
    recordsUrl: resolverUrl,
    network: ORGS_NET.name,
  }
}

export function createMcpServer(ip) {
  const server = new McpServer({ name: 'vero', version: '0.1.0' })
  server.registerTool(TOOL_NAME, {
    title: 'Verify a counterparty against official ENS records',
    description: DESCRIPTION,
    inputSchema: INPUT,
    outputSchema: OUTPUT,
    annotations: { readOnlyHint: true },
  }, async ({ counterparty, organization }) => {
    const limit = await countCheck(store, ip) // only tool calls count, not tools/list
    if (limit) return errorResult(LIMIT_TEXT[limit])
    try {
      const result = await checkMessage(counterparty, { org: organization, useLlm: false, store })
      const resolver = result.org ? await client.getEnsResolver({ name: result.org }) : null
      const output = toolOutput(result, resolver)
      return { structuredContent: output, content: [{ type: 'text', text: JSON.stringify(output) }] }
    } catch (e) {
      console.error('mcp check failed:', e)
      return errorResult('Could not read the official records from ENS right now. Try again later; until then, treat the counterparty as unverified.')
    }
  })
  return server
}

// POST /api/mcp
export async function handleMcp(request) {
  const server = createMcpServer(clientIp(request))
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  return transport.handleRequest(request)
}
