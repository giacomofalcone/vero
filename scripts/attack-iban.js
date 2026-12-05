// Cooling-off demo: simulates a stolen key. With Demo Bank's own (owner) wallet it ADDS a fake IBAN
// to the `iban` record and keeps the real one, so nothing visibly breaks. Vero treats the new IBAN
// with caution (🟡) for 24 hours: that is the time Demo Bank has to notice and restore it.
//
// Usage: node scripts/attack-iban.js [--restore] [--dry-run]
//   --restore  put back the value from scripts/orgs.json
//   --dry-run  simulate only (eth_call): nothing is sent
// Sends one transaction on the testnet (setText). Needs the "demobank" key in wallets.json.
import fs from 'node:fs'
import { normalize } from 'viem/ens'
import { client } from '../src/ens.js'
import { loadWallet, canSetText, writeRecords, shortError } from './lib.js'

const NAME = 'demobank.eth'
const ROLE = 'demobank'
const FAKE_IBAN = 'GB04DEMO00000087654321' // fictional, valid checksum, not Demo Bank's

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const restore = args.includes('--restore')

const config = JSON.parse(fs.readFileSync(new URL('./orgs.json', import.meta.url), 'utf8'))
const original = config.orgs.find((o) => `${o.label}.eth` === NAME).records.iban
const target = restore ? original : `${original}, ${FAKE_IBAN}`

function howToSee() {
  console.log('\nSee it:')
  console.log(`  node cli.js "Demo Bank: please pay your invoice to IBAN GB04 DEMO 0000 0087 6543 21" --no-ai`)
  console.log(`      ${restore ? '🔴 not in the records' : '🟡 added to the records minutes ago'}`)
  console.log(`  node cli.js "Demo Bank: our IBAN is GB62 DEMO 0000 0012 3456 78" --no-ai`)
  console.log('      🟢 the real IBAN is still official')
  console.log(`  node cli.js ${NAME} --history`)
  if (!restore) {
    console.log("\n⚠️  Restore within 24 hours: after that the attacker's IBAN would count as official.")
    console.log('   node scripts/attack-iban.js --restore')
  }
}

try {
  const owner = loadWallet(ROLE)
  const resolver = await client.getEnsResolver({ name: NAME })
  const current = await client.getEnsText({ name: normalize(NAME), key: 'iban' })
  console.log(`${NAME} iban now:  ${current}`)
  console.log(`${restore ? 'Restore to:  ' : 'Attack, set: '} ${target}${dryRun ? '   [dry run: nothing is sent]' : ''}`)
  console.log(`Signed by ${NAME}'s owner wallet ${owner.account.address}${restore ? '' : ' (as if its key were stolen)'}\n`)

  if (current === target) {
    console.log('Nothing to do: the record already has this value.')
  } else if (dryRun) {
    const ok = await canSetText(resolver, NAME, 'iban', owner.account.address, target)
    console.log(ok ? '  ✅ allowed (simulated)' : '  ❌ not allowed: this wallet cannot set iban')
  } else {
    await writeRecords(owner, resolver, NAME, { iban: target })
  }
  howToSee()
} catch (e) {
  console.error(`\n❌ ${shortError(e)}`)
  process.exit(1)
}
