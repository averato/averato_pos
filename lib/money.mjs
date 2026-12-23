// Amounts are µAVER (1 AVER = 1 000 000 µAVER = 1 kWh), kept as BigInt and sent to the Ledger as strings.

export const MICRO = 1_000_000n

// "3.2" or "3,20" → 3200000n; up to 6 decimals; refuses anything else (and negatives).
export function parseAver(s) {
  const m = /^\s*(\d{1,9})(?:[.,](\d{1,6}))?\s*$/.exec(String(s ?? ''))
  if (!m) return null
  return BigInt(m[1]) * MICRO + BigInt((m[2] || '').padEnd(6, '0') || '0')
}

// 3200000n → "3.20": always two decimals, more only when they are not zero.
export function fmtAver(u) {
  const v = BigInt(u)
  const neg = v < 0n, a = neg ? -v : v
  let frac = String(a % MICRO).padStart(6, '0').replace(/0+$/, '')
  if (frac.length < 2) frac = frac.padEnd(2, '0')
  return (neg ? '-' : '') + String(a / MICRO) + '.' + frac
}
