// Averato POS: a shop's till that takes AVER (docs/MERCHANT_CHECKOUT.md). It runs on the till itself (a mini PC, a
// tablet with Node, or a small server in the shop), holds the shop's merchant key, and serves two screens:
//   /          the staff screen: products, the basket, "Charge", the QR code, "Paid", receipts, the day's sales;
//   /display   the customer's screen (a second monitor or tablet): the basket, the QR code to scan, "Paid".
// A sale is paid only when the Ledger says its payment request is paid (final on Averato Chain), never because a
// customer shows a phone. There is no fee; the AVER goes straight to the shop's account. Refunds are not done here:
// the company's owner or operator makes them, signed by the company's wallet (§6).
//
//   LEDGER_URL=https://test-city.averato.com/api/merchant  MERCHANT_KEY_FILE=./merchant-key  \
//   PAY_PAGE=https://test-city.averato.com/pay  DATA_DIR=./data  node server.mjs
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import QRCode from 'qrcode'
import { Store, today } from './lib/store.mjs'
import { Ledger } from './lib/ledger.mjs'
import { Sessions, Throttle, hashPin, pinMatches, goodPin } from './lib/auth.mjs'
import { parseAver, fmtAver } from './lib/money.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAX_ITEMS = 20                       // the Ledger shows up to 20 items to the customer
const MAX_LINES = 60                       // a basket may have more lines; the request then carries a summary

