// Create or update every demo organization in scripts/orgs.json, then list them all in the
// registry's verified-orgs (vero.eth). Safe to run again: whatever already exists is skipped.
// Vero's own agent records (ENSIP-26, `agent` in orgs.json) are written on the registry name too
// when that is Vero's agent name on the identity network (vero.eth while it is Sepolia).
// It plans first (read-only) and checks balances: if they are not enough, it stops before
// sending any transaction.
//
// Usage: node scripts/setup-orgs.js [--dry-run]   (--dry-run: plan and balances only)
// Needs wallets.json with the registry key ("vero"). Each organization gets its own wallet
// (created if missing, named like its label), its own resolver and its own name.
// In record values, {owner} is replaced by the organization's wallet address.
// Delegates (Enhanced Access Control): `delegates: [{ wallet, keys }]` lets that wallet (created
// if missing) set only those text records; the organization's wallet grants it, vero tops it up
// with enough gas for a few records.
import fs from 'node:fs'
import { formatEther, parseEther } from 'viem'
import { client } from '../src/ens.js'
import { IDENTITY_NET } from '../src/network.js'
import {
  GAS, loadWallet, fund, getResolver, deployResolver, getNameStatus, registerName,
  getChangedRecords, writeRecords, canSetText, grantTextKey, shortError,
} from './lib.js'

const config = JSON.parse(fs.readFileSync(new URL('./orgs.json', import.meta.url), 'utf8'))
const MIN_ORG_ETH = parseEther('0.001') // an org wallet that needs gas is topped up to at least this
const DELEGATE_RECORDS = 5n // a delegate's top-up pays for this many records

async function planOrg(org) {
  const wallet = loadWallet(org.label, { create: true })
  const owner = wallet.account.address
  const name = `${org.label}.eth`
  const records = Object.fromEntries(Object.entries(org.records).map(([k, v]) => [k, v.replaceAll('{owner}', owner)]))
  const resolver = await getResolver(owner)
  const status = await getNameStatus(org.label, resolver.address)
  if (status === 'taken') throw new Error(`${name} is already taken by someone else`)
  const changes = status === 'ours' ? await getChangedRecords(name, records) : records

  // Which delegated keys are still missing: simulate setText from the delegate (nothing is sent).
  const delegates = []
  for (const d of org.delegates || []) {
    const delegate = loadWallet(d.wallet, { create: true })
    const address = delegate.account.address
    const missing = []
    for (const key of d.keys) {
      if (status !== 'ours' || !(await canSetText(resolver.address, name, key, address))) missing.push(key)
    }
    delegates.push({ role: d.wallet, address, missing, topUp: 0n })
  }
  const grants = delegates.reduce((n, d) => n + d.missing.length, 0)

  const gas = (resolver.deployed ? 0n : GAS.deployResolver) +
    (status === 'free' ? GAS.register : 0n) +
    BigInt(Object.keys(changes).length) * GAS.setText +
    BigInt(grants) * GAS.grantRoles
  return { name, wallet, resolver, status, changes, delegates, gas }
}

function describe(plan) {
  const steps = []
  if (plan.resolver && !plan.resolver.deployed) steps.push('deploy resolver')
  if (plan.status === 'free') steps.push('register name')
  const keys = Object.keys(plan.changes)
  if (keys.length) steps.push(`write ${keys.join(', ')}`)
  for (const d of plan.delegates || []) {
    if (d.missing.length) steps.push(`grant ${d.missing.join(', ')} to ${d.role} (${d.address})`)
  }
  return steps.length ? steps.join('; ') : 'up to date'
}

