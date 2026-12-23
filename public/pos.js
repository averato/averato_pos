// The staff screen. Plain modules, no framework: it talks only to the till's own server, never to the Ledger.
import { t, setLang } from './i18n.js'

const app = document.getElementById('app')
const st = { me: null, shop: '', network: 'test city', ledger: { ok: true }, products: [], cat: '', basket: [], sale: null, view: 'sell' }

// ---------- small helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)))
  return el
}

async function api(method, path, body) {
  const r = await fetch(path.replace(/^\//, ''), { method, headers: { 'x-pos': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
                                body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' })
  const j = await r.json().catch(() => ({}))
  if (r.status === 401 && j.error === 'sign_in') { st.me = null; render(); throw new Error('sign_in') }
  if (!r.ok) throw Object.assign(new Error(j.error || `http_${r.status}`), { status: r.status, body: j })
  return j
}

// µAVER arithmetic on strings, so that no amount ever passes through a float.
const toMicro = (s) => { const m = /^(\d+)(?:[.,](\d{1,6}))?$/.exec(String(s).trim()); return m ? BigInt(m[1]) * 1000000n + BigInt((m[2] || '').padEnd(6, '0')) : null }
const fmt = (u) => { const v = BigInt(u); let f = String(v % 1000000n).padStart(6, '0').replace(/0+$/, ''); if (f.length < 2) f = f.padEnd(2, '0'); return `${v / 1000000n}.${f}` }
const lineSum = (l) => BigInt(l.unit) * BigInt(l.qty)
const basketTotal = () => st.basket.reduce((s, l) => s + lineSum(l), 0n)

function toast(msg, kind = '') {
  const el = h('div', { class: `toast ${kind}` }, msg)
  document.body.append(el)
  setTimeout(() => el.remove(), 4000)
}

const errText = (e) => ({
  ledger_unreachable: t('Averato cannot be reached. Take the payment another way, or try again.'),
  customer_is_paying: t('The customer has started paying: wait for it to finish.'),
  manager_only: t('Manager only'), pin_taken: t('That PIN is already used'), wrong_pin: t('Wrong PIN'),
}[e.message] || t('Something went wrong: {e}', { e: e.message }))

// ---------- start ----------
async function boot() {
  const s = await api('GET', '/api/state')
  Object.assign(st, { me: s.me, shop: s.shop, network: s.network, ledger: s.ledger, setupNeeded: s.setup_needed, setupAllowed: s.setup_allowed })
  setLang(s.lang)
  if (st.me) await afterLogin()
  render()
}

async function afterLogin() {
  st.products = (await api('GET', '/api/products')).products
  events()
}

let es = null
function events() {
  if (es) es.close()
  es = new EventSource('api/events')
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data)
    if (ev.ledger) { const was = st.ledger.ok; st.ledger = ev.ledger; if (was !== ev.ledger.ok) renderBar() }
    if (ev.type === 'sale' && st.sale && ev.sale.no === st.sale.no && ev.sale.day === st.sale.day) { st.sale = { ...ev.sale, qr: ev.sale.qr || st.sale.qr }; renderPay() }
  }
}

// ---------- screens ----------
function render() {
  app.replaceChildren()
  if (st.setupNeeded) return app.append(setupView())
  if (!st.me) return app.append(loginView())
  app.append(h('header', { id: 'bar' }), h('main', { id: 'main' }))
  renderBar()
  const v = { sell: sellView, sales: salesView, products: productsView, settings: settingsView }[st.view] || sellView
  document.getElementById('main').append(v())
  if (st.sale) renderPay()
}

function renderBar() {
  const bar = document.getElementById('bar')
  if (!bar) return
  const nav = (view, label) => h('button', { class: st.view === view ? 'on' : '', onclick: () => { st.view = view; render() } }, label)
  bar.replaceChildren(
    h('div', { class: 'shop' }, st.shop || 'Averato POS'),
    st.network !== 'live' ? h('div', { class: 'testcity' }, t('TEST CITY: test AVER, no value')) : null,
    h('div', { class: `dot ${st.ledger.ok ? 'ok' : 'down'}`, title: st.ledger.ok ? t('Averato: connected') : (st.ledger.reason === 'key_refused' ? t('The merchant key was refused') : t('Averato: not reachable')) }),
    h('nav', {}, nav('sell', t('Till')), nav('sales', t('Sales')),
      st.me.role === 'manager' ? nav('products', t('Products')) : null, st.me.role === 'manager' ? nav('settings', t('Settings')) : null),
    h('div', { class: 'who' }, st.me.name),
    h('button', { class: 'lock', onclick: lock }, t('Lock')))
}

