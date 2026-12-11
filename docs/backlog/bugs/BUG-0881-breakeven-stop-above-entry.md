---
id: BUG-0881
title: A break-even stop-loss cannot be moved above entry on the chart
type: bug
status: done
shipped: unreleased
assignee: opencode
branch: fix/bug-0881-break-even-stop
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: none
depends_on: [BUG-0550]
---

# BUG-0881 — A break-even stop-loss cannot be moved above entry on the chart

## Symptom

A long is open at 100 and the market trades at 110. The trader drags the
stop-loss line to 105 — above entry, below the live price, a locked-in
profit — and gets `orderGate.invalidTpSl`; the stop stays where it was. The
same refusal comes from the TP/SL edit modal and from the paper simulator.

The stop can never be moved above entry, so break-even and profit-lock stops
are impossible on every post-entry surface. Shorts mirror: the stop can never
move below entry. This is the one risk action most traders reach for first,
and the one Cachy currently forbids.

The entry-relative rule is correct for **opening** an order: a new long with a
stop above its own entry would be born already triggered. It is wrong for an
**existing** position, whose protection must be measured against the price the
market is at now, not against the price it was entered at.

## Evidence

**Derived from code reading**, not from a live account. One shared predicate
enforces "SL on the entry side" at every layer, so loosening any single
surface is not enough.

- `src/lib/calculators/tpsl.ts:65` — `validateTpSlPrice`:
  `LONG → TP price > entry, SL price < entry`; `SHORT → TP price < entry,
  SL price > entry`; equality is invalid.
- `src/components/shared/windows/CandleChartView.svelte:839` —
  `dropPassesPrecheck` calls it with `position.entryPrice` before
  `handleTpSlDrop` (`:944`) may submit.
- `src/services/orderGate.ts:1844` — `OrderGate.checkTpSlDirection` calls it
  with `displayed.entryPrice` for every `tpPrice`/`slPrice` in the payload.
  **This is the hard blocker:** even if the chart precheck is relaxed, the
  gated `modify` is still refused here.
- `src/services/paperExchange.ts:451` — `assertTpSlLevels` calls it with the
  position's entry, so the simulator refuses the same level.
- `TpSlCreateModal.svelte`, `TpSlEditModal.svelte` and `TpSlPriceInput.svelte`
  call the same predicate. `TradeSetupInputs.svelte` uses it for the
  pre-entry stop, where the entry-relative rule is correct.

**Latent second defect, exposed by the same change.** The paper engine derives
a plan's trigger direction from its distance to entry, not from the leg it is:

- `src/services/paperExchange.ts:514` — `planLeg`:
  `triggerDirection: trigger.gt(entry) ? "above" : "below"`.
- `src/services/paperExchange.ts:648` — `modifyTpSlPlan` re-derives it the
  same way after an edit.
- `src/services/paperExchange.ts:1804` — `hasCrossed` then fires `"above"`
  when `price >= level`.

With entry 100, price 110 and a long stop at 105, the plan is stored as
`"above"` and fires at the next tick — the **opposite** of a stop, which must
wait for the price to fall to 105. Today the validator hides this: a stop above
entry never reaches the simulator. Allowing the break-even stop without fixing
the direction would make the first such drag close the paper position
immediately.

## Cause

Two separate things are conflated under one rule:

1. **Position direction** — a long's exit stop must trigger when the price
   falls, a short's when it rises. This is a property of the position and the
   leg type, and it never depends on entry.
2. **Where a trigger may sit** — while opening, relative to the entry price;
   while an existing position is protected, relative to the live trigger price.
   The code applies the opening rule to both.

The paper engine's `triggerDirection` derivation is a second, independent
encoding of the same mistake: it reads the trigger's relation to entry as if
that were its direction.

## Required behaviour (decision)

For an **existing** position, TP/SL is validated against a **fresh reference
price** — the price the venue evaluates the trigger against (`slStopType` /
`tpStopType` default to `MARK_PRICE`):

| Side | Stop-loss | Take-profit |
| --- | --- | --- |
| Long | `0 < SL < ref` | `TP > ref` |
| Short | `SL > ref` | `0 < TP < ref` |

- Strict inequality on purpose: a level equal to the reference price is
  already on the trigger side and fires on the next tick.
- A long stop anywhere in `(0, ref)` is valid — including **above entry**.
- The pre-entry bracket keeps the entry-relative rule; there is no position
  and no live trigger price to measure against.

**What happens when the level is beyond the reference price — the decision.**
Refuse the drop with a distinct, explicit message; never close at market.
Rationale:

- A chart drag is one gesture with one glance; an immediate market close is an
  irreversible money action and cannot be distinguished from a mis-drag.
- Venues disagree about the same request: some reject an already-triggered
  level, some execute it at market. A client-side rule is the only
  deterministic, cross-venue answer.
- `Close position` already exists as the deliberate way to exit now.

Rejected alternative: TradingView-style "place it and let it fire" (immediate
close). It would need its own confirmation dialog and a separate intent; it is
not something a stray drag should be able to do.

## Technical requirements

1. **One predicate, two modes.** Add a position-mode validator (e.g.
   `validatePositionTpSlPrice(kind, price, { side, referencePrice }, tickSize)`)
   or a discriminated `mode` on `validateTpSlPrice`. Keep the existing
   entry-relative signature and behaviour for `place`; do not change
   `TradeSetupInputs`.
2. **Reference price is the live mark, and it must be fresh.** Source it from
   `MarketData.markPrice` + `markPriceUpdatedAt`
   (`src/stores/market/types.ts:22`) through `resolvePricedMark`
   (`src/services/priceResolution.ts:95`) with `MAX_MARK_PRICE_AGE_MS = 10_000`
   and `allowStale = false`. A stale or absent price refuses the drop
   (`referenceUnavailable`), because validating against an old price can allow
   a level that triggers instantly when the market has moved.