try {
  // 1. Plan (read-only)
  console.log('[1] Plan')
  const orgPlans = []
  for (const org of config.orgs) orgPlans.push(await planOrg(org))

  const reg = config.registry
  const vero = loadWallet(reg.wallet)
  const agentRecords = IDENTITY_NET.agentName === reg.name ? config.agent.records : {}
  const registryRecords = { ...reg.records, ...agentRecords, 'verified-orgs': orgPlans.map((p) => p.name).join(', ') }
  const registry = {
    name: reg.name,
    resolverAddress: await client.getEnsResolver({ name: reg.name }),
    changes: await getChangedRecords(reg.name, registryRecords),
  }
  for (const p of [...orgPlans, registry]) console.log(`  ${p.name.padEnd(18)} ${describe(p)}`)

  // 2. Balances: each org wallet needs gas for its own steps; vero pays the top-ups and its own records.
  console.log('\n[2] Balances')
  const { maxFeePerGas } = await client.estimateFeesPerGas()
  const cost = (gas) => (gas * maxFeePerGas * 3n) / 2n // 50% margin
  let veroGas = BigInt(Object.keys(registry.changes).length) * GAS.setText
  let topUps = 0n
  for (const p of orgPlans) {
    p.topUp = 0n
    if (p.gas === 0n) continue
    const need = cost(p.gas)
    const balance = await client.getBalance({ address: p.wallet.account.address })
    if (balance < need) {
      p.topUp = (need > MIN_ORG_ETH ? need : MIN_ORG_ETH) - balance
      topUps += p.topUp
      veroGas += GAS.transfer
    }
  }
  // Delegates: topped up when they can't pay for one more record, to enough for a few and at
  // least MIN_ORG_ETH (like the org wallets), so a gas price rise doesn't break the demo.
  for (const d of orgPlans.flatMap((p) => p.delegates)) {
    const balance = await client.getBalance({ address: d.address })
    if (balance < cost(GAS.setText)) {
      const need = cost(GAS.setText * DELEGATE_RECORDS)
      d.topUp = (need > MIN_ORG_ETH ? need : MIN_ORG_ETH) - balance
      topUps += d.topUp
      veroGas += GAS.transfer
      console.log(`  ${d.role} wallet ${d.address}: has ${formatEther(balance)} ETH, top-up ${formatEther(d.topUp)} ETH from ${reg.wallet}`)
    }
  }
  const veroNeed = topUps + cost(veroGas)
  const veroBalance = await client.getBalance({ address: vero.account.address })
  console.log(`  ${reg.wallet} wallet ${vero.account.address}: has ${formatEther(veroBalance)} ETH, needs ${formatEther(veroNeed)} ETH`)
  if (veroBalance < veroNeed) {
    console.error(`\n❌ Not enough Sepolia ETH. Send at least ${formatEther(veroNeed - veroBalance)} ETH to ${vero.account.address} and run again.`)
    console.error('   Nothing was sent.')
    process.exit(1)
  }
  const delegatesReady = orgPlans.every((p) => p.delegates.every((d) => d.topUp === 0n))
  if (orgPlans.every((p) => p.gas === 0n) && delegatesReady && Object.keys(registry.changes).length === 0) {
    console.log('\nEverything is already up to date.')
    process.exit(0)
  }
  if (process.argv.includes('--dry-run')) {
    console.log('\nDry run: nothing was sent.')
    process.exit(0)
  }

  // 3. Execute
  for (const p of orgPlans) {
    const topUps = p.delegates.filter((d) => d.topUp > 0n)
    if (p.gas === 0n && topUps.length === 0) continue
    console.log(`\n[3] ${p.name}`)
    if (p.topUp > 0n) await fund(vero, p.wallet.account.address, p.topUp)
    if (!p.resolver.deployed) await deployResolver(p.wallet, p.resolver)
    if (p.status === 'free') await registerName(p.wallet, p.name.replace(/\.eth$/, ''), p.resolver.address)
    await writeRecords(p.wallet, p.resolver.address, p.name, p.changes)
    for (const d of p.delegates) {
      for (const key of d.missing) await grantTextKey(p.wallet, p.resolver.address, key, d.address, `${d.role} may set "${key}"`)
    }
    for (const d of topUps) await fund(vero, d.address, d.topUp)
  }
  if (Object.keys(registry.changes).length) {
    console.log(`\n[4] ${registry.name}`)
    await writeRecords(vero, registry.resolverAddress, registry.name, registry.changes)
  }

  console.log(`\nDone. Check with: node cli.js ${orgPlans.map((p) => p.name).join(' / ')} / ${registry.name}`)
} catch (e) {
  console.error(`\n❌ ${shortError(e)}`)
  process.exit(1)
}
