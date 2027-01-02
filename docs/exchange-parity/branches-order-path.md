# Venue branches on the order path

Result of FEAT-1112 at `72b559d63`. Classes, the counting rule and what counts as
a venue-dependent branch are defined in FEAT-1107. Paths are relative to `src/`.
The classification is not yet reviewed by a human.

## Divergences

| Item | Bitunix | Bitget | Evidence |
| --- | --- | --- | --- |
| BUG-1117 | order carries the margin mode | every live place-order, closes included, refused before it leaves | close demonstrated, open derived |
| BUG-1118 | resting orders cancelled after a flash close | cancel cannot be built, only logged | demonstrated |
| BUG-1119 | position mode verified, unknown is refused | unknown mode sent as hedge | derived |
| BUG-1120 | own position tiers | Bitunix's tiers | derived |
| BUG-1121 | all pages of open orders | first page | derived |
| BUG-1122 | translated error reason | generic text and raw message | derived |
| BUG-1123 | order can be modified | modify rejected before it is sent (no caller today) | demonstrated |
| FEAT-0461 | journal history sync | none | existing item |
| FEAT-1110 | funding-rate route answers | 400 | FEAT-1110 files missing ports |

BUG-1118 and BUG-1119 sit behind BUG-1117: no Bitget place-order reaches the
venue today, so fixing BUG-1117 alone exposes both.

## Reconciliation with FEAT-1107

45 comparison lines in 23 files and 18 default lines in 6 files, the same as
FEAT-1107. The tables below list each one.

## Comparisons

