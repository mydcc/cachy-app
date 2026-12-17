---
id: FEAT-0985
title: Unify venue action error formatting and sanitization across order flows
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

# FEAT-0985 — Unify venue action error formatting and sanitization across order flows

## Problem

Three trading action surfaces now carry separate error-formatting and
sanitization helpers (`formatCloseAllReason` in `src/services/tradeService.ts`,
`extractEntryErrorDetail` in `src/utils/errorUtils.ts`, and
`resolveTpSlDragErrorMessage` in
`src/components/shared/windows/CandleChartView.svelte`), while
`TpSlEditModal.svelte` still calls `getDisplayMessage` directly without generic
placeholder suppression, code fallback, or token sanitization. Divergent helpers
invite regressions where one surface leaks raw i18n keys (`apiErrors.generic`),
uninterpolated `{placeholder}` templates, or sensitive token patterns while
another masks them.

## Proposal

Extract a single shared `formatVenueActionError` helper (plus reusable
`containsSensitiveErrorToken` and `sanitizeErrorText` primitives) in
`src/utils/errorUtils.ts` that handles:

1. Abort / timeout domain mapping (optional caller overrides for `AbortError` /
   `TimeoutError`).
2. `DisplayableError.formatDisplayMessage(t)` and `BitunixApiError.rawMessage`
   extraction via `getDisplayMessage`.
3. Generic placeholder suppression (`""`, `"apiErrors.generic"`,
   `"apiErrors.invalidResponse"`, `"Unknown API Error"`) with code-preserving
   `"API Error (<code>)"` fallback for meaningful non-sentinel codes (`!== "0"`,
   `!== "-1"`).
4. Sensitive-token masking (`SIGNING_*`, `Bearer <token>`, ≥32-char hex tokens)
   back to localized `apiErrors.generic`.
5. Dotted i18n key translation with uninterpolated `{placeholder}` suppression
   and single-line length capping (`200` chars with `…`).

Migrate `tradeService.ts` (`formatCloseAllReason`), `CandleChartView.svelte`
(`resolveTpSlDragErrorMessage`), and `extractEntryErrorDetail` onto this shared
implementation while preserving every existing surface contract.

## Acceptance criteria

- [ ] `src/utils/errorUtils.ts` exports `formatVenueActionError`,
      `containsSensitiveErrorToken`, and `sanitizeErrorText` with comprehensive
      unit tests in `src/utils/errorUtils.test.ts`
- [ ] `tradeService.ts` (`formatCloseAllReason`) and `CandleChartView.svelte`
      (`resolveTpSlDragErrorMessage`) delegate to the shared helper instead of
      maintaining duplicated regex/truncation/fallback logic
- [ ] `extractEntryErrorDetail` reuses the shared generic-placeholder and
      code-fallback rules without changing existing order-entry behavior
- [ ] Existing Close-All, PlaceOrderPanel, and CandleChartView error-surfacing
      tests continue to pass without weakening any assertion

## Out of scope

- Migrating `TpSlEditModal.svelte` (tracked separately in `BUG-0983`).
- Changing wire formats, `BitunixApiError` construction, or server routes.

## Open questions

None.

## Links

- `src/utils/errorUtils.ts`
- `src/services/tradeService.ts` (`formatCloseAllReason`)
- `src/components/shared/windows/CandleChartView.svelte` (`resolveTpSlDragErrorMessage`)
- `BUG-0953`, `BUG-0969`, `BUG-0970`, `BUG-0983`
