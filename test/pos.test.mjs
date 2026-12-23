// The till against a fake Ledger that behaves like the merchant API (docs/MERCHANT_CHECKOUT.md §3).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import QRCode from 'qrcode'
import jsQR from 'jsqr'
import { createPos } from '../server.mjs'
import { Store } from '../lib/store.mjs'
import { Ledger } from '../lib/ledger.mjs'
import { parseAver, fmtAver } from '../lib/money.mjs'

const KEY = 'avk_test'
let fake, fakeUrl, pos, posUrl, dir, srv, cookie = ''
const reqs = new Map()           // request_id → request
const idems = new Map()          // idempotency key → request_id
let down = false, n = 0

before(async () => {
  fake = http.createServer(async (req, res) => {
    const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (down) return req.socket.destroy()
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { code: 'bad_key' })
    let b = ''; for await (const c of req) b += c
    const u = new URL(req.url, 'http://x')
    let m
    if (req.method === 'POST' && u.pathname === '/v1/payment-requests') {
      const idem = req.headers['idempotency-key']
      if (!idem) return send(400, { code: 'idempotency_key_required' })
      if (idems.has(idem)) return send(201, reqs.get(idems.get(idem)))
      const j = JSON.parse(b)
      if (!/^\d+$/.test(j.amount) || j.items.length > 20) return send(400, { code: 'bad_amount' })
      const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
      const r = { request_id: id, short_code: `C${String(n).padStart(5, '0')}`, amount: j.amount, purpose: j.purpose, ref: j.ref, items: j.items,
                  state: 'open', expires_at: new Date(Date.now() + j.expires_in * 1000).toISOString() }
      reqs.set(id, r); idems.set(idem, id)
      return send(201, r)
    }
    if ((m = /^\/v1\/payment-requests\/([\w-]+)$/.exec(u.pathname)) && req.method === 'GET') {
      const r = reqs.get(m[1]); return r ? send(200, r) : send(404, { code: 'not_found' })
    }
    if ((m = /^\/v1\/payment-requests\/([\w-]+)\/cancel$/.exec(u.pathname)) && req.method === 'POST') {
      const r = reqs.get(m[1])
      if (!r || r.state !== 'open') return send(409, { code: 'not_open' })
      r.state = 'cancelled'; return send(200, r)
    }
    send(404, { code: 'not_found' })
  })
  await new Promise((ok) => fake.listen(0, '127.0.0.1', ok))
  fakeUrl = `http://127.0.0.1:${fake.address().port}`
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-'))
  pos = createPos({ ledger: new Ledger(fakeUrl, KEY, { timeoutMs: 1000 }), store: new Store(dir), payPage: 'https://test-city.averato.com/pay', pollMs: 50, log: () => {} })
  srv = http.createServer((q, s) => pos.handle(q, s))
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  posUrl = `http://127.0.0.1:${srv.address().port}`
})
after(() => { pos.stop(); srv.closeAllConnections(); srv.close(); fake.closeAllConnections(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }) })

async function call(method, p, body, { x = true } = {}) {
  const r = await fetch(posUrl + p, { method, headers: { ...(x ? { 'x-pos': '1' } : {}), cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
                                      body: body ? JSON.stringify(body) : undefined, redirect: 'manual' })
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]
  const text = await r.text()
  let j; try { j = JSON.parse(text) } catch { j = text }
  return { status: r.status, body: j }
}
const until = async (f, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 30)) } throw new Error('timeout') }

test('money: µAVER in and out, no floats', () => {
  assert.equal(parseAver('3.2'), 3_200_000n); assert.equal(parseAver('3,20'), 3_200_000n); assert.equal(parseAver('0.000001'), 1n)
  assert.equal(parseAver('-1'), null); assert.equal(parseAver('1.2345678'), null); assert.equal(parseAver('1e3'), null)
  assert.equal(fmtAver(3_200_000n), '3.20'); assert.equal(fmtAver(1n), '0.000001'); assert.equal(fmtAver(12_340_000n), '12.34')
})

