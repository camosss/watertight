import type { Leak } from './types.js'

/** Same-length whitespace, newlines kept — stripping must not move anything */
const blank = (s: string): string => s.replace(/[^\n]/g, ' ')

const lineAt = (text: string, index: number): number =>
  text.slice(0, index).split('\n').length

/** Code shows syntax, it does not state facts — refs and numbers inside it are exempt */
export const blankCode = (report: string): string =>
  report.replace(/```[\s\S]*?```/g, blank).replace(/`[^`\n]*`/g, blank)

const CURRENCY = 'USD|EUR|GBP|JPY|KRW|CNY|RMB|HKD|TWD|SGD|AUD|CAD|NZD|CHF|INR|IDR|THB|VND|MYR|BRL|MXN|SEK|NOK|DKK|PLN'
const CURRENCY_PREFIXED = new RegExp(`^(${CURRENCY})\\d`, 'i')
// x3 is a multiplier, but these are names that happen to share its shape
const MULTIPLIER = /^x(?!(?:32|64|86|264|265|509)$)\d+(\.\d+)?$/i

/** Q3, v6.109.0, iOS15 are names; USD1500, x3 and up15% are measurements glued to a word */
function isName(token: string, next: string): boolean {
  const bare = token.replace(/[.\-]+$/, '')
  return next !== '%' && !CURRENCY_PREFIXED.test(bare) && !MULTIPLIER.test(bare)
}

/** Blank the names — an HTML entity (&#x31;) is not one, it renders as its character */
const blankNames = (text: string): string =>
  text.replace(/(?<!&#)(?<![A-Za-z0-9가-힣])[A-Za-z]+\d[\w.\-]*/g, (token, at: number, all: string) =>
    isName(token, all[at + token.length]) ? blank(token) : token)

const PLAIN_NUMBER = /^\d+(\.\d+)?$/
const QUANTITY = new RegExp(
  `^[+\\-−±~≈]?\\s*(?:(?:${CURRENCY}|[$€£¥₩])\\s*)?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?`
    + `\\s*(?:%p?|percent|percentage points?|pp|퍼센트|원|건|명|회|배|x|${CURRENCY})?$`,
  'i',
)

/**
 * What a standalone string is when a reader sees nothing else around it: a quantity
 * carries a unit, a sign or separators; a plain number could still be a code or an id.
 */
export function measurementShape(text: string): 'quantity' | 'plain' | undefined {
  const t = text.trim()
  if (PLAIN_NUMBER.test(t)) return 'plain'
  return QUANTITY.test(t) || MULTIPLIER.test(t) ? 'quantity' : undefined
}

/**
 * Blank the markers of real ordered lists only. A hard-wrapped sentence can put "1500. "
 * at the start of a line, so a marker counts when it opens a list (first in its block and
 * numbered from the start, or followed by its successor) or continues one.
 */
function blankListMarkers(report: string): string {
  const lines = report.split('\n')
  const parsed = lines.map((line) => {
    const m = /^(\s*)(\d{1,9})\.(?=\s|$)/.exec(line)
    return m ? { indent: m[1].length, n: Number(m[2]), length: m[0].length } : undefined
  })
  const isBlank = (i: number) => i < 0 || lines[i].trim() === ''
  const startsBlock = (i: number) => isBlank(i - 1) || /^#{1,6} /.test(lines[i - 1])
  const follows = (n: number, previous: number) => n === previous + 1 || (n === previous && n <= 1)
  const hasSuccessor = (i: number): boolean => {
    const { indent, n } = parsed[i]!
    for (let j = i + 1; j < lines.length; j++) {
      const next = parsed[j]
      if (next?.indent === indent) return follows(next.n, n)
      // unindented text after a blank line is a new paragraph — the list is over
      if (!isBlank(j) && isBlank(j - 1) && !/^\s/.test(lines[j])) return false
    }
    return false
  }

  const open = new Map<number, number>() // indent → last number of the list open there
  let inList = false
  return lines
    .map((line, i) => {
      if (isBlank(i)) return line
      const first = startsBlock(i)
      if (first) inList = open.size > 0 && /^\s/.test(line)
      const marker = parsed[i]
      if (!marker) return line
      const { indent, n, length } = marker
      const previous = open.get(indent)
      const continues = previous !== undefined && follows(n, previous) && (first || inList)
      const nested = inList && !open.has(indent) && [...open.keys()].some((k) => k < indent)
      const opens = n <= 1 ? first || nested || hasSuccessor(i) : first && hasSuccessor(i)
      if (!continues && !opens) return line
      for (const k of open.keys()) if (k > indent) open.delete(k)
      open.set(indent, n)
      inList = true
      return blank(line.slice(0, length)) + line.slice(length)
    })
    .join('\n')
}

const FENCE = /```[\s\S]*?```/g
const INLINE_CODE = /`[^`\n]*`/g

/** The prose that remains once every non-statement region is blanked in place. */
function strippedProse(report: string): string {
  // list markers go first: once a reference is blanked, the text after it looks like a line start
  const prose = blankListMarkers(report.replace(FENCE, blank))
    .replace(/\{\{(m|id):[\w-]+\}\}/g, blank)
    // a claim's prose stays scanned — only its syntax is blanked, so a number
    // smuggled into claim text is still a leak, at its true position
    .replace(/\{\{claim:([^|}]*)\|[^}]*\}\}/g, (whole, text: string) => {
      const start = whole.indexOf(text)
      return blank(whole.slice(0, start)) + text + blank(whole.slice(start + text.length))
    })
    .replace(/\{\{raw:[^}]*\}\}/g, blank)     // explicit, greppable escape hatch
    .replace(INLINE_CODE, blank)               // syntax — scanCodeNumbers reads the measurements out of it
    .replace(/\]\([^)\s]*\)/g, blank)          // markdown link targets — URLs locate, they do not measure
    .replace(/https?:\/\/\S+/g, blank)         // bare URLs, same reason
    .replace(/\d{4}-\d{2}-\d{2}/g, blank)      // ISO dates locate, they do not measure
  return blankNames(prose).replace(/^#{1,6} +(\d{1,2}\.(?=\s))?/gm, blank) // heading markers and section numbers only — heading TEXT is scanned, people summarise numbers there
}

