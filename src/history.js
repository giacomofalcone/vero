// Public history of an ENS name (organizations' network, src/network.js):
// - every write to its text records, from the TextUpdated events of its resolver;
// - every change of its resolver, from the ResolverUpdated events of the .eth registry.
// Read in fixed-size block ranges (public nodes limit them), from historyFromBlock, only through
// logsRpc: an RPC that silently drops old logs must never be used. Final ranges and block times
// never change and are cached for long; the newest blocks are read again at most every TAIL_SECONDS.
import { createPublicClient, http, parseAbiItem, decodeEventLog, toEventSelector, namehash, labelhash, toHex, getAddress } from 'viem'
import { normalize } from 'viem/ens'
import { client } from './ens.js'
import { ORGS_NET as NET } from './network.js'
import { memoryStore } from './store.js'
import { COOLING_OFF_HOURS, isChannelKey, list } from './verify.js'

export const COOLING_OFF_SECONDS = COOLING_OFF_HOURS * 3600

const CHUNK = 10_000n // blocks per eth_getLogs request
const FINAL_DEPTH = 64n // blocks behind the head that will not change any more
const TAIL_SECONDS = 60
const FINAL_SECONDS = 30 * 24 * 3600

const TEXT_UPDATED = parseAbiItem('event TextUpdated(uint256 indexed recordId, string indexed keyHash, string key, string value)')
const TEXT_TOPIC = toEventSelector(TEXT_UPDATED)
// Emitted by the deployed PermissionedResolver the first time it serves a name: links the record id
// used by TextUpdated to the name. Topics: [selector, recordId, namehash]; data: the DNS-encoded name.
// One resolver can serve several names. The event's name is not in the published source (which
// differs from the deployed contract), so it is matched by its selector, as seen on-chain.
const NAME_TOPIC = '0x66fd1d4edf16fc35ee08adaecfdf6fd5f75283da903b50f642558d6e0ba630ff'
// Emitted by the .eth registry at registration and on every resolver change. tokenId is the
// label's hash with its last 4 bytes set to zero (as seen on-chain).
const RESOLVER_TOPIC = toEventSelector(parseAbiItem('event ResolverUpdated(uint256 indexed tokenId, address indexed resolver, address indexed sender)'))

const logsClient = createPublicClient({ chain: NET.chain, transport: http(NET.logsRpc) })
const defaultStore = memoryStore()
const cacheKey = (...parts) => ['history', NET.chain.id, ...parts].join(':')

async function blockTime(number, store) {
  const key = cacheKey('block', number)
  const cached = await store.get(key)
  if (cached) return Number(cached)
  const block = await logsClient.getBlock({ blockNumber: BigInt(number) })
  const time = Number(block.timestamp)
  await store.set(key, time, FINAL_SECONDS)
  return time
}

// Logs between two blocks (inclusive), as plain JSON-safe objects with their block time.
async function readRange(address, topics, from, to, store) {
  const logs = []
  for (let start = from; start <= to; start += CHUNK) {
    const end = start + CHUNK - 1n < to ? start + CHUNK - 1n : to
    logs.push(...await logsClient.request({
      method: 'eth_getLogs',
      params: [{ address, fromBlock: toHex(start), toBlock: toHex(end), topics }],
    }))
  }
  return Promise.all(logs.map(async (log) => {
    const block = Number(BigInt(log.blockNumber))
    return { topics: log.topics, data: log.data, block, index: Number(BigInt(log.logIndex)), tx: log.transactionHash, time: await blockTime(block, store) }
  }))
}

// All logs of `address` matching `topics` since historyFromBlock, oldest first:
// final ranges from the cache, then the newest blocks. `tag` names them in the cache.
async function readLogs(address, topics, tag, store) {
  const from = NET.historyFromBlock
  const tailKey = cacheKey('tail', tag)
  let tail = await store.get(tailKey)
  if (!tail) {
    const head = await logsClient.getBlockNumber()
    const finalChunks = (head - FINAL_DEPTH + 1n - from) / CHUNK
    tail = { finalChunks: Number(finalChunks), logs: await readRange(address, topics, from + finalChunks * CHUNK, head, store) }
    await store.set(tailKey, tail, TAIL_SECONDS)
  }
  const finals = await Promise.all(Array.from({ length: tail.finalChunks }, async (_, i) => {
    const key = cacheKey('logs', tag, i)
    const cached = await store.get(key)
    if (cached) return cached
    const start = from + BigInt(i) * CHUNK
    const logs = await readRange(address, topics, start, start + CHUNK - 1n, store)
    await store.set(key, logs, FINAL_SECONDS)
    return logs
  }))
  return [...finals.flat(), ...tail.logs].sort((a, b) => a.block - b.block || a.index - b.index)
}

