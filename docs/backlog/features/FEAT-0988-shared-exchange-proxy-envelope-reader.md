---
id: FEAT-0988
title: Share exchange proxy response envelope parsing across signed fetch callers
type: feature
status: done
assignee: antigravity
branch: feature/feat-0988-shared-venue-response-reader
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# FEAT-0988 — Share exchange proxy response envelope parsing across signed fetch callers

## Problem

`signedRequest` (`src/services/tradeService.ts`) and `accountSettingRequest`
(`src/services/trade/accountSettings.ts`) both call `venueEnvelopeFailure` and
`invalidVenueResponseError`, but still duplicate the surrounding
`response.text() -> safeJsonParse -> non-JSON guard -> venueEnvelopeFailure`
sequence. Worse, both currently swallow a JSON parse failure when
`response.ok === true`, letting `data = {}` pass `venueEnvelopeFailure` as
success (fail-open if a proxy/CDN ever returns an HTTP 200 HTML page or empty
non-JSON body on an order or account-settings write).

Meanwhile, signed read endpoints returning `ApiEnvelope<T>`
(`readFreshPositions` in `src/services/trade/positionLifecycle.ts`, and
`fetchLeverageMarginMode` / `fetchPositionMode` in
`src/services/trade/accountSettings.ts`) call `response.json()` directly, which
throws a raw `SyntaxError` without HTTP status context on non-JSON proxy 502
HTML bodies.

## Proposal

Create a dedicated response-parsing module `src/services/trade/venueResponse.ts`
(keeping `src/services/trade/tradeErrors.ts` a zero-import leaf module):

1. Add `parseVenueResponseEnvelope<T>(response: Response, venueLabel: string, options?: { isMutating?: boolean }): Promise<T>`
   encapsulating `response.text()`, `safeJsonParse`, strict plain-object JSON
   validation, non-JSON handling, and `venueEnvelopeFailure` validation; replace
   the duplicated blocks in `signedRequest` (`tradeService.ts`, passing
   `{ isMutating }`) and `accountSettingRequest` (`accountSettings.ts`, passing
   `{ isMutating: true }`) with it.
   - **Empty, malformed & non-object JSON guard:** `safeJsonParse("")` returns
     `""` without throwing (`src/utils/safeJson.ts:40`), JSON
     primitives/arrays/`null` parse without throwing, and malformed HTML or
     whitespace throws inside `safeJsonParse`. `parseVenueResponseEnvelope` MUST
     catch JSON parse failures and validate
     `parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)`,
     mapping both parse exceptions and non-object values through the same
     invalid-response branches below rather than slipping through or throwing
     raw `SyntaxError` / `TypeError`.
   - **Money-path decision (non-JSON / empty / non-object on HTTP 200):** Fail
     closed — never fall through to success with `{}`.
     - On `!response.ok` (e.g. proxy 502 HTML, 429 plain text): throw
       `invalidVenueResponseError(response.status, venueLabel)` (`BitunixApiError`
       preserving HTTP status).
     - On `response.ok === true` with `options?.isMutating === true` (already
       dispatched order/close/cancel/TP-SL/settings write): throw
       `new OrderStatusUnknownError(invalidVenueResponseError(response.status, venueLabel))`.
       Money consequence: an unreadable HTTP 200 after a dispatched write means
       the venue outcome is **unknown** (neither confirmed accepted nor
       confirmed rejected). Throwing `OrderStatusUnknownError` surfaces
       `orderEntry.errors.statusUnknown` (explicitly warning the trader to
       reconcile positions/orders and not blindly retry/duplicate the order),
       triggers `verifyFlat` on close-all, and avoids misleadingly rendering
       `"Bitunix Error: 200"` as if the exchange had rejected the order.
     - On `response.ok === true` with `options?.isMutating !== true` (read
       call): throw `invalidVenueResponseError(response.status, venueLabel)`.
