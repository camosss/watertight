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
