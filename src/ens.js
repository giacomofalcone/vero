// Read an ENS name's text records (ENSv2), through the Universal Resolver.
// The network (Sepolia or mainnet) is chosen in src/network.js.
import { createPublicClient, http } from 'viem'
import { normalize } from 'viem/ens'
import { NET } from './network.js'

export const client = createPublicClient({ chain: NET.chain, transport: http(NET.rpc) })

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
  'com.twitter',
  'org.telegram',
  'agent-context',
  'agent-endpoint[mcp]',
  'agent-endpoint[web]',
  'verified-orgs',
]

// Returns { key: value } with only the records that are set on the name.
export async function getRecords(name, keys = KEYS) {
  const ensName = normalize(name)
  const values = await Promise.all(keys.map((key) => client.getEnsText({ name: ensName, key })))
  return Object.fromEntries(keys.map((key, i) => [key, values[i]]).filter(([, value]) => value))
}
