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
depends_on: []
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
provenance discipline as `bitget/rest/README.md`:

- Explicitly label every fixture's source (vendor-documented sample from
  `docs/bitunix-api/` vs. real captured bytes — never present a documented
  sample as a live capture, and never invent undocumented fields per `BUG-0001`).
- Include documented JSON fixtures for:
  - `pending-orders.json` (`docs/bitunix-api/07_trade.md` `get_pending_orders`)
  - `history-trades.json` (`docs/bitunix-api/07_trade.md` `get_history_trades`)
  - `pending-tpsl-orders.json` (`docs/bitunix-api/06_tp_sl.md` `get_pending_tpsl_orders`)
  - `error-30019.json`, `error-10002.json`, and `error-code-zero-on-502.json`
- Add a dedicated contract test suite (`src/services/exchange/bitunixRestContracts.test.ts`)
  exercising `venueEnvelopeFailure`, `normalizeTpSlRows`, `resolveTpSlOrderId`,
  and `liveBookOrderOf` against these fixtures so documented wire shapes stay
  pinned in one place.

## Acceptance criteria

- [ ] `src/services/exchange/__fixtures__/bitunix/rest/README.md` documents the
      exact provenance (`docs/bitunix-api/` section and line/endpoint) for each
      fixture and clearly distinguishes vendor-documented samples from live
      captures
- [ ] Fixture files contain zero secrets, credentials, signatures, or invented
      undocumented fields
- [ ] `src/services/exchange/bitunixRestContracts.test.ts` loads the fixtures
      from disk and verifies `venueEnvelopeFailure`, `normalizeTpSlRows`,
      `resolveTpSlOrderId`, and `liveBookOrderOf` against them

## Out of scope

- Capturing live Bitunix account traffic (agents never touch live accounts;
  real captures can be added later during `FEAT-0984`).
- Modifying existing Bitget fixtures (`bitget/rest/`).

## Open questions

None.

## Links

- `src/services/exchange/__fixtures__/bitget/rest/README.md`
- `docs/bitunix-api/06_tp_sl.md`
- `docs/bitunix-api/07_trade.md`
- `FEAT-0984`, `BUG-0971`, `BUG-0970`, `BUG-0953`, `BUG-0969`
