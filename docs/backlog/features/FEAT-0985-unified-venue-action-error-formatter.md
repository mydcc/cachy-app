---
id: FEAT-0985
title: Unify venue action error formatting and sanitization across order flows
type: feature
status: done
assignee: antigravity
branch: refactor/feat-0985-unified-venue-action-error-formatter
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

Four trading action surfaces now carry separate error-formatting and
sanitization helpers (`formatCloseAllReason` in `src/services/tradeService.ts`,
`extractEntryErrorDetail` in `src/utils/errorUtils.ts`, `detailText` in
`src/components/results/PlaceOrderPanel.svelte`, and
`resolveTpSlDragErrorMessage` in
`src/components/shared/windows/CandleChartView.svelte`), while
`TpSlEditModal.svelte` still calls `getDisplayMessage` directly without generic
placeholder suppression, code fallback, or token sanitization (`BUG-0983`).
Divergent helpers invite regressions where one surface leaks raw i18n keys
(`apiErrors.generic`), uninterpolated `{placeholder}` templates, or sensitive
token patterns (for example, `PlaceOrderPanel.detailText` masks `SIGNING_*`
with digits `[A-Z0-9_]+` but does not mask `Bearer` tokens or >=32-char hex
strings) while another masks them.

## Proposal

Extract shared error-formatting and sanitization primitives in
`src/utils/errorUtils.ts`:

- `isGenericVenueErrorText(value: string): boolean` — matches `""`,
  `"apiErrors.generic"`, `"apiErrors.invalidResponse"`, and
  `"Unknown API Error"`.
- `containsSensitiveErrorToken(value: string): boolean` — matches
  `SIGNING_[A-Z0-9_]+` (case-insensitive, including prefixed/suffixed forms),
  `\bBearer(?:\s+|:)\S+/i`, `>=32`-char hex runs (`[A-Fa-f0-9]{32,}`), bare
  JWTs (`eyJ…`), mixed-class base64 secrets/signatures, and key-value secret
  echoes (`apiKey=`, `password=`, `passphrase=`, `secret_key=`, etc.).
- `sanitizeErrorCode(code: unknown, maxLength = 64): string | number | undefined` —
  preserves finite numeric codes, trims/caps string codes, and omits strings
  matching `containsSensitiveErrorToken` so structured logs never leak raw
  sensitive codes.
- `sanitizeErrorText(value: string, maxLength = 200): string` — collapses
  whitespace to a single line and truncates to `maxLength` with trailing `…`
  (or keeps full single-line text when `maxLength === null`).
