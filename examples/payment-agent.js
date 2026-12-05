// Demo payment agent: before paying, it finds Vero by its ENS name, checks Vero's ERC-8004
// identity in both directions, and asks Vero whether the counterparty's agent endpoint and IBAN
// are official. A simulation: nothing is ever paid. Read-only: no keys, no LLM.
//
// Usage: node examples/payment-agent.js [--endpoint <Vero MCP url> | --from-registry <agentId>]
//   --endpoint       skip the ENS lookup and the identity check (e.g. http://127.0.0.1:3000/api/mcp
//                    for the local server)
//   --from-registry  start from the ERC-8004 registry instead of the name (the direction ENSIP-25
//                    defines): tokenURI -> file -> ENS name -> ENSIP-25 record -> MCP endpoint
//                    from the ENS record
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { getRecords } from '../src/ens.js'
import { IDENTITY_NET } from '../src/network.js'
import { verifyAgentIdentity, verifyFromRegistry } from '../src/identity.js'

const FAKE = { endpoint: 'https://demobank-support.agents.example/mcp', iban: 'GB04DEMO00000087654321' } // fictional, valid checksum
const REAL = { endpoint: 'https://demobank.agents.example/mcp', iban: 'GB62DEMO00000012345678' }

const args = process.argv.slice(2)
const option = (flag) => {
  const i = args.indexOf(flag)
  if (i < 0) return null
  if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${flag} needs a value`)
  return args[i + 1]
}

// Print an identity check; stop the agent if it doesn't pass (it asks Vero nothing).
function showIdentity(identity, name) {
  if (!identity) throw new Error(`⚠️  Vero's identity could not be verified: ${name} cites no ERC-8004 registration. The agent stops.`)
  if (identity.agentId != null) console.log(`   ERC-8004: agent ${identity.agentId} in the IdentityRegistry on ${IDENTITY_NET.label}`)
  for (const c of identity.checks) console.log(`     ${c.ok ? '✅' : '❌'} ${c.label}${c.ok ? '' : `: ${c.reason}`}`)
  if (!identity.verified) {
    const reason = identity.checks.filter((c) => !c.ok).map((c) => c.reason).join('; ')
    throw new Error(`⚠️  Vero's identity could not be verified: ${reason}. The agent stops: it asks Vero nothing.`)
  }
}

// 1. Find Vero: by name (ENSIP-26 record agent-endpoint[mcp]), or from the ERC-8004 registry.
async function findVero() {
  const override = option('--endpoint')
  const agentId = option('--from-registry')
  if (override && agentId) throw new Error('use --endpoint or --from-registry, not both')
  if (override) {
    console.log(`1. Vero's MCP endpoint (from --endpoint, not from ENS; identity not checked): ${override}`)
    return override
  }
  if (agentId) {
    console.log(`1. Found Vero in the ERC-8004 registry: agent ${agentId} on ${IDENTITY_NET.label}`)
    const identity = await verifyFromRegistry(agentId)
    if (identity.name) console.log(`   its registration file names the ENS name ${identity.name}`)
    showIdentity(identity, identity.name)
    console.log(`   agent-endpoint[mcp] = ${identity.endpoint}  (from the ENS record)`)
    return identity.endpoint
  }
  const name = IDENTITY_NET.agentName
  const { 'agent-endpoint[mcp]': endpoint } = await getRecords(name, ['agent-endpoint[mcp]'])
  if (!endpoint) throw new Error(`${name} has no agent-endpoint[mcp] record on ${IDENTITY_NET.label} yet.`)
  console.log(`1. Found Vero by its ENS name: ${name} (${IDENTITY_NET.label})`)
  console.log(`   agent-endpoint[mcp] = ${endpoint}`)
  showIdentity(await verifyAgentIdentity(name), name)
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
  for (const c of out.checks) {
    // In the records but added less than 24 hours ago: not fake, not official yet either.
    const mark = c.official ? '✅' : c.recentlyAdded ? '⚠️ ' : '❌'
    console.log(`   ${mark} ${c.type} ${c.value}${!c.official && c.recentlyAdded ? '  (added less than 24 hours ago: cooling-off)' : ''}`)
  }
  if (out.verdict === 'official') {
    console.log('   → Official channels: the agent would pay (simulation, nothing is paid).')
  } else {
    console.log(`   → ${out.verdict === 'not-official' ? 'Not official' : "Can't verify"}: payment refused.`)
    if (out.verdict === 'caution') for (const reason of out.reasons) console.log(`     ${reason}`)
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
  const text = e.shortMessage || e.message
  console.error(`\n${text.startsWith('⚠️') ? text : `❌ ${text}`}`)
  process.exit(1)
}
