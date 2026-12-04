// Shared helpers for setup scripts that send transactions on Sepolia (ENSv2).
// Run locally only: they read private keys from wallets.json (gitignored).
import fs from 'node:fs'
import {
  createWalletClient, http, parseAbi, encodeFunctionData, encodeAbiParameters, keccak256,
  stringToBytes, concat, getContractAddress, toHex, zeroAddress, zeroHash, formatEther, BaseError,
} from 'viem'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { sepolia } from 'viem/chains'
import { normalize, packetToBytes } from 'viem/ens'
import { client, RPC } from '../src/ens.js'

// ENSv2 contracts on Sepolia (same as ens-cli).
const ADDR = {
  registrar: '0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3',
  mockUsdc: '0x240b0316Df57887DBBE58b586508b19e633a14aa',
  factory: '0xDa70306C98E97eCe36F997a21368e53298572991',
  resolverImpl: '0x115eb53F0c60696633855F90b138178Fb40b2b2C',
}
const WALLETS_FILE = 'wallets.json'
const EXPLORER = 'https://sepolia.etherscan.io'
const ALL_ROLES = BigInt('0x' + '1'.repeat(64))
const ONE_YEAR = 31536000n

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
  return createWalletClient({ account, chain: sepolia, transport: http(RPC) })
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

// Top up `to` with `amount` ETH from `from` if it has less than `min`.
export async function fund(from, to, min, amount) {
  const balance = await client.getBalance({ address: to })
  if (balance >= min) return console.log(`  ✓ ${to} has ${formatEther(balance)} ETH`)
  const hash = await from.sendTransaction({ to, value: amount })
  await client.waitForTransactionReceipt({ hash })
  console.log(`  ✅ sent ${formatEther(amount)} ETH to ${to}  ${EXPLORER}/tx/${hash}`)
}

// The owner's own PermissionedResolver, at a predictable CREATE2 address (same scheme as ens-cli).
// Deployed only if it doesn't exist yet. Returns its address.
export async function ensureResolver(wallet, index = 0n) {
  const owner = wallet.account.address
  const salt = BigInt(keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
    [keccak256(stringToBytes('OwnedResolver')), owner, index],
  )))
  const proxyLogic = await client.readContract({ address: ADDR.factory, abi: factoryAbi, functionName: 'proxyLogic' })
  const outerSalt = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [owner, salt]))
  const bytecode = concat(['0x3d604d80600a3d3981f3363d3d373d3d3d363d73', proxyLogic, '0x5af43d82803e903d91602b57fd5bf3', outerSalt])
  const resolver = getContractAddress({ bytecode, from: ADDR.factory, opcode: 'CREATE2', salt: outerSalt })

  const code = await client.getCode({ address: resolver })
  if (code && code !== '0x') {
    console.log(`  ✓ resolver already deployed: ${resolver}`)
  } else {
    const init = encodeFunctionData({ abi: resolverAbi, functionName: 'initialize', args: [[{ account: owner, roleBitmap: ALL_ROLES }], []] })
    await send(wallet, { address: ADDR.factory, abi: factoryAbi, functionName: 'deployProxy', args: [ADDR.resolverImpl, salt, init] }, `resolver deployed: ${resolver}`)
  }
  return resolver
}

// Register <label>.eth for one year (commit, wait, register), paid in free MockUSDC.
// Skips if the name already points to our resolver; fails if someone else has it.
export async function registerName(wallet, label, resolver) {
  const name = `${label}.eth`
  const owner = wallet.account.address
  const available = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'isAvailable', args: [label] })
  if (!available) {
    const current = await client.getEnsResolver({ name })
    if (current.toLowerCase() === resolver.toLowerCase()) return console.log(`  ✓ ${name} already registered`)
    throw new Error(`${name} is already taken by someone else`)
  }

  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)))
  const commitArgs = [label, owner, secret, zeroAddress, resolver, ONE_YEAR, zeroHash]
  const commitment = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'makeCommitment', args: commitArgs })
  await send(wallet, { address: ADDR.registrar, abi: registrarAbi, functionName: 'commit', args: [commitment] }, 'commit')

  // While the commitment ages: mint test USDC and approve the registrar.
  const [base, premium] = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'getRegisterPrice', args: [label, ONE_YEAR, ADDR.mockUsdc] })
  const amount = (base + premium) * 2n // margin in case the price moves
  await send(wallet, { address: ADDR.mockUsdc, abi: usdcAbi, functionName: 'mint', args: [owner, amount] }, 'MockUSDC minted')
  await send(wallet, { address: ADDR.mockUsdc, abi: usdcAbi, functionName: 'approve', args: [ADDR.registrar, amount] }, 'registrar approved')

  const minAge = await client.readContract({ address: ADDR.registrar, abi: registrarAbi, functionName: 'MIN_COMMITMENT_AGE' })
  const waitS = Number(minAge) + 15
  console.log(`  … waiting ${waitS}s (commit/reveal anti front-running)`)
  await sleep(waitS * 1000)

  await send(wallet, {
    address: ADDR.registrar, abi: registrarAbi, functionName: 'register',
    args: [label, owner, secret, zeroAddress, resolver, ONE_YEAR, ADDR.mockUsdc, zeroHash],
  }, `${name} registered`)
}

// Write text records, skipping those that already have the same value
// (so re-running a script doesn't add fake changes to the public history).
export async function setRecords(wallet, resolver, name, records) {
  const dns = dnsEncode(name)
  for (const [key, value] of Object.entries(records)) {
    const current = await client.getEnsText({ name: normalize(name), key })
    if (current === value) {
      console.log(`  ✓ ${key} unchanged`)
      continue
    }
    await send(wallet, { address: resolver, abi: resolverAbi, functionName: 'setText', args: [dns, key, value] }, `${key} = ${value}`)
  }
}
