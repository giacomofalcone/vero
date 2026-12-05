// ERC-8004 agent registry and its link to an ENS name (ENSIP-25). Pure functions, no network.
//   ERC-7930 (interoperable address), EVM: 0x 0001 (version) 0000 (EVM) <chain id length, 1 byte>
//     <chain id, big-endian, no leading zeros> 14 (20 bytes) <address>
//   ENSIP-25 (docs.ens.domains/ensip/25): text record agent-registration[<ERC-7930 registry, lowercase>][<agentId>]
//     on the ENS name; any non-empty value (recommended "1") = verified; missing or empty = not verified.
//   ENSIP-26: agent-context may cite those keys, which is how an agent number is found from the name.
//   EIP-8004 registration file: eips.ethereum.org/EIPS/eip-8004 ("registration-v1").
import { getAddress, isAddress } from 'viem'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { IDENTITY_NET } from './network.js'

// The agent's name in its registration file (the only place it is written).
export const AGENT_DISPLAY_NAME = 'Vero'

export const REGISTRATION_TYPE ='https://eips.ethereum.org/EIPS/eip-8004#registration-v1'

const byte = (n) => n.toString(16).padStart(2, '0')

// ERC-7930 interoperable address of an EVM contract, lowercase hex with 0x.
export function interopAddress(chainId, address) {
  if (!isAddress(address, { strict: false })) throw new Error(`Not an address: ${address}`)
  const id = BigInt(chainId)
  if (id <= 0n) throw new Error(`Not a chain id: ${chainId}`)
  let reference = id.toString(16)
  if (reference.length % 2) reference = '0' + reference
  const length = reference.length / 2
  return `0x00010000${byte(length)}${reference}14${address.slice(2)}`.toLowerCase()
}

// ENSIP-25 text record key that links an ENS name to agent <agentId> in that registry.
export const registrationKey = (chainId, registry, agentId) =>
  `agent-registration[${interopAddress(chainId, registry)}][${agentId}]`

// The registry as EIP-8004 writes it in registration files: eip155:<chainId>:<address>.
export const agentRegistryId = (chainId, registry) => `eip155:${Number(chainId)}:${getAddress(registry)}`

// The agentIds cited in a text (e.g. agent-context) with ENSIP-25 keys of THIS registry.
// A cited key must be exactly the canonical one (lowercase registry, decimal agentId without
// leading zeros): anything else would point to a different text record. Others are ignored.
export function registrationKeysIn(text, chainId, registry) {
  const ids = []
  for (const [key, , id] of String(text ?? '').matchAll(/agent-registration\[([^\]\s]*)\]\[([^\]\s]*)\]/g)) {
    if (!/^\d+$/.test(id) || BigInt(id).toString() !== id) continue
    if (key !== registrationKey(chainId, registry, id)) continue
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

// The agent's image, served by its web page (public/vero-agent.png).
export const AGENT_IMAGE_FILE = 'vero-agent.png'

// The image URL on the agent's web endpoint (agent-endpoint[web]), only if that is https; else null.
export function agentImage(web) {
  try {
    if (new URL(web).protocol !== 'https:') return null
  } catch {
    return null
  }
  return `${web.replace(/\/+$/, '')}/${AGENT_IMAGE_FILE}`
}

// The EIP-8004 registration file, from the agent's ENS records (read live by the caller).
// agentIds: only those whose ENSIP-25 record is set, so the link holds in both directions.
// image: from agent-endpoint[web] (see agentImage), left out when there is none.
export function registrationFile({
  name,
  records,
  agentIds = [],
  registry = { chainId: IDENTITY_NET.chain.id, address: IDENTITY_NET.contracts.agentRegistry },
}) {
  const services = [
    records['agent-endpoint[mcp]'] && { name: 'MCP', endpoint: records['agent-endpoint[mcp]'], version: LATEST_PROTOCOL_VERSION },
    records['agent-endpoint[web]'] && { name: 'web', endpoint: records['agent-endpoint[web]'] },
    { name: 'ENS', endpoint: name, version: 'v1' },
  ].filter(Boolean)
  const image = agentImage(records['agent-endpoint[web]'])
  return {
    type: REGISTRATION_TYPE,
    name: AGENT_DISPLAY_NAME,
    description: records.description || '',
    ...(image && { image }),
    services,
    x402Support: false,
    active: true,
    registrations: agentIds.map((agentId) => ({
      agentId: Number(agentId),
      agentRegistry: agentRegistryId(registry.chainId, registry.address),
    })),
  }
}
