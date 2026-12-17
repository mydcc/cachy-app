---
id: FEAT-0987
title: Introduce branded VenueOrderId type for TP/SL order resolution boundaries
type: feature
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# FEAT-0987 — Introduce branded VenueOrderId type for TP/SL order resolution boundaries

## Problem

Bitunix TP/SL rows carry both legs on one venue row, so `normalizeTpSlRow` and
`tpSlState.updateFromWs` split them into synthetic leg keys (`${baseId}-tp`,
`${baseId}-sl`) stored in `TpSlOrder.orderId` while storing the real venue row
id in `sourceOrderId`. Both fields are plain `string`, so TypeScript allows any
UI caller to pass a synthetic leg key straight into `modifyTpSlOrder` — the
exact bug pattern behind `BUG-0969` and `BUG-0983`.

## Proposal

Introduce explicit branded domain types in `src/services/tpslNormalize.ts`:

- `VenueOrderId` (`string & { readonly __brand: "VenueOrderId" }`) returned by
  the TP/SL id resolver (`resolveTpSlOrderId`, with `resolveTpSlDragOrderId`
  preserved as a backwards-compatible alias returning the same branded type).
- `SyntheticTpSlLegKey` / `TpSlRowKey` documentation and helper (`asVenueOrderId`
  only at validated resolver/store boundaries, never blind casts in UI
  components).
- Update `CandleChartView.svelte` and `TpSlEditModal.svelte` to consume the
  resolved `VenueOrderId` directly from `resolveTpSlOrderId`, and tighten the
  resolver return type so callers cannot confuse unresolved leg keys with
  validated venue ids.

## Acceptance criteria

- [ ] `src/services/tpslNormalize.ts` exports `VenueOrderId` and
      `resolveTpSlOrderId` (with `resolveTpSlDragOrderId` kept as an alias)
      returning `{ ok: true; orderId: VenueOrderId; source: TpSlOrderIdResolutionSource }`
- [ ] `CandleChartView.svelte` and `TpSlEditModal.svelte` obtain the order id
      for `modifyTpSlOrder` exclusively via `resolveTpSlOrderId`
- [ ] `src/services/tpslNormalize.test.ts` covers `resolveTpSlOrderId` (and
      `resolveTpSlDragOrderId` alias parity) including stored-row, stripped
      numeric leg, case-insensitive suffix refusal, and `requireNumeric` modes
- [ ] TypeScript type-checking (`svelte-check` / `tsc`) passes with zero errors

## Out of scope

- Renaming `TpSlOrder.orderId` across unrelated stores/WS channels or altering
  `/api/tpsl` JSON wire payloads.
- Rewriting non-TP/SL order placement/cancel interfaces.

## Open questions

None.

## Links

- `src/services/tpslNormalize.ts`
- `src/components/shared/windows/CandleChartView.svelte`
- `src/components/shared/TpSlEditModal.svelte`
- `BUG-0969`, `BUG-0983`
