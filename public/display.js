// The customer's screen: read-only, opened with the address from Settings → Customer screen (/display#<token>).
import { t, setLang } from './i18n.js'

const d = document.getElementById('d')
const token = location.hash.slice(1)
setLang(new URLSearchParams(location.search).get('lang') || 'bg')

function h(tag, cls, ...kids) {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(String(k)))
  return el
}

function show(s) {
  const test = s.network && s.network !== 'live' ? h('div', 'testcity', t('TEST CITY: test AVER, no value')) : null
  const top = h('div', 'dshop', s.shop || '')
  if (s.state === 'basket') {
    return d.replaceChildren(top, test, h('ul', 'dlines', ...s.lines.map((l) => h('li', '', h('span', '', `${l.qty} × ${l.name}`), h('span', '', l.sum_aver)))),
      h('div', 'dtotal', h('span', '', t('Total')), h('b', '', `${s.total} AVER`)))
  }
  if (s.state === 'pay' || s.state === 'paying') {
    const qr = h('div', 'qr big'); qr.innerHTML = s.qr || ''
    return d.replaceChildren(top, test, h('div', 'dtotal', h('span', '', t('Pay with AVER')), h('b', '', `${s.total} AVER`)),
      h('p', '', t('Scan to pay with the Averato Messenger')), qr,
      h('p', '', t('or type the code'), ' ', h('b', 'code', s.short_code)),
      h('p', 'state', s.state === 'paying' ? t('The customer is paying…') : ''), h('p', 'faint', t('1 AVER = 1 kWh · no fee')))
  }
  if (s.state === 'paid') {
    return d.replaceChildren(top, test, h('div', 'tick', '✓'), h('h1', '', t('Thank you!')), h('div', 'dtotal', h('span', '', t('Paid')), h('b', '', `${s.total} AVER`)))
  }
  d.replaceChildren(top, test, h('h1', 'welcome', t('Welcome')), h('p', 'faint', t('Pay with AVER')))
}

function connect() {
  if (!token) return d.replaceChildren(h('p', '', 'Open the address from the till: Settings → Customer screen.'))
  const es = new EventSource(`api/display/events?t=${encodeURIComponent(token)}`)
  es.onmessage = (m) => show(JSON.parse(m.data))
  es.onerror = () => { es.close(); setTimeout(connect, 3000) }
}
connect()