export function createPos(opts) {
  const { ledger, store, payPage, pollMs = 2000, network = 'test city', log = console.log } = opts
  const sessions = new Sessions(opts.idleMs)
  const throttle = new Throttle()
  const S = store.settings
  const listeners = { staff: new Set(), display: new Set() }
  let display = { state: 'idle' }
  let ledgerOk = { ok: true }

  // ---------- helpers ----------
  const staffOf = (id) => S.staff.find((s) => s.id === id)
  const publicStaff = (s) => s && { id: s.id, name: s.name, role: s.role }
  const productOf = (id) => S.products.find((p) => p.id === id)
  const findSale = (day, no) => store.sales(day).find((s) => s.no === Number(no))

  function saleView(s) {
    return { ...s, total_aver: fmtAver(s.total), lines: s.lines.map((l) => ({ ...l, unit_aver: fmtAver(l.unit), sum_aver: fmtAver(BigInt(l.unit) * BigInt(l.qty)) })) }
  }

  function push(kind, ev) {
    const data = `data: ${JSON.stringify(ev)}\n\n`
    for (const res of listeners[kind]) res.write(data)
  }

  function setDisplay(d) {
    display = { ...d, shop: S.shop_name, network }
    push('display', display)
  }

  async function qrSvg(text) {
    return QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 })
  }

  // ---------- the basket → a sale ----------
  // Prices come from the products list on this server, never from the browser; an "other amount" line carries the
  // amount the cashier typed, and its name.
  function priceLines(lines) {
    if (!Array.isArray(lines) || lines.length === 0) throw bad('empty_basket')
    if (lines.length > MAX_LINES) throw bad('too_many_lines')
    const out = []
    for (const l of lines) {
      const qty = Number(l.qty)
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw bad('bad_quantity')
      if (l.product_id) {
        const p = productOf(l.product_id)
        if (!p || p.hidden) throw bad('no_such_product')
        out.push({ product_id: p.id, name: p.name, unit: p.price, qty })
      } else {
        const unit = parseAver(l.amount)
        const name = String(l.name || '').trim().slice(0, 60)
        if (unit === null || unit <= 0n) throw bad('bad_amount')
        out.push({ product_id: null, name: name || 'Other', unit: String(unit), qty })
      }
    }
    return out
  }

  function ledgerItems(lines) {
    if (lines.length <= MAX_ITEMS) return lines.map((l) => ({ name: l.name, quantity: l.qty }))
    const head = lines.slice(0, MAX_ITEMS - 1).map((l) => ({ name: l.name, quantity: l.qty }))
    const rest = lines.slice(MAX_ITEMS - 1).reduce((n, l) => n + l.qty, 0)
    return [...head, { name: `+ ${lines.length - MAX_ITEMS + 1} more`, quantity: rest }]
  }

  async function requestFor(sale) {
    // The same idempotency key for the same attempt: a retry after a lost answer finds the same request.
    sale.idem ||= crypto.randomUUID()
    const r = await ledger.createRequest({
      amount: sale.total, purpose: `${S.shop_name || 'Shop'} · № ${sale.no}`.slice(0, 200), ref: `${sale.day}/${sale.no}`,
      items: ledgerItems(sale.lines), expires_in: S.expires_in,
    }, sale.idem)
    Object.assign(sale, { request_id: r.request_id, short_code: r.short_code, expires_at: r.expires_at, state: r.state || 'open',
                          pay_url: `${payPage.replace(/\/+$/, '')}/${r.request_id}` })
  }

  async function newSale(staff, body) {
    const lines = priceLines(body.lines)
    const total = lines.reduce((t, l) => t + BigInt(l.unit) * BigInt(l.qty), 0n)
    if (total <= 0n) throw bad('bad_amount')
    const day = today()
    const sale = { no: store.nextSaleNo(), day, created_at: new Date().toISOString(), staff: staff.name, staff_id: staff.id,
                   lines, total: String(total), note: String(body.note || '').slice(0, 200), state: 'new', attempts: 0 }
    store.sales(day).push(sale)
    store.saveDay(day)
    await charge(sale)
    return sale
  }

  async function charge(sale) {
    sale.attempts++
    try {
      await requestFor(sale)
      ledgerOk = { ok: true }
    } catch (e) {
      sale.state = 'not_sent'
      sale.error = e.unreachable ? 'ledger_unreachable' : e.message
      if (e.unreachable) ledgerOk = { ok: false, reason: 'unreachable' }
      store.saveDay(sale.day)
      throw e
    }
    delete sale.error
    store.saveDay(sale.day)
    sale.qr = await qrSvg(sale.pay_url)
    watch(sale)
    setDisplay({ state: 'pay', total: fmtAver(sale.total), lines: saleView(sale).lines, qr: sale.qr, short_code: sale.short_code,
                 expires_at: sale.expires_at, no: sale.no })
    push('staff', { type: 'sale', sale: publicSale(sale) })
  }

  const publicSale = (s) => { const { idem, ...rest } = saleView(s); return rest }

  // ---------- watching a request until it is paid, expired or cancelled ----------
  const watching = new Map()                // request_id → timer
  const FINAL = new Set(['paid', 'expired', 'cancelled'])

  function watch(sale) {
    if (!sale.request_id || watching.has(sale.request_id) || FINAL.has(sale.state)) return
    let delay = pollMs
    const tick = async () => {
      watching.delete(sale.request_id)
      try {
        const r = await ledger.getRequest(sale.request_id)
        ledgerOk = { ok: true }
        delay = pollMs
        if (r.state !== sale.state) settle(sale, r)
      } catch (e) {
        if (e.unreachable) ledgerOk = { ok: false, reason: 'unreachable' }
        delay = Math.min(delay * 2, 30_000)            // the Ledger is away: ask less often, never give up on a paying sale
      }
      const past = sale.expires_at && Date.parse(sale.expires_at) + 120_000 < Date.now()
      if (!FINAL.has(sale.state) && !(past && sale.state === 'open')) watching.set(sale.request_id, setTimeout(tick, delay))
      else if (!FINAL.has(sale.state)) { sale.state = 'expired'; store.saveDay(sale.day); after(sale) }
    }
    watching.set(sale.request_id, setTimeout(tick, delay))
  }

  function settle(sale, r) {
    sale.state = r.state
    if (r.state === 'paid') {
      // A paid request is exactly its amount to exactly this payee (the Ledger checks both); check the amount anyway.
      if (String(r.amount) !== String(sale.total)) { sale.state = 'amount_mismatch'; log(`sale ${sale.no}: the Ledger's amount ${r.amount} differs from ${sale.total}`) }
      Object.assign(sale, { paid_at: r.paid_at, operation_id: r.operation_id, tx_hash: r.tx_hash })
    }
    store.saveDay(sale.day)
    after(sale)
  }

  function after(sale) {
    push('staff', { type: 'sale', sale: publicSale(sale) })
    if (display.no === sale.no) {
      if (sale.state === 'paid') setDisplay({ state: 'paid', total: fmtAver(sale.total), no: sale.no })
      else if (sale.state === 'paying') setDisplay({ ...display, state: 'paying' })
      else if (FINAL.has(sale.state)) setDisplay({ state: 'idle' })
    }
    if (sale.state === 'paid') log(`sale ${sale.day}/${sale.no}: paid ${fmtAver(sale.total)} AVER (operation ${sale.operation_id})`)
  }

  async function cancel(sale) {
    if (sale.state === 'paid') throw bad('already_paid')
    if (sale.state === 'paying') throw bad('customer_is_paying', 409)
    if (sale.request_id && sale.state === 'open') {
      try {
        await ledger.cancelRequest(sale.request_id, crypto.randomUUID())
      } catch (e) {
        // The customer may have started paying in the meantime: ask the Ledger what is true now.
        const r = await ledger.getRequest(sale.request_id).catch(() => null)
        if (r && r.state !== 'open') { settle(sale, r); if (r.state === 'paid' || r.state === 'paying') throw bad(r.state === 'paid' ? 'already_paid' : 'customer_is_paying', 409) }
        else if (!r || r.state === 'open') throw e
      }
    }
    sale.state = 'cancelled'
    clearTimeout(watching.get(sale.request_id)); watching.delete(sale.request_id)
    store.saveDay(sale.day)
    after(sale)
  }

  // ---------- the day's figures ----------
  function summary(day) {
    const sales = store.sales(day)
    const paid = sales.filter((s) => s.state === 'paid')
    const sum = (a) => a.reduce((t, s) => t + BigInt(s.total), 0n)
    const by = (key) => {
      const m = new Map()
      for (const s of paid) for (const l of (key === 'staff' ? [{ name: s.staff, qty: 1, unit: s.total }] : s.lines)) {
        const e = m.get(l.name) || { name: l.name, qty: 0, total: 0n }
        e.qty += l.qty; e.total += BigInt(l.unit) * BigInt(l.qty); m.set(l.name, e)
      }
      return [...m.values()].sort((a, b) => (b.total > a.total ? 1 : -1)).map((e) => ({ ...e, total: fmtAver(e.total) }))
    }
    const count = (st) => sales.filter((s) => s.state === st).length
    return { day, paid_count: paid.length, paid_total: fmtAver(sum(paid)), cancelled: count('cancelled'), expired: count('expired'),
             open: sales.filter((s) => !['paid', 'cancelled', 'expired', 'not_sent'].includes(s.state)).length,
             not_sent: count('not_sent'), by_staff: by('staff'), by_product: by('product'),
             closed: S.closed_days.find((d) => d.day === day) || null }
  }

  function csv(day) {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const rows = [['day', 'no', 'time', 'staff', 'state', 'total_aver', 'items', 'request_id', 'operation_id', 'tx_hash', 'paid_at'].join(',')]
    for (const s of store.sales(day)) {
      rows.push([s.day, s.no, s.created_at, s.staff, s.state, fmtAver(s.total), s.lines.map((l) => `${l.qty}× ${l.name}`).join('; '),
                 s.request_id, s.operation_id, s.tx_hash, s.paid_at].map(q).join(','))
    }
    return rows.join('\r\n') + '\r\n'
  }

  // ---------- the receipt ----------
  function receipt(sale) {
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    const v = saleView(sale)
    const when = new Date(sale.paid_at || sale.created_at).toLocaleString('bg-BG', { timeZone: process.env.TZ || 'Europe/Sofia' })
    return `<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>№ ${sale.no}</title><link rel="stylesheet" href="../../receipt.css"><body>
<div class="r"><h1>${esc(S.shop_name)}</h1>${S.receipt_lines.map((l) => `<p class="c">${esc(l)}</p>`).join('')}
<p class="c">№ ${sale.no} · ${esc(when)}</p><table>${v.lines.map((l) => `<tr><td>${l.qty} × ${esc(l.name)}</td><td>${l.sum_aver}</td></tr>`).join('')}
<tr class="t"><td>Общо / Total</td><td>${v.total_aver} AVER</td></tr></table>
${sale.state === 'paid' ? `<p>Платено с AVER / Paid with AVER</p><p class="s">1 AVER = 1 kWh · без такса / no fee</p>
<p class="s">${esc(sale.request_id)}</p>${sale.tx_hash ? `<p class="s">${esc(sale.tx_hash)}</p>` : ''}` : `<p class="warn">НЕ Е ПЛАТЕНО / NOT PAID (${esc(sale.state)})</p>`}
${network !== 'live' ? `<p class="warn">ТЕСТОВ ГРАД: тестови AVER без стойност / TEST CITY: test AVER, no value</p>` : ''}
<p class="c">${esc(sale.staff)}</p><p class="c s">Не е фискален бон / Not a fiscal receipt</p></div><script src="../../receipt.js"></script></body></html>`
  }

  // ---------- HTTP ----------
  function bad(code, status = 400) { return Object.assign(new Error(code), { status, code }) }

  async function body(req) {
    let b = ''
    for await (const c of req) { b += c; if (b.length > 64 * 1024) throw bad('too_large', 413) }
    try { return b ? JSON.parse(b) : {} } catch { throw bad('bad_json') }
  }

  const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)] }))
  const STATIC = { '/': 'index.html', '/pos.js': 'pos.js', '/pos.css': 'pos.css', '/display': 'display.html', '/display.js': 'display.js',
                   '/receipt.css': 'receipt.css', '/receipt.js': 'receipt.js', '/i18n.js': 'i18n.js' }
  const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' }
  const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
                'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'" }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://pos')
    const p = url.pathname
    const ip = req.socket.remoteAddress
    const json = (status, obj, h = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SEC, ...h }); res.end(JSON.stringify(obj)) }

    if (req.method === 'GET' && STATIC[p]) {
      const f = STATIC[p]
      res.writeHead(200, { 'content-type': TYPES[f.split('.').pop()], 'cache-control': 'no-cache', ...SEC })
      return res.end(fs.readFileSync(path.join(HERE, 'public', f)))
    }

    // The customer's screen: its own token (Settings → Customer screen), no staff session, read-only.
    if (p === '/api/display/events') {
      if (url.searchParams.get('t') !== S.display_token) return json(403, { error: 'bad_display_token' })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...SEC })
      res.write(`data: ${JSON.stringify({ ...display, shop: S.shop_name, network })}\n\n`)
      listeners.display.add(res)
      const ka = setInterval(() => res.write(': ka\n\n'), 20_000)
      return req.on('close', () => { clearInterval(ka); listeners.display.delete(res) })
    }

    // Every change needs the X-POS header (a form or a link on another site cannot send it) on top of the session.
    if (req.method !== 'GET' && req.headers['x-pos'] !== '1') return json(403, { error: 'missing_x_pos' })

    const token = cookieOf(req).pos_session
    const sess = sessions.get(token)
    const me = sess && staffOf(sess.staffId)
    const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'

    if (p === '/api/state' && req.method === 'GET') {
      return json(200, { setup_needed: S.staff.length === 0, setup_allowed: loopback, me: publicStaff(me), shop: S.shop_name,
                         lang: S.lang, network, ledger: ledgerOk })
    }

    if (p === '/api/setup' && req.method === 'POST') {
      if (S.staff.length) return json(409, { error: 'already_set_up' })
      if (!loopback) return json(403, { error: 'setup_only_on_the_till' })
      const b = await body(req)
      if (!goodPin(b.pin)) return json(400, { error: 'bad_pin' })
      const name = String(b.name || '').trim().slice(0, 40), shop = String(b.shop_name || '').trim().slice(0, 80)
      if (!name || !shop) return json(400, { error: 'name_required' })
      S.shop_name = shop
      S.staff.push({ id: crypto.randomUUID(), name, role: 'manager', pin: hashPin(String(b.pin)) })
      store.saveSettings()
      return json(201, { ok: true })
    }

    if (p === '/api/login' && req.method === 'POST') {
      const wait = throttle.blocked(ip)
      if (wait) return json(429, { error: 'too_many_tries', wait })
      const b = await body(req)
      const s = goodPin(b.pin) && S.staff.find((x) => pinMatches(String(b.pin), x.pin))
      if (!s) { throttle.fail(ip); return json(401, { error: 'wrong_pin' }) }
      throttle.ok(ip)
      const t = sessions.open(s.id)
      return json(200, { me: publicStaff(s) }, { 'set-cookie': `pos_session=${t}; HttpOnly; SameSite=Strict; Path=/` })
    }

    if (p === '/api/logout' && req.method === 'POST') {
      sessions.close(token)
      return json(200, { ok: true }, { 'set-cookie': 'pos_session=; Max-Age=0; Path=/' })
    }

    if (!me) {
      if (p.startsWith('/receipt/')) { res.writeHead(302, { location: '../../' }); return res.end() }
      return json(401, { error: 'sign_in' })
    }
    const manager = me.role === 'manager'
    const needManager = () => { if (!manager) throw bad('manager_only', 403) }

    try {
      if (p === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...SEC })
        res.write(`data: ${JSON.stringify({ type: 'hello', ledger: ledgerOk })}\n\n`)
        listeners.staff.add(res)
        const ka = setInterval(() => res.write(`data: ${JSON.stringify({ type: 'ledger', ledger: ledgerOk })}\n\n`), 15_000)
        return req.on('close', () => { clearInterval(ka); listeners.staff.delete(res) })
      }

      if (p === '/api/products' && req.method === 'GET') {
        return json(200, { products: S.products.map((x) => ({ ...x, price_aver: fmtAver(x.price) })) })
      }
      if (p === '/api/products' && req.method === 'PUT') {
        needManager()
        const b = await body(req)
        if (!Array.isArray(b.products) || b.products.length > 300) throw bad('bad_products')
        const out = []
        for (const x of b.products) {
          const price = parseAver(x.price_aver)
          const name = String(x.name || '').trim().slice(0, 60)
          if (!name || price === null || price <= 0n) throw bad('bad_product')
          out.push({ id: typeof x.id === 'string' && x.id ? x.id.slice(0, 40) : crypto.randomUUID(), name, price: String(price),
                     category: String(x.category || '').trim().slice(0, 30), hidden: !!x.hidden })
        }
        S.products = out
        store.saveSettings()
        return json(200, { ok: true, products: out.map((x) => ({ ...x, price_aver: fmtAver(x.price) })) })
      }

      if (p === '/api/settings' && req.method === 'GET') {
        needManager()
        return json(200, { shop_name: S.shop_name, receipt_lines: S.receipt_lines, lang: S.lang, expires_in: S.expires_in,
                           staff: S.staff.map(publicStaff), display_path: `display#${S.display_token}` })
      }
      if (p === '/api/settings' && req.method === 'PUT') {
        needManager()
        const b = await body(req)
        if (b.shop_name !== undefined) S.shop_name = String(b.shop_name).trim().slice(0, 80)
        if (Array.isArray(b.receipt_lines)) S.receipt_lines = b.receipt_lines.slice(0, 6).map((l) => String(l).slice(0, 60))
        if (b.lang === 'bg' || b.lang === 'en') S.lang = b.lang
        if (b.expires_in !== undefined) {
          const e = Number(b.expires_in)
          if (!Number.isInteger(e) || e < 30 || e > 3600) throw bad('bad_expiry')
          S.expires_in = e
        }
        if (b.new_display_token) S.display_token = crypto.randomBytes(16).toString('hex')
        store.saveSettings()
        return json(200, { ok: true })
      }
      if (p === '/api/staff' && req.method === 'POST') {
        needManager()
        const b = await body(req)
        const name = String(b.name || '').trim().slice(0, 40)
        if (!name) throw bad('name_required')
        if (!goodPin(b.pin)) throw bad('bad_pin')
        if (S.staff.some((x) => pinMatches(String(b.pin), x.pin))) throw bad('pin_taken')
        S.staff.push({ id: crypto.randomUUID(), name, role: b.role === 'manager' ? 'manager' : 'cashier', pin: hashPin(String(b.pin)) })
        store.saveSettings()
        return json(201, { ok: true })
      }
      let m
      if ((m = /^\/api\/staff\/([\w-]+)$/.exec(p)) && req.method === 'DELETE') {
        needManager()
        const s = staffOf(m[1])
        if (!s) throw bad('no_such_staff', 404)
        if (s.role === 'manager' && S.staff.filter((x) => x.role === 'manager').length === 1) throw bad('last_manager')
        S.staff = S.staff.filter((x) => x.id !== s.id)
        sessions.closeStaff(s.id)
        store.saveSettings()
        return json(200, { ok: true })
      }

      if (p === '/api/basket' && req.method === 'PUT') {
        // What the cashier is putting together, shown on the customer's screen while nothing is being charged.
        if (display.state === 'pay' || display.state === 'paying') return json(200, { ok: true })
        const b = await body(req)
        let lines = []
        try { lines = b.lines && b.lines.length ? priceLines(b.lines) : [] } catch { lines = [] }
        const total = lines.reduce((t, l) => t + BigInt(l.unit) * BigInt(l.qty), 0n)
        setDisplay(lines.length ? { state: 'basket', lines: lines.map((l) => ({ name: l.name, qty: l.qty, sum_aver: fmtAver(BigInt(l.unit) * BigInt(l.qty)) })), total: fmtAver(total) } : { state: 'idle' })
        return json(200, { ok: true })
      }

      if (p === '/api/sales' && req.method === 'POST') {
        const b = await body(req)
        try {
          const sale = await newSale(me, b)
          return json(201, { sale: publicSale(sale) })
        } catch (e) {
          if (e.unreachable) return json(503, { error: 'ledger_unreachable' })
          throw e
        }
      }
      if (p === '/api/sales' && req.method === 'GET') {
        const day = url.searchParams.get('day') || today()
        return json(200, { sales: store.sales(day).map(publicSale).reverse(), summary: summary(day) })
      }
      if ((m = /^\/api\/sales\/(\d{4}-\d{2}-\d{2})\/(\d+)(\/(cancel|retry))?$/.exec(p))) {
        const sale = findSale(m[1], m[2])
        if (!sale) throw bad('no_such_sale', 404)
        if (!m[4] && req.method === 'GET') {
          if (sale.request_id && !FINAL.has(sale.state) && !sale.qr) sale.qr = await qrSvg(sale.pay_url)
          return json(200, { sale: publicSale(sale) })
        }
        if (m[4] === 'cancel' && req.method === 'POST') { await cancel(sale); return json(200, { sale: publicSale(sale) }) }
        if (m[4] === 'retry' && req.method === 'POST') {
          // Once more with the same basket: a new payment request (after "expired" or "not sent").
          if (!['expired', 'not_sent', 'cancelled'].includes(sale.state)) throw bad('not_retryable')
          if (sale.state !== 'not_sent') delete sale.idem
          try { await charge(sale) } catch (e) { if (e.unreachable) return json(503, { error: 'ledger_unreachable' }); throw e }
          return json(200, { sale: publicSale(sale) })
        }
      }
      if (p === '/api/display/idle' && req.method === 'POST') { setDisplay({ state: 'idle' }); return json(200, { ok: true }) }

      if (p === '/api/days/close' && req.method === 'POST') {
        // The end of the day (a "Z" report): the day's figures, frozen and numbered. Sales still open are listed.
        needManager()
        const day = (await body(req)).day || today()
        if (S.closed_days.some((d) => d.day === day)) throw bad('already_closed', 409)
        const z = { no: S.closed_days.length + 1, day, closed_at: new Date().toISOString(), closed_by: me.name, ...summary(day) }
        delete z.closed
        S.closed_days.push(z)
        store.saveSettings()
        return json(201, { report: z })
      }
      if ((m = /^\/api\/days\/(\d{4}-\d{2}-\d{2})\.csv$/.exec(p)) && req.method === 'GET') {
        needManager()
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="averato-pos-${m[1]}.csv"`, ...SEC })
        return res.end('﻿' + csv(m[1]))
      }
      if (p === '/api/health' && req.method === 'GET') {
        ledgerOk = await ledger.health()
        return json(200, { ledger: ledgerOk })
      }
      if ((m = /^\/receipt\/(\d{4}-\d{2}-\d{2})\/(\d+)$/.exec(p)) && req.method === 'GET') {
        const sale = findSale(m[1], m[2])
        if (!sale) throw bad('no_such_sale', 404)
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SEC })
        return res.end(receipt(sale))
      }
      return json(404, { error: 'not_found' })
    } catch (e) {
      if (e.status && e.code) return json(e.status, { error: e.code })
      if (e.status) return json(502, { error: 'ledger_refused', detail: e.message })
      log(`error ${req.method} ${p}: ${e.stack || e.message}`)
      return json(500, { error: 'internal' })
    }
  }

  // Sales still open from today (and yesterday, past midnight) are watched again after a restart.
  function resume() {
    const y = today(new Date(Date.now() - 86_400_000))
    for (const day of [y, today()]) for (const s of store.sales(day)) if (s.request_id && !FINAL.has(s.state) && s.state !== 'not_sent') watch(s)
  }

  function stop() { for (const t of watching.values()) clearTimeout(t); watching.clear() }

  return { handle, resume, stop, store }
}

// ---------- run ----------
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const env = process.env
  const { LEDGER_URL, PAY_PAGE, MERCHANT_KEY_FILE, DATA_DIR = path.join(HERE, 'data'), HOST = '127.0.0.1', PORT = '8795', NETWORK = 'test city' } = env
  if (!LEDGER_URL || !PAY_PAGE || !MERCHANT_KEY_FILE) {
    console.error('LEDGER_URL, PAY_PAGE and MERCHANT_KEY_FILE are required (see README.md)'); process.exit(2)
  }
  const st = fs.statSync(MERCHANT_KEY_FILE)
  if (st.mode & 0o077) { console.error(`${MERCHANT_KEY_FILE} is readable by others: chmod 600 it first`); process.exit(2) }
  const key = fs.readFileSync(MERCHANT_KEY_FILE, 'utf8').trim()
  if (!/^avk_[\w-]+$/.test(key)) { console.error(`${MERCHANT_KEY_FILE} does not hold a merchant key (avk_…)`); process.exit(2) }
  const ledger = new Ledger(LEDGER_URL, key)
  const pos = createPos({ ledger, store: new Store(DATA_DIR), payPage: PAY_PAGE, network: NETWORK === 'live' ? 'live' : 'test city' })
  pos.resume()
  const h = await ledger.health()
  console.log(`Averato POS (${NETWORK}): Ledger ${h.ok ? 'reachable, key accepted' : 'NOT ready: ' + h.reason}`)
  http.createServer((req, res) => pos.handle(req, res).catch((e) => { console.error(e); try { res.writeHead(500); res.end() } catch {} }))
    .listen(Number(PORT), HOST, () => console.log(`staff screen  http://${HOST === '0.0.0.0' ? '<this machine>' : HOST}:${PORT}/`))
}
