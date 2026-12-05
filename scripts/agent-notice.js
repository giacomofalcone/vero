// Enhanced Access Control demo: Demo Bank's AI agent may set only the `notice` record.
// 1. The agent writes `notice` (a real transaction on the testnet).
// 2. The agent tries to change `iban`: simulated only (eth_call), the resolver rejects it with
//    EACUnauthorizedAccountRoles. Nothing is sent for it, no gas.
//
// Usage: node scripts/agent-notice.js ["notice text"] [--dry-run]   (--dry-run: both simulated, nothing sent)
// Needs the "demobank-agent" key in wallets.json and its permission (node scripts/setup-orgs.js).
import fs from 'node:fs'
import { client } from '../src/ens.js'
import { loadWallet, canSetText, writeRecords, shortError } from './lib.js'

const NAME = 'demobank.eth'
const ROLE = 'demobank-agent'
const FAKE_IBAN = 'GB04DEMO00000087654321' // fictional, valid checksum, not Demo Bank's
const DEFAULT_NOTICE = 'Fictional notice: Demo Bank branches close at 1 pm on 24 December. Online banking works as usual.'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const notice = args.filter((a) => a !== '--dry-run').join(' ').trim() || DEFAULT_NOTICE

const config = JSON.parse(fs.readFileSync(new URL('./orgs.json', import.meta.url), 'utf8'))
const keys = config.orgs.find((o) => `${o.label}.eth` === NAME)?.delegates?.find((d) => d.wallet === ROLE)?.keys ?? []

try {
  const agent = loadWallet(ROLE)
  const address = agent.account.address
  const resolver = await client.getEnsResolver({ name: NAME })
  console.log(`Demo Bank's AI agent ${address}`)
  console.log(`Allowed by ${NAME} to set only: ${keys.join(', ') || '(nothing)'}${dryRun ? '   [dry run: nothing is sent]' : ''}\n`)

  console.log(`1. Agent sets notice = "${notice}"`)
  if (dryRun) {
    const ok = await canSetText(resolver, NAME, 'notice', address, notice)
    console.log(ok ? '   ✅ allowed (simulated)' : '   ❌ not allowed yet: run node scripts/setup-orgs.js')
  } else {
    await writeRecords(agent, resolver, NAME, { notice })
  }

  console.log(`\n2. Agent tries to set iban = ${FAKE_IBAN}`)
  const allowed = await canSetText(resolver, NAME, 'iban', address, FAKE_IBAN)
  console.log(allowed
    ? '   ⚠️  allowed: the permission is wider than expected!'
    : '   ❌ rejected by the resolver: EACUnauthorizedAccountRoles\n   (simulated: nothing was sent, no gas)')
} catch (e) {
  console.error(`\n❌ ${shortError(e)}`)
  process.exit(1)
}
