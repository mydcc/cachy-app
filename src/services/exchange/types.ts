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
 * FEAT-0016 — one interface every exchange sits behind.
 *
 * The boundary, not the implementation. Each port below delegates to the
 * service that already does the work (`apiService`, `bitunixWs`/`bitgetWs`,
 * `tradeService`); what changes is that components, stores and calculations
 * no longer reach those services directly, so adding a venue stops meaning
 * "touch all of it".
 *
 * FEAT-0227 closed the first of the two gaps this file used to list. The
 * adapter now owns its socket (`connection`) and its channel vocabulary
 * (`channelsForRequirement`); `connectionManager` keeps the session layer it
 * always had — connect / disconnect / provider-switch / tab-visibility, with
 * `switchProvider` still atomic across venues — and drives it through
 * `adapter.connection` rather than through two imported services. Reference
 * counting moved above the adapters into `subscriptionLedger.ts`.
 *
 * Deliberately *not* in here:
 *
 *   - The `src/routes/api/` proxy routes. They already speak one internal
 *     contract (`exchange` in the body, `X-Provider` in the header) and
 *     resolve a venue module server-side (FEAT-0228), which is the
 *     venue-gateway split. A
 *     client adapter cannot be shared with them anyway: it depends on
 *     `settingsState`, `paperExchange` and `orderGate` — Class A browser state.
 */

import type { Decimal } from "decimal.js";
import type { Ticker24h, FundingRateHistoryItem, Kline } from "../apiService";
import type { ExchangeCapabilities } from "./capabilityTypes";
import type { TpSlOrder, ModifyOrderParams, PlaceOrderParams } from "../tradeService";
import type { CloseAllOptions, CloseAllResult } from "../trade/closeAllPositions";
import type { VenueOrderId } from "../tpslNormalize";

/** Every venue Cachy can talk to. A third one is FEAT-0016's proof, not its scope. */
export type ExchangeId = "bitunix" | "bitget";

export type RequestPriority = "high" | "normal";

/** One trade print off the public trade stream. */
export interface TradePrint {
    /** Price, as sent — kept as a string so no precision is lost on the way in. */
    p: string;
    /** Quantity. */
    v: string;
    /** Side, venue spelling ("buy"/"sell"). */
    s: string;
    /** Timestamp, ms epoch. */
    t: number;
}

/**
 * What an adapter can do at the transport level, as opposed to what the venue
 * accepts on an order (that is `ExchangeCapabilities`, in `capabilityTypes.ts`).
 *
 * Stated conservatively on purpose: claiming a stream that is not wired up
 * produces a silent dead subscription, which is the failure mode BUG-0001
 * cost a release to find.
 */
export interface AdapterStreams {
    /** Public ticker channel. */
    ticker: boolean;
    /** Public trade-print channel. */
    trades: boolean;
}

/** Prices, candles and the public streams. */
export interface MarketDataPort {
    /**
     * The venue's spelling of a symbol.
     *
     * BUG-0599: this used to differ per venue (`BTCUSDT` vs `BTCUSDT_UMCBL`).
     * There is now one canonical bare pair for every venue, so an adapter's
     * implementation is expected to return the same string either way — the
     * method survives as the seam where a venue with a genuinely different
     * spelling would be adapted.
     */
    normalizeSymbol(symbol: string): string;

    fetchTicker(symbol: string, priority?: RequestPriority, timeout?: number): Promise<Ticker24h>;

    /** Every tradable symbol's 24h ticker, one request. */
    fetchSnapshot(priority?: RequestPriority): Promise<Ticker24h[]>;

    fetchKlines(
        symbol: string,
        interval: string,
        limit?: number,
        startTime?: number,
        endTime?: number,
        priority?: RequestPriority,
        timeout?: number,
    ): Promise<Kline[]>;

