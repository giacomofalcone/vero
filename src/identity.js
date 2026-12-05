// An agent's ERC-8004 identity, checked in both directions (ENSIP-25), everything read live:
//   ENS -> registry  agent-context cites agent-registration[<registry>][<agentId>] (ENSIP-26), and
//                    that ENSIP-25 record on the name is non-empty;
//   registry -> ENS  tokenURI(agentId) is an https registration file that names the ENS name and
//                    the same MCP endpoint as the name's agent-endpoint[mcp], and lists the agentId
//                    in this registry;
//   same owner       ownerOf(agentId) = the name's owner in the .eth registry (ENSIP-25 warns that
//                    a name can change hands).
// Never throws: anything that can't be read is a failed check with its reason.
// The reads are injectable (deps), so tests don't touch the network.
import { parseAbi, isAddressEqual } from 'viem'
import { normalize } from 'viem/ens'
import { identityClient } from './ens.js'
import { IDENTITY_NET } from './network.js'
import { registrationKey, registrationKeysIn, agentRegistryId, REGISTRATION_TYPE } from './erc8004.js'

const MAX_FILE_BYTES = 64 * 1024
const FILE_TIMEOUT_MS = 5_000

const registryAbi = parseAbi([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'error ERC721NonexistentToken(uint256 tokenId)',
])
const ethRegistryAbi = parseAbi(['function findOwner(string label) view returns (address)'])

const KNOWN_ERRORS = { ERC721NonexistentToken: 'no such agent in the registry (ERC721NonexistentToken)' }
function errorText(e) {
  const name = e?.walk?.((err) => err?.data?.errorName)?.data?.errorName
  if (name) return KNOWN_ERRORS[name] || name
  return e?.shortMessage || e?.message || String(e)
}

// A registration file: https only, no redirects, 5 s, at most 64 KB.
export async function fetchRegistrationFile(uri) {
  if (new URL(uri).protocol !== 'https:') throw new Error('not https')
  const res = await fetch(uri, { redirect: 'error', signal: AbortSignal.timeout(FILE_TIMEOUT_MS), headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  if (Number(res.headers.get('content-length')) > MAX_FILE_BYTES) throw new Error('file larger than 64 KB')
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_FILE_BYTES) {
      await reader.cancel()
      throw new Error('file larger than 64 KB')
    }
    chunks.push(value)
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)))
}

const read = (address, abi, functionName, args) => identityClient.readContract({ address, abi, functionName, args })

// Live reads on the identity network (src/network.js). Tests replace them.
const DEFAULTS = {
  registry: { chainId: IDENTITY_NET.chain.id, address: IDENTITY_NET.contracts.agentRegistry },
  text: async (name, key) => (await identityClient.getEnsText({ name, key })) || '',
  tokenURI: (agentId) => read(IDENTITY_NET.contracts.agentRegistry, registryAbi, 'tokenURI', [BigInt(agentId)]),
  ownerOf: (agentId) => read(IDENTITY_NET.contracts.agentRegistry, registryAbi, 'ownerOf', [BigInt(agentId)]),
  nameOwner: (label) => read(IDENTITY_NET.contracts.ethRegistry, ethRegistryAbi, 'findOwner', [label]),
  fetchFile: fetchRegistrationFile,
}

// The ENS names a registration file declares (services named "ENS").
const ensNames = (file) => (Array.isArray(file?.services) ? file.services : [])
  .filter((s) => s?.name === 'ENS' && typeof s.endpoint === 'string')
  .map((s) => s.endpoint)

// What is wrong with a registration file for this name, MCP endpoint and agent ([] = nothing).
export function fileProblems(file, { name, mcp, agentId, agentRegistry }) {
  const problems = []
  const services = Array.isArray(file?.services) ? file.services : []
  if (file?.type !== REGISTRATION_TYPE) problems.push('its type is not registration-v1')
  if (!ensNames(file).includes(name)) problems.push(`it names no ENS service ${name}`)
  if (!mcp) problems.push(`${name} has no agent-endpoint[mcp] record`)
  else if (!services.some((s) => s?.name === 'MCP' && s.endpoint === mcp)) problems.push(`its MCP endpoint is not ${mcp}`)
  const registrations = Array.isArray(file?.registrations) ? file.registrations : []
  const listed = registrations.some((r) =>
    String(r?.agentId) === String(agentId) && String(r?.agentRegistry).toLowerCase() === agentRegistry.toLowerCase())
  if (!listed) problems.push(`it doesn't list agent ${agentId} in ${agentRegistry}`)
  return problems
}