// The name's history. Throws if it can't be read. Only <label>.eth names (the registry's events).
// { resolver: current resolver,
//   resolvers: [{ resolver, time, block, tx }]   every resolver change, oldest first,
//   writes: [{ key, value, time, block, tx }] }  every text record write on the current resolver, oldest first.
// time = block timestamp in seconds.
export async function readHistory(name, store = defaultStore) {
  const ensName = normalize(name)
  const label = ensName.match(/^([^.]+)\.eth$/)?.[1]
  if (!label) throw new Error(`history: only <label>.eth names are supported (${name})`)
  const resolver = await client.getEnsResolver({ name: ensName })
  const tokenId = toHex(BigInt(labelhash(label)) & ~0xffffffffn, { size: 32 })
  const [registryLogs, resolverLogs] = await Promise.all([
    readLogs(NET.contracts.ethRegistry, [RESOLVER_TOPIC, tokenId], `registry:${tokenId}`, store),
    readLogs(resolver, [[TEXT_TOPIC, NAME_TOPIC]], `resolver:${resolver.toLowerCase()}`, store),
  ])
  const resolvers = registryLogs.map(({ topics, time, block, tx }) => ({ resolver: getAddress(`0x${topics[2].slice(26)}`), time, block, tx }))
  const node = namehash(ensName)
  const ids = new Set(resolverLogs.filter((l) => l.topics[0] === NAME_TOPIC && l.topics[2] === node).map((l) => l.topics[1]))
  const writes = resolverLogs
    .filter((l) => l.topics[0] === TEXT_TOPIC && ids.has(l.topics[1]))
    .map(({ topics, data, time, block, tx }) => {
      const { args } = decodeEventLog({ abi: [TEXT_UPDATED], topics, data })
      return { key: args.key, value: args.value, time, block, tx }
    })
  return { resolver, resolvers, writes }
}

// --- Cooling-off (pure) ---

// The records as they were COOLING_OFF_HOURS ago (`base`: per key, the last value written before
// then; a key never written before then is not in it) and the writes since then (`changes`).
// No exceptions: a first write is new like any other (it can't be told apart from an attacker's).
export function coolingOff(writes, now) {
  const cutoff = now - COOLING_OFF_SECONDS
  const base = {}
  const changes = []
  for (const w of writes) {
    if (w.time <= cutoff) base[w.key] = w.value
    else changes.push({ key: w.key, value: w.value, time: w.time })
  }
  return { base, changes }
}

// Keys whose history matters: channels, never-asks, display (identifies the organization), verified-orgs.
const isWatched = (key) => isChannelKey(key) || key === 'display' || key === 'verified-orgs'

// coolingOff() for these live records, plus resolverSince (when the name moved to its current
// resolver, if during the cooling-off). null if the history is incomplete: the last value in the
// logs of every watched key must be its live value, and the last resolver change the live resolver.
// With old logs lost the base is just emptier: at worst caution, never official.
export function coolingOffFor(records, { resolver, resolvers, writes }, now) {
  const last = {}
  for (const w of writes) last[w.key] = w.value
  if (!Object.keys(records).filter(isWatched).every((key) => last[key] === records[key])) return null
  const moved = resolvers.at(-1)
  if (!moved || moved.resolver.toLowerCase() !== String(resolver).toLowerCase()) return null
  const { base, changes } = coolingOff(writes, now)
  return { base, changes, resolverSince: moved.time > now - COOLING_OFF_SECONDS ? moved.time : null }
}

// Organizations in the verified-orgs list now, split by the cooling-off: verified = in the list
// COOLING_OFF_HOURS ago; added = { name: time added (null if unknown) } for the others.
// On a resolver changed during the cooling-off, nobody is verified yet.
export function verifiedOrgsAt(current, cooling) {
  const normalized = (value) => list(value).map((n) => n.toLowerCase())
  const base = cooling.resolverSince != null ? [] : normalized(cooling.base['verified-orgs'])
  const verified = []
  const added = {}
  for (const name of normalized(current)) {
    if (base.includes(name)) { verified.push(name); continue }
    const change = cooling.changes.find((c) => c.key === 'verified-orgs' && normalized(c.value).includes(name))
    added[name] = cooling.resolverSince ?? change?.time ?? null
  }
  return { verified, added }
}
