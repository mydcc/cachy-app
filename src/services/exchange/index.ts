/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/*
 * The exchange boundary — FEAT-0016.
 *
 * Components, stores and calculations import from here and nowhere else for
 * anything exchange-shaped. `src/tests/architecture/exchange_boundary.test.ts`
 * fails the build when they don't.
 */

import { activeExchange as _activeExchange } from "./registry";
import { setTpSlOrdersFetcher } from "../tpslNormalize";

setTpSlOrdersFetcher(() => _activeExchange().trading.fetchTpSlOrders("pending"));

export { activeExchange, getExchangeAdapter, exchangeAdapters } from "./registry";

/*
 * FEAT-0227 — subscription reference counting, once, above the adapters.
 * Exported so `marketWatcher` can hold one without importing a venue.
 */
export { SubscriptionLedger, subscriptionKey } from "./subscriptionLedger";
export type { SubscriptionTarget, SubscriptionDelta } from "./subscriptionLedger";
export { ExchangeUnsupportedError, isExchangeUnsupportedError } from "./errors";
export type { UnsupportedFeature } from "./errors";

/*
 * The venue-neutral payload shapes, re-exported so a component never has to
 * name `apiService` to type a ticker or a candle.
 */
export type { Ticker24h, Kline, FundingRateHistoryItem } from "../apiService";
export type { TpSlOrder, PlaceOrderParams, ModifyOrderParams } from "../tradeService";

/*
 * The capability vocabulary (FEAT-0017). Re-exported so a component can type
 * `adapter.capabilities` without naming a venue's declaration module — the
 * declarations themselves are deliberately *not* exported here, because a
 * consumer that names one has hard-coded a venue.
 */
export type {
    ExchangeCapabilities,
    OrderEntryType,
    TimeInForce,
    MarginMode,
    PositionMode,
} from "./capabilityTypes";

export type {
    ExchangeAdapter,
    ExchangeId,
    ConnectionPort,
    MarketDataPort,
    AccountPort,
    TradingPort,
    AdapterStreams,
    TradingSupport,
    TradePrint,
    RequestPriority,
} from "./types";
