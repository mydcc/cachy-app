---
id: BUG-0983
title: TpSlEditModal forwards unstripped leg ids without sourceOrderId and shows literal apiErrors.generic for code-only errors
type: bug
status: done
assignee: antigravity
branch: fix/bug-0983-tpsl-edit-modal-id-and-error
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

- Add a modal-scoped i18n key `trade.tpSlEditUnresolvableId` in both
  `src/locales/locales/en.json` and `src/locales/locales/de.json` (plus
  `npm run i18n:types` -> `src/locales/schema.d.ts`) interpolated with
  `{ values: { field } }` where `field = order.planType === "PROFIT" ? "TP" : "SL"`
  (avoiding `trade.tpSlDragUnresolvableId`'s chart-only wording `"from chart ... use the TP/SL edit dialog"`).
- Resolve the modal's `orderId` through existing `resolveTpSlDragOrderId` with
  `leg = order.planType === "PROFIT" ? "tp" : "sl"` and
  `requireNumeric: !paperState.enabled && activeExchange().id === "bitunix"`
  (preserving `order.sourceOrderId` precedence and `order.orderId || order.id || order.planId || ""`
  candidate lookup); on refusal, display `$_( "trade.tpSlEditUnresolvableId", { values: { field } })`
  and do not call `modifyTpSlOrder` (nor open the confirmation dialog).
- Resolve `dispatchSave` catch errors through `formatVenueActionError` (from
  `FEAT-0985`) with the same TP/SL error policy as `CandleChartView` (`maxLength: 200`,
  `useCodeFallback: true`, `translateGenericKeys: ["apiErrors.generic", "apiErrors.invalidResponse"]`,
  `fallbackKey: "errors.modifyFailed"`, sensitive-token masking).
- Leave `src/services/tpslNormalize.ts` (branded `VenueOrderId` + rename to
  `resolveTpSlOrderId` is owned by `FEAT-0987`, which depends on this item) and
  the `/api/tpsl` wire format unchanged.

## Acceptance criteria

- [x] A component test reproduces forwarding a synthetic leg id when
      `sourceOrderId` is absent and fails without the fix
- [x] A component test reproduces rendering literal `apiErrors.generic` for a
      code-only `BitunixApiError` in `TpSlEditModal` and fails without the fix
- [x] Both tests pass with the fix: unresolvable synthetic leg ids are refused
      locally before confirmation/transport with localized
      `trade.tpSlEditUnresolvableId` interpolated with `TP`/`SL` (never literal
      `{field}` and never chart-only wording); a non-sentinel code-only
      `BitunixApiError` (e.g. `code: 10002`, `message: "apiErrors.generic"`)
      renders exact `"API Error (10002)"`; and a sentinel `code: -1`
      `BitunixApiError` with `"apiErrors.generic"` renders localized
      `apiErrors.generic`
- [x] Happy-path component tests pin `sourceOrderId` precedence (row with
      `sourceOrderId: "9001"` + synthetic `orderId: "9001-sl"` forwards `"9001"`)
      and stripped numeric leg fallback (`orderId: "9001-sl"` without
      `sourceOrderId` forwards `"9001"`), preventing over-refusal regressions
- [x] Component tests cover `apiErrors.invalidResponse` translation, sentinel
      `"Unknown API Error"` -> localized `errors.modifyFailed`, and sensitive
      tokens (`SIGNING_*`, `Bearer`, >=32-char hex) masked to exact localized
      `apiErrors.generic` with zero raw residue
- [x] `trade.tpSlEditUnresolvableId` exists in both `en.json` and `de.json` and
      `src/locales/schema.d.ts` is updated via `npm run i18n:types`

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
