// Terminal entry point.
// Usage:
//   node cli.js <name.eth>                                print the Vero records of an ENS name
//   node cli.js "<message>" [--org <name.eth>] [--no-ai]  check a message
import { getRecords } from './src/ens.js'
import { checkMessage } from './src/check.js'
import { VERDICT_LABELS } from './src/verify.js'

// Load ANTHROPIC_API_KEY etc. from .env if present (never printed).
try { process.loadEnvFile() } catch {}

const args = process.argv.slice(2)
const orgFlag = args.indexOf('--org')
const org = orgFlag >= 0 ? args.splice(orgFlag, 2)[1] : undefined
const noAiFlag = args.indexOf('--no-ai')
if (noAiFlag >= 0) args.splice(noAiFlag, 1)
const input = args.join(' ').trim()

if (!input) {
  console.log('Usage: node cli.js <name.eth>  |  node cli.js "<message>" [--org <name.eth>] [--no-ai]')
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
  const result = await checkMessage(message, { org, useLlm: noAiFlag < 0 })
  const who = result.orgDisplay && result.orgDisplay !== result.org ? `${result.orgDisplay} (${result.org})` : result.org
  const how = result.via === 'channel' ? 'identified as' : 'claims to be'
  console.log(`${VERDICT_LABELS[result.verdict]}${who ? `  ${how} ${who}` : ''}`)
  for (const reason of result.reasons) console.log(`  - ${reason}`)
  if (result.reminder) console.log(`  ${result.reminder}`)
  if (result.explanation) console.log(`\n${result.explanation}`)
  if (result.llm === 'error') console.log(`\n(AI explanation unavailable, verdict from code only: ${result.llmError})`)
}

try {
  if (/^\S+\.eth$/i.test(input)) await printRecords(input)
  else await printVerdict(input)
} catch (e) {
  console.error(`Error: ${e.shortMessage || e.message}`)
  process.exit(1)
}
