// Shared helpers for setup scripts that send transactions on the testnet (ENSv2).
// Run locally only: they read private keys from wallets.json (gitignored).
// get* helpers only read; the others send transactions.
import fs from 'node:fs'
import {
  createWalletClient, http, parseAbi, encodeFunctionData, encodeAbiParameters, keccak256,
  stringToBytes, concat, getContractAddress, toHex, zeroAddress, zeroHash, formatEther, BaseError,
} from 'viem'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { normalize, packetToBytes } from 'viem/ens'
import { client } from '../src/ens.js'
import { ORGS_NET as NET } from '../src/network.js'

// The keys in wallets.json are for testnet only (CLAUDE.md §9): never send from them on mainnet.
if (!NET.testnet) throw new Error(`Setup scripts run on testnet only, not on ${NET.label} (unset VERO_ORGS_NETWORK).`)

const ADDR = NET.contracts
const WALLETS_FILE = 'wallets.json'
const EXPLORER = NET.explorer
const ALL_ROLES = BigInt('0x' + '1'.repeat(64))
const ONE_YEAR = 31536000n

// Generous gas limits per action, used only to check balances before starting.
export const GAS = {
  transfer: 21_000n,
  deployResolver: 500_000n,
  register: 600_000n, // commit + mint + approve + register
  setText: 150_000n,
  grantRoles: 150_000n,
}

const registrarAbi = parseAbi([
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)',
  'function commit(bytes32 commitment)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)',
])
const usdcAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 value) returns (bool)',
])
const factoryAbi = parseAbi([
  'function proxyLogic() view returns (address)',
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
])
export const resolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setText(bytes name, string key, string value)',
  'function grantSetterRoles(bytes setter, address account)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)',
])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const dnsEncode = (name) => toHex(packetToBytes(normalize(name)))

export function shortError(e) {
  if (e instanceof BaseError) {
    const custom = e.walk((err) => err?.data?.errorName)
    return custom?.data?.errorName || e.shortMessage || e.message
  }
  return e?.message || String(e)
}

// Wallet client for a role in wallets.json, e.g. "vero" or "demobank".
export function loadWallet(role, { create = false } = {}) {
  const wallets = fs.existsSync(WALLETS_FILE) ? JSON.parse(fs.readFileSync(WALLETS_FILE, 'utf8')) : {}
  if (!wallets[role]) {
    if (!create) throw new Error(`no "${role}" key in ${WALLETS_FILE}`)
    wallets[role] = generatePrivateKey()
    fs.writeFileSync(WALLETS_FILE, JSON.stringify(wallets, null, 2) + '\n')
    console.log(`New "${role}" wallet saved in ${WALLETS_FILE}`)
  }
  const account = privateKeyToAccount(wallets[role])
  return createWalletClient({ account, chain: NET.chain, transport: http(NET.rpc) })
}

// Simulate, send, wait for the receipt. Simulation makes reverts fail before paying gas.
export async function send(wallet, params, label) {
  const { request } = await client.simulateContract({ account: wallet.account, ...params })
  const hash = await wallet.writeContract(request)
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`${label}: transaction failed (${hash})`)
  console.log(`  ✅ ${label}  ${EXPLORER}/tx/${hash}`)
  return receipt
}

export async function fund(from, to, amount) {
  const hash = await from.sendTransaction({ to, value: amount })
  await client.waitForTransactionReceipt({ hash })
  console.log(`  ✅ sent ${formatEther(amount)} ETH to ${to}  ${EXPLORER}/tx/${hash}`)
}

// The owner's own PermissionedResolver, at a predictable CREATE2 address (same scheme as ens-cli).
export async function getResolver(owner, index = 0n) {
  const salt = BigInt(keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
    [keccak256(stringToBytes('OwnedResolver')), owner, index],
  )))
  const proxyLogic = await client.readContract({ address: ADDR.factory, abi: factoryAbi, functionName: 'proxyLogic' })
  const outerSalt = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [owner, salt]))
  const bytecode = concat(['0x3d604d80600a3d3981f3363d3d373d3d3d363d73', proxyLogic, '0x5af43d82803e903d91602b57fd5bf3', outerSalt])
  const address = getContractAddress({ bytecode, from: ADDR.factory, opcode: 'CREATE2', salt: outerSalt })
  const code = await client.getCode({ address })
  return { address, salt, deployed: Boolean(code && code !== '0x') }
}

