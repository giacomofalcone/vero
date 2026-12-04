// Terminal entry point.
// Usage:
//   node cli.js <name.eth>                       print the Vero records of an ENS name
//   node cli.js "<message>" [--org <name.eth>]   check a message (--org forces the organization)
import { getRecords } from './src/ens.js'
import { checkMessage } from './src/verify.js'

const VERDICTS = { official: '🟢 Official', 'not-official': '🔴 Not official', caution: '🟡 Caution' }

const args = process.argv.slice(2)
const orgFlag = args.indexOf('--org')
const org = orgFlag >= 0 ? args.splice(orgFlag, 2)[1] : undefined
const input = args.join(' ').trim()

if (!input) {
  console.log('Usage: node cli.js <name.eth>  |  node cli.js "<message>" [--org <name.eth>]')
  process.exit(1)
}

async function printRecords(name) {
  const records = await getRecords(name)
  const keys = Object.keys(records)
  if (keys.length === 0) return console.log(`${name}: no records found.`)
  const width = Math.max(...keys.map((k) => k.length))
  console.log(name)
  for (const key of keys) console.log(`  ${key.padEnd(width)}  ${records[key]}`)
}

async function printVerdict(message) {
  const result = await checkMessage(message, { org })
  console.log(`${VERDICTS[result.verdict]}${result.org ? `  (claims to be ${result.org})` : ''}`)
  for (const reason of result.reasons) console.log(`  - ${reason}`)
}

try {
  if (/^\S+\.eth$/i.test(input)) await printRecords(input)
  else await printVerdict(input)
} catch (e) {
  console.error(`Error: ${e.shortMessage || e.message}`)
  process.exit(1)
}
