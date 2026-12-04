// Terminal entry point.
// Usage: node cli.js <name.eth>   prints the Vero records of an ENS name.
import { getRecords } from './src/ens.js'

const name = process.argv[2]
if (!name) {
  console.log('Usage: node cli.js <name.eth>')
  process.exit(1)
}

try {
  const records = await getRecords(name)
  const keys = Object.keys(records)
  if (keys.length === 0) {
    console.log(`${name}: no records found.`)
  } else {
    const width = Math.max(...keys.map((k) => k.length))
    console.log(name)
    for (const key of keys) console.log(`  ${key.padEnd(width)}  ${records[key]}`)
  }
} catch (e) {
  console.error(`Error: ${e.shortMessage || e.message}`)
  process.exit(1)
}
