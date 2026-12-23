# Averato POS: a till for shops

A shop's till that takes AVER through merchant checkout (the Ledger's `docs/MERCHANT_CHECKOUT.md`, github.com/averato/averato_ledger). It runs on the till itself (a
mini PC, a tablet that runs Node, or a small server in the shop) and serves two screens in a browser:

- **the staff screen** `/`: products with prices, a basket, "other amount", **Charge**, the QR code and the short code,
  "Paid ✓", the receipt, the day's sales, the end-of-day report, products, staff and settings;
- **the customer's screen** `/display#<token>`: a second monitor or tablet facing the customer. It shows the basket as
  it is built, then the amount, the QR code and the code, then "Thank you!".

The customer pays from the Averato Messenger: they scan the QR code (it opens the payment page `/pay/<id>`) or type
the 6-character code, check the amount and payee, and sign once. **A sale is paid only when the Ledger says its
payment request is paid** (final on Averato Chain), never because a customer shows a phone. There is no fee; the AVER
goes straight to the shop's account.

## What it holds, and what it can't do

- **The merchant key** (`avk_…`, one per till) stays in this server process and never reaches a browser. It can
  only ask for payments to the shop's payee, read them and cancel open ones. It cannot see balances or history,
  move AVER or refund.
- **Refunds are not made at the till.** The company's owner or operator makes them, signed by the company's wallet
  (`MERCHANT_CHECKOUT.md` §6). The till says so.
- **Staff sign in with a PIN** (4–8 digits). The PIN is stored only as a scrypt hash. Five wrong PINs lock the
  address out, for longer each time. A screen left alone for 15 minutes locks itself.
- **Managers** edit products, staff and settings, download the CSV and close the day. **Cashiers** sell and see the
  day's sales.
- **The sales stay on the till**, in `DATA_DIR`: one file per day, written atomically and private to the till's user.
  The Ledger keeps its own record of every payment request; the request's `ref` is `<day>/<sale no>`.
- **If Averato can't be reached,** the sale is kept as "not sent" and the cashier sees it at once, so the shop can
  take the payment another way or try again. "Try again" reuses the same idempotency key, so a request that did
  reach the Ledger is never made twice. A sale already being paid is watched until the Ledger answers, however long
  that takes.
- **The receipt** is a printable 80 mm page. **It is not a fiscal receipt** (Bulgaria's Наредба Н-18); see the
  owner decisions below.

## Running it

Node 20 or later.

```
npm ci --omit=dev
install -m 600 /dev/null merchant-key     # then put the till's avk_… key in it (created in the Messenger:
                                          # My companies → the company → Merchant keys, "Till 1")
LEDGER_URL=https://ledger.example.org/api/merchant \
PAY_PAGE=https://pay.example.org/pay \
MERCHANT_KEY_FILE=./merchant-key DATA_DIR=./data \
node server.mjs
```

Open `http://127.0.0.1:8795/` on the till, set it up (shop name, your name, a manager PIN; this can only be done on
the till itself), then add products, staff and the receipt lines (the company's name, EIK, address).

| Variable | Meaning |
|---|---|
| `LEDGER_URL` | the merchant API: `https://<city>/api/merchant` |
| `PAY_PAGE` | the payment page: `https://<city>/pay` (the QR code opens `<PAY_PAGE>/<request id>`) |
| `MERCHANT_KEY_FILE` | a file holding only the key, `chmod 600` (the till refuses to start otherwise) |
| `DATA_DIR` | where settings and sales live (default `./data`) |
| `HOST`, `PORT` | default `127.0.0.1:8795`. Set `HOST=0.0.0.0` only to reach the till from a second screen on the shop's own network. |
| `NETWORK` | `test city` (default: the yellow banner, and the receipt says test AVER has no value) or `live` |
| `TZ` | the shop's time zone for the day's boundary (default `Europe/Sofia`) |

**The customer's screen:** Settings → Customer screen shows its address. Open it on the second screen. "New
address" makes the old one stop working.

## Tests

`npm test`: the till against a fake Ledger. The tests cover:
- the prices coming from the till, not the browser;
- the QR code decoding to exactly the payment page;
- "paid" only when the Ledger says so, and a differing amount never shown as paid;
- cancelling, and refusing to cancel while the customer is paying;
- the Ledger being away, then "try again";
- the day's figures, the CSV and the closing report;
- the roles, the customer screen's token, and the PIN lockout.

Tried on the test city on 22 Dec 2026, Café Morsko's till: a 3.20 AVER sale was paid by a demo customer's signature,
final on Averato Chain, and the till showed "Paid" within seconds.

## Owner decisions

1. **Fiscal receipts.** In Bulgaria, sales to the public are registered on a fiscal device (Наредба Н-18). Whether
   and how payments in AVER fall under it, and whether the till must print through a fiscal printer, is a legal
   question. Until it is answered, the receipt says "Не е фискален бон / Not a fiscal receipt".
2. **Live.** On live the shops' relay (`/api/merchant`) is switched off today. Turning it on for shops is a deploy,
   on your go.
3. **Packaging.** For now: Node on the till. Later: an Android app for tablets, or a small box we preconfigure.
