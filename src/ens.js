// Read an ENS name's text records (ENSv2), through the Universal Resolver.
// The networks (Sepolia or mainnet) are chosen in src/network.js.
import { createPublicClient, http } from 'viem'
import { normalize } from 'viem/ens'
import { ORGS_NET, IDENTITY_NET } from './network.js'

const clientFor = (net) => createPublicClient({ chain: net.chain, transport: http(net.rpc) })

// The organizations' network: demo organizations and the verified-orgs list.
export const client = clientFor(ORGS_NET)
export const identityClient = IDENTITY_NET.name === ORGS_NET.name ? client : clientFor(IDENTITY_NET)

// Vero's own agent name is read on the identity network, every other name on the organizations' one.
const clientForName = (name) => (name === IDENTITY_NET.agentName ? identityClient : client)

// The text record keys Vero knows about (records schema in CLAUDE.md).
export const KEYS = [
  'display',
  'description',
  'domains',
  'phone',
  'sms',
  'iban',
  'deposit-address',
  'never-asks',
  'notice', // ENSIP-5 notice to customers: shown by the CLI, never a channel (written by an agent)
  'com.twitter',
  'org.telegram',
  'agent-context',
  'agent-endpoint[mcp]',
  'agent-endpoint[a2a]',
  'agent-endpoint[web]',
  'verified-orgs',
]

// Returns { key: value } with only the records that are set on the name.
export async function getRecords(name, keys = KEYS) {
  const ensName = normalize(name)
  const reader = clientForName(ensName)
  const values = await Promise.all(keys.map((key) => reader.getEnsText({ name: ensName, key })))
  return Object.fromEntries(keys.map((key, i) => [key, values[i]]).filter(([, value]) => value))
}
