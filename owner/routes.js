// Owner page API, local only (served by server.js, never deployed): reads, simulations and
// unsigned transactions to register Vero's agent in the ERC-8004 IdentityRegistry and link it to
// its ENS name (ENSIP-25). It holds no key and signs nothing: the owner's wallet signs in the browser.
//   GET /owner/api/plan[?agentId=N]   everything read live; agentId = hint from a confirmed receipt
//   GET /owner/api/receipt?hash=0x…   waits for a transaction and reads its result
import {
  createPublicClient, http, parseAbi, isAddressEqual, isHash, formatEther, formatUnits,
  encodeFunctionData, decodeFunctionResult, toHex,
} from 'viem'
import { normalize, namehash, packetToBytes } from 'viem/ens'
import { IDENTITY_NET as NET } from '../src/network.js'
import { registrationKey, registrationKeysIn } from '../src/erc8004.js'
import {
  registryAbi, resolverAbi, agentUri, registrationFileProblems, linkPlan, agentIdFromReceipt,
  readableError, LINK_VALUE,
} from './plan.js'

const NAME = normalize(NET.agentName)
const LABEL = NAME.match(/^([a-z0-9-]+)\.eth$/)?.[1]
const REGISTRY = NET.contracts.agentRegistry
const CHAIN_ID = NET.chain.id
// The owner's account was created on Dec 5, 2026 (block 26560241 = 00:00 UTC that day): its
// registrations can't be older. On a testnet, from the start of Vero's history.
const REGISTRATIONS_FROM_BLOCK = NET.name === 'mainnet' ? 26560241n : NET.historyFromBlock
const LOG_RANGE = 10_000n
const GAS_MARGIN = 120n // % shown in the cost: gas estimates can be a little low

const client = createPublicClient({ chain: NET.chain, transport: http(NET.rpc) })
// Event logs only from logsRpc (see CLAUDE.md: some public nodes drop old logs silently).
const logsClient = createPublicClient({ chain: NET.chain, transport: http(NET.logsRpc) })

const ethRegistryAbi = parseAbi([
  'function findOwner(string label) view returns (address)',
  'function getResolver(string label) view returns (address)',
])
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)'])
const REGISTERED = registryAbi.find((x) => x.type === 'event' && x.name === 'Registered')

const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args })
const json = (body, status = 200) => new Response(
  JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
  { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
)
const eth = (wei) => formatEther(wei)

// The registration file, downloaded from the live site.
async function fetchFile(uri) {
  const res = await fetch(uri, { redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`${uri} answered HTTP ${res.status}`)
  return res.json()
}

// agentIds in Registered events of the registry for this owner (logsRpc, 10,000-block ranges).
async function registeredIds(owner) {
  const latest = await logsClient.getBlockNumber()
  const ids = []
  for (let from = REGISTRATIONS_FROM_BLOCK; from <= latest; from += LOG_RANGE) {
    const to = from + LOG_RANGE - 1n < latest ? from + LOG_RANGE - 1n : latest
    const logs = await logsClient.getLogs({ address: REGISTRY, event: REGISTERED, args: { owner }, fromBlock: from, toBlock: to })
    for (const log of logs) ids.push(log.args.agentId.toString())
  }
  return [...new Set(ids)]
}

// The owner's agent in the registry, or null if it has none. Two independent sources must agree
// that there is none (balanceOf on rpc, Registered events on logsRpc): otherwise it throws, and no
// registration is proposed. hint: agentId from a confirmed receipt (checked with ownerOf).
async function findAgent(owner, uri, hint) {
  const balance = await read(REGISTRY, registryAbi, 'balanceOf', [owner])
  let ids = []
  let logsError = null
  try {
    ids = await registeredIds(owner)
  } catch (e) {
    logsError = e
  }
  if (hint != null) ids = [...new Set([String(hint), ...ids])]
  if (!ids.length) {
    if (logsError) throw new Error(`Could not read the registry's events (${readableError(logsError)}). Nothing is proposed: reload in a minute.`)
    if (balance > 0n) throw new Error(`This account holds ${balance} agent(s) in the registry, but no Registered event for it since block ${REGISTRATIONS_FROM_BLOCK}. Nothing is proposed.`)
    return null
  }
  const agents = []
  for (const id of ids) {
    const holder = await read(REGISTRY, registryAbi, 'ownerOf', [BigInt(id)]).catch(() => null)
    if (!holder || !isAddressEqual(holder, owner)) continue
    agents.push({ agentId: id, tokenUri: await read(REGISTRY, registryAbi, 'tokenURI', [BigInt(id)]) })
  }
  if (!agents.length) {
    throw new Error(`Agent ${ids.join(', ')} was registered by this account but the node doesn't show it as the owner's yet (a block behind?). Nothing is proposed: reload in a few seconds.`)
  }
  const agent = agents.find((a) => a.tokenUri === uri) || agents[0]
  return { ...agent, uriOk: agent.tokenUri === uri, others: agents.filter((a) => a !== agent).map((a) => a.agentId) }
}

// A text record read straight from the resolver (ENSIP-10 resolve), usable inside a simulation.
const textCall = (from, resolver, key) => ({
  account: from, to: resolver, abi: resolverAbi, functionName: 'resolve',
  args: [toHex(packetToBytes(NAME)), encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(NAME), key] })],
})
const decodeText = (data) => decodeFunctionResult({ abi: textAbi, functionName: 'text', data })

