// Find the checkable channels in a message: SMS sender, links (full URLs), web domains, emails,
// phones, IBANs, crypto addresses (0x...),
// plus what the message asks for (password, PIN, OTP...).
// Pure functions, no network. Each match is blanked out of the text before the next search,
// so the same characters are never read twice (e.g. IBAN digits are not also a phone number).

const FROM_RE = /^[ \t]*(?:from|sender|da|de|von)[ \t]*:[ \t]*(.+)$/im
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+/giu
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})/gu
const ADDRESS_RE = /(?<![\p{L}\p{N}])0x[0-9a-f]{40}(?![\p{L}\p{N}])/giu
const DOMAIN_RE = /(?<![\p{L}\p{N}@._-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,})(?![\p{L}\p{N}-])(?:\/[^\s<>"']*)?/gu
// Optionally preceded by the word "IBAN" ("IBAN IT83...", "iban: GB00..."): then it counts even if invalid.
const IBAN_RE = /(?<![\p{L}\p{N}])(?:(iban)(?:[ \t]*:[ \t]*|[ \t]+))?([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?)(?![\p{L}\p{N}])/giu
const PHONE_RE = /(?<![\p{L}\p{N}+])\+?\(?\d[\d ()-]{5,}\d(?![\p{L}\p{N}])/gu

// What a message may ask for, named like the tokens of the `never-asks` record.
const ASKS = {
  password: /\bpass(?:word|code)s?\b|\bcredentials\b/i,
  pin: /\bpin\b/i,
  otp: /\botp\b|\bone[- ]time (?:pass)?code\b|\b(?:verification|security|sms|confirmation) code\b|\bcodice (?:otp|di verifica|di sicurezza)\b/i,
  'remote-access': /\bremote (?:access|control|desktop)\b|\banydesk\b|\bteamviewer\b|\bscreen[- ]?shar/i,
  crypto: /\bcrypto|\bbitcoin\b|\bbtc\b|\busdt\b|\bethereum\b/i,
  'seed-phrase': /\bseed[- ]?phrase\b|\brecovery (?:phrase|words)\b|\bsecret (?:recovery )?phrase\b|\bmnemonic\b|\b(?:12|24)[- ]words?\b|\bfrase (?:di recupero|seed)\b/i,
  'private-key': /\bprivate keys?\b|\bchiave privata\b/i,
  'card-details': /\bcard (?:number|details)\b|\bcvv\b|\bcvc\b|\bexpiry date\b|\b(?:dati|numero) della carta\b/i,
  payment: /\bpay\b|\bfees?\b|\bcustoms (?:charge|duty|duties)\b|\bpaga(?:re)?\b/i,
}
// A message is cut into parts at . ! ? : ; and new lines, and before "but", "however", "ma", "però".
const PART_SPLIT = /(?<=[.!?:;\n])|(?=(?<![\p{L}\p{N}])(?:but|however|ma|però)(?![\p{L}\p{N}]))/iu
// A part is not a request only if a negation governs a verb of asking or giving ("we will never
// ask you", "don't share it", "non chiederemo"): at most 3 words in between, no comma crossed.
const NEGATION = /^(?:never|not|don't|doesn't|won't|can't|cannot|shouldn't|mai|non)$/
// "Don't forget to read us the code" and "don't hesitate to send" are requests.
const NOT_A_NEGATION = /^(?:forget|hesitate|delay|dimentic|scord|esit)/
// Verbs that hand something over (the OTP rule) ...
const GIVE_VERB = /^(?:read|reading|tell|telling|give|giving|send|sending|share|sharing|reply|replying|forward|forwarding|provide|providing|dictate|dictating|say|saying|leggi|leggere|leggerlo|leggercelo|dicci|dire|dirlo|dircelo|dacci|dare|darlo|darcelo|comunic\p{L}*|invi\p{L}*|mand\p{L}*|inoltr\p{L}*|condivid\p{L}*|fornisc\p{L}*|fornir\p{L}*|dett[ai]\p{L}*|rispond\p{L}*)$/u
// ... and verbs of asking or typing it in (only for negations: "we will never ask", "never enter your PIN").
const ASK_VERB = /^(?:ask|asks|asked|asking|request|requests|requesting|reveal|revealing|disclose|disclosing|enter|entering|type|typing|chied\p{L}*|richied\p{L}*|rivel\p{L}*)$/u
// "No fees", "nothing to pay": said to reassure, not asking for a payment.
const NOT_PAYING = /\b(?:no (?:fees?|charges?|costs?|payment)|nothing (?:more )?to pay|free of charge|without (?:any )?(?:fees?|charges?|costs?)|(?:nulla|niente) da pagare|senza (?:costi|spese))\b/giu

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

// A full link, normalized so the same address is always written the same way:
// "HTTPS://Demobank.Agents.Example/mcp/#top" -> "https://demobank.agents.example/mcp".
// Scheme and host lowercase, host in punycode, no fragment, no trailing slash; the query stays.
// Without a scheme ("www.x.example") it gets "http://", so it never equals an https endpoint.
// Returns null if there is no valid host.
export function normalizeLink(raw) {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`)
    if (!normalizeHost(url.hostname)) return null
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`
  } catch {
    return null
  }
}

// The host of a normalized link: "https://demobank.agents.example/mcp" -> "demobank.agents.example".
export const linkHost = (link) => new URL(link).hostname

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
// A code sent to the reader ("your one-time code is 482913") is not a request: 'otp' counts only if
// a part that isn't negated also asks to hand something over ("read us", "give it to them").
export function findAsks(text) {
  const parts = requestParts(text)
  const asks = Object.keys(ASKS).filter((ask) => parts.some((p) => ASKS[ask].test(p)))
  const handsOver = parts.some((p) => words(p).some(({ word }) => GIVE_VERB.test(word)))
  return asks.filter((ask) => ask !== 'otp' || handsOver)
}

// True if a part that isn't negated names a one-time code, even with no verb that hands it over
// ("confirm the one-time code we sent you"). A signal of its own: findAsks() is unchanged.
export function mentionsOtp(text) {
  return requestParts(text).some((p) => ASKS.otp.test(p))
}

// The parts of a message that may be requests: negated parts left out, "no fees" and the like removed.
function requestParts(text) {
  return text.split(PART_SPLIT).map((p) => p.replace(NOT_PAYING, ' ')).filter((p) => !negatesRequest(p))
}

// Which `never-asks` topics a short text mentions, with no rule about negations or verbs.
export function askKeywords(text) {
  return Object.keys(ASKS).filter((ask) => ASKS[ask].test(text))
}

// The words of a part, lowercased, punctuation trimmed; comma = the word is followed by a comma.
function words(part) {
  return part.split(/\s+/).filter(Boolean).map((raw) => ({
    word: raw.toLowerCase().replaceAll('’', "'").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''),
    comma: /,\W*$/.test(raw),
  }))
}

// True if a negation governs a verb of asking or giving: "we will never ask you for", "don't share it".
function negatesRequest(part) {
  const w = words(part)
  return w.some(({ word, comma }, i) => {
    if (!NEGATION.test(word) || comma) return false
    for (let j = i + 1; j <= i + 4 && j < w.length; j++) {
      if (NOT_A_NEGATION.test(w[j].word)) return false
      if (GIVE_VERB.test(w[j].word) || ASK_VERB.test(w[j].word)) return true
      if (w[j].comma) return false
    }
    return false
  })
}

// Replace every match of `re` for which `pick` returns [normalized, asWritten] with spaces,
// and remember each normalized value with the way it was first written.
function take(text, re, pick, into) {
  return text.replace(re, (...args) => {
    const [value, written] = pick(...args) || []
    if (!value) return args[0]
    if (!into.has(value)) into.set(value, written.trim())
    return ' '.repeat(args[0].length)
  })
}

// -> { senders, links, domains, emails, phones, ibans, addresses } as normalized values (used for
//    comparing), `written` mapping each normalized value to how it appears in the message (used for
//    display), and `asks`. Links have a scheme or start with "www."; hosts written alone are domains.
export function extract(message) {
  const senders = new Map()
  const links = new Map()
  const domains = new Map()
  const emails = new Map()
  const phones = new Map()
  const ibans = new Map()
  const addresses = new Map()
  let text = message

  // SMS sender from a "From: DemoBank" line. Emails and phone numbers there are found below.
  const from = text.match(FROM_RE)
  if (from) {
    const value = from[1].trim().replace(/^["'<]+|["'>]+$/g, '')
    if (value && !value.includes('@') && !normalizePhone(value)) {
      senders.set(value, value)
      text = text.replace(from[0], ' '.repeat(from[0].length))
    }
  }

  text = take(text, URL_RE, (url) => {
    const clean = url.replace(TRAILING_PUNCT, '')
    return [normalizeLink(clean), clean]
  }, links)
  text = take(text, EMAIL_RE, (email) => {
    const clean = email.replace(TRAILING_PUNCT, '')
    return [clean.toLowerCase(), clean]
  }, emails)
  text = take(text, ADDRESS_RE, (address) => [address.toLowerCase(), address], addresses)
  text = take(text, DOMAIN_RE, (_, host) => {
    const tld = host.split('.').pop().toLowerCase()
    return NOT_TLDS.has(tld) ? null : [normalizeHost(host), host]
  }, domains)
  // A string shaped like an IBAN counts if it is valid, or if the message calls it an IBAN:
  // an invalid one can't be official, so verify() reports it (isValidIban tells it apart).
  // Without the word, an invalid one is ignored: it's probably a code or a reference.
  text = take(text, IBAN_RE, (_, word, raw) => {
    const iban = normalizeIban(raw)
    return word || isValidIban(iban) ? [iban, raw] : null
  }, ibans)
  take(text, PHONE_RE, (raw) => [normalizePhone(raw), raw], phones)

  const all = [senders, links, domains, emails, phones, ibans, addresses]
  return {
    senders: [...senders.keys()],
    links: [...links.keys()],
    domains: [...domains.keys()],
    emails: [...emails.keys()],
    phones: [...phones.keys()],
    ibans: [...ibans.keys()],
    addresses: [...addresses.keys()],
    written: Object.fromEntries(all.flatMap((m) => [...m])),
    asks: findAsks(message),
  }
}