async function lock() {
  await api('POST', '/api/logout').catch(() => {})
  st.me = null; st.sale = null; st.basket = []
  if (es) es.close()
  render()
}

function setupView() {
  if (!st.setupAllowed) return h('div', { class: 'center card' }, h('h1', {}, t('Set up this till')), h('p', {}, t('Setup is done on the till itself.')))
  const f = { shop: h('input', { required: true, maxlength: 80 }), name: h('input', { required: true, maxlength: 40 }),
              pin: h('input', { type: 'password', inputmode: 'numeric', pattern: '\\d{4,8}', required: true }) }
  return h('form', { class: 'center card', onsubmit: async (e) => {
    e.preventDefault()
    try { await api('POST', '/api/setup', { shop_name: f.shop.value, name: f.name.value, pin: f.pin.value }); st.setupNeeded = false; render() } catch (err) { toast(errText(err), 'bad') }
  } }, h('h1', {}, t('Set up this till')),
  h('label', {}, t('Shop name'), f.shop), h('label', {}, t('Your name'), f.name), h('label', {}, t('Manager PIN (4–8 digits)'), f.pin),
  h('button', { class: 'primary' }, t('Set up')))
}

function loginView() {
  let pin = ''
  const shown = h('div', { class: 'pinshow' })
  const show = () => { shown.textContent = '•'.repeat(pin.length) || ' ' }
  const go = async () => {
    try {
      const r = await api('POST', '/api/login', { pin }); st.me = r.me; st.view = 'sell'; await afterLogin(); render()
    } catch (e) {
      pin = ''; show()
      toast(e.message === 'too_many_tries' ? t('Too many tries. Wait {s} s.', { s: e.body.wait }) : errText(e), 'bad')
    }
  }
  const key = (k) => h('button', { onclick: () => { if (k === '⌫') pin = pin.slice(0, -1); else if (k === '✓') return go(); else if (pin.length < 8) pin += k; show() } }, k)
  show()
  document.onkeydown = (e) => { if (st.me) return; if (/^\d$/.test(e.key) && pin.length < 8) { pin += e.key; show() } else if (e.key === 'Backspace') { pin = pin.slice(0, -1); show() } else if (e.key === 'Enter') go() }
  return h('div', { class: 'center card login' }, h('h1', {}, st.shop || 'Averato POS'), h('p', {}, t('PIN')), shown,
    h('div', { class: 'keypad' }, ...['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map(key)),
    st.network !== 'live' ? h('p', { class: 'testcity small' }, t('TEST CITY: test AVER, no value')) : null)
}

// ---------- selling ----------
function sellView() {
  const cats = [...new Set(st.products.filter((p) => !p.hidden).map((p) => p.category).filter(Boolean))]
  const grid = h('div', { class: 'grid' }, ...st.products.filter((p) => !p.hidden && (!st.cat || p.category === st.cat)).map((p) =>
    h('button', { class: 'prod', onclick: () => add({ product_id: p.id, name: p.name, unit: p.price }) }, h('b', {}, p.name), h('span', {}, `${p.price_aver} AVER`))))
  const tabs = cats.length ? h('div', { class: 'tabs' }, h('button', { class: st.cat ? '' : 'on', onclick: () => { st.cat = ''; render() } }, t('All')),
    ...cats.map((c) => h('button', { class: st.cat === c ? 'on' : '', onclick: () => { st.cat = c; render() } }, c))) : null
  return h('div', { class: 'sell' }, h('section', { class: 'left' }, tabs, grid, otherAmount()), basketView())
}

function otherAmount() {
  const name = h('input', { placeholder: t('Name (optional)'), maxlength: 60 })
  const amt = h('input', { placeholder: t('Amount in AVER'), inputmode: 'decimal', class: 'amt' })
  return h('form', { class: 'other', onsubmit: (e) => {
    e.preventDefault()
    const u = toMicro(amt.value)
    if (u === null || u <= 0n) return amt.focus()
    add({ product_id: null, name: name.value.trim() || t('Other amount'), unit: String(u), amount: amt.value.trim().replace(',', '.') })
    name.value = ''; amt.value = ''
  } }, h('b', {}, t('Other amount')), name, amt, h('button', {}, t('Add')))
}

function add(item) {
  const same = st.basket.find((l) => l.product_id && l.product_id === item.product_id)
  if (same) same.qty++
  else st.basket.push({ ...item, qty: 1 })
  basketChanged()
}

function basketChanged() {
  const b = document.querySelector('.basket')
  if (b) b.replaceWith(basketView())
  api('PUT', '/api/basket', { lines: wireLines() }).catch(() => {})
}

const wireLines = () => st.basket.map((l) => l.product_id ? { product_id: l.product_id, qty: l.qty } : { name: l.name, amount: fmt(l.unit), qty: l.qty })

function basketView() {
  const total = basketTotal()
  return h('section', { class: 'basket' }, h('h2', {}, t('Basket')),
    st.basket.length === 0 ? h('p', { class: 'faint' }, t('Empty')) : h('ul', {}, ...st.basket.map((l, i) => h('li', {},
      h('span', { class: 'n' }, l.name),
      h('span', { class: 'q' }, h('button', { onclick: () => { if (--l.qty < 1) st.basket.splice(i, 1); basketChanged() } }, '−'), String(l.qty),
        h('button', { onclick: () => { if (l.qty < 999) l.qty++; basketChanged() } }, '+')),
      h('span', { class: 's' }, fmt(lineSum(l)))))),
    h('div', { class: 'total' }, h('span', {}, t('Total')), h('b', {}, `${fmt(total)} AVER`)),
    h('div', { class: 'acts' }, h('button', { onclick: () => { st.basket = []; basketChanged() }, disabled: !st.basket.length }, t('Clear')),
      h('button', { class: 'primary big', disabled: !st.basket.length, onclick: charge }, t('Charge'))))
}

async function charge() {
  const btn = document.querySelector('.basket .primary'); if (btn) btn.disabled = true
  try {
    st.sale = (await api('POST', '/api/sales', { lines: wireLines() })).sale
    renderPay()
  } catch (e) { toast(errText(e), 'bad'); if (btn) btn.disabled = false }
}

let countdown = null
function renderPay() {
  document.querySelector('.overlay')?.remove()
  clearInterval(countdown)
  const s = st.sale
  if (!s) return
  const done = () => { st.sale = null; st.basket = []; document.querySelector('.overlay')?.remove(); api('POST', '/api/display/idle').catch(() => {}); render() }
  const receiptBtn = h('button', { onclick: () => window.open(`receipt/${s.day}/${s.no}`, '_blank') }, t('Receipt'))
  let body
  if (s.state === 'open' || s.state === 'paying') {
    const timer = h('p', { class: 'faint' })
    const tick = () => { const left = Math.max(0, Math.round((Date.parse(s.expires_at) - Date.now()) / 1000)); timer.textContent = t('expires in {t}', { t: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) }
    tick(); countdown = setInterval(tick, 1000)
    const qr = h('div', { class: 'qr' }); qr.innerHTML = s.qr || ''
    body = [h('h2', {}, `${s.total_aver} AVER`), h('p', {}, t('Scan to pay with the Averato Messenger')), qr,
      h('p', {}, t('or type the code'), ' ', h('b', { class: 'code' }, s.short_code)),
      h('p', { class: 'state' }, s.state === 'paying' ? t('The customer is paying…') : t('Waiting for the payment…')), timer,
      h('div', { class: 'acts' }, h('button', { disabled: s.state === 'paying', onclick: async () => {
        try { st.sale = (await api('POST', `/api/sales/${s.day}/${s.no}/cancel`)).sale; renderPay() } catch (e) { toast(errText(e), 'bad') }
      } }, t('Cancel')))]
  } else if (s.state === 'paid') {
    body = [h('div', { class: 'tick' }, '✓'), h('h2', {}, `${t('Paid')}: ${s.total_aver} AVER`), h('p', { class: 'faint' }, `№ ${s.no}`),
      h('div', { class: 'acts' }, receiptBtn, h('button', { class: 'primary big', onclick: done }, t('New sale')))]
  } else {
    const label = { expired: t('Expired'), cancelled: t('Cancelled'), not_sent: t('Not sent') }[s.state] || s.state
    body = [h('h2', {}, `${label}: ${s.total_aver} AVER`), s.error === 'ledger_unreachable' ? h('p', {}, errText({ message: 'ledger_unreachable' })) : null,
      h('div', { class: 'acts' }, h('button', { onclick: () => { st.sale = null; document.querySelector('.overlay')?.remove(); api('POST', '/api/display/idle').catch(() => {}); basketChanged() } }, t('Back')),
        h('button', { class: 'primary', onclick: async () => {
          try { st.sale = (await api('POST', `/api/sales/${s.day}/${s.no}/retry`)).sale; renderPay() } catch (e) { toast(errText(e), 'bad') }
        } }, t('Try again')))]
  }
  document.body.append(h('div', { class: `overlay ${s.state}` }, h('div', { class: 'card pay' }, ...body)))
}

// ---------- the day's sales ----------
function salesView() {
  const wrap = h('div', { class: 'page' }, h('p', { class: 'faint' }, '…'))
  const load = async (day) => {
    const d = day ? `?day=${day}` : ''
    const { sales, summary: sm } = await api('GET', `/api/sales${d}`)
    const dayIn = h('input', { type: 'date', value: sm.day, onchange: (e) => load(e.target.value) })
    const mgr = st.me.role === 'manager'
    wrap.replaceChildren(
      h('div', { class: 'row' }, h('h2', {}, t('Sales')), dayIn,
        mgr ? h('a', { class: 'btn', href: `api/days/${sm.day}.csv` }, t('Download CSV')) : null,
        mgr && !sm.closed ? h('button', { onclick: async () => {
          try { const r = await api('POST', '/api/days/close', { day: sm.day }); toast(t('Day closed (report № {n})', { n: r.report.no })); load(sm.day) } catch (e) { toast(errText(e), 'bad') }
        } }, t('Close the day')) : null,
        sm.closed ? h('span', { class: 'pill' }, t('Day closed (report № {n})', { n: sm.closed.no })) : null),
      h('div', { class: 'kpis' }, h('div', {}, h('span', {}, t('Paid sales')), h('b', {}, String(sm.paid_count))),
        h('div', {}, h('span', {}, t('Total')), h('b', {}, `${sm.paid_total} AVER`)),
        h('div', {}, h('span', {}, `${t('Cancelled')} / ${t('Expired')}`), h('b', {}, `${sm.cancelled} / ${sm.expired}`))),
      h('div', { class: 'cols' },
        h('div', {}, h('h3', {}, t('By product')), table(sm.by_product.map((r) => [r.name, r.qty, r.total]))),
        h('div', {}, h('h3', {}, t('By staff')), table(sm.by_staff.map((r) => [r.name, r.qty, r.total])))),
      sales.length === 0 ? h('p', { class: 'faint' }, t('No sales yet')) : table(sales.map((s) => [
        `№ ${s.no}`, new Date(s.created_at).toLocaleTimeString('bg-BG', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }), s.staff, s.lines.map((l) => `${l.qty}× ${l.name}`).join(', '), `${s.total_aver}`,
        h('span', { class: `pill ${s.state}` }, { paid: t('Paid'), cancelled: t('Cancelled'), expired: t('Expired'), not_sent: t('Not sent'), open: t('Open') }[s.state] || s.state),
        h('a', { href: `receipt/${s.day}/${s.no}`, target: '_blank' }, t('Receipt'))]), 'list'),
      h('p', { class: 'faint small' }, t('Refunds are made by the company\'s owner or operator, signed by the company\'s wallet, not at the till.')))
  }
  load().catch((e) => toast(errText(e), 'bad'))
  return wrap
}

function table(rows, cls = '') {
  return h('table', { class: cls }, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c)))))
}