// Simulate the link transactions from the owner, then read the records in the same block
// (eth_simulateV1: nothing is sent). The records must come out as planned.
async function simulateLink(owner, resolver, plan, agentId) {
  const txCalls = plan.txs.map((t) => ({ account: owner, to: resolver, abi: resolverAbi, functionName: t.functionName, args: t.args }))
  const [block] = await client.simulateBlocks({
    blocks: [{ calls: [...txCalls, textCall(owner, resolver, plan.key), textCall(owner, resolver, 'agent-context')] }],
  })
  const results = block.calls
  let gas = 0n
  for (let i = 0; i < txCalls.length; i++) {
    if (results[i].status !== 'success') return { ok: false, error: readableError(results[i].error) }
    gas += results[i].gasUsed
  }
  const [link, context] = results.slice(txCalls.length)
  const linkOk = link.status === 'success' && decodeText(link.result) === LINK_VALUE
  const contextOk = context.status === 'success' && registrationKeysIn(decodeText(context.result), CHAIN_ID, REGISTRY).includes(String(agentId))
  if (!linkOk || !contextOk) return { ok: false, error: 'the simulated records are not as planned' }
  return { ok: true, gas }
}

const cost = (gas, maxFeePerGas) => (gas * GAS_MARGIN * maxFeePerGas) / 100n

