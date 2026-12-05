// Register Vero's agent name (verocheck.eth on mainnet) for one year, owned by --owner (your own
// wallet), with a PermissionedResolver of its own and the records of `agent` in scripts/orgs.json
// (ENSIP-26). The script's key pays and writes the records, then gives up every power: it revokes
// all its roles on the resolver, checks that, and sends the leftover ETH and USDC to the owner.
//
// Before sending anything it plans (read-only) and simulates every remaining step and the final
// checks (eth_simulateV1: nothing is sent). Safe to run again: whatever is done is skipped.
//
// Usage: node scripts/register-identity.js --owner 0x… [--send | --dry-run] [--name x.eth]
//   Network: VERO_IDENTITY_NETWORK (src/network.js); name: that network's agent name.
//   Mainnet: always a dry run unless --send. Testnet: sends unless --dry-run; --name (testnet
//   only) for a rehearsal on another name.
// The script's key: on mainnet in wallets.mainnet.json (created if missing, gitignored); on testnet
// "identity" in wallets.json, topped up with gas by "vero", paying in free MockUSDC.
// The only setup script allowed on mainnet, so it doesn't use scripts/lib.js (testnet only).
import fs from 'node:fs'
import {
  createPublicClient, createWalletClient, http, parseAbi, isAddress, getAddress, isAddressEqual,
  encodeFunctionData, decodeFunctionResult, encodeAbiParameters, keccak256, stringToBytes, toHex, zeroAddress, zeroHash,
  formatEther, formatUnits, parseEther, BaseError,
} from 'viem'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { normalize, namehash, packetToBytes } from 'viem/ens'
import { IDENTITY_NET as NET } from '../src/network.js'

const ADDR = NET.contracts
const KEY_FILE = NET.testnet ? 'wallets.json' : 'wallets.mainnet.json'
const KEY_ROLE = 'identity'
const ALL_ROLES = BigInt('0x' + '1'.repeat(64))
const ROOT = 0n // roles on the root resource apply to every record of the resolver
const ONE_YEAR = 31536000n
const COMMIT_MARGIN = 20n // seconds to wait after MIN_COMMITMENT_AGE
const GAS_REGISTER = 400_000n // estimate used only while register can't be simulated (no USDC yet)
const GAS_LEFTOVERS = 21_000n + 70_000n // ETH transfer + USDC transfer
const TESTNET_MIN_ETH = parseEther('0.002') // Sepolia gas prices jump: never top up less than this
const FLAGS = ['--owner', '--name', '--send', '--dry-run']

const registrarAbi = parseAbi([
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)',
  'function commit(bytes32 commitment)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)',
  'error UnexpiredCommitmentExists(bytes32 commitment)',
  'error CommitmentTooNew(bytes32 commitment, uint64 validFrom, uint64 blockTimestamp)',
  'error CommitmentTooOld(bytes32 commitment, uint64 validTo, uint64 blockTimestamp)',
  'error NameNotAvailable(string label)',
])
const tokenAbi = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 value) returns (bool)',
  'function transfer(address to, uint256 value) returns (bool)',
  'function mint(address to, uint256 amount)', // MockUSDC (testnet) only
])
const factoryAbi = parseAbi([
  'function predictProxyAddress(address deployer, uint256 salt) view returns (address)',
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address)',
])
const resolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setText(bytes name, string key, string value)',
  'function resolve(bytes name, bytes data) view returns (bytes)', // ENSIP-10: the only way to read
  'function roles(uint256 resource, address account) view returns (uint256)',
  'function revokeRootRoles(uint256 roleBitmap, address account) returns (bool)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)',
  'error EACCannotRevokeRoles(uint256 resource, uint256 roleBitmap, address account)',
])
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)'])
const registryAbi = parseAbi([ // the .eth registry
  'function findOwner(string label) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function roles(uint256 anyId, address account) view returns (uint256)',
])

