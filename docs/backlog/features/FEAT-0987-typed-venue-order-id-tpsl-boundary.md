---
id: FEAT-0987
title: Introduce branded VenueOrderId type for TP/SL order resolution boundaries
type: feature
status: done
assignee: antigravity
branch: refactor/feat-0987-typed-venue-order-id
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [BUG-0983]
---

# FEAT-0987 — Introduce branded VenueOrderId type for TP/SL order resolution boundaries

## Problem

Bitunix TP/SL rows carry both legs on one venue row, so `normalizeTpSlRow` and
`tpSlState.updateFromWs` split them into synthetic leg keys (`${baseId}-tp`,
`${baseId}-sl`) stored in `TpSlOrder.orderId` while storing the real venue row
id in `sourceOrderId`. Both fields and `ModifyTpSlParams.orderId` are plain
`string`, so TypeScript allows any UI caller to pass an unresolved synthetic
leg key straight into `modifyTpSlOrder` — the exact bug pattern behind
`BUG-0969` and `BUG-0983`.

## Proposal

After `BUG-0983` aligns `TpSlEditModal.svelte` onto the runtime leg-id resolver,
introduce compile-time enforcement in `src/services/tpslNormalize.ts` and thread
the brand end-to-end across the TP/SL modify boundary so the type is never
widened back to plain `string` before reaching `tpSlService`:

1. Export branded `VenueOrderId = string & { readonly __brand: "VenueOrderId" }`
   and `resolveTpSlOrderId` (keeping `resolveTpSlDragOrderId` as a
   backwards-compatible alias returning the exact same branded resolution type).
2. Export `asVenueOrderId(id: string): VenueOrderId` strictly for validated
   resolver internals and unit/component test fixtures (`*.test.ts`); UI
   components under `src/components/` must never call `asVenueOrderId` directly.
3. Thread `VenueOrderId` end-to-end through:
   - `ModifyTpSlParams.orderId` (`src/services/trade/tpSlService.ts`)
   - `TradingPort.modifyTpSlOrder` (`src/services/exchange/types.ts`)
   - `TpSlModifyRequest.orderId` (`src/components/shared/windows/CandleChartView.svelte`)
   - `pendingSave.orderId` (`src/components/shared/TpSlEditModal.svelte`)
4. Update `CandleChartView.svelte` and `TpSlEditModal.svelte` to call
   `resolveTpSlOrderId` directly (zero runtime behavior change; zero blind
   casts in UI components), and remove the redundant widening ternary at
   `CandleChartView.svelte:988-996` (`plan?.sourceOrderId === baseId ? plan.sourceOrderId : baseId`,
   which widens branded `baseId` back to plain `string` via `plan.sourceOrderId`),
   passing `baseId` (`VenueOrderId`) directly to `submitTpSlModify`.

## Acceptance criteria

- [x] `src/services/tpslNormalize.ts` exports `VenueOrderId`, `asVenueOrderId`
      (documented for validated boundaries/tests only), and `resolveTpSlOrderId`
      (with `resolveTpSlDragOrderId` kept as a typed alias) returning
      `{ ok: true; orderId: VenueOrderId; source: TpSlOrderIdResolutionSource }`
- [x] `ModifyTpSlParams.orderId` (`src/services/trade/tpSlService.ts`),
      `TradingPort.modifyTpSlOrder` (`src/services/exchange/types.ts`),
      `TpSlModifyRequest.orderId` (`CandleChartView.svelte`), and
      `pendingSave.orderId` (`TpSlEditModal.svelte`) all require `VenueOrderId`
      (never widened back to plain `string`)
- [x] Zero `asVenueOrderId` or `as VenueOrderId` casts appear under
      `src/components/` — both `CandleChartView.svelte` and
      `TpSlEditModal.svelte` obtain `VenueOrderId` exclusively from
      `resolveTpSlOrderId`
- [x] `src/services/tpslNormalize.test.ts` covers `resolveTpSlOrderId` (and
      `resolveTpSlDragOrderId` alias parity) including stored-row, stripped
      numeric leg, case-insensitive suffix refusal, and `requireNumeric` modes
- [x] TypeScript type-checking (`svelte-check` / `tsc`) passes with zero errors
      and existing TP/SL unit/component tests pass

## Out of scope

- Runtime bug fixes in `TpSlEditModal.svelte` (owned by `BUG-0983`, prerequisite).
- Renaming `TpSlOrder.orderId` across unrelated stores/WS channels or altering
  `/api/tpsl` JSON wire payloads.
- Rewriting non-TP/SL order placement/cancel interfaces.

## Open questions

None.

## Links

- `src/services/tpslNormalize.ts`
- `src/services/trade/tpSlService.ts` (`ModifyTpSlParams`)
- `src/services/exchange/types.ts` (`TradingPort.modifyTpSlOrder`)
- `src/components/shared/windows/CandleChartView.svelte`
- `src/components/shared/TpSlEditModal.svelte`
- `BUG-0969`, `BUG-0983`
