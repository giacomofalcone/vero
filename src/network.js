// The one place that says which Ethereum networks Vero uses, with their ENSv2 contracts.
// Two separate choices, each "sepolia" or "mainnet":
//   VERO_ORGS_NETWORK      the demo organizations and the verified-orgs list (fictional: default Sepolia)
//   VERO_IDENTITY_NETWORK  Vero's own agent name, where other agents find it (agentName below;
//                          default mainnet, where verocheck.eth is registered)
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
    // Records history (event logs): publicnode's backends drop logs older than ~1.5 days at random,
    // so it is never used for logs.
    logsRpc: process.env.SEPOLIA_LOGS_RPC || 'https://sepolia.gateway.tenderly.co',
    historyFromBlock: 12255000n, // Dec 2, 2026: before every Vero name and record
    explorer: 'https://sepolia.etherscan.io',
    contracts: {
      registrar: '0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3',
      ethRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4', // .eth registry: emits ResolverUpdated (seen on-chain)
      paymentToken: '0x240b0316Df57887DBBE58b586508b19e633a14aa', // MockUSDC, free mint
      factory: '0xDa70306C98E97eCe36F997a21368e53298572991', // VerifiableFactory
      resolverImpl: '0x115eb53F0c60696633855F90b138178Fb40b2b2C', // PermissionedResolver
      // ERC-8004 IdentityRegistry. Source: README of github.com/erc-8004/erc-8004-contracts.
      agentRegistry: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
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
    logsRpc: process.env.MAINNET_LOGS_RPC || 'https://mainnet.gateway.tenderly.co',
    historyFromBlock: 26273136n, // Oct 26, 2026: the day before ENSv2 went live on mainnet
    explorer: 'https://etherscan.io',
    contracts: {
      registrar: '0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81',
      ethRegistry: '0xf60aba43e1f7f3dab1186ff03b561401c9df85e2', // .eth registry: its ResolverUpdated events have the registrar as sender (seen on-chain)
      paymentToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC (real money)
      factory: '0x77510ba162dfeA3d8989E3f0928a691B345730D2', // VerifiableFactory
      resolverImpl: '0x565b0F456a04Ac9b48758190e90030623Cff57C5', // PermissionedResolver
      // ERC-8004 IdentityRegistry. Sources: README of github.com/erc-8004/erc-8004-contracts,
      // and the example in ENSIP-25 (docs.ens.domains/ensip/25).
      agentRegistry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
    },
  },
}

function pick(variable, fallback) {
  const name = process.env[variable] || fallback
  if (!NETWORKS[name]) throw new Error(`Unknown ${variable} "${name}" (use: ${Object.keys(NETWORKS).join(', ')})`)
  return { name, ...NETWORKS[name] }
}

export const ORGS_NET = pick('VERO_ORGS_NETWORK', 'sepolia')
export const IDENTITY_NET = pick('VERO_IDENTITY_NETWORK', 'mainnet')