// ---------- products (manager) ----------
function productsView() {
  const rows = st.products.map((p) => ({ ...p }))
  const list = h('tbody')
  const draw = () => list.replaceChildren(...rows.map((p, i) => h('tr', {},
    h('td', {}, h('input', { value: p.name, maxlength: 60, oninput: (e) => { p.name = e.target.value } })),
    h('td', {}, h('input', { value: p.price_aver || '', inputmode: 'decimal', class: 'amt', oninput: (e) => { p.price_aver = e.target.value } })),
    h('td', {}, h('input', { value: p.category || '', maxlength: 30, oninput: (e) => { p.category = e.target.value } })),
    h('td', {}, h('input', { type: 'checkbox', checked: !!p.hidden, onchange: (e) => { p.hidden = e.target.checked } })),
    h('td', {}, h('button', { onclick: () => { rows.splice(i, 1); draw() } }, t('Remove'))))))
  draw()
  return h('div', { class: 'page' }, h('h2', {}, t('Products')),
    h('table', { class: 'edit' }, h('thead', {}, h('tr', {}, ...[t('Name'), t('Price (AVER)'), t('Category'), t('Hidden'), ''].map((x) => h('th', {}, x)))), list),
    h('div', { class: 'acts' }, h('button', { onclick: () => { rows.push({ name: '', price_aver: '', category: '' }); draw() } }, t('Add product')),
      h('button', { class: 'primary', onclick: async () => {
        try { st.products = (await api('PUT', '/api/products', { products: rows.filter((r) => r.name.trim()) })).products; toast(t('Saved')) } catch (e) { toast(errText(e), 'bad') }
      } }, t('Save'))))
}

