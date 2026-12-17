---
id: BUG-0971
title: Close-position dialog order is rejected on Bitunix with 30019 same-direction reduce-only
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-0971 — Close-position dialog order is rejected on Bitunix with 30019 same-direction reduce-only

## Symptom

2026-12-16 on `dev.cachy.app` (Bitunix live, second open position,
SOLUSDT, quantity 0.93, 100 % slider): clicking "Position schließen" in
the Positions tab's close dialog failed with the error shown in the
dialog:

```
Bitunix Error: 30019 Reduce-Only order must be in the opposite direction
```

The position stayed open. The trader then closed the same position
successfully with Flash Close. The modal's "Position schließen" submit
button was also barely readable in the same dialog (separate UI bug,
BUG-0972).

## Evidence

**Demonstrated** — live incident with the venue's error code and text.
The mechanism is derived from the code:

- `ClosePositionModal.handleClose` calls
  `activeExchange().trading.closePosition({ symbol, positionSide,
  amount })` (`src/components/shared/ClosePositionModal.svelte`).
- `closePosition()` builds the close fields through
  `buildCloseOrderFields(positionSide, positionId)`
  (`src/services/trade/closePosition.ts:91`), which returns **the
  position's own side** for Bitunix: long → `side: "BUY"`, short →
  `side: "SELL"`, with `tradeSide: "CLOSE"`
  (`src/services/trade/flashClose.ts:116-125`, the BUG-0062/0063
  hedge-mode contract).
- The same payload also sends `reduceOnly: true` unconditionally
  (`src/services/trade/closePosition.ts`, `gatedRequest` payload,
  `reduceOnly: true` beside `tradeSide`/`positionId`).
- Bitunix's documented error 30019 is "Order failed. A [Reduce-only]
  order can not be in the same direction as the open position"
  (`docs/bitunix-api/09_error_codes.md:54`). The `place_order` reference
  uses the same-side convention for a close (`side: "BUY",
  tradeSide: "CLOSE", positionId`) with `reduceOnly: false`
  (`docs/bitunix-api/07_trade.md:585-609`).
- Flash Close succeeded because `flashClosePosition` uses the native
  `flash-close-position` endpoint whenever the position has a
  `positionId` (`src/services/trade/flashClose.ts`, provider bitunix
  branch), not `place-order` with `reduceOnly`. Its `place-order`
  fallback builds the same conflicting pair and is expected to hit the
  same 30019 if reached.

## Cause

The close request sends two contradictory instructions to Bitunix:
`side` is the **position's side** (per the documented `tradeSide:
CLOSE` close convention) while `reduceOnly: true` tells the venue the
order must be in the **opposite** direction. The venue rejects the
pair with 30019 before any close is placed. The error is surfaced
correctly by the dialog via `getDisplayMessage`, so the trader sees the
venue's real reason.

## Fix

- For Bitunix's same-side `tradeSide: "CLOSE"` close via `place-order`,
  stop sending `reduceOnly: true` (omit or send `false`, matching the
  documented example). Keep the gate intent `kind: "reduce"` and the
  existing `tradeSide`/`positionId` fields.
- Apply the same correction to `flashClosePosition`'s `place-order`
  fallback; leave the native `flash-close-position` branch unchanged.
- Keep Bitget's UTA close fields (`side` opposite, `posSide`,
  `reduceOnly: true`) unchanged.
- Add tests asserting the Bitunix `closePosition` and fallback
  `flashClosePosition` payloads do not send a same-direction
  `reduceOnly: true`.
- Live verification only by the account holder: open/close real
  position through the dialog; no order is placed by the agent.

## Acceptance criteria

- [x] A test reproduces the same-side `reduceOnly: true` payload for a
      Bitunix close and fails without the fix
- [ ] Closing through the close-position dialog succeeds on Bitunix
      (live check by the holder), including a partial close
- [x] Flash Close's native path and Bitget UTA close behavior are
      unchanged
- [x] Gate classification still treats the close as `reduce` and fails
      closed on invalid live Bitunix `tradeSide: "CLOSE"` shapes
      (`reduceOnly: true`, missing `positionId`, or missing/non-positive
      `positionAmount`)

## State / What shipped

- Fixed in PR #5010:
  - `src/services/trade/closePosition.ts`: send `reduceOnly: false` on Bitunix `tradeSide: "CLOSE"` `place-order` closes (Bitget UTA spread still overrides last).
  - `src/services/trade/flashClose.ts`: send `reduceOnly: false` on the `place-order` fallback (native `flash-close-position` and Bitget UTA unchanged).
  - `src/services/trade/gridOrder.ts` and `src/services/alertEngine/liveGridEnvironment.ts`: send `reduceOnly: false` on Bitunix grid `leg === "close"` orders and mirror messages (Bitget UTA overrides unchanged).
  - `src/services/alertEngine/liveGridVenueReads.ts`: keep `reduceOnly === true` ahead of the opportunistic `tradeSide` fallback in trade-history side inference and document the intentional fail-closed REST pending-order behavior.
  - `src/services/orderGate.ts` (+ `en.json`/`de.json`/`schema.d.ts` for `orderGate.fields.positionAmount` and `orderGate.fields.tradeSide`): reject non-reduce `place-order` intents carrying `tradeSide: "CLOSE"`, and fail closed on live Bitunix `place-order` reduce intents carrying `tradeSide: "CLOSE"` when `reduceOnly: true` (`mismatch("reduceOnly")`), when `payload.positionId` or `displayed.positionId` is missing (`missing("positionId")`), or when `displayed.positionAmount` is missing/non-Decimal/non-finite/non-positive (`missing("positionAmount")`); paper mode and Bitget UTA unaffected.
- Live acceptance criterion remains unticked pending account-holder verification on live Bitunix (agents never place live orders); tracked post-merge in `docs/TODO.md` (#38).

## Out of scope

- Changing Bitunix's same-side `side` + `tradeSide: CLOSE` convention
  from BUG-0062/0063.
- BUG-0972 (unreadable submit button contrast).
- BUG-0970 (account-wide close-all without symbol).
- BUG-0979 (latent unused `/api/orders` `close-position` route shape in `bitunixBodies.ts` / `venueBodies.ts`).

## Links

- BUG-0062, BUG-0063 — Bitunix close side/tradeSide/positionId contract
- BUG-0970 — account-wide close-all failure from the 2026-12-15 session
- BUG-0979 — Bitunix `close-position` API action emits `reduceOnly=true` without `tradeSide` or `positionId`
- `docs/bitunix-api/07_trade.md`, `docs/bitunix-api/09_error_codes.md`