3. **The live gate must carry the reference price.** `ModifyTpSlParams.context`
   (`src/services/trade/tpSlService.ts`) currently carries only
   `{ side, entryPrice }`. Extend it (and the `displayed` facts the gate reads)
   with `referencePrice`; `checkTpSlDirection` uses position mode for
   `payload.action === "modify"` and entry mode for `place`. Without this, the
   gate keeps refusing what the chart now allows.
4. **Paper mirrors the venue.** `assertTpSlLevels` selects the mode by path —
   placement against entry, modification against `referencePrice(symbol)` —
   and `triggerDirection` is derived from `(position side, planType)`, not from
   entry:
   - long: SL `"below"`, TP `"above"`
   - short: SL `"above"`, TP `"below"`
5. **Every post-entry surface uses position mode**: chart drop, edit modal,
   create modal for an existing position, `TpSlPriceInput` when its host is
   post-entry, paper, gate. The pre-entry setup slider stays entry-relative.
6. **A refused drop must not leave a phantom line.** The drag moves the line
   optimistically; on any refusal call the existing `refreshTpSlLines()`
   (`CandleChartView.svelte`) so the line returns to the venue's resting level.
7. **Message.** A dedicated key (or an extended `orderGate.invalidTpSl`) that
   names the live price and the allowed side, in **both**
   `src/locales/locales/de.json` and `en.json`. No hardcoded string, no
   `entryPrice` wording for a position-level refusal.

## Fix

- `src/lib/calculators/tpsl.ts` — add the position-mode validator; keep
  `validateTpSlPrice` entry-relative.
- `src/components/shared/windows/CandleChartView.svelte` — resolve the fresh
  reference price in the price-lines effect, pass it to `dropPassesPrecheck`,
  refuse with the new message, restore the line.
- `src/services/orderGate.ts` — branch `checkTpSlDirection` on `modify` vs
  `place`; fail closed on a missing/stale reference.
- `src/services/trade/tpSlService.ts` + the adapter context — thread
  `referencePrice` into the modify intent.
- `src/services/paperExchange.ts` — mode by path, and the `triggerDirection`
  correction in `planLeg` / `modifyTpSlPlan`.
- `TpSlCreateModal.svelte`, `TpSlEditModal.svelte`, `TpSlPriceInput.svelte` —
  position mode where a position exists.
- Locales and the affected tests.

Leave alone: the pre-entry stop rule, the tick-snapping and Decimal handling in
`priceLineManager.ts`, and the break-even line (display only).

## Acceptance criteria

- [x] Long, entry 100, fresh reference 110: SL 105 is accepted and a `modify`
      is signed; SL 110 and 111 are refused and nothing is signed.
- [x] Short, entry 100, fresh reference 90: SL 95 is accepted; SL 90 and 89
      are refused.
- [x] The same break-even level is accepted by the chart drag, the edit modal,
      the paper simulator and the gate — no surface disagrees.
- [x] A level equal to the reference price is refused.
- [x] A missing or stale reference price refuses with `referenceUnavailable`;
      nothing is sent on a fail-open path.
- [x] Paper: a long SL at 105 with entry 100 does **not** fire at price 110;
      it fires when the price falls to 105. A short stop mirrors.
- [x] Pre-entry brackets still require a long stop below entry (unchanged).
- [x] A refused drop restores the chart line to the resting order's real
      price.
- [x] New refusal text exists in both locales.
- [x] Each test above fails before its fix (the direction test fails on the
      current `trigger.gt(entry)` derivation).

## Implementation notes

- The rule is `checkPositionTpSlPrice` in `src/lib/calculators/tpsl.ts`; the
  gate, chart, both modals, the price input and the paper simulator call it.
- The live gate judges against the market for `/api/tpsl` `modify` and
  `modify-position` always, and for creates when the caller hands in a
  reference (every UI surface does). The automated attach-protection after an
  entry (`orderPlacementService`, live grid) passes none and keeps the entry
  rule, so a fill that has already moved past the stop still sends it to the
  venue instead of leaving the entry unprotected.

The price input's slider still spans from the entry, so a stop on the profit
side is typed into the price field, not dragged there.

## Out of scope

- Trailing stops.
- Auto-closing the position when a level is dragged beyond the reference price
  (the rejected alternative).
- Liquidation/ADL behaviour.
- Mapping every venue's immediate-trigger error text; the client precheck
  covers the normal case, and a boundary race still surfaces the venue message
  through the existing toast.
- Stops attached to pending entry orders (pre-entry rule stays as it is).

## Links

- `src/lib/calculators/tpsl.ts` — `validateTpSlPrice`
- `src/components/shared/windows/CandleChartView.svelte` — `dropPassesPrecheck`, `handleTpSlDrop`
- `src/services/orderGate.ts` — `checkTpSlDirection`
- `src/services/paperExchange.ts` — `assertTpSlLevels`, `planLeg`, `modifyTpSlPlan`, `hasCrossed`
- `src/services/priceResolution.ts` — `resolvePricedMark`, `MAX_MARK_PRICE_AGE_MS`
- `src/stores/market/types.ts` — `MarketData.markPrice`, `markPriceUpdatedAt`
- `src/services/trade/tpSlService.ts` — `ModifyTpSlParams`
- BUG-0550 (introduced the shared direction validator this builds on)
- BUG-0662 (the drop's position/plan ownership precheck)
- BUG-0663 (the drag's confirmation path)
