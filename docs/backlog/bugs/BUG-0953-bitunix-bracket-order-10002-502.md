---
id: BUG-0953
title: "Bitunix bracket market order rejected (10002, then proxy 502) with an unrounded slPrice"
type: bug
status: done
assignee: antigravity
branch: fix/bug-0953-bitunix-bracket-order-errors
priority: P1
area: exchange
created: "2026-12-13"
milestone: none
editions: ["community", "pro", "private"]
data_class: none
adr: ADR-0035
depends_on: []
---

# Bitunix bracket market order rejected: 10002 Parameter error, then proxy 502

## Symptom

Placing a Bitunix market order with attached TP/SL from the order panel
fails; no position is opened. First form is benign (fail-closed: nothing
traded), but the core bracket-order feature is unusable on this path. The
venue's `10002 Parameter error` reaches the client; whether the UI maps it to
something useful is still open.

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
   placeEntryGroup`. The venue body behind that 502 was not captured in the
   browser; the proxy does return the venue's code and message (see Progress).
3. Control: the same account placed a SOL market position with TP
   directly on Bitunix web UI without error, minutes later. The account,
   keys, and symbol are fine; the defect is in Cachy's request/proxy.

## Cause

Unknown. Candidates, in captured-request order: (a) `slPrice` sent
unrounded (full Decimal expansion) against a 2-decimal symbol precision;
(b) MARKET order combined with bracket TP/SL fields needs a field this
body lacks or forbids (check `docs/bitunix-api/07_trade.md` place-order —
note FEAT-0949: mirror claims need provenance, this item must verify
against the venue response, not the mirror alone). Candidate (c) is ruled
out: 502 is Cachy's own status for a venue rejection and the body carries
the venue's code and message; attempts 2 may still be a different failure
than attempt 1.

## Progress (branch `fix/bracket-order-price-precision`)

- The unrounded ATR mechanism is reproduced in a unit test (18 decimal
  places; 20 significant digits in the capture). The captured request is the
  symptom, not the fixture. The ATR stop (`entry ± atr × multiplier`) was
  never rounded. It now is, towards the entry, before sizing; targets too.
  Rule: ADR-0035.
- **Inferred, not proven:** that this precision is what the venue rejected.
  `10002 Parameter error` names no parameter. A live bracket order by the
  account holder after deploy settles it.
- Candidate (c) is wrong: the 502 is Cachy's own status for a venue
  rejection and its body carries the venue's code and message, which the
  client keeps as `rawMessage`.

Price paths outside the calculator, checked (2026-12-13):

- Live grid stops: **already safe.** `liveGridEnvironment.ts` rounds every
  stop with `atTick` before it reaches `placePositionTpSl` — long up, short
  down, from the symbol's `priceStep` (= 10^-`quotePrecision`). Pinned by the
  test "puts the stop at the symbol's tick, toward the position": a `38000.04`
  range stop is sent as `38000.1`. A live grid refuses to start without steps
  (`SYMBOL_STEPS_UNKNOWN`). A running grid whose metadata was evicted falls
  back to the computed price, which the venue may reject — that refusal halts
  the grid's openings; it does not widen the stop.
- Live grid openings: already rounded by `gridLines` when `priceStep` is known
  (BUG-0898); a live grid does not start without steps.
- Bot entries (`botOrders.ts` `stopPriceFor`): unrounded, but paper-only today
  (ADR-0028). Must round before FEAT-0035 makes bots live: BUG-0963.
- A `LIMIT`/trigger entry price finer than the tick is now refused, not rounded
  and not sent.
- Missing `quotePrecision`: refused before sizing (fail closed). Missing
  `symbolMeta` altogether was already refused by BUG-0501.
- The cache is venue-independent, so a provider switch reuses the other
  venue's precision: BUG-0961 (fixed in its own PR).
- Grid stops and grid openings audited the same day: both already round to the
  symbol's tick on the live path. The earlier note that grid stops were sent
  unrounded was wrong — see the checked list above.

## State (2026-12-13)

The branch `fix/bracket-order-price-precision` merged as #4964. That covers the
bracket-price precision part; the live capture and the UI surfacing of a venue
rejection are criteria that remain unchecked, so the item is **not** done. The
grid-stop and bot-entry paths were audited, not changed: the grid path already
rounds, the bot path is paper-only and tracked as BUG-0963.

The `in-progress` claim was dropped after that merge: a merged branch with a
live claim fails `npm run backlog:check:stale` for every open PR and stops other
agents from picking the item up. Whoever continues starts from the open criteria
above, not from the branch.

## State (2026-12-17)

PR #4964 (`fix/bracket-order-price-precision`, ADR-0035) resolved the unrounded
bracket-price defect; this follow-up PR (`fix/bug-0953-bitunix-bracket-order-errors`)
completes the UI and client error-surfacing side:

- `signedRequest` preserves the venue/HTTP error code in `BitunixApiError.rawMessage`
  when neither `data.msg` nor `data.error` is returned.
- `extractEntryErrorDetail` (`src/utils/errorUtils.ts`) preserves a `BitunixApiError`'s
  error code when `rawMessage` is generic (`""`, `"apiErrors.generic"`,
  `"Unknown API Error"`), and `orderPlacementService.placeEntryGroup` unifies the
  `ORDER_STATUS_UNKNOWN` guard so `TradeError(..., "ORDER_STATUS_UNKNOWN")` also
  omits speculative `errorDetail`.
- `PlaceOrderPanel.svelte` surfaces the concrete rejection detail in **both** the
  toast (`orderEntry.errors.entryRejectedWithReason`) and the alert banner, masks
  `SIGNING_*` codes, only routes dotted i18n keys through `$_()` (preventing ICU
  crashes on raw `{...}` venue text), and falls back to `apiErrors.generic` on
  unknown keys or unresolved `{...}` placeholders.

Remaining live account-holder verification (placing a precision-2 Bitunix live
bracket market order and capturing any remaining venue error verbatim) is tracked
in `docs/TODO.md` #40 because agents never open live positions.

## Fix

Done in `fix/bracket-order-price-precision` (ADR-0035):

1. Stop and targets round to `quotePrecision`, towards the entry, before
   sizing; the rounded values are written back into the form.
2. Missing or malformed `quotePrecision` refuses the calculation.
3. A limit/trigger entry finer than the tick is refused, never moved.
4. A target that would round below one tick is refused.
5. The TP input mask and its spin step follow `quotePrecision`.

Still open: the venue response capture that would prove the cause, and
bot-entry precision before bots may trade live (BUG-0963).

## Acceptance criteria

- [ ] A failing attempt's venue error is captured verbatim and the
      rejected parameter is named in this item
- [ ] Root cause is identified from that response (not inferred from
      the mirror), and the fix addresses exactly it
- [x] Bracket prices are formatted at symbol precision; a unit test asserts
      the wire form for a precision-2 symbol (`formatApiNum`)
- [ ] A full `venueBody` assertion waits for the live capture
- [x] A venue rejection surfaces its code/message in the UI instead of
      only `apiErrors.generic` (toast + alert banner, with `SIGNING_*` masked
      and ICU-safe detail handling)
- [x] Targeted tests green; human review before merge (money path)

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
- ADR-0035 — bracket prices round towards the entry; entry prices never move
