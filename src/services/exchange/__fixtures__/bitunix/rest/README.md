# Bitunix REST contract fixtures

Contract fixtures for Bitunix Futures REST parsers, envelope readers, and TP/SL
normalizers (`FEAT-0989`), loaded by
`src/services/exchange/bitunixRestContracts.test.ts`.

Every fixture is pretty-printed JSON — whitespace is not the wire's, only the
JSON values carry provenance. **Never present a vendor-documented sample or
synthetic proxy fixture as a live capture, and never invent undocumented
Bitunix fields (`BUG-0001`).**

## Provenance categories

1. **Vendor-documented sample** — transcribed verbatim from the response
   examples in `docs/bitunix-api/` (or error codes & descriptions from
   `docs/bitunix-api/09_error_codes.md` wrapped in Bitunix's documented
   `{ code, data, msg }` JSON envelope). Not a live account capture.
2. **Synthetic Cachy proxy edge-case fixture** — models a Cachy proxy /
   upstream failure envelope observed in production incidents (e.g. HTTP 502
   carrying `{ code: "0" }`). Not a Bitunix vendor sample.
3. **Live capture** — none committed yet (see `FEAT-0984` and redaction rules
   below).

## Fixture inventory

| File | Provenance category | Endpoint / Scope | Source citation | Transcribed / Verified |
|---|---|---|---|---|
| `pending-orders.json` | Vendor-documented sample | `GET /api/v1/futures/trade/get_pending_orders` | `docs/bitunix-api/07_trade.md` § `Get Pending Orders` (Response Example L507; Response Parameters L501–503 → L297–327) | 2026-12-18 |
| `history-trades.json` | Vendor-documented sample | `GET /api/v1/futures/trade/get_history_trades` | `docs/bitunix-api/07_trade.md` § `Get History Trades` (Response Example L395; Response Parameters L371–391) | 2026-12-18 |
| `pending-tpsl-orders.json` | Vendor-documented sample | `GET /api/v1/futures/tpsl/get_pending_orders` | `docs/bitunix-api/06_tp_sl.md` § `Get Pending TP/SL Order` (Response Example L179; Response Parameters L159–175) | 2026-12-18 |
| `error-30019.json` | Vendor-documented error-code envelope | Business error `30019` (same-side `reduceOnly`) | `docs/bitunix-api/09_error_codes.md` L5–6, L54 (wrapped in `{ code, data, msg }` envelope per `07_trade.md` response examples) | 2026-12-18 |
| `error-10002.json` | Vendor-documented error-code envelope | Business error `10002` (Parameter Error) | `docs/bitunix-api/09_error_codes.md` L5–6, L13 (wrapped in `{ code, data, msg }` envelope per `07_trade.md` response examples) | 2026-12-18 |
| `proxy-502-code-zero.json` | Synthetic Cachy proxy edge-case fixture | HTTP `502` carrying `{ code: "0" }` envelope (`BUG-0953`) | Cachy proxy / `venueEnvelopeFailure` failure mode (not a Bitunix vendor sample) | 2026-12-18 |

### Notes on documented Bitunix quirks pinned by these fixtures

- `pending-orders.json` and `history-trades.json` are transcribed verbatim from
  `docs/bitunix-api/07_trade.md` (`L507`, `L395`). Both vendor examples omit
  `side` (even though their Response Parameters tables at `L308` and `L382`
  document `side: BUY / SELL`) and neither endpoint documents `tradeSide`.
  `normalizeBitunixPendingOrders` fails closed with HTTP 502 (`UNREADABLE`,
  `bitunix-pending-order-side-missing` / `bitunix-pending-order-side-unknown`)
  on the side-less doc example or any non-`BUY`/`SELL` side and normalizes
  cleanly into `liveBookOrderOf` once the table-documented `side` is present;
  `liveBookOrderOf` independently fails closed (`order-side-unknown`) on
  missing or non-exact `side`.
- `pending-tpsl-orders.json` (`docs/bitunix-api/06_tp_sl.md:179`) carries both
  `tpPrice` and `slPrice` on a single venue row identified by `id: "123"`.
  `normalizeTpSlRows` splits this into synthetic `123-tp` / `123-sl` legs while
  retaining `sourceOrderId: "123"`, and `resolveTpSlOrderId` recovers the
  numeric venue `VenueOrderId` before any modify call.

## Resync trigger

Re-verify every vendor-documented fixture against `docs/bitunix-api/` whenever
those vendor docs or Bitunix parsers (`src/utils/server/venues/bitunix.ts`,
`src/services/tpslNormalize.ts`, `src/services/alertEngine/liveGridVenueReads.ts`,
`src/services/trade/tradeErrors.ts`) change, and update the
`Transcribed / Verified` date column in the table above.

## Redaction rules for future live captures (`FEAT-0984`)

Follow the same discipline as `src/services/exchange/__fixtures__/bitget/rest/README.md`:

- **Zero secrets or account data:** Never commit API keys, secrets,
  passphrases, signatures, nonces, `userId`, `orderId`, `positionId`,
  `clientId`, account balances, quantities/sizes, margin/PnL values, or
  personal trade prices/timestamps.
- **Prefer empty-list envelopes** (proving the outer wire envelope without
  populated personal entries) or field-name-only observations recorded in the
  section below.
- Never replace a vendor-documented fixture with an unredacted capture, and
  explicitly label any committed live capture under provenance category
  `Live capture` with its capture UTC date.

## Live wire observations (FEAT-0984)

Live run 2026-12-18 on build `1797619424022` (`1.6.0-beta.723`), account
holder at the controls; no payload was captured, so both entries stay
`not observed` with the reason named:

- **(a) Resting Bitunix close-leg modify (`modifyOrder` margin check after `reduceOnly: false`):**
  `not observed: no margin refusal observed during FEAT-0984; the modify attempts that did occur failed with the generic message only (see BUG-1003)`
- **(b) Live `get_pending_orders` / `get_history_trades` `tradeSide` (and `side`) wire presence:**
  `get_history_trades` observed 2026-12-25 (`1.6.0-beta.731`, one-way account,
  via `/api/sync`): no `tradeSide` field; fields present are `tradeId`,
  `orderId`, `marginCoin`, `symbol`, `qty`, `positionMode`, `marginMode`,
  `leverage`, `price`, `side` (`SELL` on closes), `orderType`, `effect`,
  `clientId`, `reduceOnly` (`true` on closes), `status`, `fee`, `realizedPNL`,
  `ctime`, `roleType`.
  `get_pending_orders`: `not observed: no resting order during the run`

---

The WebSocket fixtures one level up (`src/services/exchange/__fixtures__/bitunix/*.json`)
belong to the adapter conformance suite (`adapterConformance.test.ts`). These
REST fixtures are loaded by `src/services/exchange/bitunixRestContracts.test.ts`.
