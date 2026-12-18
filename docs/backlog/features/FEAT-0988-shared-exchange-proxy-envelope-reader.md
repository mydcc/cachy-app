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

1. Add `parseVenueResponseEnvelope<T>(response: Response, venueLabel: string, options?: { isMutating?: boolean; allowArray?: boolean; callerSignal?: AbortSignal }): Promise<T>`
   encapsulating `response.text()` (stream/abort handling), `safeJsonParse`,
   strict plain-object JSON validation (with a narrow `allowArray` opt-in solely
   for non-mutating `/api/tpsl` pending list reads), non-JSON handling, and
   `venueEnvelopeFailure` validation; replace the duplicated blocks in
   `signedRequest` (`tradeService.ts`, passing `{ isMutating, allowArray: endpoint === "/api/tpsl" && !isMutating, callerSignal: signal }`)
   and `accountSettingRequest` (`accountSettings.ts`, passing `{ isMutating: true }`)
   with it.
   - **Empty, malformed & non-object JSON guard:** `safeJsonParse("")` returns
     `""` without throwing (`src/utils/safeJson.ts:40`), JSON
     primitives/arrays/`null` parse without throwing, and malformed HTML or
     whitespace throws inside `safeJsonParse`. `parseVenueResponseEnvelope` MUST
     catch both `response.text()` stream rejections (rethrowing unchanged only
     when `callerSignal?.aborted`) and JSON parse failures, validate
     `parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)`
     (except when `allowArray === true && response.ok && isMutating !== true`),
     and map both parse exceptions and non-object values through the same
     invalid-response branches below rather than slipping through or throwing
     raw `SyntaxError` / `TypeError`.
   - **Plain-object server sentinels for unwrapped success paths:** Server
     routes that unwrap vendor `res.data` (`src/routes/api/tpsl/+server.ts`,
     `src/utils/server/venues/bitunix.ts`, `src/utils/server/venues/bitget.ts`)
     normalize non-object success payloads (`data: ""`, `null`, idempotent
     400/404 cancel, pending array) to plain objects (`{ success: true }` or
     `{ rows }`), and unimplemented Bitget `executeOrder` actions throw HTTP
     400 `VALIDATION_ERROR` instead of returning `200 null`.
   - **Money-path decision (non-JSON / empty / non-object / malformed `code` on HTTP 200):**
     Fail closed — never fall through to success with `{}`.
     - On `!response.ok` (e.g. proxy 502 HTML, 429 plain text): throw
       `invalidVenueResponseError(response.status, venueLabel)` (`BitunixApiError`
       preserving HTTP status).
     - On `response.ok === true` with `options?.isMutating === true` (already
       dispatched order/close/cancel/TP-SL/settings write): throw
       `new OrderStatusUnknownError(cause)` both for unreadable/non-object bodies
       (`cause = invalidVenueResponseError(response.status, venueLabel)`) and
       for malformed `code` values (`null`, `""`, boolean, object — `cause = failure`).
       Money consequence: an unreadable HTTP 200 or malformed `code` after a
       dispatched write means the venue outcome is **unknown** (neither confirmed
       accepted nor confirmed rejected). Throwing `OrderStatusUnknownError`
       surfaces `orderEntry.errors.statusUnknown` (explicitly warning the trader
       to reconcile positions/orders and not blindly retry/duplicate the order),
       triggers `verifyFlat` on close-all, runs a single bounded best-effort
       read-back (5s timeout, no `warnUnconfirmed` double-toast) on account
       settings (`changeLeverage`, `changeMarginMode`, `changePositionMode`) plus
       `requestSync()` on position-mode/margin adjustments, and avoids
       misleadingly rendering `"Bitunix Error: 200"` as if the exchange had
       rejected the order.
     - On `response.ok === true` with `options?.isMutating !== true` (read
       call): throw `invalidVenueResponseError(response.status, venueLabel)`.
2. Add `readApiEnvelopeResponse<T>(response: Response, fallbackLabel: string, options?: { callerSignal?: AbortSignal }): Promise<{ data: T | null; code?: string | number; message?: string }>`
   in `src/services/trade/venueResponse.ts` for internal Cachy API proxy
   endpoints returning `ApiEnvelope<T>` (`/api/positions`,
   `/api/leverage-margin-mode`, `/api/account`):
   - Reads `response.text()` (rethrowing on `callerSignal?.aborted`, including
     the composed read-deadline signal from `readFreshPositions`), parses with
     `safeJsonParse` inside `try/catch`, and validates a non-null plain object
     (mapping parse failures and non-object values through the same
     invalid-response branch below).
   - Sanitizes extracted upstream error text (sensitive-token check before and
     after 200-char capping) and error codes (`sanitizeErrorCode`) before
     propagating them to `BitunixApiError` or logs.
   - On non-JSON / empty / non-object body: throws
     `invalidVenueResponseError(response.status, fallbackLabel)` (`BitunixApiError`
     preserving HTTP status — never raw `SyntaxError`).
   - On `!response.ok` with valid JSON object: throws a `BitunixApiError`
     carrying `response.status` and sanitized envelope `error.message` (if
     present, else `${fallbackLabel} Error: ${response.status}`) instead of
     returning `{ data: null }` without status context.
   - On `response.ok` with valid JSON object: returns `unwrapApiEnvelope<T>(parsed)`
     (treating any explicit non-`true` `success` field — including non-booleans
     such as `"false"`, `0`, `null` — fail-closed as `{ data: null, code?, message? }`).
   - Preserves each caller's read-failure contract (including HTTP 200
     `success: false` and bare `{}`):
     - `readFreshPositions` (and therefore `verifyFlat`): when `envelope.data`
       is `null` or not an array (e.g. HTTP 200 `{ success: false }` or bare
       `{}`), throws fail-closed
       `new BitunixApiError(errCode, TRADE_ERRORS.FETCH_FAILED, rawMsg)` —
       keeping `.message` as the `TRADE_ERRORS.FETCH_FAILED` i18n key and
       carrying sanitized upstream text in `.rawMessage` alongside the
       sanitized envelope code or HTTP status.
     - `fetchLeverageMarginMode` and `fetchPositionMode`: when `envelope.data`
       is `null` or the helper throws, silently preserves the previous confirmed
       value and logs debug diagnostics.