2. Add `readApiEnvelopeResponse<T>(response: Response, fallbackLabel: string): Promise<{ data: T | null; code?: string | number; message?: string }>`
   in `src/services/trade/venueResponse.ts` for internal Cachy API proxy
   endpoints returning `ApiEnvelope<T>` (`/api/positions`,
   `/api/leverage-margin-mode`, `/api/account`):
   - Reads `response.text()`, parses with `safeJsonParse` inside `try/catch`,
     and validates a non-null plain object (mapping parse failures and
     non-object values through the same invalid-response branch below).
   - On non-JSON / empty / non-object body: throws
     `invalidVenueResponseError(response.status, fallbackLabel)` (`BitunixApiError`
     preserving HTTP status — never raw `SyntaxError`).
   - On `!response.ok` with valid JSON object: throws a `BitunixApiError`
     carrying `response.status` (and envelope `error.message` if present, else
     `${fallbackLabel} Error: ${response.status}`) instead of returning
     `{ data: null }` without status context.
   - On `response.ok` with valid JSON object: returns `unwrapApiEnvelope<T>(parsed)`
     (including `{ data: null, code?, message? }` when the body is
     `{ success: false, ... }` or bare `{}`).
   - Preserves each caller's read-failure contract (including HTTP 200
     `success: false` and bare `{}`):
     - `readFreshPositions` (and therefore `verifyFlat`): when `envelope.data`
       is `null` or not an array (e.g. HTTP 200 `{ success: false }` or bare
       `{}`), throws fail-closed
       `new BitunixApiError(envelope.code ?? response.status, envelope.message || "FETCH_FAILED")`
       preserving envelope code/message or HTTP status context.
     - `fetchLeverageMarginMode` and `fetchPositionMode`: when `envelope.data`
       is `null` or the helper throws, silently preserves the previous confirmed
       value and logs debug diagnostics.

## Acceptance criteria

- [x] `src/services/trade/venueResponse.ts` exports `parseVenueResponseEnvelope`
      and `readApiEnvelopeResponse` (keeping `tradeErrors.ts` a zero-import
      leaf module), and both `signedRequest` and `accountSettingRequest` use
      `parseVenueResponseEnvelope`
- [x] `parseVenueResponseEnvelope` rejects non-JSON, empty (`""`), `null`,
      array, and primitive response bodies fail-closed: throws
      `invalidVenueResponseError` on `!response.ok` (e.g. 502 HTML) and on
      non-mutating `response.ok`, and throws `OrderStatusUnknownError` (with
      `invalidVenueResponseError(200, venueLabel)` as `cause`) on mutating
      `response.ok` so traders get status-unknown / reconcile guidance rather
      than silent success or misleading `"Bitunix Error: 200"`
- [x] `readApiEnvelopeResponse` is used by `readFreshPositions`,
      `fetchLeverageMarginMode`, and `fetchPositionMode`: non-JSON / empty /
      non-object HTTP 502 responses never leak raw `SyntaxError`, thrown errors
      preserve HTTP status via `BitunixApiError`; on HTTP 200 with
      `{ success: false }` or bare `{}`, `readFreshPositions` / `verifyFlat`
      throw fail-closed `BitunixApiError` preserving envelope code/message or
      HTTP status, while `fetchLeverageMarginMode` and `fetchPositionMode`
      silently preserve previous values
- [x] Unit tests in `src/services/trade/venueResponse.test.ts`,
      `src/services/trade/accountSettings.test.ts`,
      `src/services/tradeService_orderDeadline.test.ts`, and
      `positionLifecycle` / close-all tests cover: non-JSON 502, empty-body
      `""`, `null`/`[]`/primitive JSON bodies, mutating HTTP 200 non-JSON ->
      `OrderStatusUnknownError` (and close-all `verifyFlat` invocation),
      non-mutating HTTP 200 non-JSON -> `invalidVenueResponseError`, malformed
      `code` on HTTP 200, `!ok` with `code: "0"`, HTTP 200 `{ success: false }`
      and bare `{}` on both `readFreshPositions` (fail-closed `BitunixApiError`)
      and silent reads (`fetchLeverageMarginMode` / `fetchPositionMode`), and
      HTTP status preservation on `readFreshPositions`

## Out of scope

- `src/services/feeRateService.ts` (already wrapped in `try/catch` returning
  `null`, and `/api/sync` does not use `ApiEnvelope<T>`).
- Changing server route handlers or HTTP status codes.
- Refactoring WebSocket frame parsers.

## Open questions

None.

## Links

- `src/services/trade/tradeErrors.ts`
- `src/services/tradeService.ts`
- `src/services/trade/accountSettings.ts`
- `src/services/trade/positionLifecycle.ts`
- `BUG-0953`