| File:line | Code | Class | Note | Item |
| --- | --- | --- | --- | --- |
| `routes/api/account-settings/+server.ts:108` | `if (venueId !== "bitunix") {` | capability | refuses every venue but Bitunix (`accountSettings`) |  |
| `routes/api/funding-rate/+server.ts:54` | `if (provider !== "bitunix") {` | divergence | answers 400 for Bitget; no declaration | FEAT-1110 |
| `routes/api/leverage-margin-mode/+server.ts:76` | `if (exchange !== "bitunix") {` | capability | refuses every venue but Bitunix (`leverageMarginMode`) |  |
| `routes/api/orders/+server.ts:198` | `exchange === "bitunix" ? readAccountProbe(body, check.envelope) : nul…` | divergence | position-mode probe read for Bitunix only | BUG-1119 |
| `services/orderGate.ts:1360` | `((displayed.provider === "bitget" && payload.reduceOnly === true) \|\|` | wire | one-way close recognised by `reduceOnly` on Bitget |  |
| `services/orderGate.ts:1361` | `(displayed.provider === "bitunix" && payload.positionMode === "ONE_WA…` | wire | one-way close recognised by `positionMode` on Bitunix |  |
| `services/orderGate.ts:1430` | `displayed.provider === "bitunix" &&` | divergence | position mode required and checked for Bitunix only | BUG-1119 |
| `services/tradeService.ts:799` | `const venueLabel = provider === "bitget" ? "Bitget" : "Bitunix";` | wire | venue label for errors |  |
| `services/tradeService.ts:1228` | `provider: account.provider === "bitget" ? "bitget" : "bitunix",` | wire | narrows the session provider; anything but `bitget` reads as `bitunix` |  |
| `services/trade/accountSettings.ts:270` | `const venueLabel = provider === "bitget" ? "Bitget" : "Bitunix";` | wire | venue label |  |
| `services/trade/accountSettings.ts:322` | `if (provider !== "bitunix") return;` | divergence | margin mode never read on Bitget, yet its orders require it | BUG-1117 |
| `services/trade/accountSettings.ts:422` | `const venueLabel = provider === "bitget" ? "Bitget" : "Bitunix";` | wire | venue label |  |
| `services/trade/addToPosition.ts:177` | `...(ports.activeVenue() === "bitget"` | wire | adds UTA fields to a Bitget order | passes through BUG-1117, BUG-1119 |
| `services/trade/closeAllPositions.ts:233` | `if (provider === "bitunix" && scopedSymbol) {` | wire | Bitunix closes a symbol natively, Bitget loops market closes; neither cancels orders | loop passes through BUG-1117 |
| `services/trade/closeAllPositions.ts:332` | `if (provider === "bitunix") {` | wire | account-wide close: same split | loop passes through BUG-1117 |
| `services/trade/closePosition.ts:148` | `venue === "bitget"` | wire | venue-specific close fields | passes through BUG-1117, BUG-1119 |
| `services/trade/flashClose.ts:174` | `provider === "bitunix" && position.positionId` | wire | Bitunix native flash close, Bitget market close order |  |
| `services/trade/flashClose.ts:203` | `...(provider === "bitget"` | wire | venue-specific close fields | passes through BUG-1117, BUG-1119 |
| `services/trade/gridOrder.ts:136` | `venue === "bitget"` | wire | venue-specific close fields | passes through BUG-1117, BUG-1119 |
| `services/trade/gridOrder.ts:203` | `...(venue === "bitget" ? ports.bitgetUtaOpenFields(openSide) : {}),` | wire | venue-specific open fields | passes through BUG-1117, BUG-1119 |
| `services/trade/modifyOrder.ts:95` | `: ports.activeVenue() === "bitget"` | wire | Bitget omits an unchanged quantity, Bitunix resends it |  |
| `services/trade/pairMeta.ts:246` | `venue === "bitget"` | wire | instrument metadata loader per venue |  |
| `services/trade/placeOrder.ts:128` | `venue === "bitunix" &&` | divergence | position mode resolved, and refused when unknown, for Bitunix only | BUG-1119 |
| `services/trade/placeOrder.ts:185` | `...(venue === "bitget"` | wire | adds UTA fields to a Bitget order | passes through BUG-1117, BUG-1119 |
| `services/trade/positionLifecycle.ts:217` | `if (provider === "bitunix") {` | wire | position refresh path per venue |  |
| `services/trade/positionLifecycle.ts:232` | `if (ports.activeProvider() !== "bitunix") return;` | wire | this fetch is Bitunix only; Bitget refreshes through `readFreshPositions` |  |
| `services/trade/positionLifecycle.ts:325` | `const venueLabel = provider === "bitget" ? "Bitget" : "Bitunix";` | wire | venue label |  |
| `services/trade/positionLifecycle.ts:347` | `if (provider !== "bitunix") mirrorPositionsToOms(positions);` | wire | mirrors non-Bitunix positions into the OMS |  |
| `services/trade/tpSlService.ts:318` | `if (provider === "bitunix") {` | capability | Bitunix reads per symbol; live Bitget is stopped by the adapter (`tpSl: false`) |  |
| `services/trade/tradeErrors.ts:115` | `if (input.venueLabel === "Bitunix" && hasVenueCode && /^\d+$/.test(co…` | divergence | translated error reason for Bitunix codes only | BUG-1122 |
| `utils/exchange/browserSigning.ts:186` | `if (venue !== "bitunix") return false;` | divergence | account probe needed for Bitunix only | BUG-1119 |
| `utils/exchange/browserSigning.ts:261` | `venue === "bitunix"` | wire | key validation per venue |  |
| `utils/exchange/browserSigning.ts:286` | `if (venue === "bitunix") {` | wire | signer per venue; the Bitunix arm also signs the probe |  |
| `utils/exchange/restSigningPlan.ts:259` | `return venue === "bitunix"` | wire | query string canonicalisation per venue |  |
| `utils/exchange/venueBodies.ts:88` | `return venue === "bitunix"` | wire | place-order builder per venue |  |
| `utils/exchange/venueBodies.ts:93` | `if (venue === "bitunix") {` | wire | close-position body exists for Bitget only; Bitunix closes by other verbs |  |
| `utils/exchange/venueBodies.ts:127` | `if (venue !== "bitunix") {` | wire | modify-order builder per venue |  |
| `utils/exchange/venueBodies.ts:153` | `return venue === "bitunix"` | wire | cancel-order builder per venue |  |
| `utils/exchange/venueBodies.ts:164` | `if (venue !== "bitunix") throw new Error(ORDER_ERRORS.VALIDATION_ERRO…` | divergence | cancel-all cannot be built for Bitget (close-all and flash close have other paths there) | BUG-1118 |
| `utils/exchange/venueBodies.ts:176` | `if (venue !== "bitunix") throw new Error(ORDER_ERRORS.VALIDATION_ERRO…` | capability | account-setting verbs are Bitunix only |  |
| `utils/exchange/venueQueries.ts:207` | `if (venue !== "bitunix") return { category: "USDT-FUTURES" };` | divergence | Bitunix pending orders are paged, Bitget gets one page | BUG-1121 |
| `utils/exchange/venueQueries.ts:243` | `if (venue === "bitget") {` | wire | order history query per venue |  |
| `utils/exchange/venueQueries.ts:302` | `return venue === "bitunix"` | wire | account query per venue |  |
| `utils/exchange/venueQueries.ts:324` | `return venue === "bitunix"` | wire | positions query per venue |  |
| `utils/server/presignedEnvelope.ts:251` | `const needsNonce = input.venue ? input.venue === "bitunix" : routeTak…` | wire | nonce header is Bitunix only |  |

## Defaults

All `wire`: each is a fallback for an unset stored provider or an absent
`provider` query parameter, and with the provider set both venues behave alike.
An unset provider reads as Bitunix rather than being refused.

