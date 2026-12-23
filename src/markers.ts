/** The marker grammar, in one place — the scanner, the header count and the renders must agree on it. */
export const METRIC_REF = /\{\{m:([\w-]+)\}\}/g
export const ID_REF = /\{\{id:([\w-]+)\}\}/g
export const RAW = /\{\{raw:([^}]*)\}\}/g
export const CLAIM = /\{\{claim:([^|}]*)\|\s*evidence:([^}]*)\}\}/g
/** A claim with no evidence clause — recognised so it can be reported as such */
export const BARE_CLAIM = /\{\{claim:([^|}]*)\}\}/g

export const FENCE = /```[\s\S]*?```/g
export const INLINE_CODE = /`[^`\n]*`/g

export const evidenceKeys = (evidence: string): string[] =>
  evidence.split(',').map((k) => k.trim()).filter(Boolean)