    /**
     * Subscribe on a public channel (`"ticker"`, `"kline_5m"`, …). Channel
     * names are the internal vocabulary; each adapter maps them to its venue's
     * own (see `getBitunixChannel` / `getBitgetChannel`), and drops one its
     * venue does not have rather than opening a dead subscription.
     *
     * The *consumer-facing* count lives once in `subscriptionLedger`, above
     * every adapter (FEAT-0227), because "who wants BTCUSDT" is a consumer
     * question. The ledger therefore calls this exactly once per
     * symbol+channel and pairs it with exactly one `unsubscribe`.
     *
     * That pairing is a requirement, not a courtesy: both venue services keep
     * a count of their own behind this port as the buffer they replay onto a
     * fresh socket, so a second `subscribe` sends no frame and the matching
     * `unsubscribe` only decrements. Call either verb out of pairs and the
     * venue keeps streaming a channel nobody wants. `destroy()` on the
     * `ConnectionPort` drops that buffer, which is what makes
     * `SubscriptionLedger.forgetIssued()` safe to hook to `killAll` (enforced
     * by the conformance suite: "should clear held subscriptions when connection is destroyed").
     */
    subscribe(symbol: string, channel: string): void;
    unsubscribe(symbol: string, channel: string): void;

    /**
     * The venue's channel names for one internal data requirement
     * (`"ticker"`, `"depth"`, `"kline_1h"`, …), or an empty array when this
     * venue has none.
     *
     * On the adapter because the answer is venue-specific: `"depth"` is
     * `depth_book5` on Bitunix and `books5` on Bitget. It used to live in
     * `types/dataRequirements.ts`, where one venue's spelling was handed to
     * both — the shared-file half of the problem FEAT-0227 names.
     */
    channelsForRequirement(requirement: string): string[];

    /**
     * Trade prints for one symbol. Returns its own unsubscribe — call it in an
     * `$effect` cleanup. On a venue whose trade stream is not wired
     * (`streams.trades === false`) this subscribes to nothing and the returned
     * function is a no-op, which is what the caller already got before
     * FEAT-0016; it must not throw, because the callers are decorative.
     */
    subscribeTrades(symbol: string, onTrade: (trade: TradePrint) => void): () => void;
}

/**
 * The venue's socket, owned by the venue (FEAT-0227).
 *
 * `connectionManager` holds the session concerns that genuinely span both
 * venues and drives them through here, so nothing outside the adapter needs
 * to import a WebSocket service to start or stop one. The shape is the
 * `ManagedService` contract `connectionManager` already registered — the
 * change is who hands it over, not what it is.
 */
export interface ConnectionPort {
    /** Opens the venue's sockets. `force` reconnects an already-open one. */
    connect(force?: boolean): void;

    /**
     * Tears the venue's sockets and timers down. `switchProvider` calls this
     * on every registered venue before starting the next, which is what keeps
     * the switch atomic.
     */
    destroy(): void;
}

/** Account state, in the one normalised shape the stores read. */
export interface AccountPort {
    /**
     * Funding-rate history for one symbol. Bitunix-only today; `bitget`
     * resolves empty rather than throwing, because the popover that reads it
     * is informational.
     */
    fetchFundingRateHistory(
        symbol: string,
        limit?: number,
        priority?: RequestPriority,
        /** Newest settlement wanted, to page backwards. */
        endTime?: number,
    ): Promise<FundingRateHistoryItem[]>;

    /**
     * Leverage and margin mode as the venue currently has them for a symbol,
     * written into `tradeState.remoteLeverage` / `remoteMarginMode`.
     */
    fetchLeverageMarginMode(symbol: string): Promise<void>;

    /** Contract precision, size limits and leverage range for a symbol. */
    fetchTradingPairInfo(symbol: string): Promise<void>;

    /**
     * Account-wide position mode, written into `accountState.positionMode`.
     * The trade panel's mode chip reads it; previously only the sidebar's
     * account snapshot fed it.
     */
    fetchPositionMode(): Promise<void>;

    /*
     * The write half (FEAT-0068). These change exchange state without placing
     * an order, so they do not pass the FEAT-0011 order gate — that gate
     * verifies an *order* against what the trader was shown, and there is no
     * order here to verify. What they do get is the same read-back rule as
     * the reads above: none of them writes a store from its own response.
     *
     * They throw on a venue that declares `supports.accountSettings === false`
     * rather than resolving, because a settings write that resolves quietly
     * is indistinguishable from one that worked.
     */

    /** Sets the venue's leverage for one symbol. Whole numbers only. */
    changeLeverage(symbol: string, leverage: Decimal): Promise<void>;

