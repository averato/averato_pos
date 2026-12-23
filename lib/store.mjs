// The till's own files, in DATA_DIR: settings.json (shop, staff, products) and sales/<day>.json (one file per day).
// Every write goes to a temporary file first and is renamed over the old one, so a power cut leaves either the old
// or the new file, never half of one.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export class Store {
  constructor(dir) {
    this.dir = dir
    fs.mkdirSync(path.join(dir, 'sales'), { recursive: true, mode: 0o700 })
    this.settings = this.#read('settings.json', {
      shop_name: '', receipt_lines: [], lang: 'bg', expires_in: 300, next_sale: 1,
      display_token: crypto.randomBytes(16).toString('hex'), staff: [], products: [], closed_days: [],
    })
    this.days = new Map()
  }

  #read(rel, dflt) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, rel), 'utf8')) } catch (e) {
      if (e.code === 'ENOENT') return dflt
      throw e
    }
  }

  #write(rel, value) {
    const f = path.join(this.dir, rel), tmp = `${f}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 })
    fs.renameSync(tmp, f)
  }

  saveSettings() { this.#write('settings.json', this.settings) }

  sales(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return []
    if (!this.days.has(day)) this.days.set(day, this.#read(`sales/${day}.json`, []))
    return this.days.get(day)
  }

  saveDay(day) { this.#write(`sales/${day}.json`, this.sales(day)) }

  nextSaleNo() {
    const n = this.settings.next_sale++
    this.saveSettings()
    return n
  }
}

// The till's local day (Europe/Sofia unless TZ says otherwise), as YYYY-MM-DD.
export function today(d = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: process.env.TZ || 'Europe/Sofia' }).format(d)
  return p
}
