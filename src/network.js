// The one place that says which Ethereum networks Vero uses, with their ENSv2 contracts.
// Two separate choices, both "sepolia" (default) or "mainnet":
//   VERO_ORGS_NETWORK      the demo organizations and the verified-orgs list (fictional: Sepolia)
//   VERO_IDENTITY_NETWORK  Vero's own agent name, where other agents find it (agentName below)
// Reading goes through the Universal Resolver that viem has for each chain
// (0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe on both, as in the ENS docs).
import { sepolia, mainnet } from 'viem/chains'

const NETWORKS = {
  // Sources: ens-cli src/lib/contracts.ts and docs.ens.domains/learn/deployments.
  sepolia: {
    label: 'Sepolia',
    testnet: true,
    agentName: 'vero.eth',
    chain: sepolia,
    rpc: process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com',
    explorer: 'https://sepolia.etherscan.io',
    contracts: {
      registrar: '0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3',
      paymentToken: '0x240b0316Df57887DBBE58b586508b19e633a14aa', // MockUSDC, free mint
      factory: '0xDa70306C98E97eCe36F997a21368e53298572991', // VerifiableFactory
      resolverImpl: '0x115eb53F0c60696633855F90b138178Fb40b2b2C', // PermissionedResolver
    },
  },
  // Sources: docs.ens.domains/learn/deployments ("Mainnet (ENSv2)"), cross-checked with
  // ens-cli src/lib/contracts.ts and ensjs packages/ensjs/src/clients/chain.ts.
  mainnet: {
    label: 'Ethereum',
    testnet: false,
    agentName: 'verocheck.eth',
    chain: mainnet,
    rpc: process.env.MAINNET_RPC || 'https://ethereum-rpc.publicnode.com',
    explorer: 'https://etherscan.io',
    contracts: {
      registrar: '0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81',
      paymentToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC (real money)
      factory: '0x77510ba162dfeA3d8989E3f0928a691B345730D2', // VerifiableFactory
      resolverImpl: '0x565b0F456a04Ac9b48758190e90030623Cff57C5', // PermissionedResolver
    },
  },
}

function pick(variable) {
  const name = process.env[variable] || 'sepolia'
  if (!NETWORKS[name]) throw new Error(`Unknown ${variable} "${name}" (use: ${Object.keys(NETWORKS).join(', ')})`)
  return { name, ...NETWORKS[name] }
}

export const ORGS_NET = pick('VERO_ORGS_NETWORK')
export const IDENTITY_NET = pick('VERO_IDENTITY_NETWORK')
