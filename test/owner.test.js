import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decodeFunctionData, encodeEventTopics, encodeAbiParameters, encodeErrorResult, toHex,
  ContractFunctionRevertedError,
} from 'viem'
import { packetToBytes } from 'viem/ens'
import { registrationKey, registrationKeysIn, REGISTRATION_TYPE } from '../src/erc8004.js'
import {
  agentUri, registrationFileProblems, newAgentContext, linkPlan, agentIdFromReceipt, readableError,
  registryAbi, resolverAbi,
} from '../owner/plan.js'

const REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432'
const OWNER = '0x9Af0E8f0017100524a7B25AB2966259e0698e24a'
const OTHER = '0x0000000000000000000000000000000000000001'
const NAME = 'verocheck.eth'
const DNS = toHex(packetToBytes(NAME))
const CONTEXT = 'Vero verifies counterparties.'
const params = (current, extra = {}) => ({ name: NAME, chainId: 1, registry: REGISTRY, agentId: '42', networkLabel: 'Ethereum', current, ...extra })
const KEY = registrationKey(1, REGISTRY, 42)

test('agentURI from the web endpoint', () => {
  assert.equal(agentUri('https://vero.example'), 'https://vero.example/.well-known/agent-registration.json')
  assert.equal(agentUri('https://vero.example/'), 'https://vero.example/.well-known/agent-registration.json')
  assert.throws(() => agentUri('http://vero.example'), /not https/)
  assert.throws(() => agentUri(''), /not a URL/)
  assert.throws(() => agentUri('https://vero.example/?a=1'), /query/)
})

test('registration file checks: type and ENS service', () => {
  const good = { type: REGISTRATION_TYPE, services: [{ name: 'ENS', endpoint: NAME, version: 'v1' }] }
  assert.deepEqual(registrationFileProblems(good, NAME), [])
  assert.equal(registrationFileProblems({ ...good, type: 'other' }, NAME).length, 1)
  assert.equal(registrationFileProblems(good, 'someone.eth').length, 1)
  assert.equal(registrationFileProblems(null, NAME).length, 2)
})

test('new agent-context cites the ENSIP-25 key once', () => {
  const context = newAgentContext(CONTEXT, { chainId: 1, registry: REGISTRY, agentId: 42, networkLabel: 'Ethereum' })
  assert.equal(context, `${CONTEXT} ERC-8004 identity (ENSIP-25): ${KEY} in the IdentityRegistry on Ethereum.`)
  assert.deepEqual(registrationKeysIn(context, 1, REGISTRY), ['42'])
  // Idempotent: already cited -> unchanged
  assert.equal(newAgentContext(context, { chainId: 1, registry: REGISTRY, agentId: '42', networkLabel: 'Ethereum' }), context)
  // Empty context: just the sentence
  assert.match(newAgentContext('', { chainId: 1, registry: REGISTRY, agentId: 42, networkLabel: 'Ethereum' }), /^ERC-8004 identity/)
})

test('link plan: one multicall with the ENSIP-25 record, then agent-context', () => {
  const plan = linkPlan(params({ link: '', context: CONTEXT }))
  assert.equal(plan.key, KEY)
  assert.equal(plan.txs.length, 1)
  const outer = decodeFunctionData({ abi: resolverAbi, data: plan.txs[0].data })
  assert.equal(outer.functionName, 'multicall')
  const inner = outer.args[0].map((data) => decodeFunctionData({ abi: resolverAbi, data }))
  assert.deepEqual(inner.map((c) => c.functionName), ['setText', 'setText'])
  assert.deepEqual(inner[0].args, [DNS, KEY, '1'])
  assert.deepEqual(inner[1].args, [DNS, 'agent-context', plan.context])
  assert.ok(plan.contextChanges)
})

test('link plan fallback: two separate setText transactions', () => {
  const plan = linkPlan(params({ link: '', context: CONTEXT }, { separate: true }))
  assert.deepEqual(plan.txs.map((t) => decodeFunctionData({ abi: resolverAbi, data: t.data }).functionName), ['setText', 'setText'])
})

test('link plan is idempotent: key already cited -> no agent-context change', () => {
  const cited = newAgentContext(CONTEXT, { chainId: 1, registry: REGISTRY, agentId: 42, networkLabel: 'Ethereum' })
  const onlyLink = linkPlan(params({ link: '', context: cited }))
  assert.equal(onlyLink.contextChanges, false)
  assert.equal(onlyLink.context, cited)
  assert.equal(onlyLink.txs.length, 1)
  const call = decodeFunctionData({ abi: resolverAbi, data: onlyLink.txs[0].data })
  assert.equal(call.functionName, 'setText') // a single record: no multicall
  assert.deepEqual(call.args, [DNS, KEY, '1'])
  assert.deepEqual(linkPlan(params({ link: '1', context: cited })).txs, []) // all done
})

function fakeLog({ address = REGISTRY, agentId = 42n, owner = OWNER, uri = 'https://vero.example/x.json' } = {}) {
  return {
    address,
    topics: encodeEventTopics({ abi: registryAbi, eventName: 'Registered', args: { agentId, owner } }),
    data: encodeAbiParameters([{ type: 'string' }], [uri]),
    blockNumber: 1n, logIndex: 0, transactionIndex: 0, blockHash: '0x' + '0'.repeat(64), transactionHash: '0x' + '1'.repeat(64), removed: false,
  }
}

test('agentId from the Registered event of a receipt', () => {
  const unrelated = { ...fakeLog(), topics: ['0x' + 'a'.repeat(64)], data: '0x' } // e.g. Transfer or MetadataSet
  assert.equal(agentIdFromReceipt({ logs: [unrelated, fakeLog()] }, REGISTRY, OWNER), 42n)
  assert.equal(agentIdFromReceipt({ logs: [fakeLog({ address: OTHER })] }, REGISTRY, OWNER), null) // another contract
  assert.equal(agentIdFromReceipt({ logs: [fakeLog({ owner: OTHER })] }, REGISTRY, OWNER), null) // another owner
  assert.equal(agentIdFromReceipt({ logs: [] }, REGISTRY, OWNER), null)
})

test('known reverts are readable', () => {
  const data = encodeErrorResult({ abi: resolverAbi, errorName: 'EACUnauthorizedAccountRoles', args: [0n, 1n, OTHER] })
  const error = new ContractFunctionRevertedError({ abi: resolverAbi, data, functionName: 'setText' })
  assert.match(readableError(error), /not allowed to set this record.*EACUnauthorizedAccountRoles/)
  assert.equal(readableError(new Error('boom')), 'boom')
})
