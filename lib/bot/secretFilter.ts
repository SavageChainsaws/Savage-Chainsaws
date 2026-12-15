// Rejects bot-writable text (a request's title/body, a comment) that looks
// like it contains a secret, token, or sensitive personal-data pattern,
// before it's ever stored - see docs/bot-api.md's "Secret filter" section
// (Bot Request Inbox spec, safety rule #3: "No secrets or tokens in
// request bodies or comments"). This is a denylist of recognizable
// SHAPES, not a guarantee nothing secret-shaped can ever get through -
// belt-and-suspenders alongside "never paste a real secret into a bot
// request" as the actual rule bots are told to follow (docs/bot-api.md).
// The match `kind` is safe to log; the matched text itself never is - see
// deniedError()/logBotAction() calls at every call site, which only ever
// pass `kind`, never the original string.

export type SecretCheckResult = { found: true; kind: string } | { found: false }

const PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: 'authorization_header', re: /\bauthorization\s*:\s*bearer\b/i },
  { kind: 'bearer_token', re: /\bbearer\s+[A-Za-z0-9._\-+/=]{8,}/i },
  { kind: 'stripe_secret_key', re: /\bsk_(live|test)_[A-Za-z0-9]{10,}/ },
  { kind: 'stripe_restricted_key', re: /\brk_(live|test)_[A-Za-z0-9]{10,}/ },
  // Three base64url segments separated by dots, the first starting with
  // the near-universal `eyJ` (base64 of `{"`) - covers a Supabase/JWT-
  // shaped token without needing to actually decode it.
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { kind: 'supabase_key', re: /\bsb_(publishable|secret)_[A-Za-z0-9_-]{10,}/ },
  { kind: 'our_bot_token', re: /\b(?:appbot|finbot|unitbot|stem)_[A-Za-z0-9_-]{10,}/i },
  { kind: 'bot_api_key_reference', re: /\bBOT_API_KEY\s*[:=]\s*\S+/i },
  { kind: 'savage_bot_token_reference', re: /\bSAVAGE_BOT_TOKEN\s*[:=]\s*\S+/i },
  { kind: 'private_key_block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { kind: 'ssn', re: /\b\d{3}-\d{2}-\d{4}\b/ },
]

// A bare 13-19 digit run is common, legitimate text in this app (invoice
// numbers, phone numbers, Stripe/Square ids) - flagging every long digit
// string would make the filter useless. Only a run that ALSO passes the
// Luhn check (the same validity check every real card number satisfies)
// counts as a likely card number; a random digit string of the same
// length passes Luhn only about 1 time in 10, which is an acceptable
// false-positive rate for a hard safety filter whose failure mode is "an
// extra glance, remove it and resend," not "a blocked legitimate request."
function luhnValid(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i])
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

function containsLikelyCardNumber(text: string): boolean {
  const candidates = text.match(/\b(?:\d[ -]?){13,19}\b/g) || []
  return candidates.some(candidate => {
    const digits = candidate.replace(/[ -]/g, '')
    return digits.length >= 13 && digits.length <= 19 && luhnValid(digits)
  })
}

export function checkForSecrets(text: string): SecretCheckResult {
  for (const { kind, re } of PATTERNS) {
    if (re.test(text)) return { found: true, kind }
  }
  if (containsLikelyCardNumber(text)) return { found: true, kind: 'card_number' }
  return { found: false }
}

// Checks several fields at once (e.g. title + body) and returns the first
// match found, skipping any null/empty field - every bot-write route in
// the inbox calls this on every text field before anything is stored.
export function findSecretInAny(...texts: (string | null | undefined)[]): SecretCheckResult {
  for (const text of texts) {
    if (!text) continue
    const result = checkForSecrets(text)
    if (result.found) return result
  }
  return { found: false }
}

export const SECRET_DETECTED_MESSAGE = 'possible secret detected, remove it and resend'
