// The Ledger's merchant API, with the till's merchant key (docs/MERCHANT_CHECKOUT.md §2–3). The key never leaves
// this process: the browser screens talk only to the till's own server.
export class Ledger {
  constructor(base, key, { timeoutMs = 10000 } = {}) {
    this.base = base.replace(/\/+$/, '')
    this.key = key
    this.timeoutMs = timeoutMs
  }

  async call(method, path, body, idem) {
    const headers = { authorization: `Bearer ${this.key}`, accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (method === 'POST') headers['idempotency-key'] = idem
    let r
    try {
      r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
                                          signal: AbortSignal.timeout(this.timeoutMs) })
    } catch (e) {
      throw Object.assign(new Error('ledger_unreachable'), { unreachable: true, cause: e })
    }
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(j.code || j.error || `http_${r.status}`), { status: r.status, body: j })
    return j
  }

  createRequest(req, idem) { return this.call('POST', '/v1/payment-requests', req, idem) }
  getRequest(id) { return this.call('GET', `/v1/payment-requests/${encodeURIComponent(id)}`) }
  cancelRequest(id, idem) { return this.call('POST', `/v1/payment-requests/${encodeURIComponent(id)}/cancel`, {}, idem) }

  // Reachable and the key accepted: an id that cannot exist answers 404 with a good key, 401 with a bad one.
  async health() {
    try {
      await this.getRequest('00000000-0000-0000-0000-000000000000')
      return { ok: true }
    } catch (e) {
      if (e.status === 404) return { ok: true }
      if (e.unreachable) return { ok: false, reason: 'unreachable' }
      if (e.status === 401 || e.status === 403) return { ok: false, reason: 'key_refused' }
      return { ok: false, reason: e.message }
    }
  }
}