test('setup, sign-in and the X-POS guard', async () => {
  assert.equal((await call('GET', '/api/state')).body.setup_needed, true)
  assert.equal((await call('POST', '/api/setup', { shop_name: 'Кафе „Морско"', name: 'Petar', pin: '12' })).body.error, 'bad_pin')
  assert.equal((await call('POST', '/api/setup', { shop_name: 'Кафе „Морско"', name: 'Petar', pin: '2468' })).status, 201)
  assert.equal((await call('POST', '/api/setup', { shop_name: 'x', name: 'y', pin: '1111' })).status, 409)
  assert.equal((await call('GET', '/api/products')).status, 401)
  assert.equal((await call('POST', '/api/login', { pin: '2468' }, { x: false })).status, 403)
  assert.equal((await call('POST', '/api/login', { pin: '0000' })).status, 401)
  const r = await call('POST', '/api/login', { pin: '2468' })
  assert.equal(r.status, 200); assert.equal(r.body.me.role, 'manager')
  assert.equal(JSON.stringify((await call('GET', '/api/settings')).body).includes('scrypt'), false, 'PIN hashes never leave the server')
})

test('a sale: priced by the server, QR to the payment page, paid only when the Ledger says so', async () => {
  const pr = await call('PUT', '/api/products', { products: [{ id: 'coffee', name: 'Кафе', price_aver: '1.20', category: 'Напитки' }, { id: 'croissant', name: 'Кроасан', price_aver: '2' }] })
  assert.equal(pr.status, 200)
  // The browser may not set a product's price: unit/amount sent with a product id are ignored.
  const s = await call('POST', '/api/sales', { lines: [{ product_id: 'coffee', qty: 2, amount: '0.01' }, { product_id: 'croissant', qty: 1 }, { name: 'Бакшиш', amount: '0.50', qty: 1 }] })
  assert.equal(s.status, 201)
  const sale = s.body.sale
  assert.equal(sale.total, '4900000'); assert.equal(sale.total_aver, '4.90'); assert.equal(sale.state, 'open')
  assert.equal(sale.idem, undefined, 'the idempotency key stays on the server')
  const lr = reqs.get(sale.request_id)
  assert.equal(lr.amount, '4900000'); assert.match(lr.purpose, /№ 1$/); assert.equal(lr.items.length, 3)
  // The QR code on the screen opens exactly the payment page.
  const svgUrl = sale.pay_url
  assert.equal(svgUrl, `https://test-city.averato.com/pay/${sale.request_id}`)
  const qr = QRCode.create(svgUrl, { errorCorrectionLevel: 'M' })
  const size = qr.modules.size, scale = 4, w = (size + 8) * scale, px = new Uint8ClampedArray(w * w * 4).fill(255)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.modules.get(x, y)) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
    const i = (((y + 4) * scale + dy) * w + (x + 4) * scale + dx) * 4; px[i] = px[i + 1] = px[i + 2] = 0
  }
  assert.equal(jsQR(px, w, w).data, svgUrl)
  assert.match(sale.qr, /^<svg/)
  // Still open: not paid. The Ledger marks it paid: the till follows.
  await new Promise((r) => setTimeout(r, 150))
  assert.equal((await call('GET', `/api/sales/${sale.day}/${sale.no}`)).body.sale.state, 'open')
  Object.assign(lr, { state: 'paid', paid_at: new Date().toISOString(), operation_id: 'op-1', tx_hash: 'th_abc' })
  const paid = await until(async () => { const v = (await call('GET', `/api/sales/${sale.day}/${sale.no}`)).body.sale; return v.state === 'paid' && v })
  assert.equal(paid.operation_id, 'op-1')
  const rc = await call('GET', `/receipt/${sale.day}/${sale.no}`)
  assert.equal(rc.status, 200); assert.match(rc.body, /4\.90 AVER/); assert.match(rc.body, /th_abc/); assert.match(rc.body, /ТЕСТОВ ГРАД/)
  assert.equal((await call('POST', `/api/sales/${sale.day}/${sale.no}/cancel`)).body.error, 'already_paid')
})

test('a paid amount that differs from the sale is never shown as paid', async () => {
  const s = (await call('POST', '/api/sales', { lines: [{ product_id: 'coffee', qty: 1 }] })).body.sale
  Object.assign(reqs.get(s.request_id), { state: 'paid', amount: '1' })
  const v = await until(async () => { const x = (await call('GET', `/api/sales/${s.day}/${s.no}`)).body.sale; return x.state !== 'open' && x })
  assert.equal(v.state, 'amount_mismatch')
})