## Acceptance criteria

- [x] `src/services/trade/venueResponse.ts` exports `parseVenueResponseEnvelope`
      and `readApiEnvelopeResponse` (keeping `tradeErrors.ts` a zero-import
      leaf module), and both `signedRequest` and `accountSettingRequest` use
      `parseVenueResponseEnvelope`
- [x] `parseVenueResponseEnvelope` rejects non-JSON, empty (`""`), `null`,
      array (except when `allowArray: true` is explicitly passed for
      non-mutating `/api/tpsl` pending reads), and primitive response bodies
      fail-closed: throws `invalidVenueResponseError` on `!response.ok` (e.g.
      502 HTML) and on non-mutating `response.ok`, and throws
      `OrderStatusUnknownError` on mutating `response.ok` (both for unreadable
      bodies and for malformed `code` values) so traders get status-unknown /
      reconcile guidance rather than silent success or misleading
      `"Bitunix Error: 200"`
- [x] Unwrapped Bitunix and Bitget server mutation/list routes return plain
      objects (`{ rows }` on `/api/tpsl` pending reads, `{ success: true }` on
      empty/primitive write `data` and idempotent 400/404 cancels), and
      unimplemented Bitget `executeOrder` actions throw HTTP 400
      `VALIDATION_ERROR` instead of `200 null`
- [x] `readApiEnvelopeResponse` is used by `readFreshPositions`,
      `fetchLeverageMarginMode`, and `fetchPositionMode`: non-JSON / empty /
      non-object HTTP 502 responses never leak raw `SyntaxError`, thrown errors
      preserve HTTP status via `BitunixApiError`, upstream text/codes are
      sanitized (sensitive-token check before truncation), read-deadline aborts
      during `response.text()` propagate consistently; on HTTP 200 with
      non-`true` `success` or bare `{}`, `readFreshPositions` / `verifyFlat`
      throw fail-closed `BitunixApiError(errCode, TRADE_ERRORS.FETCH_FAILED, rawMsg)`
      while `fetchLeverageMarginMode` and `fetchPositionMode` silently preserve
      previous values
- [x] Account-settings writes (`changeLeverage`, `changeMarginMode`,
      `changePositionMode`, `adjustPositionMargin`) trigger a bounded
      best-effort read-back / sync on `OrderStatusUnknownError` before
      rethrowing
- [x] Unit tests in `src/services/trade/venueResponse.test.ts`,
      `src/services/trade/accountSettings.test.ts`,
      `src/services/tradeService_orderDeadline.test.ts`,
      `src/services/trade/positionLifecycle.test.ts`, and server venue/route
      tests cover: non-JSON 502, empty-body `""`, `null`/`[]`/primitive JSON
      bodies, `allowArray` on `/api/tpsl`, mutating HTTP 200 non-JSON and
      malformed `code` -> `OrderStatusUnknownError` (and close-all `verifyFlat`
      / account-settings bounded read-back), `response.text()` stream/abort
      handling, sensitive-token pre-truncation checks and log fallbacks,
      `!ok` with `code: "0"`, HTTP 200 non-`true` `success` and bare `{}` on
      both `readFreshPositions` (`TRADE_ERRORS.FETCH_FAILED` + `rawMessage`)
      and silent reads (`fetchLeverageMarginMode` / `fetchPositionMode`), and
      Bitunix/Bitget plain-object route sentinels

## Out of scope

- `src/services/feeRateService.ts` (already wrapped in `try/catch` returning
  `null`, and `/api/sync` does not use `ApiEnvelope<T>`).
- Introducing new server endpoints or changing HTTP status codes of existing
  success/error contracts (beyond normalizing unwrapped non-object success
  payloads to plain objects and refusing unimplemented Bitget `executeOrder`
  actions with 400 `VALIDATION_ERROR`).
- Refactoring WebSocket frame parsers.

## Open questions

None.

## Links

- `src/services/trade/tradeErrors.ts`
- `src/services/tradeService.ts`
- `src/services/trade/accountSettings.ts`
- `src/services/trade/positionLifecycle.ts`
- `BUG-0953`