// One check: fn returns null when it passes, or the reason it doesn't.
async function check(label, fn) {
  try {
    const reason = await fn()
    return reason ? { label, ok: false, reason } : { label, ok: true }
  } catch (e) {
    return { label, ok: false, reason: errorText(e) }
  }
}

async function loadFile(agentId, d) {
  const uri = await d.tokenURI(agentId)
  if (!/^https:\/\//i.test(String(uri))) throw new Error(`agent ${agentId}'s tokenURI is not https: "${uri}"`)
  try {
    return { uri, file: await d.fetchFile(uri) }
  } catch (e) {
    throw new Error(`could not download ${uri}: ${errorText(e)}`)
  }
}

// The three checks for name <-> agentId. loaded: the file, when the caller already has it.
async function checkLink(name, agentId, d, loaded = null) {
  const { chainId, address } = d.registry
  const agentRegistry = agentRegistryId(chainId, address)
  const key = registrationKey(chainId, address, agentId)
  const label = name.match(/^([a-z0-9-]+)\.eth$/)?.[1]
  let mcp = ''
  const checks = await Promise.all([
    check(`${name} confirms it (ENSIP-25)`, async () => ((await d.text(name, key)) ? null : `${key} is not set on ${name}`)),
    check(`the registry's file points back to ${name} and to the same MCP endpoint`, async () => {
      mcp = await d.text(name, 'agent-endpoint[mcp]')
      const { uri, file } = loaded || (await loadFile(agentId, d))
      const problems = fileProblems(file, { name, mcp, agentId, agentRegistry })
      return problems.length ? `${uri}: ${problems.join('; ')}` : null
    }),
    check('same owner', async () => {
      if (!label) return `only <label>.eth names: ${name}`
      const [agentOwner, nameOwner] = await Promise.all([d.ownerOf(agentId), d.nameOwner(label)])
      return isAddressEqual(agentOwner, nameOwner) ? null : `agent ${agentId} belongs to ${agentOwner}, ${name} to ${nameOwner}`
    }),
  ])
  return { agentId: String(agentId), agentRegistry, checks, verified: checks.every((c) => c.ok), mcp }
}

// From the ENS name. null if its agent-context cites no registration in this registry.
// Returns { agentId, agentRegistry, checks: [{ label, ok, reason? }], verified }.
export async function verifyAgentIdentity(name, deps = {}) {
  const d = { ...DEFAULTS, ...deps }
  const agentRegistry = agentRegistryId(d.registry.chainId, d.registry.address)
  let ensName, context
  try {
    ensName = normalize(name)
    context = await d.text(ensName, 'agent-context')
  } catch (e) {
    return { agentId: null, agentRegistry, checks: [{ label: `read ${name}'s agent-context`, ok: false, reason: errorText(e) }], verified: false }
  }
  const [agentId] = registrationKeysIn(context, d.registry.chainId, d.registry.address)
  if (agentId == null) return null
  const { mcp, ...result } = await checkLink(ensName, agentId, d)
  return result
}

// From the registry (the direction ENSIP-25 defines): tokenURI -> file -> the ENS name it
// declares -> the same three checks. endpoint: the MCP endpoint from the ENS record (not from the
// file; the check makes sure they are equal). Returns the same as above, plus name and endpoint.
export async function verifyFromRegistry(agentId, deps = {}) {
  const d = { ...DEFAULTS, ...deps }
  const agentRegistry = agentRegistryId(d.registry.chainId, d.registry.address)
  const fail = (id, label, reason) => ({ agentId: id, agentRegistry, name: null, endpoint: null, checks: [{ label, ok: false, reason }], verified: false })
  if (!/^\d+$/.test(String(agentId))) return fail(null, 'agentId', `not an agentId: "${agentId}"`)
  const id = BigInt(agentId).toString()
  let loaded
  try {
    loaded = await loadFile(id, d)
  } catch (e) {
    return fail(id, `read agent ${id}'s registration file`, errorText(e))
  }
  const declared = ensNames(loaded.file)
  if (declared.length !== 1) return fail(id, 'the registration file names one ENS name', `it names ${declared.length}`)
  let name
  try {
    name = normalize(declared[0])
  } catch (e) {
    return fail(id, 'the registration file names one ENS name', `not a valid ENS name: "${declared[0]}"`)
  }
  const { mcp, ...result } = await checkLink(name, id, d, loaded)
  return { ...result, name, endpoint: mcp || null }
}
