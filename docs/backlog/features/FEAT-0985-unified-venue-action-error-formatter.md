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
placeholder suppression, code fallback, or token sanitization (`BUG-0983`).
Divergent helpers invite regressions where one surface leaks raw i18n keys
(`apiErrors.generic`), uninterpolated `{placeholder}` templates, or sensitive
token patterns while another masks them.

## Proposal

Extract shared error-formatting and sanitization primitives in
`src/utils/errorUtils.ts`:

- `isGenericVenueErrorText(value: string): boolean` — matches `""`,
  `"apiErrors.generic"`, `"apiErrors.invalidResponse"`, and
  `"Unknown API Error"`.
- `containsSensitiveErrorToken(value: string): boolean` — matches
  `\bSIGNING_[A-Z_]+\b`, `\bBearer\s+\S+/i`, and `\b[A-Fa-f0-9]{32,}\b`.
- `sanitizeErrorText(value: string, maxLength = 200): string` — collapses
  whitespace to a single line and truncates to `maxLength` with trailing `…`.
- `formatVenueActionError(e: unknown, options: FormatVenueActionErrorOptions): string`
  with explicit per-surface policy options:
  - `t: Translate`
  - `maxLength?: number` (default `200`)
  - `fallbackKey?: TranslationKey | null` (`null` = return `""` when no usable
    detail exists, e.g. Close-All reason suffix; otherwise `t(fallbackKey)`)
  - `mapErrorName?: Partial<Record<string, TranslationKey>>` (e.g. `AbortError`,
    `TimeoutError`)
  - `translateDottedKeys?: boolean` (translate arbitrary dotted keys, falling
    back to `t("apiErrors.generic")` when missing/untranslated, and suppressing
    uninterpolated `{placeholder}` templates)
  - `translateGenericKeys?: readonly TranslationKey[]` (keys like
    `"apiErrors.generic"` / `"apiErrors.invalidResponse"` translated directly
    when code fallback yields nothing)
  - `suppressPlaceholders?: boolean` (suppress `{placeholder}` templates)
  - `useCodeFallback?: boolean` (consult `extractEntryErrorDetail` when display
    text is generic so non-sentinel `BitunixApiError` codes render as
    `"API Error (<code>)"`)
  - `catchToEmpty?: boolean` (wrap formatting in `try/catch` returning `""` so
    a faulty formatter never masks a caller's failure path)

Sensitive-token masking (`containsSensitiveErrorToken`) MUST run on the final
candidate output of **every** branch (including `extractEntryErrorDetail` and
code-fallback outputs), replacing any match with `t("apiErrors.generic")` (or
`"apiErrors.generic"` in translator-less `extractEntryErrorDetail`).

### Surface policy matrix (preserves existing contracts)

| Surface | Caller | `maxLength` | `mapErrorName` | `useCodeFallback` | `translateDottedKeys` / `suppressPlaceholders` | Missing / generic fallback |
| --- | --- | --- | --- | --- | --- | --- |
| Close-All reason | `tradeService.ts` (`formatCloseAllReason`) | `140` | `AbortError` -> `trade.closeAllAborted`, `TimeoutError` -> `orderEntry.errors.statusUnknown` | `false` | `true` / `true` | `""` (empty / `"undefined"` / `"null"` / `{placeholder}` / caught error); missing dotted key -> `t("apiErrors.generic")` |
| Chart TP/SL drag | `CandleChartView.svelte` (`resolveTpSlDragErrorMessage`) | `200` | none | `true` | `false` / `false` | `t("apiErrors.generic")` or `t("apiErrors.invalidResponse")` if display was that key; else `t("errors.modifyFailed")` |
| Order entry detail | `errorUtils.ts` (`extractEntryErrorDetail`, no `t`) | raw (no cap) | none | `true` | `false` / `false` | Returns trimmed display or `"API Error (<code>)"`; returns `"apiErrors.generic"` if sensitive token detected |

`TpSlEditModal.svelte` will adopt the Chart TP/SL drag policy in `BUG-0983`.

## Acceptance criteria

- [ ] `src/utils/errorUtils.ts` exports `formatVenueActionError`,
      `containsSensitiveErrorToken`, `sanitizeErrorText`, and
      `isGenericVenueErrorText` with unit tests in `src/utils/errorUtils.test.ts`
      covering every policy option and branch
- [ ] `containsSensitiveErrorToken` is enforced on the final output of every
      branch (including code-fallback strings), proven by masking tests for
      `SIGNING_*`, `Bearer <token>`, and >=32-char hex strings on Close-All,
      Order Entry (`extractEntryErrorDetail`), and Chart TP/SL drag
- [ ] `tradeService.ts` (`formatCloseAllReason`) and `CandleChartView.svelte`
      (`resolveTpSlDragErrorMessage`) delegate to `formatVenueActionError` using
      the policy matrix above instead of maintaining duplicated regex,
      truncation, or generic-placeholder logic
- [ ] `extractEntryErrorDetail` reuses `isGenericVenueErrorText` and
      `containsSensitiveErrorToken` without breaking any existing order-entry
      behavior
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