const client = createPublicClient({ chain: NET.chain, transport: http(NET.rpc) })
const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args })
const call = (from, to, abi, functionName, args) => ({ account: from, to, abi, functionName, args })
const usdc = (amount) => formatUnits(amount, 6)
// A text record read straight from the resolver, through resolve(name, text(node, key)).
const textCall = (from, resolver, name, key) => call(from, resolver, resolverAbi, 'resolve', [
  toHex(packetToBytes(name)), encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), key] }),
])
const decodeText = (data) => decodeFunctionResult({ abi: textAbi, functionName: 'text', data })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function errorName(e) {
  if (e instanceof BaseError) {
    const custom = e.walk((err) => err?.data?.errorName)
    return custom?.data?.errorName || e.shortMessage || e.message
  }
  return e?.message || String(e)
}

function option(args, flag) {
  const i = args.indexOf(flag)
  if (i < 0) return undefined
  if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${flag} needs a value`)
  return args[i + 1]
}

// A key from the key file: never printed, only its address.
function loadKey(role, { create = false } = {}) {
  const keys = fs.existsSync(KEY_FILE) ? JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')) : {}
  if (!keys[role]) {
    if (!create) throw new Error(`no "${role}" key in ${KEY_FILE}`)
    keys[role] = generatePrivateKey()
    fs.writeFileSync(KEY_FILE, JSON.stringify(keys, null, 2) + '\n')
    console.log(`New "${role}" key saved in ${KEY_FILE} (never share or commit it)`)
  }
  return privateKeyToAccount(keys[role])
}

// What must be true at the end, as [description, call, test(result)]. Run as a simulation, so the
// setText calls send nothing. `registered`: false while registration can't be simulated (no USDC).
function finalChecks({ key, owner, resolver, label, records }, registered) {
  const ok = (r) => r.status === 'success'
  const name = `${label}.eth`
  const dns = toHex(packetToBytes(name))
  const checks = [
    ['the script key has no roles on the resolver', call(key, resolver, resolverAbi, 'roles', [ROOT, key]), (r) => ok(r) && r.result === 0n],
    ['the script key cannot set records (EACUnauthorizedAccountRoles)', call(key, resolver, resolverAbi, 'setText', [dns, 'description', records.description]),
      (r) => r.status === 'failure' && errorName(r.error) === 'EACUnauthorizedAccountRoles'],
    ['the owner has all roles on the resolver', call(owner, resolver, resolverAbi, 'roles', [ROOT, owner]), (r) => ok(r) && r.result === ALL_ROLES],
    ['the owner can set records', call(owner, resolver, resolverAbi, 'setText', [dns, 'description', records.description]), ok],
    ...Object.entries(records).map(([k, v]) => [`${k} is set`, textCall(key, resolver, name, k), (r) => ok(r) && decodeText(r.result) === v]),
  ]
  if (registered) {
    const labelId = BigInt(keccak256(stringToBytes(label)))
    checks.push(
      [`${label}.eth is owned by the owner`, call(key, ADDR.ethRegistry, registryAbi, 'findOwner', [label]), (r) => ok(r) && isAddressEqual(r.result, owner)],
      [`${label}.eth uses this resolver`, call(key, ADDR.ethRegistry, registryAbi, 'getResolver', [label]), (r) => ok(r) && isAddressEqual(r.result, resolver)],
      ['the script key has no roles on the name', call(key, ADDR.ethRegistry, registryAbi, 'roles', [labelId, key]), (r) => ok(r) && r.result === 0n],
      ['no USDC allowance left to the registrar', call(key, ADDR.paymentToken, tokenAbi, 'allowance', [key, ADDR.registrar]), (r) => ok(r) && r.result === 0n],
    )
  }
  return checks
}

// Simulate blocks of transactions and checks in order (eth_simulateV1): nothing is sent.
// blocks: [{ time?, txs: [[label, call]], checks: [[label, call, test]] }]. Returns { passed, gas }.
async function simulate(blocks) {
  const results = await client.simulateBlocks({
    blocks: blocks.map((b) => ({
      ...(b.time ? { blockOverrides: { time: b.time } } : {}),
      calls: [...b.txs, ...(b.checks || [])].map(([, c]) => c),
    })),
  })
  let passed = true
  let gas = 0n
  blocks.forEach((b, i) => {
    const calls = results[i].calls
    b.txs.forEach(([label], j) => {
      const r = calls[j]
      gas += r.gasUsed
      if (r.status !== 'success') passed = false
      console.log(`  ${r.status === 'success' ? '✅' : '❌'} ${label}${r.status === 'success' ? `  (${r.gasUsed} gas)` : `: ${errorName(r.error)}`}`)
    })
    ;(b.checks || []).forEach(([label, , test], j) => {
      const good = test(calls[b.txs.length + j])
      if (!good) passed = false
      console.log(`  ${good ? '✅' : '❌'} ${label}`)
    })
  })
  return { passed, gas }
}

const config = JSON.parse(fs.readFileSync(new URL('./orgs.json', import.meta.url), 'utf8'))
const records = config.agent.records
const args = process.argv.slice(2)

try {
  // --- Arguments ---
  const unknown = args.filter((a) => a.startsWith('--') && !FLAGS.includes(a))
  if (unknown.length) throw new Error(`unknown option ${unknown.join(', ')} (use: ${FLAGS.join(', ')})`)
  const ownerArg = option(args, '--owner')
  if (!ownerArg || !isAddress(ownerArg)) throw new Error('--owner <address> is required (a valid address)')
  const owner = getAddress(ownerArg)
  const nameArg = option(args, '--name')
  if (nameArg && !NET.testnet) throw new Error(`--name is for testnet rehearsals only: on ${NET.label} the name is ${NET.agentName}`)
  const name = normalize(nameArg || NET.agentName)
  const label = name.match(/^([a-z0-9-]+)\.eth$/)?.[1]
  if (!label) throw new Error(`${name}: only <label>.eth names`)
  const dryRun = args.includes('--dry-run') || (!NET.testnet && !args.includes('--send'))
  const account = loadKey(KEY_ROLE, { create: true })
  const key = account.address
  if (isAddressEqual(key, owner)) throw new Error('--owner must be your own wallet, not the script key')

  // [1] Plan (read-only)
  console.log(`\n[1] Plan: ${name} on ${NET.label}${dryRun ? ' (dry run: nothing will be sent)' : ''}`)
  console.log(`  owner       ${owner}`)
  console.log(`  script key  ${key}  ("${KEY_ROLE}" in ${KEY_FILE})`)
  // The resolver's address depends on who deploys it (the script key) and on the salt (the owner).
  const salt = BigInt(keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
    [keccak256(stringToBytes('OwnedResolver')), owner, 0n],
  )))
  const resolver = await read(ADDR.factory, factoryAbi, 'predictProxyAddress', [key, salt])
  const code = await client.getCode({ address: resolver })
  const deployed = Boolean(code && code !== '0x')

  const available = await read(ADDR.registrar, registrarAbi, 'isAvailable', [label])
  let price = 0n
  if (available) {
    const [base, premium] = await read(ADDR.registrar, registrarAbi, 'getRegisterPrice', [label, ONE_YEAR, ADDR.paymentToken])
    price = base + premium
  } else {
    const nameOwner = await read(ADDR.ethRegistry, registryAbi, 'findOwner', [label])
    const nameResolver = await read(ADDR.ethRegistry, registryAbi, 'getResolver', [label])
    if (!isAddressEqual(nameOwner, owner) || !isAddressEqual(nameResolver, resolver)) {
      throw new Error(`${name} is not available (owner ${nameOwner}, resolver ${nameResolver})`)
    }
  }

  let keyRoles = ALL_ROLES // a new resolver gives the script key all roles
  if (deployed) {
    const ownerRoles = await read(resolver, resolverAbi, 'roles', [ROOT, owner])
    if (ownerRoles !== ALL_ROLES) throw new Error(`resolver ${resolver} exists, but ${owner} doesn't have all its roles`)
    keyRoles = await read(resolver, resolverAbi, 'roles', [ROOT, key])
  }
  const changes = {}
  for (const [k, v] of Object.entries(records)) {
    const current = deployed ? decodeText(await read(resolver, resolverAbi, 'resolve', textCall(key, resolver, name, k).args)) : ''
    if (current !== v) changes[k] = v
  }
  if (Object.keys(changes).length && keyRoles !== ALL_ROLES) {
    throw new Error(`the script key can no longer write records: set ${Object.keys(changes).join(', ')} from ${owner}`)
  }

  const [eth, usdcBalance, allowance, minAge] = await Promise.all([
    client.getBalance({ address: key }),
    read(ADDR.paymentToken, tokenAbi, 'balanceOf', [key]),
    read(ADDR.paymentToken, tokenAbi, 'allowance', [key, ADDR.registrar]),
    read(ADDR.registrar, registrarAbi, 'MIN_COMMITMENT_AGE'),
  ])
  const mint = available && NET.testnet && usdcBalance < price ? price - usdcBalance : 0n
  const canPay = !available || usdcBalance + mint >= price
  const approve = available && allowance !== price

  console.log(`  resolver    ${resolver}  ${deployed ? '(deployed)' : '(to deploy)'}`)
  console.log(`  name        ${available ? `free: ${usdc(price)} USDC for 1 year` : 'registered to the owner, with this resolver'}`)
  const steps = []
  if (!deployed) steps.push('deploy the resolver: all roles to the owner and to the script key')
  if (mint) steps.push(`mint ${usdc(mint)} MockUSDC`)
  if (approve) steps.push(`approve exactly ${usdc(price)} USDC to the registrar`)
  if (available) steps.push(`commit, wait ${minAge + COMMIT_MARGIN}s, register ${name} for 1 year to the owner`)
  for (const [k, v] of Object.entries(changes)) steps.push(`set ${k} = ${v}`)
  if (keyRoles !== 0n) steps.push('the script key revokes all its roles on the resolver')
  steps.push('checks, then the leftover ETH and USDC go back to the owner')
  steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`))

  // Simulation of every remaining step, then of the final checks
  console.log('\n  Simulation (eth_simulateV1: nothing is sent)')
  const dns = toHex(packetToBytes(name))
  const init = encodeFunctionData({
    abi: resolverAbi, functionName: 'initialize',
    args: [[{ account: owner, roleBitmap: ALL_ROLES }, { account: key, roleBitmap: ALL_ROLES }], []],
  })
  const commitArgs = (secret) => [label, owner, secret, zeroAddress, resolver, ONE_YEAR, zeroHash]
  const registerArgs = (secret) => [label, owner, secret, zeroAddress, resolver, ONE_YEAR, ADDR.paymentToken, zeroHash]
  const simSecret = toHex(crypto.getRandomValues(new Uint8Array(32)))
  const before = [] // until the commit
  const after = [] // once the commitment is old enough
  if (!deployed) before.push(['deploy resolver', call(key, ADDR.factory, factoryAbi, 'deployProxy', [ADDR.resolverImpl, salt, init])])
  if (mint) before.push(['mint MockUSDC', call(key, ADDR.paymentToken, tokenAbi, 'mint', [key, mint])])
  if (approve) before.push([`approve ${usdc(price)} USDC`, call(key, ADDR.paymentToken, tokenAbi, 'approve', [ADDR.registrar, price])])
  if (available) {
    const commitment = await read(ADDR.registrar, registrarAbi, 'makeCommitment', commitArgs(simSecret))
    before.push(['commit', call(key, ADDR.registrar, registrarAbi, 'commit', [commitment])])
    if (canPay) after.push([`register ${name}`, call(key, ADDR.registrar, registrarAbi, 'register', registerArgs(simSecret))])
  }
  for (const [k, v] of Object.entries(changes)) after.push([`set ${k}`, call(key, resolver, resolverAbi, 'setText', [dns, k, v])])
  if (keyRoles !== 0n) after.push(['revoke the script key roles', call(key, resolver, resolverAbi, 'revokeRootRoles', [ALL_ROLES, key])])
  const ctx = { key, owner, resolver, label, records }
  const blocks = before.length ? [{ txs: before }] : []
  const now = (await client.getBlock()).timestamp
  blocks.push({ time: available ? now + minAge + COMMIT_MARGIN : undefined, txs: after, checks: finalChecks(ctx, canPay) })
  const sim = await simulate(blocks)
  if (available && !canPay) console.log(`  … register and the name checks are simulated once the script key holds ${usdc(price)} USDC`)
  if (!sim.passed) throw new Error('the simulation failed: nothing was sent')

  // Balances: what is left at the end goes back to the owner, so the margin is not lost.
  const gas = sim.gas + (available && !canPay ? GAS_REGISTER : 0n) + GAS_LEFTOVERS
  const { maxFeePerGas } = await client.estimateFeesPerGas()
  let ethNeed = (gas * maxFeePerGas * 3n) / 2n // 50% margin
  if (NET.testnet && ethNeed < TESTNET_MIN_ETH) ethNeed = TESTNET_MIN_ETH
  const usdcNeed = available ? price : 0n
  console.log('\n  Balances')
  console.log(`  gas ≈ ${gas} at ${formatUnits(maxFeePerGas, 9)} gwei, +50%: ${formatEther(ethNeed)} ETH`)
  console.log(`  script key has ${formatEther(eth)} ETH and ${usdc(usdcBalance)} USDC; needs ${formatEther(ethNeed)} ETH and ${usdc(usdcNeed)} USDC${NET.testnet ? ' (MockUSDC: minted)' : ''}`)
  const missingEth = eth < ethNeed ? ethNeed - eth : 0n
  const missingUsdc = !NET.testnet && usdcBalance < usdcNeed ? usdcNeed - usdcBalance : 0n
  if (!NET.testnet && (missingEth || missingUsdc)) {
    console.error(`\n❌ Not enough funds. Send to ${key} on ${NET.label}:`)
    if (missingEth) console.error(`   ${formatEther(missingEth)} ETH`)
    if (missingUsdc) console.error(`   ${usdc(missingUsdc)} USDC (token ${ADDR.paymentToken})`)
    console.error('   A little more is fine: the leftovers go back to the owner at the end. Then run again.')
    console.error('   Nothing was sent.')
    process.exit(1)
  }
  let vero
  if (NET.testnet && missingEth) {
    vero = loadKey('vero')
    const veroBalance = await client.getBalance({ address: vero.address })
    console.log(`  vero ${vero.address} tops up ${formatEther(missingEth)} ETH (has ${formatEther(veroBalance)})`)
    if (veroBalance < missingEth + parseEther('0.0005')) throw new Error(`not enough Sepolia ETH on vero ${vero.address}`)
  }
  if (dryRun) {
    console.log(`\nDry run: nothing was sent.${NET.testnet ? '' : ' To send: run again with --send.'}`)
    process.exit(0)
  }

  // --- From here on, transactions ---
  const wallet = createWalletClient({ account, chain: NET.chain, transport: http(NET.rpc) })
  const confirm = async (hash, label) => {
    console.log(`  … ${label}  ${NET.explorer}/tx/${hash}`)
    const receipt = await client.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(`${label}: transaction failed (${hash})`)
    console.log('    ✅ done')
  }
  // The script key's nonce, counted here: right after a confirmation a public node can be a block
  // behind and return an old nonce ("nonce too low"). Read once, +1 for each transaction sent.
  let nonce = await client.getTransactionCount({ address: key, blockTag: 'pending' })
  // Simulate, send, wait. A revert in the simulation stops the script before paying gas.
  const send = async (params, label) => {
    const { request } = await client.simulateContract({ account, ...params })
    const hash = await wallet.writeContract({ ...request, nonce })
    nonce++
    await confirm(hash, label)
  }

  if (vero) {
    const veroWallet = createWalletClient({ account: vero, chain: NET.chain, transport: http(NET.rpc) })
    await confirm(await veroWallet.sendTransaction({ to: key, value: missingEth }), `vero sends ${formatEther(missingEth)} ETH to the script key`)
  }

  console.log('\n[2] Resolver')
  if (deployed) console.log('  already deployed')
  else await send({ address: ADDR.factory, abi: factoryAbi, functionName: 'deployProxy', args: [ADDR.resolverImpl, salt, init] }, `deploy resolver ${resolver}`)

  if (available) {
    console.log('\n[3] Payment')
    if (mint) await send({ address: ADDR.paymentToken, abi: tokenAbi, functionName: 'mint', args: [key, mint] }, `mint ${usdc(mint)} MockUSDC`)
    if (approve) await send({ address: ADDR.paymentToken, abi: tokenAbi, functionName: 'approve', args: [ADDR.registrar, price] }, `approve exactly ${usdc(price)} USDC`)
    else console.log(`  ${usdc(price)} USDC already approved`)

    console.log('\n[4] Registration')
    const secret = toHex(crypto.getRandomValues(new Uint8Array(32)))
    const commitment = await read(ADDR.registrar, registrarAbi, 'makeCommitment', commitArgs(secret))
    await send({ address: ADDR.registrar, abi: registrarAbi, functionName: 'commit', args: [commitment] }, 'commit')
    const waitS = Number(minAge + COMMIT_MARGIN)
    console.log(`  … waiting ${waitS}s (commit/reveal against front-running)`)
    await sleep(waitS * 1000)
    for (let attempt = 1; ; attempt++) {
      try {
        await send({ address: ADDR.registrar, abi: registrarAbi, functionName: 'register', args: registerArgs(secret) }, `register ${name} to ${owner}`)
        break
      } catch (e) {
        if (errorName(e) !== 'CommitmentTooNew' || attempt === 5) throw e
        console.log('  … the commitment is not old enough yet: waiting 15s')
        await sleep(15_000)
      }
    }
  }

  console.log('\n[5] Records')
  if (!Object.keys(changes).length) console.log('  already set')
  for (const [k, v] of Object.entries(changes)) {
    await send({ address: resolver, abi: resolverAbi, functionName: 'setText', args: [dns, k, v] }, `${k} = ${v}`)
  }

  console.log('\n[6] The script key gives up its powers')
  if ((await read(resolver, resolverAbi, 'roles', [ROOT, key])) !== 0n) {
    await send({ address: resolver, abi: resolverAbi, functionName: 'revokeRootRoles', args: [ALL_ROLES, key] }, 'revoke all roles of the script key')
  }
  if ((await read(ADDR.paymentToken, tokenAbi, 'allowance', [key, ADDR.registrar])) > 0n) {
    await send({ address: ADDR.paymentToken, abi: tokenAbi, functionName: 'approve', args: [ADDR.registrar, 0n] }, 'set the USDC allowance to 0')
  }
  let checks = await simulate([{ txs: [], checks: finalChecks(ctx, true) }])
  if (!checks.passed) {
    console.log('  … checking again in 15s (the node may be a block behind)')
    await sleep(15_000)
    checks = await simulate([{ txs: [], checks: finalChecks(ctx, true) }])
  }
  if (!checks.passed) {
    console.error('\n❌ A check failed: stopped before sending the leftovers back. Nothing else was sent.')
    process.exit(1)
  }

  console.log('\n[7] Leftovers back to the owner')
  const usdcLeft = await read(ADDR.paymentToken, tokenAbi, 'balanceOf', [key])
  if (usdcLeft > 0n) await send({ address: ADDR.paymentToken, abi: tokenAbi, functionName: 'transfer', args: [owner, usdcLeft] }, `send ${usdc(usdcLeft)} USDC to the owner`)
  const ethLeft = await client.getBalance({ address: key })
  const transferGas = ethLeft > 0n ? await client.estimateGas({ account, to: owner, value: 1n }) : 0n
  const fees = await client.estimateFeesPerGas()
  const fee = transferGas * fees.maxFeePerGas // the most this transaction can cost
  if (ethLeft > fee * 2n) {
    const value = ethLeft - fee
    const hash = await wallet.sendTransaction({ to: owner, value, nonce, gas: transferGas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas })
    await confirm(hash, `send ${formatEther(value)} ETH to the owner`)
  } else {
    console.log(`  ${formatEther(ethLeft)} ETH left: less than a transfer would cost`)
  }

  console.log(`\nDone. ${name} belongs to ${owner}. The script key has no roles, no allowance and no funds left:`)
  console.log(`the "${KEY_ROLE}" key in ${KEY_FILE} is no longer needed.`)
  console.log(`Check: node cli.js ${name}`)
} catch (e) {
  console.error(`\n❌ ${errorName(e)}`)
  process.exit(1)
}
