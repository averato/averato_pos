// Staff sign in with a PIN (4 to 8 digits), kept only as a scrypt hash. Sessions live in memory: a restart signs
// everyone out, and a screen left alone locks itself.
import crypto from 'node:crypto'

export function hashPin(pin) {
  const salt = crypto.randomBytes(16)
  return `scrypt:${salt.toString('hex')}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`
}

export function pinMatches(pin, stored) {
  const [, salt, hash] = String(stored).split(':')
  if (!salt || !hash) return false
  const got = crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32)
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'))
}

export const goodPin = (p) => /^\d{4,8}$/.test(String(p ?? ''))

export class Sessions {
  constructor(idleMs = 15 * 60 * 1000) { this.idleMs = idleMs; this.map = new Map() }
  open(staffId) {
    const token = crypto.randomBytes(24).toString('base64url')
    this.map.set(token, { staffId, last: Date.now() })
    return token
  }
  get(token) {
    const s = token && this.map.get(token)
    if (!s) return null
    if (Date.now() - s.last > this.idleMs) { this.map.delete(token); return null }
    s.last = Date.now()
    return s
  }
  close(token) { this.map.delete(token) }
  closeStaff(staffId) { for (const [t, s] of this.map) if (s.staffId === staffId) this.map.delete(t) }
}

// Five wrong PINs from one address lock it out for a minute, then doubling up to 15 minutes.
export class Throttle {
  constructor() { this.map = new Map() }
  blocked(ip) { const e = this.map.get(ip); return e && e.until > Date.now() ? Math.ceil((e.until - Date.now()) / 1000) : 0 }
  fail(ip) {
    const e = this.map.get(ip) || { n: 0, until: 0, lock: 30_000 }
    e.n++
    if (e.n >= 5) { e.lock = Math.min(e.lock * 2, 15 * 60_000); e.until = Date.now() + e.lock; e.n = 0 }
    this.map.set(ip, e)
  }
  ok(ip) { this.map.delete(ip) }
}