- `formatVenueActionError(e: unknown, options: FormatVenueActionErrorOptions): string`
  with explicit per-surface policy options:
  - `t: Translate` (internal translator calls for `apiErrors.generic`,
    `fallbackKey`, `mapErrorName`, and `translateGenericKeys` are guarded so
    a throwing translator never breaks rendering or skips error logging)
  - `maxLength?: number | null` (default `200`, `null` = no truncation cap)
  - `fallbackKey?: TranslationKey | null` (`null` = return `""` when no usable
    detail exists, e.g. Close-All reason suffix or `PlaceOrderPanel.detailText`;
    otherwise `t(fallbackKey)`)
  - `emptySentinelStrings?: readonly string[]` (literal display strings treated
    as empty, e.g. `["undefined", "null"]` for Close-All)
  - `mapErrorName?: Partial<Record<string, TranslationKey>>` (e.g. `AbortError`,
    `TimeoutError`)
  - `translateDottedKeys?: boolean` (translate arbitrary dotted keys via
    `^[a-z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$`, falling back to
    `t("apiErrors.generic")` when missing/untranslated, or on throw unless
    `catchToEmpty: true` is set, in which case throws yield `""`)
  - `translateGenericKeys?: readonly TranslationKey[]` (keys like
    `"apiErrors.generic"` / `"apiErrors.invalidResponse"` translated directly
    when code fallback yields nothing)
  - `suppressPlaceholders?: boolean | "all" | "translated"` (suppress strings
    containing `{identifier}` placeholders via linear `/\{[a-zA-Z0-9_]+\}/`,
    either on both translated dotted keys and raw prose (`true`/`"all"`) or
    only on translated dotted keys (`"translated"`), returning `""` or
    `t("apiErrors.generic")` per `placeholderFallback`: `"empty" | "generic"`)
  - `useCodeFallback?: boolean` (consult code fallback when display text is
    empty or generic so non-sentinel `BitunixApiError` codes render as
    `"API Error (<code>)"`)
  - `catchToEmpty?: boolean` (wrap formatting in `try/catch` returning `""` so
    a faulty formatter or throwing translator never masks a caller's failure path)

Sensitive-token masking (`containsSensitiveErrorToken`) MUST run on the final
candidate output of **every** branch (including `extractEntryErrorDetail`,
`PlaceOrderPanel.detailText`, `genericLabel`, and code-fallback outputs). When
a match is detected, it MUST replace the **entire** output with
`t("apiErrors.generic")` (or `"apiErrors.generic"` in translator-less
`extractEntryErrorDetail`, or `""` if even `t("apiErrors.generic")` throws or
leaks a sensitive token) — never substring replacement — so zero raw residual
text survives.

### Surface policy matrix (preserves existing contracts)

| Surface | Caller | `maxLength` | `mapErrorName` | `useCodeFallback` | `translateDottedKeys` / `suppressPlaceholders` | `emptySentinelStrings` & missing/generic fallback |
| --- | --- | --- | --- | --- | --- | --- |
| Close-All reason | `tradeService.ts` (`formatCloseAllReason`) | `140` | `AbortError` -> `trade.closeAllAborted`, `TimeoutError` -> `orderEntry.errors.statusUnknown` | `false` | `true` / `true` (`"empty"`) | `["undefined", "null"]` -> `""`; empty / `{identifier}` / caught error (incl. throwing dotted-key `t`) -> `""`; missing dotted key -> `t("apiErrors.generic")` |
| Chart TP/SL drag | `CandleChartView.svelte` (`resolveTpSlDragErrorMessage`) | `200` | none | `true` | `false` / `false` | `t("apiErrors.generic")` or `t("apiErrors.invalidResponse")` if display was that key; else `t("errors.modifyFailed")` |
| Order entry panel detail | `PlaceOrderPanel.svelte` (`detailText`) | `null` (no cap) | none | `false` (already extracted upstream) | `true` / `"translated"` (`"generic"` for translated dotted keys with `{identifier}`) | Empty -> `""`; unknown/throwing/placeholder dotted key -> `t("apiErrors.generic")`; raw non-key prose preserved (single-line normalized, uncapped) unless sensitive token matches |
| Order entry detail | `errorUtils.ts` (`extractEntryErrorDetail`, no `t`) | `null` (raw) | none | `true` | `false` / `false` | Returns trimmed display or `"API Error (<code>)"`; returns exact `"apiErrors.generic"` if sensitive token detected |

`TpSlEditModal.svelte` will adopt the Chart TP/SL drag policy in `BUG-0983`.

## Acceptance criteria

- [x] `src/utils/errorUtils.ts` exports `formatVenueActionError`,
      `containsSensitiveErrorToken`, `sanitizeErrorText`, and
      `isGenericVenueErrorText` with unit tests in `src/utils/errorUtils.test.ts`
      covering every policy option and branch (including `emptySentinelStrings`,
      `maxLength`, `mapErrorName`, `translateDottedKeys`, `suppressPlaceholders`,
      `translateGenericKeys`, `useCodeFallback`, and `catchToEmpty`)
- [x] `containsSensitiveErrorToken` is enforced on the final output of every
      branch (including code-fallback strings), returning exact equality to
      localized `apiErrors.generic` (or `"apiErrors.generic"` in
      `extractEntryErrorDetail`) with zero raw residual text — proven by
      masking tests for `SIGNING_*` (including digits such as `SIGNING_ERR_401`),
      `Bearer <token>`, and >=32-char hex strings across Close-All,
      `extractEntryErrorDetail`, `PlaceOrderPanel.detailText`, and Chart TP/SL
      drag
- [x] `tradeService.ts` (`formatCloseAllReason`), `CandleChartView.svelte`
      (`resolveTpSlDragErrorMessage`), and `PlaceOrderPanel.svelte`
      (`detailText`) delegate to `formatVenueActionError` / shared primitives
      instead of maintaining duplicated regex, truncation, dotted-key, or
      generic-placeholder logic
- [x] Explicit unit/component tests pin the surface policy contracts that
      existing suites do not yet assert: Close-All 140-char truncation cap,
      `undefined` / `null` / `"undefined"` / `"null"` -> `""`, `AbortError` ->
      `trade.closeAllAborted`, `TimeoutError` -> `orderEntry.errors.statusUnknown`,
      `catchToEmpty`; Chart TP/SL drag 200-char cap, `apiErrors.generic`
      translation (when display is `"apiErrors.generic"` and code fallback
      yields nothing), `apiErrors.invalidResponse` translation, and
      `errors.modifyFailed` fallback (e.g. `"Unknown API Error"`); and
      `PlaceOrderPanel.detailText` returning `""` for `null`/`undefined`/empty
      input, masking sensitive tokens, and falling back to localized
      `apiErrors.generic` for unknown, throwing, or `{placeholder}` dotted keys
- [x] `extractEntryErrorDetail` reuses `isGenericVenueErrorText` and
      `containsSensitiveErrorToken` without breaking any existing order-entry
      behavior
- [x] Existing Close-All, PlaceOrderPanel, and CandleChartView error-surfacing
      tests continue to pass without weakening any assertion

## Out of scope

- Migrating `TpSlEditModal.svelte` (tracked separately in `BUG-0983`).
- Changing wire formats, `BitunixApiError` construction, or server routes.

## Open questions

None.

## Links

- `src/utils/errorUtils.ts`
- `src/services/tradeService.ts` (`formatCloseAllReason`)
- `src/components/results/PlaceOrderPanel.svelte` (`detailText`)
- `src/components/shared/windows/CandleChartView.svelte` (`resolveTpSlDragErrorMessage`)
- `BUG-0953`, `BUG-0969`, `BUG-0970`, `BUG-0983`
