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
(`src/services/trade/accountSettings.ts`) now call `venueEnvelopeFailure` and
`invalidVenueResponseError`, but still duplicate the surrounding
`response.text() → safeJsonParse → non-JSON guard → venueEnvelopeFailure`
sequence. Meanwhile, signed read endpoints (`readFreshPositions` in
`positionLifecycle.ts`, `fetchLeverageMarginMode` and `fetchPositionMode` in
`accountSettings.ts`, and `feeRateService.ts`) call `response.json()` directly,
which throws raw `SyntaxError` on non-JSON proxy 502 HTML bodies instead of
producing a uniform, status-preserving failure or clean null read.

## Proposal

1. Add `parseVenueResponseEnvelope(response, venueLabel)` in
   `src/services/trade/tradeErrors.ts` encapsulating `response.text()`,
   `safeJsonParse`, non-JSON handling via `invalidVenueResponseError`, and
   `venueEnvelopeFailure` validation; replace the duplicated blocks in
   `signedRequest` (`tradeService.ts`) and `accountSettingRequest`
   (`accountSettings.ts`) with it.
2. Add a small safe JSON-envelope reader helper (`readApiEnvelopeResponse`) for
   internal Cachy API proxy endpoints returning `ApiEnvelope<T>` (`/api/positions`,
   `/api/leverage-margin-mode`, `/api/account`) so non-JSON 502 responses fail
   cleanly with HTTP status context instead of raw `SyntaxError`, without
   changing read-failure semantics (fail-closed throw on `readFreshPositions`,
   silent preserve-previous on `fetchLeverageMarginMode`/`fetchPositionMode`).

## Acceptance criteria

- [ ] `parseVenueResponseEnvelope` in `src/services/trade/tradeErrors.ts` is
      used by both `signedRequest` and `accountSettingRequest`
- [ ] `readFreshPositions`, `fetchLeverageMarginMode`, and `fetchPositionMode`
      handle non-JSON HTTP 502 responses without leaking raw `SyntaxError`,
      preserving fail-closed throw on `readFreshPositions` and preserve-previous
      on silent account-metadata reads
- [ ] Unit tests in `src/services/trade/tradeErrors.test.ts`,
      `src/services/trade/accountSettings.test.ts`, and
      `src/services/tradeService_orderDeadline.test.ts` cover non-JSON 502,
      malformed `code` on HTTP 200, and `!ok` with `code: "0"`

## Out of scope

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
