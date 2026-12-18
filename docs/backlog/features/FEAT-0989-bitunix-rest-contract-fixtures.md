---
id: FEAT-0989
title: Add documented Bitunix REST contract fixtures and conformance test suite
type: feature
status: done
assignee: antigravity
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: [FEAT-0987]
---

# FEAT-0989 — Add documented Bitunix REST contract fixtures and conformance test suite

## Problem

Bitget already maintains versioned REST fixtures with explicit provenance in
`src/services/exchange/__fixtures__/bitget/rest/`, whereas Bitunix REST
parsers, envelope readers, and TP/SL normalizers are tested via ad-hoc inline
objects scattered across unit tests. Multiple recent reviews (`BUG-0971`,
`BUG-0970`, `BUG-0953`, `BUG-0969`) exposed drift between assumed mock shapes
and Bitunix's documented API responses (e.g. `get_pending_orders` having no
documented `tradeSide`, `get_pending_tpsl_orders` carrying paired `tpPrice` /
`slPrice` on one row, and proxy 502 / `code: "0"` error envelopes).

## Proposal

Create `src/services/exchange/__fixtures__/bitunix/rest/` following the same
provenance and redaction discipline as `bitget/rest/README.md`:

- Explicitly separate fixture provenance categories in `README.md` with a
  `Transcribed / Verified` date column (matching `bitget/rest/README.md`'s
  `Captured` column) and a resync trigger ("re-verify against
  `docs/bitunix-api/` whenever those vendor docs or Bitunix parsers change"),
  never presenting a documented sample or synthetic proxy envelope as a live
  capture and never inventing undocumented Bitunix fields per `BUG-0001`:
  1. **Vendor-documented samples** (transcribed from `docs/bitunix-api/` with
     exact file + section citations):
     - `pending-orders.json` (`docs/bitunix-api/07_trade.md` `get_pending_orders`)
     - `history-trades.json` (`docs/bitunix-api/07_trade.md` `get_history_trades`)
     - `pending-tpsl-orders.json` (`docs/bitunix-api/06_tp_sl.md` `get_pending_tpsl_orders`)
     - `error-30019.json` and `error-10002.json` — error codes & descriptions
       from `docs/bitunix-api/09_error_codes.md` (`L13`, `L54`) wrapped in
       Bitunix's documented `{ code, data, msg }` JSON envelope
       (`docs/bitunix-api/09_error_codes.md:5-6` and `docs/bitunix-api/07_trade.md`
       response examples; explicitly labeled as vendor-documented error-code
       envelopes, not live captures)
  2. **Synthetic Cachy proxy edge-case fixture** (explicitly labeled as
     Cachy/proxy behavior, not a Bitunix vendor sample):
     - `proxy-502-code-zero.json` (HTTP 502 carrying `{ code: "0" }` envelope)
- Extract a pure exported helper `normalizeBitunixPendingOrders(res: unknown, httpStatus?: number): NormalizedOrder[]`
  from `fetchBitunixPendingOrders` in `src/utils/server/venues/bitunix.ts`
  absorbing both the `res.data.orderList` envelope unwrap and the `.map(...)`
  normalization with fail-closed validation (throwing a 502-tagged `ExchangeError`
  on malformed envelopes, missing/non-zero `code`, `data: null`/primitive,
  missing `orderList` array, non-object rows, or missing/non-`BUY`/`SELL` `side`;
  validating `leverage` to string or finite number; and aligning
  `NormalizedOrder.leverage?: string | number` with Bitunix's documented integer
  `leverage`), while hardening `liveBookOrderOf` to reject missing/non-exact
  `side` with `order-side-unknown` instead of silently defaulting to `BUY`.
- Add a dedicated contract test suite (`src/services/exchange/bitunixRestContracts.test.ts`)
  exercising every fixture against its real consumer:
  - `venueEnvelopeFailure` against `error-30019.json`, `error-10002.json`, and
    `proxy-502-code-zero.json`,
  - `normalizeTpSlRows` and `resolveTpSlOrderId` (from `FEAT-0987`) against
    `pending-tpsl-orders.json`,
  - `normalizeBitunixPendingOrders(fixture)` (`src/utils/server/venues/bitunix.ts`)
    -> `NormalizedOrder[]` -> `liveBookOrderOf` (`liveGridVenueReads.ts`)
    against `pending-orders.json` (pinning fail-closed refusal on the verbatim
    side-less example and full chain conformance with table-documented `side`),
  - real `POST /api/sync` handler (`src/routes/api/sync/+server.ts`) ->
    `venueTradesOf` (`liveGridVenueReads.ts`) and `deriveFeeRatesFromFills`
    (`src/lib/fees/deriveFeeRates.ts`) against `history-trades.json` — keeping
    `history-trades.json` in Bitunix's documented `{ code, data: { tradeList, total }, msg }`
    envelope shape (`docs/bitunix-api/07_trade.md:395`), pinning that the
    documented `get_history_trades` row (which omits `side` and `tradeSide`
    with `reduceOnly: false`) fails closed with `trades-side-unknown` under a
    `positionSide` hint while succeeding under an `orderSide` hint, and
    verifying `deriveFeeRatesFromFills` on both the verbatim row and non-zero
    fixture-shaped fills.
- Document the redaction rule for any future live captures from `FEAT-0984` in
  `README.md`: follow `bitget/rest/README.md` (zero API keys, signatures,
  `userId`, `orderId`, `positionId`, `clientId`, account balances,
  quantities/sizes, margin/PnL values, or personal trade prices/timestamps;
  prefer empty-list envelopes for live captures) and include an initial
  placeholder `## Live wire observations (FEAT-0984)` section to be populated
  when `FEAT-0984` is executed.

## Acceptance criteria

- [x] `src/services/exchange/__fixtures__/bitunix/rest/README.md` lists every
      fixture file with its exact provenance category (vendor-documented sample
      with `docs/bitunix-api/` file/section citation vs. synthetic Cachy proxy
      edge-case fixture vs. live capture), `Transcribed / Verified` date,
      resync trigger, redaction rules, and an initial placeholder section for
      `FEAT-0984` wire observations
- [x] Every fixture file listed in `README.md` exists on disk under
      `src/services/exchange/__fixtures__/bitunix/rest/` and contains zero
      secrets, credentials, signatures, account data, or invented undocumented
      Bitunix fields
- [x] `src/utils/server/venues/bitunix.ts` exports pure
      `normalizeBitunixPendingOrders(res: unknown): NormalizedOrder[]`
      (accepting the raw `get_pending_orders` REST envelope including unwrap,
      failing closed on malformed envelopes, non-zero codes, non-object rows,
      and missing `side`) called by `fetchBitunixPendingOrders`
- [x] `src/services/exchange/bitunixRestContracts.test.ts` loads every fixture
      from disk and verifies: `venueEnvelopeFailure` (error & proxy fixtures),
      `normalizeTpSlRows` + `resolveTpSlOrderId` (`pending-tpsl-orders.json`),
      `normalizeBitunixPendingOrders` -> `liveBookOrderOf`
      (`pending-orders.json`), and — driving `history-trades.json` through the
      real `/api/sync` `POST` handler while keeping the fixture in vendor
      envelope shape — `venueTradesOf` + `deriveFeeRatesFromFills`
      (`history-trades.json`)

## Implementation notes

- Branch: `feature/feat-0989-bitunix-rest-contract-fixtures`

## Out of scope

- Capturing live Bitunix account traffic (agents never touch live accounts;
  live observations belong to `FEAT-0984`).
- Modifying existing Bitget fixtures (`bitget/rest/`).

## Open questions

None.

## Links

- `src/services/exchange/__fixtures__/bitget/rest/README.md`
- `src/utils/server/venues/bitunix.ts`
- `src/services/alertEngine/liveGridVenueReads.ts`
- `docs/bitunix-api/06_tp_sl.md`
- `docs/bitunix-api/07_trade.md`
- `FEAT-0984`, `FEAT-0987`, `BUG-0971`, `BUG-0970`, `BUG-0953`, `BUG-0969`
