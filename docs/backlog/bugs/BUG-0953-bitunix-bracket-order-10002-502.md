---
id: BUG-0953
title: "Bitunix bracket market order rejected (10002, then proxy 502) with an unrounded slPrice"
type: bug
status: in-progress
assignee: claude
branch: fix/bracket-order-price-precision
priority: P1
area: exchange
created: "2026-12-13"
milestone: none
editions: ["community", "pro", "private"]
data_class: none
adr: none
depends_on: []
---

# Bitunix bracket market order rejected: 10002 Parameter error, then proxy 502

## Symptom

Placing a Bitunix market order with attached TP/SL from the order panel
fails; no position is opened. First form is benign (fail-closed: nothing
traded), but the core bracket-order feature is unusable on this path, and
the error surfaced to the trader is either a bare `10002 Parameter error`
or a generic proxy failure with no venue detail.

## Evidence

*Demonstrated* — live attempts on dev.cachy.app, 2026-12-13 (SOLUSDT,
SELL, MARKET, isolated one-way, 10x). Requests captured in the account
holder's browser (path + body only):

1. `venueBody`: `{"symbol":"SOLUSDT","side":"SELL","orderType":"MARKET",
   "qty":"8.26","reduceOnly":false,"clientId":"cachy-…",
   "tpPrice":"56.8","tpStopType":"MARK_PRICE","tpOrderType":"MARKET",
   "slPrice":"57.800857142857142857","slStopType":"MARK_PRICE",
   "slOrderType":"MARKET"}` → UI: `Bitunix Error: 10002 Parameter error`,
   order not placed. Note `slPrice` with 20 decimal places while the
   panel itself states SOLUSDT precision **2**.
2. Retries with `qty:"0.27"`, `slPrice:"58.162"` / `"58.142"` (ATR
   recomputed; a manual `57.8` was not applied) → console:
   `POST /api/orders?action=place-order 502 (Bad Gateway)`, then
   `BitunixApiError: … at signedRequest / gatedRequest / placeOrder /
   placeEntryGroup`. The venue payload behind the 502 was not captured —
   which is itself part of the defect (error detail lost at the proxy).
3. Control: the same account placed a SOL market position with TP
   directly on Bitunix web UI without error, minutes later. The account,
   keys, and symbol are fine; the defect is in Cachy's request/proxy.

## Cause

Unknown. Candidates, in captured-request order: (a) `slPrice` sent
unrounded (full Decimal expansion) against a 2-decimal symbol precision;
(b) MARKET order combined with bracket TP/SL fields needs a field this
body lacks or forbids (check `docs/bitunix-api/07_trade.md` place-order —
note FEAT-0949: mirror claims need provenance, this item must verify
against the venue response, not the mirror alone); (c) the dev proxy
maps the venue's error to a bare 502, hiding which parameter Bitunix
rejected — attempts 2 may be a different failure than attempt 1.

## Progress (branch `fix/bracket-order-price-precision`)

- Source of the 20-decimal `slPrice` reproduced in a unit test with the
  captured value: the ATR stop (`entry ± atr × multiplier`) was never
  rounded. It now is, towards the entry, before sizing; targets too.
- **Inferred, not proven:** that this precision is what the venue rejected.
  `10002 Parameter error` names no parameter. A live bracket order by the
  account holder after deploy settles it.
- Candidate (c) is wrong: the 502 is Cachy's own status for a venue
  rejection and its body carries the venue's code and message, which the
  client keeps as `rawMessage`.

Still sending unrounded prices (not built by the calculator, open here):

- Live grid stops (`gridRange.ts` → `liveGridOps.ts` → `placePositionTpSl`,
  no `tickSize`): live money; a venue rejection halts that direction.
- Bot entries (`botOrders.ts` `stopPriceFor`): paper-only today (ADR-0028).
- A `LIMIT` entry price the calculator did not round.
- Without `symbolMeta` nothing is rounded; the venue then rejects (fail closed).

## Fix

1. Capture the proxy response body for a failing attempt (dev only) and
   name the rejected parameter from the venue's own error — do not guess
   from the mirror.
2. Format bracket prices (`tpPrice`/`slPrice`) to the symbol's price
   precision before submission, everywhere the venue body is built.
3. Preserve venue error code/message through the `/api/orders` proxy
   instead of collapsing to a bare 502/generic error.
4. Regression test with the captured failing body (fixture, no live
   order in CI).

## Acceptance criteria

- [ ] A failing attempt's venue error is captured verbatim and the
      rejected parameter is named in this item
- [ ] Root cause is identified from that response (not inferred from
      the mirror), and the fix addresses exactly it
- [ ] Bracket prices are sent at symbol precision; a unit test asserts
      the formatted `venueBody` for a SOL-like precision-2 symbol
- [ ] A venue rejection surfaces its code/message in the UI instead of
      only `apiErrors.generic` / bare 502
- [ ] Targeted tests green; human review before merge (money path)

## Out of scope

- The private WebSocket channel fixes (BUG-0579, separate PR).
- Bitget order path (same audit class, own item if found).

## Links

- BUG-0579 — private channel names proven live the same day; its
  protocol-A test is what surfaced this defect
- FEAT-0952 — recurring venue-doc control; source of the captured
  request discipline (bodies only, no credentials/signatures)
- BUG-0001 — never guess an exchange's wire format for a call that
  moves money
