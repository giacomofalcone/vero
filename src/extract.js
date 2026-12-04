// Find the checkable channels in a message: SMS sender, web domains, emails, phones, IBANs,
// plus what the message asks for (password, PIN, OTP...).
// Pure functions, no network. Each match is blanked out of the text before the next search,
// so the same characters are never read twice (e.g. IBAN digits are not also a phone number).

const FROM_RE = /^[ \t]*(?:from|sender|da|de|von)[ \t]*:[ \t]*(.+)$/im
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+/giu
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})/gu
const DOMAIN_RE = /(?<![\p{L}\p{N}@._-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,})(?![\p{L}\p{N}-])(?:\/[^\s<>"']*)?/gu
const IBAN_RE = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![\p{L}\p{N}])/giu
const PHONE_RE = /(?<![\p{L}\p{N}+])\+?\(?\d[\d ()-]{5,}\d(?![\p{L}\p{N}])/gu

// What a message may ask for, named like the tokens of the `never-asks` record.
const ASKS = {
  password: /\bpass(?:word|code)s?\b|\bcredentials\b/i,
  pin: /\bpin\b/i,
  otp: /\botp\b|\bone[- ]time (?:pass)?code\b|\b(?:verification|security|sms|confirmation) code\b|\bcodice (?:otp|di verifica|di sicurezza)\b/i,
  'remote-access': /\bremote (?:access|control|desktop)\b|\banydesk\b|\bteamviewer\b|\bscreen[- ]?shar/i,
  crypto: /\bcrypto|\bbitcoin\b|\bbtc\b|\busdt\b|\bethereum\b/i,
}
// Sentences like "we will never ask for your PIN" are not requests.
const NEGATION = /\b(?:never|not|don't|won't|mai|non)\b/i

// Common file extensions that look like domains ("report.pdf") but aren't.
const NOT_TLDS = new Set(['txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'jpg', 'jpeg', 'png', 'gif', 'js', 'html', 'htm'])
const TRAILING_PUNCT = /[.,;:!?)\]}'"]+$/

// "Login.DemoBank.example." -> "login.demobank.example". Unicode hosts become punycode
// ("dеmobank.example" with a Cyrillic "е" -> "xn--..."), so lookalikes never match the real name.
export function normalizeHost(host) {
  try {
    const hostname = new URL(`http://${host}`).hostname.replace(/\.$/, '')
    return hostname.includes('.') ? hostname : null
  } catch {
    return null
  }
}

// "+44 (0)20 7946 0123" -> "+442079460123", "0044 ..." -> "+44...", "020 7946 0123" -> "02079460123".
// Returns null if it doesn't look like a phone number.
export function normalizePhone(raw) {
  const s = raw.trim().replace(/\(0\)/g, '')
  const international = s.startsWith('+') || s.startsWith('00')
  let digits = s.replace(/\D/g, '')
  if (s.startsWith('00')) digits = digits.slice(2)
  if (digits.length < 7 || digits.length > 15) return null
  if (international) return `+${digits}`
  if (digits.startsWith('0') || digits.length >= 9) return digits
  return null
}

// "gb62 demo 0000 0012 3456 78" -> "GB62DEMO00000012345678"
export function normalizeIban(raw) {
  return raw.replace(/\s/g, '').toUpperCase()
}

// ISO 13616 check: move the first 4 characters to the end, letters -> numbers, mod 97 must be 1.
export function isValidIban(iban) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false
  let rest = 0
  for (const ch of iban.slice(4) + iban.slice(0, 4)) {
    const value = parseInt(ch, 36)
    rest = (value > 9 ? rest * 100 + value : rest * 10 + value) % 97
  }
  return rest === 1
}

// Keyword-based: which `never-asks` tokens the message asks for, e.g. ['otp'].
export function findAsks(text) {
  const sentences = text.split(/(?<=[.!?\n])/).filter((s) => !NEGATION.test(s))
  return Object.keys(ASKS).filter((ask) => sentences.some((s) => ASKS[ask].test(s)))
}

// Replace every match of `re` for which `pick` returns a value with spaces; collect the values.
function take(text, re, pick, found) {
  return text.replace(re, (...args) => {
    const value = pick(...args)
    if (!value) return args[0]
    found.add(value)
    return ' '.repeat(args[0].length)
  })
}

export function extract(message) {
  const senders = new Set()
  const domains = new Set()
  const emails = new Set()
  const phones = new Set()
  const ibans = new Set()
  let text = message

  // SMS sender from a "From: DemoBank" line. Emails and phone numbers there are found below.
  const from = text.match(FROM_RE)
  if (from) {
    const value = from[1].trim().replace(/^["'<]+|["'>]+$/g, '')
    if (value && !value.includes('@') && !normalizePhone(value)) {
      senders.add(value)
      text = text.replace(from[0], ' '.repeat(from[0].length))
    }
  }

  text = take(text, URL_RE, (url) => {
    const clean = url.replace(TRAILING_PUNCT, '')
    return normalizeHost(clean.replace(/^https?:\/\//i, '').split(/[/?#]/)[0])
  }, domains)
  text = take(text, EMAIL_RE, (email) => email.replace(TRAILING_PUNCT, '').toLowerCase(), emails)
  text = take(text, DOMAIN_RE, (_, host) => {
    const tld = host.split('.').pop().toLowerCase()
    return NOT_TLDS.has(tld) ? null : normalizeHost(host)
  }, domains)
  text = take(text, IBAN_RE, (raw) => {
    const iban = normalizeIban(raw)
    return isValidIban(iban) ? iban : null
  }, ibans)
  take(text, PHONE_RE, (raw) => normalizePhone(raw), phones)

  return {
    senders: [...senders],
    domains: [...domains],
    emails: [...emails],
    phones: [...phones],
    ibans: [...ibans],
    asks: findAsks(message),
  }
}