// \p{Nd} covers full-width and other scripts' digits; the ranges are the vulgar fractions
const NUMBER = /[\p{Nd}¼-¾⅐-⅞][\p{Nd}¼-¾⅐-⅞,.]*\s*([%％٪]p?|[가-힣]{1,2})?/gu

/**
 * Find numbers in the narrative that are not bound to the IR. These are the leaks the
 * tool exists to catch: a typed, transcribed, or hallucinated figure reads exactly like
 * a real one, so none are allowed outside a reference.
 */
export function scanNakedNumbers(report: string): Leak[] {
  const stripped = strippedProse(report)
  const leaks: Leak[] = []
  for (const m of stripped.matchAll(NUMBER)) {
    const token = m[0].trim().replace(/[.,]+$/, '')
    if (!token) continue
    leaks.push({
      severity: 'error',
      rule: 'naked-number',
      line: lineAt(stripped, m.index),
      message: `"${token}" appears in the narrative without a receipt`,
      detail: 'Bind it to the IR as {{m:…}} or {{id:…}}, or mark deliberate prose as {{raw:…}}.',
    })
  }
  return leaks
}

/** A unit is printed right after its value, so a figure hidden in one is a figure in the narrative. */
export function scanUnit(key: string, unit: string): Leak[] {
  // "per 1,000 sessions" states the base of a rate — that names the unit, it measures nothing
  const text = blankNames(unit.replace(/(\bper|\/)\s*\d[\d,]*(?![\d,.]*\s*%)/gi, blank))
  return [...text.matchAll(NUMBER)].map((m) => ({
    severity: 'error',
    rule: 'naked-number',
    message: `"${m[0].trim()}" sits in the unit of metric "${key}" without a receipt`,
    detail: 'A unit names what is counted. Give the figure its own metric and reference it.',
  }))
}

/**
 * Inline code is exempt as syntax, but backticks do not change what a reader sees: a span
 * that is nothing but a quantity is a leak. A plain number may be a status code and a
 * percentage inside a longer span may be CSS, so those only warn.
 */
export function scanCodeNumbers(report: string): Leak[] {
  const text = report.replace(FENCE, blank).replace(/\{\{raw:[^}]*\}\}/g, blank)
  const leaks: Leak[] = []
  for (const m of text.matchAll(INLINE_CODE)) {
    const code = m[0].slice(1, -1).trim()
    const shape = measurementShape(code)
    if (!shape && !/\d\s*%/.test(code)) continue
    leaks.push({
      severity: shape === 'quantity' ? 'error' : 'warn',
      rule: 'naked-number',
      line: lineAt(text, m.index),
      message: `"${code}" sits in inline code without a receipt`,
      detail: 'If it measures something, bind it as {{m:…}}; if it is a literal such as a status code, mark it {{raw:…}}.',
    })
  }
  return leaks
}