| File | Lines |
| --- | --- |
| `routes/api/funding-rate/+server.ts` | 30 |
| `routes/api/klines/+server.ts` | 35 |
| `routes/api/tickers/+server.ts` | 39 |
| `services/tradeService.ts` | 211, 264, 266, 289, 341, 366, 378, 404, 425, 455, 483, 894, 1181 |
| `services/trade/accountSettings.ts` | 387 |
| `services/trade/positionLifecycle.ts` | 216 |

## Venue declaration reads

| File:line | Reads | Class |
| --- | --- | --- |
| `services/orderGate.ts:1185` | order types, time in force, TP/SL, take-profit count of the venue | capability |
| `services/orderGate.ts:2267-2268` | unknown venue, stop-loss placement | capability |
| `services/tradeService.ts:1425` | time in force, for the default effect | capability |

## Other venue-named lines

Substring and membership checks, venue-keyed tables, and venue-named imports,
functions and types in modules that serve both venues.

| File | Lines | Class | What | Item |
| --- | --- | --- | --- | --- |
| `routes/api/funding-rate/+server.ts` | 70, 72 | divergence | Bitunix upstream URLs; Bitget is answered 400 before | FEAT-1110 |
| `routes/api/positions/+server.ts` | 73 | wire | Bitget passphrase check |  |
| `services/tradeService.ts` | 44, 906 | divergence | Bitunix tier schema used without a venue check | BUG-1120 |
| `services/tradeService.ts` | 101, 465, 1251, 1282, 1301 | wire | close-all pacing; named Bitunix, applies to both venues |  |
| `services/tradeService.ts` | 335, 377, 403, 422, 476, 477 | wire | wires the Bitget field helpers into the submodules |  |
| `services/tradeService.ts` | 818, 825 | wire | error class shared by both venues |  |
| `services/tradeService.ts` | 1132 | divergence | Bitget close fields: margin mode from a value never read, hedge assumed | BUG-1117, BUG-1119 |
| `services/tradeService.ts` | 1160 | divergence | Bitget open fields: same | BUG-1117, BUG-1119 |
| `services/tradeService.ts` | 1480 | capability | reads Bitunix only; used for TP/SL size and the Bitunix live grid |  |
| `services/trade/accountSettings.ts` | 40, 349, 354 | capability | Bitunix leverage/margin-mode read |  |
| `services/trade/accountSettings.ts` | 50, 255, 288, 295 | wire | error class shared by both venues |  |
| `services/trade/addToPosition.ts` | 61, 178 | wire | Bitget field helper |  |
| `services/trade/closeAllPositions.ts` | 189 | wire | error class name match |  |
| `services/trade/closeOrderFields.ts` | 28, 30, 64, 90, 126, 132 | wire | Bitunix position-mode type and resolution | BUG-1119 |
| `services/trade/closePosition.ts` | 69, 154 | wire | Bitget field helper |  |
| `services/trade/flashClose.ts` | 39, 75, 112, 207, 340, 361 | wire | imports, Bitget field helper, error class shared by both venues |  |
| `services/trade/gridOrder.ts` | 61, 65, 140 | wire | Bitget field helpers |  |
| `services/trade/openTradeSide.ts` | 25, 41, 53 | wire | Bitunix position-mode resolution | BUG-1119 |
| `services/trade/pairMeta.ts` | 26, 27, 130, 139, 149, 155, 175, 191, 193, 198, 200, 204, 208, 214, 231, 247, 248 | wire | metadata loaders and schemas per venue |  |
| `services/trade/payloadCodec.ts` | 25, 60 | wire | error class shared by both venues |  |
| `services/trade/placeOrder.ts` | 81, 186 | wire | Bitget field helper |  |
| `services/trade/positionLifecycle.ts` | 57, 342 | wire | error class shared by both venues |  |
| `services/trade/tpSlService.ts` | 37, 74, 260, 369 | wire | venue type, error class and error-code match |  |
| `services/trade/tpSlService.ts` | 360, 480, 515, 714, 796, 857, 1078 | capability | signs TP/SL with `exchange: 'bitunix'`; Bitget declares `tpSl: false` |  |
| `services/trade/tradeErrors.ts` | 14, 20, 21, 83, 114, 116, 126, 128 | wire | error class named Bitunix, used for both venues |  |
| `services/trade/venueResponse.ts` | 45, 244 | wire | error class shared by both venues |  |
| `utils/exchange/apiKeyRefusal.ts` | 28, 29 | wire | venue-keyed table of key-refusal codes |  |
| `utils/exchange/browserSigning.ts` | 39, 40, 41, 42, 46, 52, 262, 263, 291, 294, 307, 339, 342 | wire | signer, validator and path imports per venue |  |
| `utils/exchange/orderErrors.ts` | 23, 24, 25, 26, 27, 28, 29, 31, 33, 34, 35 | wire | message keys under `bitunixErrors.` for both venues |  |
| `utils/exchange/restSigningPlan.ts` | 34 | wire | venue type |  |
| `utils/exchange/restSigningPlan.ts` | 88 | wire | route open to both venues |  |
| `utils/exchange/restSigningPlan.ts` | 95 | capability | account settings: Bitunix only |  |
| `utils/exchange/restSigningPlan.ts` | 96, 97, 98 | wire | both venues |  |
| `utils/exchange/restSigningPlan.ts` | 115 | capability | TP/SL: Bitunix only |  |
| `utils/exchange/restSigningPlan.ts` | 117 | capability | leverage/margin mode: Bitunix only |  |
| `utils/exchange/restSigningPlan.ts` | 118, 119, 120, 121, 122 | divergence | journal sync: Bitunix only | FEAT-0461 |
| `utils/exchange/restSigningPlan.ts` | 160, 172 | wire | membership check: passphrase / nonce by venue |  |
| `utils/exchange/restSigningPlan.ts` | 296, 333, 336, 338 | wire | Bitget path tables; no cancel-all and no order-detail entry |  |
| `utils/exchange/restSigningPlan.ts` | 311 | wire | Bitget path tables; no cancel-all and no order-detail entry | BUG-1118, BUG-1123 |
| `utils/exchange/venueBodies.ts` | 39, 40, 41, 42, 43, 44, 46, 47, 48, 49, 50, 51, 52, 53, 54, 89, 90, 102, 110, 111, 131, 147, 154, 155, 165, 167, 169, 177 | wire | imports and calls of the per-venue builders |  |
| `utils/server/presignedEnvelope.ts` | 335, 359, 384 | wire | Bitunix probe query and per-venue header builders |  |
| `utils/server/symbolParam.ts` | 29 | wire | Bitunix symbol sanitiser used for both venues |  |
| `utils/server/venues/index.ts` | 18, 19, 33, 34, 42 | wire | venue registry |  |
| `utils/server/venues/types.ts` | 33 | wire | venue type |  |