// ---------- settings (manager) ----------
function settingsView() {
  const wrap = h('div', { class: 'page' }, h('p', { class: 'faint' }, '…'))
  const load = async () => {
    const s = await api('GET', '/api/settings')
    const shop = h('input', { value: s.shop_name, maxlength: 80 })
    const lines = h('textarea', { rows: 4 }); lines.value = s.receipt_lines.join('\n')
    const exp = h('input', { type: 'number', min: 30, max: 3600, value: s.expires_in })
    const lang = h('select', {}, h('option', { value: 'bg', selected: s.lang === 'bg' }, 'Български'), h('option', { value: 'en', selected: s.lang === 'en' }, 'English'))
    const nName = h('input', { placeholder: t('Name'), maxlength: 40 })
    const nPin = h('input', { placeholder: t('PIN'), type: 'password', inputmode: 'numeric' })
    const nRole = h('select', {}, h('option', { value: 'cashier' }, t('Cashier')), h('option', { value: 'manager' }, t('Manager')))
    const displayUrl = new URL(s.display_path, location.href).href
    wrap.replaceChildren(h('h2', {}, t('Settings')),
      h('label', {}, t('Shop name'), shop), h('label', {}, t('Receipt lines (address, EIK…)'), lines),
      h('label', {}, t('Payment time (seconds)'), exp), h('label', {}, t('Language'), lang),
      h('button', { class: 'primary', onclick: async () => {
        try {
          await api('PUT', '/api/settings', { shop_name: shop.value, receipt_lines: lines.value.split('\n').map((x) => x.trim()).filter(Boolean), expires_in: Number(exp.value), lang: lang.value })
          st.shop = shop.value; setLang(lang.value); toast(t('Saved')); render()
        } catch (e) { toast(errText(e), 'bad') }
      } }, t('Save')),
      h('h3', {}, t('Staff')), table(s.staff.map((x) => [x.name, x.role === 'manager' ? t('Manager') : t('Cashier'),
        x.id === st.me.id ? '' : h('button', { onclick: async () => { try { await api('DELETE', `/api/staff/${x.id}`); load() } catch (e) { toast(errText(e), 'bad') } } }, t('Remove'))])),
      h('form', { class: 'row', onsubmit: async (e) => {
        e.preventDefault()
        try { await api('POST', '/api/staff', { name: nName.value, pin: nPin.value, role: nRole.value }); load() } catch (err) { toast(errText(err), 'bad') }
      } }, nName, nPin, nRole, h('button', {}, t('Add staff'))),
      h('h3', {}, t('Customer screen')), h('p', {}, t('Open this address on the customer\'s screen:')), h('code', { class: 'url' }, displayUrl),
      h('button', { onclick: async () => { await api('PUT', '/api/settings', { new_display_token: true }); load() } }, t('New address')))
  }
  load().catch((e) => toast(errText(e), 'bad'))
  return wrap
}

boot().catch((e) => { app.textContent = String(e.message) })
