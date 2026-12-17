---
id: BUG-0983
title: TpSlEditModal forwards unstripped leg ids without sourceOrderId and shows literal apiErrors.generic for code-only errors
type: bug
status: ready
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [FEAT-0985]
---

# BUG-0983 — TpSlEditModal forwards unstripped leg ids without sourceOrderId and shows literal apiErrors.generic for code-only errors

## Symptom

When editing a TP/SL order in `TpSlEditModal`, two edge-case hazards mirror what
`BUG-0969` fixed in `CandleChartView`:

1. If an order row lacks `sourceOrderId` (e.g. a WebSocket-pushed or partially
   hydrated leg carrying a synthetic `<id>-tp` / `<id>-sl` `orderId`), the
   modal forwards `order.orderId` verbatim to `modifyTpSlOrder`.
2. If `modifyTpSlOrder` rejects with a code-only `BitunixApiError` whose
   `rawMessage` is `"apiErrors.generic"` or `"apiErrors.invalidResponse"`
   (because `BitunixApiError` defaults `rawMessage` to `message`), the modal
   renders the literal i18n key string instead of `"API Error (<code>)"` or a
   localized fallback.

## Evidence

**Derived** from code review of PR #5036 (`BUG-0969`, where changing
`TpSlEditModal.svelte` was explicitly out of scope):

- `src/components/shared/TpSlEditModal.svelte:213` resolves
  `orderId: order.sourceOrderId || order.orderId || order.id || order.planId || ""`
  without calling `resolveTpSlDragOrderId`, so a row missing `sourceOrderId`
  can pass a synthetic leg id verbatim.
- `src/components/shared/TpSlEditModal.svelte:259` resolves
  `error = getDisplayMessage(e, $_) || $_("errors.modifyFailed")` without
  filtering generic i18n placeholder strings, consulting code fallback, or
  sanitizing sensitive tokens.

## Cause

`TpSlEditModal` predates the shared resolver (`resolveTpSlDragOrderId`) and
unified venue action error formatter (`formatVenueActionError`, `FEAT-0985`).

## Fix

- Resolve the modal's `orderId` through existing `resolveTpSlDragOrderId` with
  `requireNumeric: !paperState.enabled && activeExchange().id === "bitunix"`
  (preserving `order.sourceOrderId` precedence and `order.orderId || order.id || order.planId || ""`
  candidate lookup); on refusal, show `trade.tpSlDragUnresolvableId` and do not
  call `modifyTpSlOrder` (nor open the confirmation dialog).
- Resolve `dispatchSave` catch errors through `formatVenueActionError` (from
  `FEAT-0985`) with the same TP/SL error policy as `CandleChartView` (`maxLength: 200`,
  `useCodeFallback: true`, `translateGenericKeys: ["apiErrors.generic", "apiErrors.invalidResponse"]`,
  `fallbackKey: "errors.modifyFailed"`, sensitive-token masking).
- Leave `src/services/tpslNormalize.ts` (branded `VenueOrderId` + rename to
  `resolveTpSlOrderId` is owned by `FEAT-0987`, which depends on this item) and
  the `/api/tpsl` wire format unchanged.

## Acceptance criteria

- [ ] A component test reproduces forwarding a synthetic leg id when
      `sourceOrderId` is absent and fails without the fix
- [ ] A component test reproduces rendering literal `apiErrors.generic` for a
      code-only `BitunixApiError` in `TpSlEditModal` and fails without the fix
- [ ] Both tests pass with the fix: unresolvable synthetic leg ids are refused
      locally before confirmation/transport, and code-only API errors render
      `"API Error (<code>)"` or a localized message
- [ ] A component test verifies sensitive tokens (`SIGNING_*`, `Bearer`,
      >=32-char hex) in `modifyTpSlOrder` errors are masked to localized
      `apiErrors.generic`

## Out of scope

- Introducing branded `VenueOrderId` or renaming `resolveTpSlDragOrderId` to
  `resolveTpSlOrderId` (tracked in `FEAT-0987`, sequenced after this item).
- Changing `/api/tpsl` wire format or `tpSlService.ts`.
- Changing chart TP/SL drag behavior (`BUG-0969`).

## Links

- BUG-0969 — chart TP/SL drag error surfacing and synthetic leg id refusal
- BUG-0953 — `extractEntryErrorDetail` for code-only `BitunixApiError`
- FEAT-0985 — unified venue action error formatter
- FEAT-0987 — branded `VenueOrderId` TP/SL resolution boundary (follows this item)
