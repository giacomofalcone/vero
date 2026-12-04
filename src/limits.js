// Anti-abuse limits, all configurable in this one place.
// Each value can be overridden with the environment variable named next to it.
import { createHash } from 'node:crypto'

const num = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const LIMITS = {
  checksPerMinutePerIp: num('LIMIT_CHECKS_PER_MINUTE', 5),
  checksPerDayPerIp: num('LIMIT_CHECKS_PER_DAY', 100),
  llmCallsPerDay: num('LIMIT_LLM_CALLS_PER_DAY', 500), // global, all users together
  llmCallsPerCheck: 2, // understand + explain
  cacheSeconds: num('CACHE_SECONDS', 600), // identical message + identical records -> same answer
  maxMessageChars: num('MAX_MESSAGE_CHARS', 5000),
}

const today = () => new Date().toISOString().slice(0, 10)
// Counters store a hash of the IP, never the IP itself.
const ipKey = (ip) => createHash('sha256').update(String(ip)).digest('hex').slice(0, 16)

// Counts one check for this IP. Returns the limit it is over, 'day' or 'minute', or null if none.
// 'day' wins when both are over: waiting a minute wouldn't help.
export async function countCheck(store, ip) {
  const id = ipKey(ip)
  const minute = Math.floor(Date.now() / 60_000)
  const [perMinute, perDay] = await Promise.all([
    store.incr(`rl:m:${id}:${minute}`, 60),
    store.incr(`rl:d:${id}:${today()}`, 86_400),
  ])
  if (perDay > LIMITS.checksPerDayPerIp) return 'day'
  if (perMinute > LIMITS.checksPerMinutePerIp) return 'minute'
  return null
}

// Reserves the LLM calls of one check from the global daily budget. Returns false if it's used up.
export async function takeLlmBudget(store) {
  const used = await store.incr(`llm:${today()}`, 86_400, LIMITS.llmCallsPerCheck)
  return used <= LIMITS.llmCallsPerDay
}