## Single-venue modules

Listed once.

| Module | Class | Note |
| --- | --- | --- |
| `utils/server/venues/bitunix.ts` | wire |  |
| `utils/server/venues/bitget.ts` | wire | BUG-1121 lives here (lines 260-264) |
| `utils/server/bitunix.ts` | wire |  |
| `utils/server/bitget.ts` | wire |  |
| `utils/exchange/bitunixBodies.ts` | wire |  |
| `utils/exchange/bitgetBodies.ts` | wire | requires `marginMode`: BUG-1117 |
| `utils/exchange/bitgetOrderStatus.ts` | wire |  |
| `routes/api/bitget/contracts/+server.ts` | wire | Bitget counterpart of `trading-pairs` |
| `routes/api/trading-pairs/+server.ts` | wire | Bitunix counterpart of `bitget/contracts` |
| `routes/api/open-interest/+server.ts` | wire | Bitget public feed, read for traders of either venue |
| `routes/api/position-tiers/+server.ts` | divergence | BUG-1120 |
| `routes/api/tpsl/+server.ts` | capability | `tpSl: false` on Bitget |
| `routes/api/leverage-margin-mode/+server.ts` | capability | `leverageMarginMode: false` on Bitget; comparison above |
| `routes/api/sync/+server.ts` | divergence | FEAT-0461 |
| `routes/api/sync/order-detail/+server.ts` | divergence | FEAT-0461 |
| `routes/api/sync/orders/+server.ts` | divergence | FEAT-0461 |
| `routes/api/sync/positions-history/+server.ts` | divergence | FEAT-0461 |
| `routes/api/sync/positions-pending/+server.ts` | divergence | FEAT-0461 |

## Missing checks

| Where | What is missing | Item |
| --- | --- | --- |
| `services/trade/flashClose.ts:317` | venue check before `cancelAllOrders` | BUG-1118 |
| `services/tradeService.ts:900-922` | venue check before fetching Bitunix tiers | BUG-1120 |
| `services/tradeService.ts:1144-1172` | refusal of an unknown Bitget position mode | BUG-1119 |
| `services/tradeService.ts:1143,1171` | a source for the Bitget margin mode | BUG-1117 |
| `utils/server/venues/bitget.ts:260-264` | cursor paging | BUG-1121 |
| `services/trade/modifyOrder.ts:66` | venue check before the order read Bitget does not have | BUG-1123 |

## Limits

- Comparisons, defaults and venue-named lines come from a text search, so they
  are complete for the words `bitunix` and `bitget` outside comments. The
  lookups without such a word come from a second search for the lookup names.
- Missing checks were found by reading the call paths. They cannot be listed
  mechanically, so this section may be incomplete.
- Nothing was observed against a venue.
