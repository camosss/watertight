import type { Metric } from './types.js'

/** Rates are fractions rendered as percentages — their precision counts from the whole percent */
export const RATE_UNITS = new Set(['ratio', 'ratio-point'])

function decimals(n: number): number {
  const s = String(n)
  const e = s.indexOf('e')
  if (e !== -1) {
    // 1e-7 has 7 decimals, 1.5e-7 has 8 — exponential notation must not disarm the precision check
    const exp = Number(s.slice(e + 1))
    const mantissa = s.slice(0, e)
    const dot = mantissa.indexOf('.')
    return Math.max(0, (dot === -1 ? 0 : mantissa.length - dot - 1) - exp)
  }
  const dot = s.indexOf('.')
  return dot === -1 ? 0 : s.length - dot - 1
}

/**
 * How many decimals the author vouched for. Two cases cannot be read off the digits: a
 * rate stored as 0 or 0.5 would tolerate being off by tens of points, and a zero has no
 * significant digits at all — both are held to two decimals at least.
 */
export function statedDecimals(m: Metric): number {
  const stored = decimals(m.value as number)
  const coarse = RATE_UNITS.has(m.unit) || m.derived?.op === 'pct_change' || m.value === 0
  return Math.min(100, coarse ? Math.max(2, stored) : stored)
}

export type Derivation = { value: number } | { problems: string[] }

/** The single place a derivation is computed — the compile check and refresh cannot disagree on it. */
export function derive(m: Metric, metrics: Record<string, Metric>): Derivation {
  const d = m.derived!
  const scalar = (v: number | string): number | undefined => {
    if (typeof v === 'number') return v
    const value = metrics[v]?.value
    return typeof value === 'number' ? value : undefined
  }
  if (d.op === 'sum' || d.op === 'avg') {
    if (!Array.isArray(d.of) || d.of.length === 0) return { problems: [`${d.op} needs a non-empty "of" array of metric keys`] }
    const parts = d.of.map((ref) => metrics[ref]?.value)
    const problems = d.of
      .filter((_, i) => typeof parts[i] !== 'number')
      .map((ref) => `${d.op} reads unknown or non-scalar metric "${ref}"`)
    if (problems.length > 0) return { problems }
    const total = (parts as number[]).reduce((acc, v) => acc + v, 0)
    return { value: d.op === 'avg' ? total / parts.length : total }
  }
  if (d.op === 'pct_change') {
    const before = scalar(d.before)
    const after = scalar(d.after)
    if (before === undefined || after === undefined || before === 0) {
      return { problems: [`pct_change endpoints must be numbers or scalar metric keys, from a non-zero start (got ${d.before} → ${d.after})`] }
    }
    return { value: (after - before) / before }
  }
  if (d.op === 'ratio' || d.op === 'diff') {
    const a = scalar(d.a)
    const b = scalar(d.b)
    if (a === undefined || b === undefined || (d.op === 'ratio' && b === 0)) {
      return { problems: [`${d.op} operands must be numbers or scalar metric keys, and a ratio needs a non-zero b (got ${d.a}, ${d.b})`] }
    }
    return { value: d.op === 'ratio' ? a / b : a - b }
  }
  // an op the verifier cannot recompute must never pass as verified
  return { problems: [`unknown derived op "${(d as { op: string }).op}" — supported: sum, avg, pct_change, ratio, diff`] }
}
