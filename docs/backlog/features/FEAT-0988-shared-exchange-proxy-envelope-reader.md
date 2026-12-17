---
id: FEAT-0988
title: Share exchange proxy response envelope parsing across signed fetch callers
type: feature
status: ready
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

1. Add `parseVenueResponseEnvelope<T>(response, venueLabel)` in
   `src/services/trade/tradeErrors.ts` encapsulating `response.text()`,
   `safeJsonParse`, non-JSON handling via `invalidVenueResponseError`, and
   `venueEnvelopeFailure` validation; replace the duplicated blocks in
   `signedRequest` (`tradeService.ts`) and `accountSettingRequest`
   (`accountSettings.ts`) with it.
   - **Money-path decision (non-JSON on HTTP 200):** Fail closed — throw
     `invalidVenueResponseError(response.status, venueLabel)` on **any**
     non-JSON response body, including `response.ok === true`. Money
     consequence: swallowing a non-JSON HTTP 200 (e.g. proxy HTML error page)
     would falsely report an order/close as accepted when nothing reached the
     venue (unprotected exposure); failing closed alerts the trader to verify
     state instead of assuming success.
2. Add a safe JSON-envelope reader helper (`readApiEnvelopeResponse<T>`) for
   internal Cachy API proxy endpoints returning `ApiEnvelope<T>`
   (`/api/positions`, `/api/leverage-margin-mode`, `/api/account`) that reads
   `response.text()` + `safeJsonParse` and throws a status-preserving error
   (never a raw `SyntaxError`) on non-JSON or `!response.ok` bodies, while
   preserving each caller's read-failure contract:
   - `readFreshPositions` (and therefore `verifyFlat`): fail-closed throw
     preserving the HTTP status context.
   - `fetchLeverageMarginMode` and `fetchPositionMode`: silent catch that
     preserves the previous confirmed value and logs debug diagnostics.

## Acceptance criteria

- [ ] `parseVenueResponseEnvelope` in `src/services/trade/tradeErrors.ts` is
      used by both `signedRequest` and `accountSettingRequest`
- [ ] `parseVenueResponseEnvelope` throws `invalidVenueResponseError` on
      non-JSON bodies for **both** `!response.ok` (e.g. 502 HTML) **and**
      `response.ok` (HTTP 200 non-JSON / HTML), never falling through to
      success with `{}`
- [ ] `readApiEnvelopeResponse` is used by `readFreshPositions`,
      `fetchLeverageMarginMode`, and `fetchPositionMode`: non-JSON HTTP 502
      responses never leak raw `SyntaxError`, thrown errors preserve the HTTP
      status, `readFreshPositions` / `verifyFlat` stay fail-closed, and silent
      account-metadata reads preserve previous values
- [ ] Unit tests in `src/services/trade/tradeErrors.test.ts`,
      `src/services/trade/accountSettings.test.ts`,
      `src/services/tradeService_orderDeadline.test.ts`, and
      `positionLifecycle` / close-all tests cover non-JSON 502, non-JSON HTTP
      200 fail-closed, malformed `code` on HTTP 200, `!ok` with `code: "0"`,
      and HTTP status preservation on `readFreshPositions`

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
