/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Pair metadata (precision, order-size limits, leverage range, status) for a
 * symbol — extracted from tradeService.ts (FEAT-0342).
 *
 * The in-flight bookkeeping is the only mutable state the domain has, so it
 * came along rather than staying behind as a field on the service; it is
 * scoped to one loader instance. The market-state writes arrive as a port: a
 * service must not reach into stores (eslint.architecture.boundaries.js).
 * These are public read endpoints — no credentials, no gate.
 */

import { Decimal } from "decimal.js";
import { normalizeSymbol } from "../../utils/symbolUtils";
import { appFetch } from "../../lib/appAuth";
import { logger } from "../logger";
import {
    BitunixTradingPairResponseSchema,
    BitgetContractsResponseSchema,
} from "../../types/apiSchemas";
import type { MetaVenue, TradingPairInfo } from "../../stores/market/types";

/**
 * The market-state reads and writes this module performs.
 *
 * Supplied rather than imported: `shouldFetchMeta` decides whether a read is
 * worth making at all (cooldown, and BUG-0961: an entry from the other venue),
 * `noteMetaFetch` records the attempt and its venue, `setSymbolMeta` publishes
 * the result, and `isActiveVenue` drops a response that the switch overtook.
 */
export interface PairMetaSink {
    shouldFetchMeta(key: string, venue: MetaVenue): boolean;
    noteMetaFetch(key: string, ok: boolean, venue: MetaVenue): void;
    setSymbolMeta(key: string, info: TradingPairInfo): void;
    /** Whether requests would currently be signed for `venue`. */
    isActiveVenue(venue: MetaVenue): boolean;
}

export interface PairMetaLoader {
    /**
     * Loads precision, order-size limits, leverage range and status for
     * `symbol`. A failure records the attempt rather than writing a stub, so
     * a later fetch retries after the cooldown instead of reading as
     * "no precision".
     */
    fetchTradingPairInfo(symbol: string, venue: MetaVenue): Promise<void>;
}