async function plan(hint) {
  if (!LABEL) throw new Error(`${NAME}: only <label>.eth names`)
  const [owner, resolver] = await Promise.all([
    read(NET.contracts.ethRegistry, ethRegistryAbi, 'findOwner', [LABEL]),
    read(NET.contracts.ethRegistry, ethRegistryAbi, 'getResolver', [LABEL]),
  ])
  const text = (key) => client.getEnsText({ name: NAME, key }).then((v) => v || '')
  const [web, context, balance, fees, nonceLatest, noncePending] = await Promise.all([
    text('agent-endpoint[web]'),
    text('agent-context'),
    client.getBalance({ address: owner }),
    client.estimateFeesPerGas(),
    client.getTransactionCount({ address: owner, blockTag: 'latest' }),
    client.getTransactionCount({ address: owner, blockTag: 'pending' }),
  ])

  const out = {
    network: { name: NET.name, label: NET.label, chainId: CHAIN_ID, explorer: NET.explorer },
    name: NAME,
    owner,
    resolver,
    registry: REGISTRY,
    ethBalance: eth(balance),
    maxFeeGwei: formatUnits(fees.maxFeePerGas, 9),
    pending: noncePending > nonceLatest, // a transaction from the owner seen but not mined yet
    agentUri: null,
    file: { ok: false, problems: [] },
  }

  // agentURI, checked before it is proposed
  try {
    out.agentUri = agentUri(web)
    out.file.problems = registrationFileProblems(await fetchFile(out.agentUri), NAME)
  } catch (e) {
    out.file.problems.push(readableError(e))
  }
  out.file.ok = Boolean(out.agentUri) && out.file.problems.length === 0

  // Step 2: registration (only if both sources agree there is none)
  const agent = await findAgent(owner, out.agentUri, hint)
  const register = { done: Boolean(agent), agent, tx: null, simulation: null, blocked: null }
  let agentId = agent?.agentId ?? null
  let predicted = false
  if (!agent) {
    if (!out.file.ok) register.blocked = 'The registration file failed its checks: nothing to register.'
    else {
      const args = [out.agentUri]
      try {
        const { result } = await client.simulateContract({ account: owner, address: REGISTRY, abi: registryAbi, functionName: 'register', args })
        const gas = await client.estimateContractGas({ account: owner, address: REGISTRY, abi: registryAbi, functionName: 'register', args })
        register.simulation = { ok: true, gas, cost: eth(cost(gas, fees.maxFeePerGas)), agentId: result }
        agentId = result.toString()
        predicted = true
      } catch (e) {
        register.simulation = { ok: false, error: readableError(e) }
      }
      register.tx = {
        to: REGISTRY,
        data: encodeFunctionData({ abi: registryAbi, functionName: 'register', args }),
        call: `register(agentURI = "${out.agentUri}")`,
      }
      if (out.pending) register.blocked = 'A transaction from the owner is still pending: wait for it, then reload.'
      else if (!register.simulation.ok) register.blocked = `The simulation failed: ${register.simulation.error}`
      else if (cost(register.simulation.gas, fees.maxFeePerGas) > balance) register.blocked = 'Not enough ETH for the estimated cost.'
    }
  } else if (!agent.uriOk) {
    register.blocked = `Agent ${agent.agentId}'s tokenURI is "${agent.tokenUri}", not the agentURI: stopped.`
  }
  out.register = register

  // Step 3: the ENSIP-25 link (a preview with the predicted agentId until step 2 is confirmed)
  if (agentId != null) {
    const linkKey = await text(registrationKey(CHAIN_ID, REGISTRY, agentId))
    const params = { name: NAME, chainId: CHAIN_ID, registry: REGISTRY, agentId, networkLabel: NET.label, current: { link: linkKey, context } }
    let p = linkPlan(params)
    let simulation = p.txs.length ? await simulateLink(owner, resolver, p, agentId).catch((e) => ({ ok: false, error: readableError(e) })) : null
    let note = null
    if (simulation && !simulation.ok && p.txs[0].functionName === 'multicall') {
      // A resolver without multicall: try two separate setText transactions.
      const separate = linkPlan({ ...params, separate: true })
      const alt = await simulateLink(owner, resolver, separate, agentId).catch((e) => ({ ok: false, error: readableError(e) }))
      if (alt.ok) {
        note = `multicall failed in the simulation (${simulation.error}): two separate setText transactions instead.`
        p = separate
        simulation = alt
      }
    }
    if (simulation?.ok) simulation.cost = eth(cost(simulation.gas, fees.maxFeePerGas))
    let blocked = null
    if (predicted) blocked = 'Register first (step 2): the agentId shown is the predicted one.'
    else if (!agent.uriOk) blocked = 'Stopped at step 2.'
    else if (out.pending) blocked = 'A transaction from the owner is still pending: wait for it, then reload.'
    else if (simulation && !simulation.ok) blocked = `The simulation failed: ${simulation.error}`
    else if (simulation && cost(simulation.gas, fees.maxFeePerGas) > balance) blocked = 'Not enough ETH for the estimated cost.'
    out.link = {
      agentId,
      predicted,
      key: p.key,
      current: { link: linkKey, context },
      context: p.context,
      contextChanges: p.contextChanges,
      sets: p.sets,
      txs: predicted ? [] : p.txs.map((t) => ({ to: resolver, data: t.data, functionName: t.functionName, sets: t.sets })),
      note,
      simulation,
      blocked,
    }

    // Step 4: final checks, read live (through the Universal Resolver, as any reader would)
    if (!predicted) {
      out.final = [
        { label: `${p.key} = "${LINK_VALUE}"`, ok: linkKey === LINK_VALUE },
        { label: `agent-context cites agent ${agentId}`, ok: registrationKeysIn(context, CHAIN_ID, REGISTRY).includes(String(agentId)) },
        { label: `ownerOf(${agentId}) is the owner of ${NAME}`, ok: true }, // findAgent only returns the owner's agents
        { label: `tokenURI(${agentId}) is the agentURI`, ok: agent.uriOk },
      ]
    }
  }
  return out
}

export async function handlePlan(request) {
  const params = new URL(request.url).searchParams
  // The page's hint counts only on this network (it may come from a run on another one).
  const hint = params.get('network') === NET.name ? params.get('agentId') : null
  if (hint != null && !/^\d+$/.test(hint)) return json({ error: 'agentId must be a number' }, 400)
  try {
    return json(await plan(hint))
  } catch (e) {
    console.error('owner plan failed:', e)
    return json({ error: readableError(e) }, 502)
  }
}

export async function handleReceipt(request) {
  const hash = new URL(request.url).searchParams.get('hash')
  if (!isHash(hash || '')) return json({ error: 'hash must be a transaction hash' }, 400)
  try {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 300_000, pollingInterval: 4_000 })
    const owner = await read(NET.contracts.ethRegistry, ethRegistryAbi, 'findOwner', [LABEL])
    return json({
      status: receipt.status,
      blockNumber: receipt.blockNumber,
      agentId: receipt.to && isAddressEqual(receipt.to, REGISTRY) ? agentIdFromReceipt(receipt, REGISTRY, owner) : null,
    })
  } catch (e) {
    const timeout = e?.name === 'WaitForTransactionReceiptTimeoutError'
    return json({ error: timeout ? 'Not confirmed after 5 minutes: check it on Etherscan, then reload.' : readableError(e) }, timeout ? 504 : 502)
  }
}
