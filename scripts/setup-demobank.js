// Create the fictional "Demo Bank" on Sepolia and list it as verified on vero.eth.
// Safe to run again: whatever is already done is skipped.
//
// Usage: node scripts/setup-demobank.js
// Needs wallets.json with a "vero" key (owner of vero.eth). A "demobank" key is created if missing.
import { parseEther } from 'viem'
import { client } from '../src/ens.js'
import { loadWallet, fund, ensureResolver, registerName, setRecords, shortError } from './lib.js'

const DEMOBANK_LABEL = 'demobank'
const DEMOBANK_RECORDS = {
  display: 'Demo Bank',
  description: 'Fictional bank for the Vero demo (Sepolia testnet). Not a real organization.',
  domains: 'demobank.example',
  phone: '+442079460123',
  sms: 'DemoBank',
  iban: 'GB62DEMO00000012345678',
  'never-asks': 'password, pin, otp, remote-access, crypto',
}
const VERO_RECORDS = {
  description: 'Vero checks whether a message, link, phone number, IBAN or AI agent really belongs to the organization it claims to be, using the official channels that organization publishes in ENS. Demo on Sepolia testnet.',
  'verified-orgs': 'demobank.eth',
}

try {
  const vero = loadWallet('vero')
  const demobank = loadWallet('demobank', { create: true })
  console.log(`vero.eth owner:     ${vero.account.address}`)
  console.log(`demobank.eth owner: ${demobank.account.address}`)

  console.log('\n[1] Gas for Demo Bank (from the vero wallet)')
  await fund(vero, demobank.account.address, parseEther('0.002'), parseEther('0.005'))

  console.log('\n[2] Demo Bank resolver')
  const resolver = await ensureResolver(demobank)

  console.log('\n[3] Register demobank.eth')
  await registerName(demobank, DEMOBANK_LABEL, resolver)

  console.log('\n[4] Demo Bank official channels')
  await setRecords(demobank, resolver, 'demobank.eth', DEMOBANK_RECORDS)

  console.log('\n[5] vero.eth: description + verified-orgs')
  const veroResolver = await client.getEnsResolver({ name: 'vero.eth' })
  await setRecords(vero, veroResolver, 'vero.eth', VERO_RECORDS)

  console.log('\nDone. Check with: node cli.js demobank.eth   and   node cli.js vero.eth')
} catch (e) {
  console.error(`\n❌ ${shortError(e)}`)
  process.exit(1)
}