export async function deployResolver(wallet, resolver) {
  const owner = wallet.account.address
  const init = encodeFunctionData({ abi: resolverAbi, functionName: 'initialize', args: [[{ account: owner, roleBitmap: ALL_ROLES }], []] })
  await send(wallet, { address: ADDR.factory, abi: factoryAbi, functionName: 'deployProxy', args: [ADDR.resolverImpl, resolver.salt, init] }, `resolver deployed: ${resolver.address}`)
}

// 'free', 'ours' (already registered with our resolver) or 'taken' (someone else has it).
export async function getNameStatus(label, resolverAddress) {
  const available = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'isAvailable', args: [label] })
  if (available) return 'free'
  const current = await client.getEnsResolver({ name: `${label}.eth` })
  return current.toLowerCase() === resolverAddress.toLowerCase() ? 'ours' : 'taken'
}

// Register <label>.eth for one year (commit, wait, register), paid in free MockUSDC.
export async function registerName(wallet, label, resolverAddress) {
  const owner = wallet.account.address
  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)))
  const commitArgs = [label, owner, secret, zeroAddress, resolverAddress, ONE_YEAR, zeroHash]
  const commitment = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'makeCommitment', args: commitArgs })
  await send(wallet, { address: ADDR.registrar, abi: registrarAbi, functionName: 'commit', args: [commitment] }, 'commit')

  // While the commitment ages: mint test USDC and approve the registrar.
  const [base, premium] = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'getRegisterPrice', args: [label, ONE_YEAR, ADDR.paymentToken] })
  const amount = (base + premium) * 2n // margin in case the price moves
  await send(wallet, { address: ADDR.paymentToken, abi: usdcAbi, functionName: 'mint', args: [owner, amount] }, 'MockUSDC minted')
  await send(wallet, { address: ADDR.paymentToken, abi: usdcAbi, functionName: 'approve', args: [ADDR.registrar, amount] }, 'registrar approved')

  const minAge = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'MIN_COMMITMENT_AGE' })
  const waitS = Number(minAge) + 15
  console.log(`  … waiting ${waitS}s (commit/reveal anti front-running)`)
  await sleep(waitS * 1000)

  await send(wallet, {
    address: ADDR.registrar, abi: registrarAbi, functionName: 'register',
    args: [label, owner, secret, zeroAddress, resolverAddress, ONE_YEAR, ADDR.paymentToken, zeroHash],
  }, `${label}.eth registered`)
}

// The records whose on-chain value differs from the wanted one. Unchanged records are never
// rewritten, so re-running a script doesn't add fake changes to the public history.
export async function getChangedRecords(name, records) {
  const changed = {}
  for (const [key, value] of Object.entries(records)) {
    const current = await client.getEnsText({ name: normalize(name), key })
    if (current !== value) changed[key] = value
  }
  return changed
}

// --- Enhanced Access Control: permission to set one text record key ---

// Can `account` set the text record `key` of `name`? Simulated (eth_call): nothing is sent.
// Returns false only on the resolver's EACUnauthorizedAccountRoles; any other error is thrown.
export async function canSetText(resolverAddress, name, key, account, value = '') {
  try {
    await client.simulateContract({ account, address: resolverAddress, abi: resolverAbi, functionName: 'setText', args: [dnsEncode(name), key, value] })
    return true
  } catch (e) {
    if (shortError(e) === 'EACUnauthorizedAccountRoles') return false
    throw e
  }
}

// Let `account` set only the text record `key`, on every name served by this resolver.
export async function grantTextKey(owner, resolverAddress, key, account, label) {
  const setter = encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: ['0x', key, ''] })
  await send(owner, { address: resolverAddress, abi: resolverAbi, functionName: 'grantSetterRoles', args: [setter, account] }, label)
}

export async function writeRecords(wallet, resolverAddress, name, records) {
  const dns = dnsEncode(name)
  for (const [key, value] of Object.entries(records)) {
    await send(wallet, { address: resolverAddress, abi: resolverAbi, functionName: 'setText', args: [dns, key, value] }, `${name} ${key} = ${value}`)
  }
}
