import { derive, RATE_UNITS, statedDecimals } from './derive.js'
import { measurementShape } from './scan.js'
import type { Assertion, Derived, Ir, Leak, Metric } from './types.js'

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/**
 * A stored derived value must be correctly rounded to its own precision: writing 0.15
 * for a computed 0.155 is a mismatch, writing 0.155 for 0.15517 is fine. This is what
 * caught a rounding error in the first real document this schema was tested against.
 */
function roundsTo(m: Metric, computed: number): boolean {
  return Math.abs((m.value as number) - computed) < 0.5 * 10 ** -statedDecimals(m)
}

function describe(d: Derived, computed: number): string {
  if (d.op === 'sum') return `its parts sum to ${computed}`
  if (d.op === 'avg') return `its parts average to ${computed}`
  if (d.op === 'pct_change') return `${d.before} → ${d.after} computes to ${computed.toFixed(4)}`
  return `${d.a} ${d.op === 'ratio' ? '/' : '−'} ${d.b} computes to ${computed.toFixed(4)}`
}

export function parseIr(raw: unknown): { ir?: Ir; leaks: Leak[] } {
  const leaks: Leak[] = []
  const root = (raw ?? {}) as Record<string, unknown>

  const identifiers: Record<string, string> = {}
  // an identifier names a thing (version, flag, unit id); a value shaped like a
  // measurement — or a bare number, which nobody can tell from one — is a number smuggled
  // past the receipt requirement through the id door
  for (const [k, v] of Object.entries((root['identifiers'] as object) ?? {})) {
    identifiers[k] = String(v)
    if (measurementShape(identifiers[k]) || /%p?$/.test(identifiers[k].trim())) {
      leaks.push({
        severity: 'error',
        rule: 'identifier-measurement',
        message: `identifier "${k}" is "${identifiers[k]}" — that is a measurement, not a name`,
        detail: 'Move it to metrics with a source. If it really is a name, spell out what it names: "v3.2", "build 4512".',
      })
    }
  }

  const metrics = (root['metrics'] as Record<string, Metric>) ?? {}
  if (Object.keys(metrics).length === 0) {
    leaks.push({
      severity: 'error',
      rule: 'empty-ir',
      message: 'The IR declares no metrics',
      detail: 'A report with nothing grounded is not a watertight report.',
    })
    return { leaks }
  }

  for (const [key, m] of Object.entries(metrics)) {
    if (!m || typeof m !== 'object') {
      leaks.push({ severity: 'error', rule: 'missing-field', message: `metric "${key}" is not an object` })
      continue
    }
    const valueOk =
      isFiniteNumber(m.value) ||
      (Array.isArray(m.value) && m.value.length === 2 && m.value.every(isFiniteNumber))
    if (!valueOk) {
      leaks.push({ severity: 'error', rule: 'missing-field', message: `metric "${key}" has no usable numeric value` })
      continue
    }
    if (typeof m.unit !== 'string' || m.unit.length === 0) {
      leaks.push({ severity: 'error', rule: 'missing-field', message: `metric "${key}" has no unit` })
    }
    if (RATE_UNITS.has(m.unit) && !isText(m.definition)) {
      leaks.push({
        severity: 'error',
        rule: 'definition-required',
        message: `metric "${key}" is a ${m.unit} without a definition`,
        detail: 'Ratios mislead without their aggregation basis — a fill rate above 100% is either a bug or a definition, and the reader must be told which.',
      })
    }

    if (m.derived?.op === 'pct_change' && m.unit === 'ratio-point') {
      leaks.push({
        severity: 'warn',
        rule: 'unit-mismatch',
        message: `metric "${key}" is a relative change in ratio-point — it would read as percentage points`,
        detail: 'Use unit "ratio" for a pct_change; ratio-point is for the diff of two ratios.',
      })
    }

    if (m.derived) {
      if (Array.isArray(m.value)) {
        leaks.push({ severity: 'error', rule: 'bad-derived', message: `metric "${key}": a range cannot be derived` })
        continue
      }
      const result = derive(m, metrics)
      if ('problems' in result) {
        for (const problem of result.problems) {
          leaks.push({
            severity: 'error',
            rule: 'bad-derived',
            message: `metric "${key}": ${problem}`,
            detail: 'A derivation the compiler cannot recompute cannot hold water.',
          })
        }
      } else if (!roundsTo(m, result.value)) {
        leaks.push({
          severity: 'error',
          rule: 'derived-mismatch',
          message: `metric "${key}" is ${m.value}, but ${describe(m.derived, result.value)}`,
          detail: 'A derived value must be correctly rounded to its own precision.',
        })
      }
    } else {
      // a measured value must say where it came from and when — null, "" and {} say nothing
      if (!isText(m.source?.type)) {
        leaks.push({
          severity: 'error',
          rule: 'missing-field',
          message: `metric "${key}" has no ${m.source ? 'usable source' : 'source'}`,
          detail: 'A source is an object with at least a type: { "type": "sql", "query": "…" }.',
        })
      }
      for (const field of ['window', 'fetched_at'] as const) {
        if (!isText(m[field])) {
          leaks.push({ severity: 'error', rule: 'missing-field', message: `metric "${key}" has no ${field}` })
        }
      }
    }
  }

  // assertions: the comparisons conclusions rest on, judged on every compile.
  // Malformed input is a leak, never a crash — the derived.of lesson applies here too.
  const OPS = { lt: (a: number, b: number) => a < b, lte: (a: number, b: number) => a <= b, gt: (a: number, b: number) => a > b, gte: (a: number, b: number) => a >= b } as const
  const assertions: Record<string, Assertion> = {}
  for (const [key, raw] of Object.entries((root['assertions'] as object) ?? {})) {
    if (metrics[key]) {
      leaks.push({ severity: 'error', rule: 'duplicate-key', message: `"${key}" is both a metric and an assertion — one namespace, one meaning` })
      continue
    }
    const a = raw as Partial<Assertion> | null
    const validOperand = (v: unknown): v is number | string =>
      (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string'
    if (!a || typeof a !== 'object' || typeof a.op !== 'string' || !validOperand(a.a) || !validOperand(a.b)) {
      // null, booleans, objects — a guard that only checks undefined lets a serialisation
      // slip silently disarm the very device meant to guard the conclusion
      leaks.push({ severity: 'error', rule: 'bad-assertion', message: `assertion "${key}" needs op, and operands that are numbers or metric keys` })
      continue
    }
    if (!(a.op in OPS)) {
      leaks.push({ severity: 'error', rule: 'bad-assertion', message: `assertion "${key}" has unknown op "${a.op}" — supported: lt, lte, gt, gte` })
      continue
    }
    const operand = (v: number | string, side: string): number | undefined => {
      if (typeof v === 'number' && Number.isFinite(v)) return v
      if (typeof v !== 'string') return undefined
      const accessor = /^([\w-]+)\.(lo|hi)$/.exec(v)
      if (accessor) {
        const m = metrics[accessor[1]]
        if (!m || !Array.isArray(m.value)) {
          leaks.push({ severity: 'error', rule: 'bad-assertion', message: `assertion "${key}": ${side} "${v}" needs "${accessor[1]}" to be a range metric` })
          return undefined
        }
        return accessor[2] === 'lo' ? m.value[0] : m.value[1]
      }
      const m = metrics[v]
      if (!m) {
        leaks.push({ severity: 'error', rule: 'bad-assertion', message: `assertion "${key}": ${side} "${v}" is not a metric` })
        return undefined
      }
      if (Array.isArray(m.value)) {
        // no magic default — the author says which end of the range they mean
        leaks.push({ severity: 'error', rule: 'bad-assertion', message: `assertion "${key}": "${v}" is a range — say ${v}.lo or ${v}.hi` })
        return undefined
      }
      return m.value
    }
    const left = operand(a.a, 'a')
    const right = operand(a.b, 'b')
    if (left === undefined || right === undefined) continue
    assertions[key] = a as Assertion
    if (!OPS[a.op as keyof typeof OPS](left, right)) {
      leaks.push({
        severity: 'error',
        rule: 'assertion-failed',
        message: `assertion "${key}" does not hold: ${left.toLocaleString()} ${a.op} ${right.toLocaleString()} is false`,
        detail: 'The numbers no longer support this conclusion — rewrite it, or fix the inputs.',
      })
    }
  }

  return { ir: { identifiers, metrics, assertions }, leaks }
}