    /**
     * Switches one symbol between isolated and cross margin. The venue
     * refuses while that symbol carries a position or a resting order.
     */
    changeMarginMode(symbol: string, marginMode: "ISOLATION" | "CROSS"): Promise<void>;

    /**
     * Switches the whole futures account between one-way and hedge mode. No
     * symbol — the endpoint is account-wide, and the venue refuses while any
     * position or order is open.
     */
    changePositionMode(positionMode: "ONE_WAY" | "HEDGE"): Promise<void>;

    /**
     * Moves margin on one isolated position: positive adds, negative
     * withdraws. Either `side` or `positionId` must address the position —
     * in hedge mode neither alone is optional guesswork the venue should be
     * left to resolve.
     */
    adjustPositionMargin(params: {
        symbol: string;
        amount: Decimal;
        side?: "LONG" | "SHORT";
        positionId?: string;
    }): Promise<void>;
}

/**
 * Order operations. Everything here is state-changing on the venue and passes
 * the FEAT-0011 gate inside `tradeService`; the adapter adds no path around
 * it — `orderGate` is reached exactly as before.
 */
export interface TradingPort {
    placeOrder(params: PlaceOrderParams): Promise<unknown>;

    closePosition(params: {
        symbol: string;
        positionSide: "long" | "short";
        amount?: Decimal;
        forceFullClose?: boolean;
    }): Promise<unknown>;

    /**
     * Increases an open position — FEAT-0334.
     *
     * Separate from `placeOrder` because the gate verifies it differently, not
     * because the wire shape differs: an entry is risk-sized and re-derived
     * from account size and stop distance, an add is trader-sized and checked
     * against the quantity the panel previewed plus available margin. Routing
     * an add through `placeOrder` would make the gate re-derive a size from
     * inputs an add does not have.
     *
     * Offer this only where `capabilities.addToPosition` is true.
     *
     * `confirmedAt` is the moment a human agreed. The action inherits
     * `place-order`'s confirmation from FEAT-0024's catalogue rather than
     * defining one of its own.
     */
    addToPosition(params: {
        symbol: string;
        positionSide: "long" | "short";
        amount: Decimal;
        orderType?: "LIMIT" | "MARKET";
        price?: Decimal;
        confirmedAt?: number;
    }): Promise<unknown>;

    /**
     * The whole position, at market, in one call — FEAT-0330.
     *
     * Separate from `closePosition` because it is a different intent, not a
     * parameterisation of one: `closePosition` asks how much, this has already
     * decided it is all of it, and the confirmation policy treats the two
     * differently for exactly that reason.
     *
     * `confirmedAt` is the moment a human agreed, and the gate refuses without
     * it wherever the policy asks for one — see FEAT-0024.
     */
    flashClosePosition(
        symbol: string,
        positionSide: "long" | "short",
        confirmedAt?: number,
    ): Promise<unknown>;

    cancelOrder(symbol: string, orderId: string): Promise<unknown>;
    cancelAllOrders(symbol?: string, throwOnError?: boolean): Promise<unknown>;

    /**
     * Every open position, optionally scoped to one symbol — BUG-0513.
     *
     * On Bitunix: symbol-scoped uses one native call; account-wide enumerates
     * an exchange-fresh list and dispatches native symbol-scoped closes
     * sequentially under the per-account 1 req/s limiter (BUG-0970).
     * Elsewhere: a loop over an exchange-fresh list with post-flatten
     * verification (BUG-0514). Always confirmed by the caller before it runs:
     * a bulk close is not in the confirmation-policy catalogue on purpose, so
     * no settings toggle can unguard it — the dialog is unconditional.
     */
    closeAllPositions(symbol?: string, options?: CloseAllOptions): Promise<CloseAllResult>;
    modifyOrder(params: ModifyOrderParams): Promise<unknown>;

