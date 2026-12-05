// Owner page (local only): pure functions to plan the ERC-8004 registration of Vero's agent and
// its ENSIP-25 link on the ENS name. No network here: owner/routes.js reads the chain and uses these.
import { encodeFunctionData, parseAbi, parseEventLogs, isAddressEqual, toHex, BaseError } from 'viem'
import { packetToBytes } from 'viem/ens'
import { registrationKey, registrationKeysIn, REGISTRATION_TYPE } from '../src/erc8004.js'

export const REGISTRATION_PATH = '/.well-known/agent-registration.json'
export const LINK_VALUE = '1' // ENSIP-25: any non-empty value links; "1" is the recommended one

// ERC-8004 IdentityRegistry (github.com/erc-8004/erc-8004-contracts, IdentityRegistryUpgradeable.sol):
// an ERC-721 whose token ids are agentIds, numbered from 0.
export const registryAbi = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'function balanceOf(address owner) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
  'error ERC721NonexistentToken(uint256 tokenId)',
  'error ERC721InvalidReceiver(address receiver)',
  'error ERC721InvalidSender(address sender)',
])

// The PermissionedResolver of the name (ENSv2).
export const resolverAbi = parseAbi([
  'function setText(bytes name, string key, string value)',
  'function multicall(bytes[] data) returns (bytes[] results)',
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)',
])

// agentURI = the agent's web endpoint (ENSIP-26 record) + the registration file's path.
export function agentUri(web) {
  const text = String(web ?? '').trim()
  let url
  try {
    url = new URL(text)
  } catch {
    throw new Error(`agent-endpoint[web] is not a URL: "${text}"`)
  }
  if (url.protocol !== 'https:') throw new Error(`agent-endpoint[web] is not https: "${text}"`)
  if (url.search || url.hash) throw new Error(`agent-endpoint[web] has a query or a fragment: "${text}"`)
  return text.replace(/\/+$/, '') + REGISTRATION_PATH
}

// What is wrong with a downloaded registration file for this ENS name ([] = nothing).
export function registrationFileProblems(file, name) {
  const problems = []
  if (file?.type !== REGISTRATION_TYPE) problems.push(`type is not ${REGISTRATION_TYPE}`)
  const services = Array.isArray(file?.services) ? file.services : []
  if (!services.some((s) => s?.name === 'ENS' && s?.endpoint === name)) problems.push(`no ENS service with endpoint ${name}`)
  return problems
}

// agent-context with one sentence citing the ENSIP-25 key (ENSIP-26: that's how the agentId is
// found from the name). If the key is already cited, the text doesn't change.
export function newAgentContext(current, { chainId, registry, agentId, networkLabel }) {
  const text = String(current ?? '')
  if (registrationKeysIn(text, chainId, registry).includes(String(agentId))) return text
  const sentence = `ERC-8004 identity (ENSIP-25): ${registrationKey(chainId, registry, agentId)} in the IdentityRegistry on ${networkLabel}.`
  return text.trim() ? `${text.trimEnd()} ${sentence}` : sentence
}

const setTextData = (dns, key, value) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, value] })

// The records to set on the name, and the transactions that set them:
//   none needed -> []; one -> a plain setText; two -> one multicall (or, with separate: true,
//   two setText transactions, for a resolver without multicall).
// current: { link, context } = the live values of the ENSIP-25 record and of agent-context.
export function linkPlan({ name, chainId, registry, agentId, networkLabel, current, separate = false }) {
  const key = registrationKey(chainId, registry, agentId)
  const context = newAgentContext(current.context, { chainId, registry, agentId, networkLabel })
  const sets = []
  if (current.link !== LINK_VALUE) sets.push({ key, value: LINK_VALUE })
  if (context !== String(current.context ?? '')) sets.push({ key: 'agent-context', value: context })
  const dns = toHex(packetToBytes(name))
  const single = sets.map(({ key, value }) => ({
    functionName: 'setText',
    args: [dns, key, value],
    data: setTextData(dns, key, value),
    sets: [{ key, value }],
  }))
  let txs = single
  if (sets.length > 1 && !separate) {
    const calls = single.map((t) => t.data)
    txs = [{ functionName: 'multicall', args: [calls], data: encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [calls] }), sets }]
  }
  return { key, context, contextChanges: context !== String(current.context ?? ''), sets, txs }
}

// The agentId from a register() receipt: the one Registered event of this registry for this owner.
export function agentIdFromReceipt(receipt, registry, owner) {
  const events = parseEventLogs({ abi: registryAbi, eventName: 'Registered', logs: receipt?.logs || [] })
    .filter((e) => isAddressEqual(e.address, registry) && isAddressEqual(e.args.owner, owner))
  return events.length === 1 ? events[0].args.agentId : null
}

const KNOWN_ERRORS = {
  EACUnauthorizedAccountRoles: 'this account is not allowed to set this record on the resolver',
  ERC721NonexistentToken: 'this agentId does not exist in the registry',
  ERC721InvalidReceiver: 'this account cannot receive the agent token',
  ERC721InvalidSender: 'invalid sender for the agent token',
}

// A readable error, with known reverts decoded (e.g. EACUnauthorizedAccountRoles).
export function readableError(e) {
  if (e instanceof BaseError) {
    const custom = e.walk((err) => err?.data?.errorName)
    const name = custom?.data?.errorName
    if (name) return KNOWN_ERRORS[name] ? `${KNOWN_ERRORS[name]} (${name})` : name
    const reason = e.walk((err) => err?.reason)?.reason
    return reason || e.shortMessage || e.message
  }
  return e?.message || String(e)
}
