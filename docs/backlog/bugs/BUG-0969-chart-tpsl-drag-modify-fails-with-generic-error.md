---
id: BUG-0969
title: Chart TP/SL drag modify fails with the literal apiErrors.generic while the edit modal succeeds
type: bug
status: done
assignee: antigravity
branch: fix/bug-0969-chart-tpsl-drag-modify
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# BUG-0969 — Chart TP/SL drag modify fails with the literal apiErrors.generic while the edit modal succeeds

## Symptom

2026-12-15 on `dev.cachy.app` (Bitunix live, one open position): dragging
the stop-loss line in the chart window (`CandleChartView`) failed with the
toast "TP/SL-Aktualisierung fehlgeschlagen: apiErrors.generic". The same
TP/SL change through the edit modal (`TpSlEditModal`) worked. The trader
could not adjust the stop from the chart, and the error text was an
untranslated i18n key instead of the venue's reason.

## Evidence

**Demonstrated** — live incident above; the message mechanism is also
derived from the code:

- The chart path catches and interpolates `e.message` verbatim into
  `trade.tpSlUpdateFailed` and logs only that string
  (`src/components/shared/windows/CandleChartView.svelte`,
  `dispatchTpSlModify`). It never shows the venue's raw message.
- The modal path documents exactly this trap: "Prefer rawMessage on
  BitunixApiError — `e.message` carries the i18n key "apiErrors.generic""
  (`src/components/shared/TpSlEditModal.svelte:257-259`) and resolves the
  display text through `getDisplayMessage`. The chart does not.
- Both paths call the same gated service:
  `activeExchange().trading.modifyTpSlOrder` →
  `tradeService.modifyTpSlOrder` → `tpSlService.modifyTpSlOrder`
  (`src/services/trade/tpSlService.ts:344`, `/api/tpsl` action `modify`).
- The callers differ in what they resolve before the call:
  - orderId: chart `storedRow?.sourceOrderId || stripLegSuffix(orderId, leg)`
    (`CandleChartView.svelte:903-904,952-958`); modal
    `order.sourceOrderId || order.orderId || order.id || order.planId || ""`
    (`TpSlEditModal.svelte:213`).
  - symbol: chart the normalized chart symbol; modal the row's symbol.
  - qty: modal sends `amount` when set; chart sends none.
  - tickSize: chart `undefined` when the symbol meta is missing; modal
    always passes a derived value.

## Cause

Two parts:

1. **Demonstrated (code):** the chart toast cannot show the real failure.
   `BitunixApiError.message` is the literal key `apiErrors.generic`, and
   only the modal translates it through `rawMessage`. Whatever the venue
   answered is lost in the chart path (the log line stores only the key).
2. **Unknown, narrowed:** why the modify itself was rejected. Ranked
   candidates: (a) orderId resolution fell through to `stripLegSuffix`,
   which strips only a numeric base — a non-numeric base sends the
   synthetic leg id (`<id>-sl`) to a venue that resolves by id alone
   (the hazard is described in the handler's own comment,
   `CandleChartView.svelte:886-891`); (b) symbol normalization mismatch
   between chart symbol and the stored row's symbol; (c) a payload
   difference the venue rejects (qty/tickSize). Which branch was taken in
   the incident is not evidenced, because the log carries only the
   generic key.

## Fix

- Chart catch: resolve the display message like the modal
  (`getDisplayMessage`/rawMessage) and log the raw venue message/code
  plus which orderId-resolution branch produced `venueOrderId`.
- If the stored row is missing and the base id cannot be resolved (or a
  non-numeric id reaches live Bitunix), refuse the drop locally with a
  dedicated unresolvable-order-reference toast (`trade.tpSlDragUnresolvableId`),
  synchronously snap the chart line back to its pre-drag level, and trigger a
  refetch instead of sending a synthetic leg id to the venue.
- Leave the modal path and the `tpSlService` wire format unchanged.

## Acceptance criteria

- [x] A test reproduces the chart toast showing the literal
      `apiErrors.generic` for a `BitunixApiError` and fails without the fix
- [x] A test pins the orderId resolution when the stored row is missing
      (numeric and non-numeric base ids)
- [x] The chart toast shows the venue's raw reason, and the log line
      carries it
- [ ] Live verification by the account holder only (drag SL in chart,
      modal path unchanged) — no order is placed by the agent (tracked in
      `docs/TODO.md` #41)

## Out of scope

- Changing the `/api/tpsl` wire format or the modal's behaviour.
- Re-verifying Bitunix modify semantics beyond what the failing request
  shows; if the venue rejects a well-resolved id, that becomes its own
  item with the raw message attached.

## Links

- BUG-0386 — drag sent the synthetic leg id to the venue (same hazard,
  earlier form)
- BUG-0660, BUG-0663, BUG-0777 — TP/SL drag resolution and serialization
- BUG-0983 — follow-up for the same synthetic leg id and code-only error
  hazards in `TpSlEditModal.svelte` (explicitly out of scope here)
- FEAT-0247 — chart TP/SL drag