    /** Resting TP/SL plans. `supports.tpSl === false` means the venue's route refuses these. */
    fetchTpSlOrders(view?: "pending" | "history"): Promise<TpSlOrder[]>;
    cancelTpSlOrder(order: TpSlOrder): Promise<unknown>;
    modifyTpSlOrder(params: {
        orderId: VenueOrderId;
        symbol: string;
        planType: "PROFIT" | "LOSS";
        triggerPrice: string;
        qty?: string;
        stopType?: "LAST_PRICE" | "MARK_PRICE";
        context?: { side: "long" | "short"; entryPrice: Decimal; referencePrice?: Decimal | null };
        tickSize?: Decimal;
        /** Moment the human agreed, as `Date.now()` — BUG-0663. */
        confirmedAt?: number;
    }): Promise<unknown>;

    /** Creates the one position-wide TP/SL plan a position may carry (FEAT-0070). */
    placePositionTpSl(params: {
        symbol: string;
        positionId: string;
        takeProfit?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
        stopLoss?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
        context?: { side: "long" | "short"; entryPrice: Decimal; referencePrice?: Decimal | null };
        tickSize?: Decimal;
    }): Promise<unknown>;

    /**
     * Adds a leg to the existing position-wide plan — BUG-0687.
     *
     * The venue allows one position-wide plan per position, so the second
     * leg cannot be created with a second `placePositionTpSl` — that call
     * would replace the plan and drop the leg that was already set. Callers
     * pass both legs here instead.
     */
    modifyPositionTpSl(params: {
        symbol: string;
        positionId: string;
        takeProfit?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
        stopLoss?: { price: Decimal; stopType?: "LAST_PRICE" | "MARK_PRICE" };
        context?: { side: "long" | "short"; entryPrice: Decimal; referencePrice?: Decimal | null };
        tickSize?: Decimal;
    }): Promise<unknown>;

    /** Creates a partial TP/SL plan with an explicit quantity (FEAT-0070). */
    placeTpSlOrder(params: {
        symbol: string;
        positionId: string;
        takeProfit?: {
            price: Decimal;
            qty: Decimal;
            stopType?: "LAST_PRICE" | "MARK_PRICE";
            orderType?: "LIMIT" | "MARKET";
            orderPrice?: Decimal;
        };
        stopLoss?: {
            price: Decimal;
            qty: Decimal;
            stopType?: "LAST_PRICE" | "MARK_PRICE";
            orderType?: "LIMIT" | "MARKET";
            orderPrice?: Decimal;
        };
        context?: { side: "long" | "short"; entryPrice: Decimal; referencePrice?: Decimal | null };
        tickSize?: Decimal;
    }): Promise<unknown>;
}

/**
 * Which trading verbs Cachy has a *verified* wire format for on this venue.
 *
 * This is a declaration, not a guard: an unsupported verb still goes to the
 * proxy route and is refused there, exactly as it was before FEAT-0016 (see
 * `routes/api/tpsl/+server.ts`, which rejects any exchange but Bitunix). What
 * the flag buys is a UI that can stop offering the control in the first place
 * — which FEAT-0017 now does, reading `capabilities` off the adapter.
 */
export interface TradingSupport {
    /** Attached or standalone TP/SL plans. */
    tpSl: boolean;
    /** Reading leverage and margin mode back off the venue. */
    leverageMarginMode: boolean;
    /** Contract metadata (precision, size limits, tiers). */
    tradingPairInfo: boolean;
    /**
     * Writing leverage, margin mode, position mode and isolated-position
     * margin back to the venue (FEAT-0068). Separate from
     * `leverageMarginMode`, which is only the read: a venue could report its
     * settings without accepting a change to them, and claiming the write
     * because the read works is the BUG-0001 shape.
     */
    accountSettings: boolean;
}

/** One exchange, behind one interface. */
export interface ExchangeAdapter {
    readonly id: ExchangeId;
    /**
     * What the venue accepts on an order (FEAT-0017). The adapter's own
     * declaration, read straight from its `<venue>Capabilities.ts` — not
     * looked up in a shared table, so widening one venue cannot widen
     * another. `exchangeCapabilities.ts` gathers the same declarations for
     * consumers that must not import the transport graph.
     */
    readonly capabilities: ExchangeCapabilities;
    readonly streams: AdapterStreams;
    readonly supports: TradingSupport;
    /** This venue's socket lifecycle (FEAT-0227). */
    readonly connection: ConnectionPort;
    readonly marketData: MarketDataPort;
    readonly account: AccountPort;
    readonly trading: TradingPort;
}
