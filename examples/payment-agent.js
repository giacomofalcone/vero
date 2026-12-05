// Demo payment agent: before paying, it finds Vero by its ENS name and asks it whether the
// counterparty's agent endpoint and IBAN are official. A simulation: nothing is ever paid.
// Read-only: no keys, no LLM.
//
// Usage: node examples/payment-agent.js [--endpoint <Vero MCP url>]
//   --endpoint  skip the ENS lookup (e.g. http://127.0.0.1:3000/api/mcp for the local server)
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { getRecords } from '../src/ens.js'
import { IDENTITY_NET } from '../src/network.js'

const FAKE = { endpoint: 'https://demobank-support.agents.example/mcp', iban: 'GB04DEMO00000087654321' } // fictional, valid checksum
const REAL = { endpoint: 'https://demobank.agents.example/mcp', iban: 'GB62DEMO00000012345678' }

const args = process.argv.slice(2)
const flag = args.indexOf('--endpoint')
const override = flag >= 0 ? args[flag + 1] : null

// 1. Find Vero by name (ENSIP-26 record agent-endpoint[mcp]).
async function findVero() {
  if (override) {
    console.log(`1. Vero's MCP endpoint (from --endpoint, not from ENS): ${override}`)
    return override
  }
  const name = IDENTITY_NET.agentName
  const { 'agent-endpoint[mcp]': endpoint } = await getRecords(name, ['agent-endpoint[mcp]'])
  if (!endpoint) throw new Error(`${name} has no agent-endpoint[mcp] record on ${IDENTITY_NET.label} yet.`)
  console.log(`1. Found Vero by its ENS name: ${name} (${IDENTITY_NET.label})`)
  console.log(`   agent-endpoint[mcp] = ${endpoint}`)
  return endpoint
}

// 2. One check per payment request: the agent endpoint and the IBAN together.
async function handle(vero, title, { endpoint, iban }) {
  console.log(`\n${title}`)
  console.log(`   from ${endpoint}, pay to ${iban}`)
  const result = await vero.callTool({
    name: 'verify_counterparty',
    arguments: { counterparty: `Agent endpoint: ${endpoint}\nIBAN: ${iban}`, organization: 'Demo Bank' },
  })
  if (result.isError) return console.log(`   ⚠️  ${result.content?.[0]?.text}`)
  const out = result.structuredContent
  for (const c of out.checks) console.log(`   ${c.official ? '✅' : '❌'} ${c.type} ${c.value}`)
  if (out.verdict === 'official') {
    console.log('   → Official channels: the agent would pay (simulation, nothing is paid).')
  } else {
    console.log(`   → ${out.verdict === 'not-official' ? 'Not official' : "Can't verify"}: payment refused.`)
    const official = out.officialChannels.filter((c) => c.label === 'IBAN' || c.label.startsWith('AI agent'))
    for (const c of official) console.log(`     official ${c.label}: ${c.value}`)
  }
}

console.log("Demo payment agent · simulation, no money moves\n")
try {
  const url = await findVero()
  const vero = new Client({ name: 'vero-demo-payment-agent', version: '0.1.0' })
  await vero.connect(new StreamableHTTPClientTransport(new URL(url)))
  await handle(vero, `2. Payment request from "Demo Bank's agent"`, FAKE)
  await handle(vero, '3. Same request from the official agent, to the official IBAN', REAL)
  await vero.close()
} catch (e) {
  console.error(`\n❌ ${e.shortMessage || e.message}`)
  process.exit(1)
}