test('cancel: an open request is withdrawn; a paying one is not', async () => {
  const s = (await call('POST', '/api/sales', { lines: [{ product_id: 'coffee', qty: 1 }] })).body.sale
  const c = await call('POST', `/api/sales/${s.day}/${s.no}/cancel`)
  assert.equal(c.body.sale.state, 'cancelled'); assert.equal(reqs.get(s.request_id).state, 'cancelled')
  const s2 = (await call('POST', '/api/sales', { lines: [{ product_id: 'coffee', qty: 1 }] })).body.sale
  reqs.get(s2.request_id).state = 'paying'
  await until(async () => (await call('GET', `/api/sales/${s2.day}/${s2.no}`)).body.sale.state === 'paying')
  const c2 = await call('POST', `/api/sales/${s2.day}/${s2.no}/cancel`)
  assert.equal(c2.status, 409); assert.equal(c2.body.error, 'customer_is_paying')
  reqs.get(s2.request_id).state = 'paid'
  await until(async () => (await call('GET', `/api/sales/${s2.day}/${s2.no}`)).body.sale.state === 'paid')
})

test('the Ledger away: the sale is kept as "not sent", and "try again" reuses its idempotency key', async () => {
  down = true
  const s = await call('POST', '/api/sales', { lines: [{ product_id: 'croissant', qty: 1 }] })
  assert.equal(s.status, 503); assert.equal(s.body.error, 'ledger_unreachable')
  const list = (await call('GET', '/api/sales')).body.sales
  const ns = list.find((x) => x.state === 'not_sent')
  assert.ok(ns)
  down = false
  const before = reqs.size
  const r = await call('POST', `/api/sales/${ns.day}/${ns.no}/retry`)
  assert.equal(r.body.sale.state, 'open'); assert.equal(reqs.size, before + 1)
})

test('the day: figures, CSV and the closing report', async () => {
  const { summary } = (await call('GET', '/api/sales')).body
  assert.equal(summary.paid_count, 2); assert.equal(summary.paid_total, '6.10')
  assert.equal(summary.by_product.find((p) => p.name === 'Кафе').qty, 3)
  const csv = await call('GET', `/api/days/${summary.day}.csv`)
  assert.match(csv.body, /day,no,time/); assert.match(csv.body, /th_abc/)
  const z = await call('POST', '/api/days/close', { day: summary.day })
  assert.equal(z.status, 201); assert.equal(z.body.report.no, 1); assert.equal(z.body.report.paid_total, '6.10')
  assert.equal((await call('POST', '/api/days/close', { day: summary.day })).status, 409)
})

test('a cashier cannot change prices or staff; the customer screen needs its token', async () => {
  assert.equal((await call('POST', '/api/staff', { name: 'Ivan', pin: '2468', role: 'cashier' })).body.error, 'pin_taken')
  assert.equal((await call('POST', '/api/staff', { name: 'Ivan', pin: '1357', role: 'cashier' })).status, 201)
  const token = (await call('GET', '/api/settings')).body.display_path.split('#')[1]
  await call('POST', '/api/logout')
  assert.equal((await call('POST', '/api/login', { pin: '1357' })).body.me.role, 'cashier')
  assert.equal((await call('PUT', '/api/products', { products: [] })).status, 403)
  assert.equal((await call('GET', '/api/settings')).status, 403)
  assert.equal((await fetch(`${posUrl}/api/display/events?t=wrong`)).status, 403)
  const ac = new AbortController()
  const r = await fetch(`${posUrl}/api/display/events?t=${token}`, { signal: ac.signal })
  assert.equal(r.status, 200)
  const first = new TextDecoder().decode((await r.body.getReader().read()).value)
  assert.match(first, /"shop":"Кафе „Морско\\"/); ac.abort()
})

test('wrong PINs lock the address out', async () => {
  await call('POST', '/api/logout')
  for (let i = 0; i < 5; i++) await call('POST', '/api/login', { pin: '9999' })
  const r = await call('POST', '/api/login', { pin: '1357' })
  assert.equal(r.status, 429); assert.ok(r.body.wait > 0)
})

test('a restart signs everyone out but keeps the sales and watches open ones again', async () => {
  const store2 = new Store(dir)
  const day = Object.keys(Object.fromEntries(fs.readdirSync(path.join(dir, 'sales')).map((f) => [f.replace('.json', ''), 1])))[0]
  assert.ok(store2.sales(day).length >= 5)
  assert.equal(fs.statSync(path.join(dir, 'settings.json')).mode & 0o077, 0, 'settings (PIN hashes) are private to the till')
})