/** Every reference in the narrative must resolve; a dangling one is authoring drift. */
export function scanRefs(
  rawReport: string,
  metricKeys: Set<string>,
  idKeys: Set<string>,
  assertionKeys: Set<string> = new Set(),
): Leak[] {
  const leaks: Leak[] = []
  const report = blankCode(rawReport)
  for (const m of report.matchAll(/\{\{claim:([^|}]*)\|\s*evidence:([^}]*)\}\}/g)) {
    const [, text, evidence] = m
    const line = lineAt(report, m.index)
    const keys = evidence.split(',').map((k) => k.trim()).filter(Boolean)
    if (keys.length === 0) {
      leaks.push({
        severity: 'error',
        rule: 'claim-without-evidence',
        line,
        message: `claim "${text.trim()}" names no evidence`,
        detail: 'A conclusion must point at the metrics it rests on. Whether they support it stays a human judgement — but they must be attached.',
      })
    }
    for (const key of keys) {
      if (!metricKeys.has(key) && !assertionKeys.has(key)) {
        leaks.push({ severity: 'error', rule: 'unknown-ref', line, message: `claim "${text.trim()}" cites unknown metric "${key}"` })
      }
    }
  }
  // a claim marker missing its evidence clause entirely is malformed, not exempt
  for (const m of report.matchAll(/\{\{claim:([^|}]*)\}\}/g)) {
    leaks.push({
      severity: 'error',
      rule: 'claim-without-evidence',
      line: lineAt(report, m.index),
      message: `claim "${m[1].trim()}" names no evidence`,
      detail: 'Write it as {{claim: … | evidence: metric_key}}.',
    })
  }
  for (const m of report.matchAll(/\{\{m:([\w-]+)\}\}/g)) {
    if (!metricKeys.has(m[1])) {
      leaks.push({ severity: 'error', rule: 'unknown-ref', line: lineAt(report, m.index), message: `{{m:${m[1]}}} is not in the IR` })
    }
  }
  for (const m of report.matchAll(/\{\{id:([\w-]+)\}\}/g)) {
    if (!idKeys.has(m[1])) {
      leaks.push({ severity: 'error', rule: 'unknown-ref', line: lineAt(report, m.index), message: `{{id:${m[1]}}} is not in the IR` })
    }
  }
  return leaks
}

/**
 * Anything still shaped like a marker after every recognised form is removed was a typo —
 * and a typo'd marker must be a leak, or it renders verbatim and its number sails through.
 */
export function scanMarkers(rawReport: string): Leak[] {
  const known = blankCode(rawReport)
    .replace(/\{\{(m|id):[\w-]+\}\}/g, blank)
    .replace(/\{\{raw:[^}]*\}\}/g, blank)
    .replace(/\{\{claim:[^|}]*\|\s*evidence:[^}]*\}\}/g, blank)
    .replace(/\{\{claim:[^|}]*\}\}/g, blank) // no-pipe form is already claim-without-evidence
  const leaks: Leak[] = []
  for (const m of known.matchAll(/\{\{[^}]*\}\}?/g)) {
    leaks.push({
      severity: 'error',
      rule: 'malformed-marker',
      line: lineAt(known, m.index),
      message: `"${m[0]}" is not a recognised marker`,
      detail: 'Valid forms: {{m:key}}, {{id:key}}, {{raw:…}}, {{claim: text | evidence: keys}}.',
    })
  }
  return leaks
}

// Quantity words in Korean and English. Narrow on purpose: a false positive on a
// compound word costs more trust than a missed figure of speech, so the boundaries
// below exclude longer words that merely contain a counter. Longest alternatives
// come first. The Korean "one time" form is excluded — it reads as rhetoric far more
// often than as a count — while "two times" and "several times" stay in.
const WORDED_KO_COUNTED = /(?<![가-힣])((두|세|네|다섯|여섯|일곱|여덟|아홉|열|몇)\s?(배|건|명|번|곳|개)|한\s?(배|건|명|곳|개))(?![가-힣])/g
const WORDED_KO_STANDALONE = /(?<![가-힣])(절반|과반|대다수|수십만|수백만|수천만|수억|수십|수백|수천|수만)(\s?(배|건|명|번|곳|개|원|회))?(?![가-힣])/g
const WORDED_EN = /\b(doubled?|tripled?|halved)(?![\w-])|\b(half of|a million|millions of|thousands of|dozens of)\b/gi

/** Quantities written in words — the digit scanner cannot see them, but a reader does. */
export function scanWordedNumbers(report: string): Leak[] {
  const stripped = strippedProse(report)
  const leaks: Leak[] = []
  for (const re of [WORDED_KO_COUNTED, WORDED_KO_STANDALONE, WORDED_EN]) {
    for (const m of stripped.matchAll(re)) {
      leaks.push({
        severity: 'warn',
        rule: 'worded-number',
        line: lineAt(stripped, m.index),
        message: `"${m[0].trim()}" is a quantity in words — no receipt can bind to it`,
        detail: 'If it has a basis, state it as {{m:…}} or a derived metric; if it is rhetoric, mark it {{raw:…}}.',
      })
    }
  }
  return leaks.sort((x, y) => (x.line ?? 0) - (y.line ?? 0))
}
