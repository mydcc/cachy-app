---
id: FEAT-0989
title: Add documented Bitunix REST contract fixtures and conformance test suite
type: feature
status: ready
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

- Explicitly separate fixture provenance categories in `README.md` (never
  present a documented sample or synthetic proxy envelope as a live capture,
  and never invent undocumented Bitunix fields per `BUG-0001`):
  1. **Vendor-documented samples** (transcribed from `docs/bitunix-api/` with
     exact file + section citations):
     - `pending-orders.json` (`docs/bitunix-api/07_trade.md` `get_pending_orders`)
     - `history-trades.json` (`docs/bitunix-api/07_trade.md` `get_history_trades`)
     - `pending-tpsl-orders.json` (`docs/bitunix-api/06_tp_sl.md` `get_pending_tpsl_orders`)
     - `error-30019.json` and `error-10002.json` (`docs/bitunix-api/` error shapes)
  2. **Synthetic Cachy proxy edge-case fixture** (explicitly labeled as
     Cachy/proxy behavior, not a Bitunix vendor sample):
     - `proxy-502-code-zero.json` (HTTP 502 carrying `{ code: "0" }` envelope)
- Add a dedicated contract test suite (`src/services/exchange/bitunixRestContracts.test.ts`)
  exercising:
  - `venueEnvelopeFailure` against error and proxy edge-case fixtures,
  - `normalizeTpSlRows` and `resolveTpSlOrderId` (from `FEAT-0987`) against
    `pending-tpsl-orders.json`,
  - Bitunix server order normalization (`src/utils/server/venues/bitunix.ts` ->
    `NormalizedOrder`) piped into `liveBookOrderOf` (`liveGridVenueReads.ts`)
    against `pending-orders.json`, verifying the real server-to-grid pipeline
    rather than passing raw Bitunix JSON directly to `liveBookOrderOf`.
- Document the redaction rule for any future live captures from `FEAT-0984` in
  `README.md`: follow `bitget/rest/README.md` (zero API keys, signatures,
  `userId`, `orderId`, `positionId`, `clientId`, account balances, or personal
  trade prices/timestamps; prefer empty-list envelopes for live captures and
  record wire-field observations from `FEAT-0984` in a dedicated `README.md`
  section).

## Acceptance criteria

- [ ] `src/services/exchange/__fixtures__/bitunix/rest/README.md` lists every
      fixture file with its exact provenance category (vendor-documented sample
      with `docs/bitunix-api/` section/endpoint vs. synthetic Cachy proxy
      edge-case fixture vs. live capture), redaction rules, and a placeholder
      section for `FEAT-0984` wire observations
- [ ] Every fixture file listed in `README.md` exists on disk under
      `src/services/exchange/__fixtures__/bitunix/rest/` and contains zero
      secrets, credentials, signatures, account data, or invented undocumented
      Bitunix fields
- [ ] `src/services/exchange/bitunixRestContracts.test.ts` loads every fixture
      from disk and verifies `venueEnvelopeFailure`, `normalizeTpSlRows`,
      `resolveTpSlOrderId`, and the Bitunix server normalizer ->
      `NormalizedOrder` -> `liveBookOrderOf` pipeline against them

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