/** In-flight metadata loads, so concurrent callers share one request. */
export function createPairMetaLoader(sink: PairMetaSink): PairMetaLoader {
    const metaFetchInflight: Record<string, Promise<void>> = {};
    /**
     * Misses already warned about. The order panel asks again every cooldown
     * for the lifetime of the mount, and a symbol the venue does not list is
     * not a surprise worth a `warn` every 30 s per venue.
     */
    const warnedMisses = new Set<string>();

    async function fetchKeyedMeta(
        key: string,
        venue: MetaVenue,
        load: () => Promise<TradingPairInfo | null>,
    ): Promise<void> {
        if (!sink.shouldFetchMeta(key, venue)) return;
        // Coalesce per venue, not per contract: the cache key is
        // venue-independent, and sharing a flight across a switch would let
        // the old venue's answer stand in for the new one's.
        const flightKey = `${venue}:${key}`;
        const running = metaFetchInflight[flightKey];
        if (running) {
            await running;
            return;
        }
        const flight = (async () => {
            try {
                const info = await load();
                if (info === null) {
                    // Every miss path lands here: an HTTP error, a body that
                    // fails its schema, or a row the venue did not list. The
                    // first miss is a warning (it refuses order sizing); the
                    // retries are debug, or a free-text typo would sing.
                    const message = `[TradeService] No trading-pair metadata for ${key} (${venue})`;
                    if (warnedMisses.has(flightKey)) logger.debug("network", message);
                    else {
                        warnedMisses.add(flightKey);
                        logger.warn("network", message);
                    }
                    sink.noteMetaFetch(key, false, venue);
                    return;
                }
                // BUG-0961: a response for a venue that is no longer active
                // answers a question nobody asks any more. Writing it would
                // replace the new venue's precision with the old one's. No
                // attempt is recorded, so the next gate read is due.
                if (!sink.isActiveVenue(venue)) {
                    logger.debug(
                        "api",
                        `[TradeService] Discarded ${venue} metadata for ${key}: the active venue moved`,
                    );
                    return;
                }
                sink.setSymbolMeta(key, info);
                sink.noteMetaFetch(key, true, venue);
                warnedMisses.delete(flightKey);
            } catch (e) {
                const message = `[TradeService] Trading-pair metadata read failed for ${key} (${venue})`;
                if (warnedMisses.has(flightKey)) logger.debug("network", message, e);
                else {
                    warnedMisses.add(flightKey);
                    logger.warn("network", message, e);
                }
                sink.noteMetaFetch(key, false, venue);
            } finally {
                delete metaFetchInflight[flightKey];
            }
        })();
        metaFetchInflight[flightKey] = flight;
        await flight;
    }

    /** Loads one Bitunix row; `null` when the response names no usable entry. */
    async function loadBitunixPairInfo(key: string, symbol: string): Promise<TradingPairInfo | null> {
        try {
            const response = await appFetch(`/api/trading-pairs?symbols=${encodeURIComponent(symbol)}`);
            if (!response.ok) {
                logger.debug("api", `[TradeService] trading-pairs answered ${response.status} for ${symbol}`);
                return null;
            }
            const json = await response.json();

            const validation = BitunixTradingPairResponseSchema.safeParse(json);
            if (!validation.success) {
                logger.error("network", "[TradeService] Invalid trading-pairs response", validation.error.issues);
                return null;
            }
            // Match the contract, not the first row: a proxy that answers with
            // more than one row must not cache another pair's precision under
            // this key — and now that the entry carries a venue, a wrong row
            // would be trusted as this venue's for good.
            const entry = validation.data.data?.find(
                (r) => normalizeSymbol(r.symbol, "bitunix") === key,
            );
            if (!entry) return null;

            return {
                symbol: entry.symbol,
                venue: "bitunix",
                basePrecision: entry.basePrecision,
                quotePrecision: entry.quotePrecision,
                minTradeVolume: entry.minTradeVolume ?? null,
                maxLimitOrderVolume: entry.maxLimitOrderVolume ?? null,
                maxMarketOrderVolume: entry.maxMarketOrderVolume ?? null,
                minLeverage: entry.minLeverage,
                maxLeverage: entry.maxLeverage,
                defaultLeverage: entry.defaultLeverage,
                priceProtectScope: entry.priceProtectScope ?? null,
                symbolStatus: entry.symbolStatus,
                isApiSupported: entry.isApiSupported,
            };
        } catch (e) {
            logger.debug("api", "[TradeService] fetchTradingPairInfo failed", e);
            return null;
        }
    }

    /** Loads one Bitget V2 contracts row; `null` when the response names no usable entry. */
    async function loadBitgetInstrumentInfo(key: string, symbol: string): Promise<TradingPairInfo | null> {
        const toInt = (v: string | undefined): number | undefined => {
            if (v === undefined) return undefined;
            const n = parseInt(v, 10);
            return Number.isFinite(n) ? n : undefined;
        };
        const toDecimalOrNull = (v: string | undefined): Decimal | null => {
            if (v === undefined) return null;
            try {
                const d = new Decimal(v);
                return d.isFinite() ? d : null;
            } catch {
                return null;
            }
        };
        try {
            const response = await appFetch(`/api/bitget/contracts?symbols=${encodeURIComponent(symbol)}`);
            if (!response.ok) {
                logger.debug("api", `[TradeService] bitget/contracts answered ${response.status} for ${symbol}`);
                return null;
            }
            const json = await response.json();

            const validation = BitgetContractsResponseSchema.safeParse(json);
            if (!validation.success) {
                logger.error("network", "[TradeService] Invalid bitget contracts response", validation.error.issues);
                return null;
            }
            if (validation.data.code !== "00000") {
                logger.error("network", `[TradeService] bitget contracts refused: code ${validation.data.code}`);
                return null;
            }
            const row = validation.data.data?.find(
                (r) => normalizeSymbol(r.symbol, "bitget") === key,
            );
            if (!row) return null;

            return {
                symbol: row.symbol,
                venue: "bitget",
                basePrecision: toInt(row.volumePlace),
                quotePrecision: toInt(row.pricePlace),
                minTradeVolume: toDecimalOrNull(row.minTradeNum),
                maxLimitOrderVolume: toDecimalOrNull(row.maxOrderQty),
                maxMarketOrderVolume: toDecimalOrNull(row.maxMarketOrderQty),
                minLeverage: toInt(row.minLever),
                maxLeverage: toInt(row.maxLever),
                defaultLeverage: undefined,
                priceProtectScope: null,
                // V2 reports "normal"; the gate and the panel speak Bitunix
                // ("OPEN"). Mapped here so one vocabulary rules downstream;
                // anything else passes through raw and refuses closed.
                symbolStatus: row.symbolStatus === "normal" ? "OPEN" : row.symbolStatus,
                isApiSupported: undefined,
            };
        } catch (e) {
            logger.debug("api", "[TradeService] fetchBitgetInstrumentInfo failed", e);
            return null;
        }
    }

    // BUG-0501: venue-dispatched internally — Bitunix reads market/
    // trading_pairs, Bitget reads V2 mix contracts — but one method, so the
    // adapter table keeps a single verb to declare. Every miss path records
    // the attempt instead of writing a stub: a failed fetch retries after the
    // cooldown, never reads as "no precision". BUG-0961: since the key no
    // longer carries the venue, the entry and the attempt do, so a provider
    // switch refetches instead of reusing the other venue's precision.
    async function fetchTradingPairInfo(symbol: string, venue: MetaVenue): Promise<void> {
        const key = normalizeSymbol(symbol, venue);
        await fetchKeyedMeta(key, venue, () =>
            venue === "bitget"
                ? loadBitgetInstrumentInfo(key, symbol)
                : loadBitunixPairInfo(key, symbol),
        );
    }

    return { fetchTradingPairInfo };
}
