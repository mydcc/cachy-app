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

/**
 * The candles a grid editor and a grid backtest need, whatever the chart has
 * loaded. A symbol and timeframe nobody has open used to have no candles at
 * all, so the ATR suggestion, the range estimate and the backtest failed for
 * a reason the trader could not see.
 *
 * Public market data only (Class C): nothing here carries a user identity, and
 * what is fetched is written to the same device cache the chart uses.
 *
 * The result is never padded: a window the venue cannot fill comes back
 * shorter, and `coveredFromMs` says by how much. A backtest that silently ran
 * on less history than the trader chose would be a number to trust that has no
 * basis.
 */

import { timeframeDurationMs } from "../../utils/chartDisplay";
import type { Kline } from "../technicalsTypes";

/** One request asks for at most this many candles; the venue adapter pages inside it. */
const PAGE_CANDLES = 1000;
/** Upper bound on candles per load, so 90 days of 1m cannot flood the device. */
export const GRID_LOADER_MAX_CANDLES = 50_000;
/** A cache whose newest candle is older than this many candles is refreshed. */
const STALE_CANDLES = 2;

export interface GridCandleSource {
    read(venue: string, symbol: string, timeframe: string): Promise<Kline[]>;
    write(venue: string, symbol: string, timeframe: string, klines: Kline[]): Promise<void>;
    /** Up to `limit` candles whose open time is at or before `endMs`. */
    fetch(
        venue: string,
        symbol: string,
        timeframe: string,
        limit: number,
        endMs: number,
    ): Promise<Kline[]>;
}

export interface GridCandleRequest {
    venue: string;
    /** The symbol as the cache keys it. */
    symbol: string;
    timeframe: string;
    /** How far back from `nowMs`. */
    windowMs: number;
    nowMs: number;
    /** Overrides {@link GRID_LOADER_MAX_CANDLES}. */
    maxCandles?: number;
    signal?: AbortSignal;
    onProgress?: (progress: { loaded: number; wanted: number }) => void;
}

/** What a caller of the editor context may ask of a load. */
export interface GridLoadOptions {
    /** How far back from now; the context picks a default per use. */
    windowMs?: number;
    signal?: AbortSignal;
    onProgress?: (progress: { loaded: number; wanted: number }) => void;
}

export const GRID_BACKTEST_PERIODS_DAYS = [7, 30, 90] as const;
export const GRID_BACKTEST_DEFAULT_DAYS = 30;

export interface GridCandleResult {
    /** Ascending, de-duplicated, inside the window. */
    klines: Kline[];
    /** Open time of the oldest candle returned; `null` when none. */
    coveredFromMs: number | null;
    /** The window asked for more candles than the loader allows, or the venue holds less. */
    shorterThanAsked: boolean;
    /** At least one fetch failed; what was gathered before it is returned. */
    fetchFailed: boolean;
}

/**
 * Closed candles inside the window. The candle still forming has no final
 * close; replaying it would put an invented price into the result.
 */
function windowOf(klines: readonly Kline[], fromMs: number, nowMs: number, candleMs: number): Kline[] {
    const byTime = new Map<number, Kline>();
    for (const k of klines) if (k.time >= fromMs && k.time + candleMs <= nowMs) byTime.set(k.time, k);
    return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function aborted(signal?: AbortSignal): boolean {
    return signal?.aborted === true;
}

export async function loadGridCandles(
    request: GridCandleRequest,
    source: GridCandleSource,
): Promise<GridCandleResult> {
    const { venue, symbol, timeframe, windowMs, nowMs, signal, onProgress } = request;
    const candleMs = timeframeDurationMs(timeframe);
    if (candleMs === null) {
        return { klines: [], coveredFromMs: null, shorterThanAsked: false, fetchFailed: false };
    }

    const cap = request.maxCandles ?? GRID_LOADER_MAX_CANDLES;
    const wanted = Math.max(1, Math.min(Math.ceil(windowMs / candleMs), cap));
    const capped = Math.ceil(windowMs / candleMs) > cap;
    const fromMs = nowMs - wanted * candleMs;

    let cached: Kline[];
    try {
        cached = windowOf(await source.read(venue, symbol, timeframe), fromMs, nowMs, candleMs);
    } catch {
        cached = [];
    }
    // Every cached candle must follow its predecessor: two disjoint ranges that
    // happen to share both ends must not pass for one history.
    const contiguous = cached.every((k, i) => i === 0 || k.time - cached[i - 1].time === candleMs);
    const covers =
        cached.length > 0 &&
        contiguous &&
        cached[0].time <= fromMs + candleMs &&
        cached[cached.length - 1].time >= nowMs - STALE_CANDLES * candleMs;
    if (covers) {
        onProgress?.({ loaded: cached.length, wanted });
        return {
            klines: cached,
            coveredFromMs: cached[0].time,
            shorterThanAsked: capped,
            fetchFailed: false,
        };
    }

    // Walk back from now. Cached candles are merged in afterwards rather than
    // trusted to bridge a gap: a hole the venue could have filled is worse
    // than the request it saves.
    const gathered = new Map<number, Kline>();
    // The candle open at `nowMs` is still forming: start the walk before it.
    let endMs: number | undefined = Math.floor(nowMs / candleMs) * candleMs - 1;
    let fetchFailed = false;
    while (!aborted(signal)) {
        const remaining = wanted - gathered.size;
        if (remaining <= 0) break;
        let page: Kline[];
        try {
            page = await source.fetch(venue, symbol, timeframe, Math.min(remaining, PAGE_CANDLES), endMs);
        } catch {
            fetchFailed = true;
            break;
        }
        const before = gathered.size;
        for (const k of windowOf(page, fromMs, nowMs, candleMs)) gathered.set(k.time, k);
        onProgress?.({ loaded: gathered.size, wanted });
        if (page.length === 0 || gathered.size === before) break;
        const oldest = Math.min(...page.map((k) => k.time));
        if (oldest <= fromMs) break;
        endMs = oldest - 1;
    }

    const merged = windowOf([...cached, ...gathered.values()], fromMs, nowMs, candleMs);
    if (!aborted(signal) && gathered.size > 0) {
        try {
            await source.write(venue, symbol, timeframe, [...gathered.values()]);
        } catch {
            // The cache is an optimisation; the candles are still returned.
        }
    }

    const coveredFromMs = merged[0]?.time ?? null;
    return {
        klines: merged,
        coveredFromMs,
        shorterThanAsked: capped || coveredFromMs === null || coveredFromMs > fromMs + candleMs,
        fetchFailed,
    };
}
