// @vitest-environment jsdom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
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
 * BUG-1004: the 1m chart kept a hole between the candles cached before a pause
 * and the ones loaded after it. One request reaches back 200 candles: 3 h 20 min
 * on 1m, 10 h on 3m. A pause between the two tears a hole into 1m only, which
 * is what was seen live on SOLUSDT (1m broken, 3m whole at the same moment).
 *
 * The store is the real one; only the venue, the clock and IndexedDB are fakes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("../apiService", () => ({
    apiService: { fetchBitunixKlines: vi.fn(), fetchTicker24h: vi.fn() },
}));
vi.mock("../storageService", () => ({
    storageService: { getKlines: vi.fn(async () => []), saveKlines: vi.fn() },
}));
vi.mock("../bitunixWs", () => ({
    bitunixWs: { subscribe: vi.fn(), unsubscribe: vi.fn(), pendingSubscriptions: new Map() },
}));
vi.mock("../logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { apiService } from "../apiService";
import { storageService } from "../storageService";
import { marketWatcher } from "../marketWatcher";
import { marketState } from "../../stores/market.svelte";
import { settingsState } from "../../stores/settings.svelte";
import type { Kline } from "../technicalsTypes";

const SYMBOL = "SOLUSDT";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A multiple of 3 minutes, so both timeframes have a candle opening here. */
const NOW = Math.floor(1_797_600_000_000 / (3 * MINUTE)) * 3 * MINUTE;
const STEP: Record<string, number> = { "1m": MINUTE, "3m": 3 * MINUTE, "6m": 6 * MINUTE };

const watcher = marketWatcher as unknown as { performPollingCycle: () => Promise<void> };
const fetcher = (
    marketWatcher as unknown as {
        historyFetcher: {
            isRepairing(symbol: string, tf: string): boolean;
            repairLiveSeries(symbol: string, tf: string): Promise<void>;
            historyLocks: Set<string>;
        };
    }
).historyFetcher;
const fetchKlines = vi.mocked(apiService.fetchBitunixKlines);

function candle(time: number): Kline {
    const price = new Decimal(100 + (time / MINUTE) % 7);
    return { time, open: price, high: price, low: price, close: price, volume: new Decimal(5) };
}

function candles(from: number, to: number, step: number): Kline[] {
    const out: Kline[] = [];
    for (let t = from; t <= to; t += step) out.push(candle(t));
    return out;
}

/** Serves 200 candles per request, newest at or before `endTime`, none inside `outage`. */
function venue(outage?: { from: number; to: number }) {
    fetchKlines.mockImplementation(async (_symbol, tf, limit, _start, end) => {
        const step = STEP[tf];
        const out: Kline[] = [];
        const rows = Math.min(limit ?? 200, 200);
        for (let t = Math.floor(Math.min(end ?? NOW, NOW) / step) * step; out.length < rows; t -= step) {
            if (outage && t >= outage.from && t <= outage.to) continue;
            out.unshift(candle(t));
        }
        return out;
    });
}

const series = (tf: string) => marketState.data[SYMBOL]?.klines[tf] ?? [];

/** Every place where the series skips at least one candle. */
function holes(tf: string) {
    const s = series(tf);
    return s.slice(1).flatMap((k, i) =>
        k.time - s[i].time === STEP[tf] ? [] : [{ from: s[i].time, to: k.time }],
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    marketWatcher.forceCleanup();
    delete marketState.data[SYMBOL];
    settingsState.apiProvider = "bitunix";
    settingsState.chartHistoryLimit = 1000;
    marketState.connectionStatus = "connected";
    vi.mocked(storageService.getKlines).mockResolvedValue([]);
    venue();
});

afterEach(() => {
    marketWatcher.forceCleanup();
    vi.restoreAllMocks();
});

describe("BUG-1004: opening a chart whose cached candles end before a pause", () => {
    it("loads the candles of a five hour pause on 1m", async () => {
        vi.mocked(storageService.getKlines).mockResolvedValue(
            candles(NOW - 10 * HOUR, NOW - 5 * HOUR, MINUTE),
        );

        await marketWatcher.ensureHistory(SYMBOL, "1m");

        expect(holes("1m")).toEqual([]);
        expect(series("1m").at(-1)?.time).toBe(NOW);
    });

    it("loads them too when the cache alone already reaches the chart's depth", async () => {
        vi.mocked(storageService.getKlines).mockResolvedValue(
            candles(NOW - 30 * HOUR, NOW - 5 * HOUR, MINUTE),
        );

        await marketWatcher.ensureHistory(SYMBOL, "1m");

        expect(holes("1m")).toEqual([]);
        expect(series("1m").at(-1)?.time).toBe(NOW);
    });

    it("loads nothing when the cache is deep, whole and current", async () => {
        vi.mocked(storageService.getKlines).mockResolvedValue(
            candles(NOW - 30 * HOUR, NOW, MINUTE),
        );

        await marketWatcher.ensureHistory(SYMBOL, "1m");

        expect(fetchKlines).not.toHaveBeenCalled();
    });

    // One request covers the pause on 3m, so this held before the fix too.
    it("keeps the 3m series whole over the same pause", async () => {
        vi.mocked(storageService.getKlines).mockResolvedValue(
            candles(NOW - 35 * HOUR, NOW - 5 * HOUR, 3 * MINUTE),
        );

        await marketWatcher.ensureHistory(SYMBOL, "3m");

        expect(holes("3m")).toEqual([]);
        expect(series("3m").at(-1)?.time).toBe(NOW);
    });
});

describe("BUG-1004: an open chart that resumes after a pause", () => {
    /** The socket's first candle after waking marks the series fresh again. */
    function resumeAfterPause() {
        marketWatcher.register(SYMBOL, "kline_1m", "technicals");
        marketState.updateSymbolKlines(
            SYMBOL, "1m", candles(NOW - 30 * HOUR, NOW - 5 * HOUR, MINUTE), "rest",
        );
        marketState.updateSymbolKlines(SYMBOL, "1m", [candle(NOW)], "rest");
    }

    const settled = () => vi.waitFor(() => expect(fetcher.isRepairing(SYMBOL, "1m")).toBe(false));

    it("loads the missed candles although the socket delivers again", async () => {
        resumeAfterPause();
        expect(holes("1m")).toEqual([{ from: NOW - 5 * HOUR, to: NOW }]);

        await watcher.performPollingCycle();
        await settled();

        expect(holes("1m")).toEqual([]);
    });

    it("leaves a hole the venue has no candles for, and asks for it once", async () => {
        venue({ from: NOW - 5 * HOUR + MINUTE, to: NOW - MINUTE });
        resumeAfterPause();

        await watcher.performPollingCycle();
        await settled();
        vi.mocked(Date.now).mockReturnValue(NOW + 30_000);
        await watcher.performPollingCycle();
        await settled();

        expect(holes("1m")).toEqual([{ from: NOW - 5 * HOUR, to: NOW }]);
        expect(fetchKlines).toHaveBeenCalledTimes(1);
    });

    it("tries again after a failed request, but not on every cycle", async () => {
        resumeAfterPause();
        fetchKlines.mockRejectedValueOnce(new Error("429"));

        await watcher.performPollingCycle();
        await settled();
        await watcher.performPollingCycle();
        await settled();
        expect(fetchKlines).toHaveBeenCalledTimes(1);

        vi.mocked(Date.now).mockReturnValue(NOW + 9_000);
        marketState.updateSymbolKlines(SYMBOL, "1m", [candle(NOW)], "rest");
        vi.mocked(Date.now).mockReturnValue(NOW + 11_000);
        await watcher.performPollingCycle();
        await settled();

        expect(holes("1m")).toEqual([]);
    });
});

describe("BUG-1004: what a repair asks for and what it stores", () => {
    const seed = (tf: string, ...parts: Kline[][]) =>
        marketState.updateSymbolKlines(SYMBOL, tf, parts.flat(), "rest");
    const MIN_30 = 30 * MINUTE;

    it("asks for the missing candles, not for a whole page", async () => {
        seed("1m", candles(NOW - 10 * HOUR, NOW - MIN_30, MINUTE), [candle(NOW)]);

        await fetcher.repairLiveSeries(SYMBOL, "1m");

        expect(fetchKlines).toHaveBeenCalledTimes(1);
        expect(fetchKlines.mock.calls[0][2]).toBe(29);
        expect(holes("1m")).toEqual([]);
    });

    it("stores only candles the venue returned, and shows what it lacks", async () => {
        // Inside the pause, and out of reach of the 200 newest candles.
        const gone = { from: NOW - 6 * HOUR, to: NOW - 5 * HOUR };
        venue(gone);
        vi.mocked(storageService.getKlines).mockResolvedValue(
            candles(NOW - 12 * HOUR, NOW - 8 * HOUR, MINUTE),
        );

        await marketWatcher.ensureHistory(SYMBOL, "1m");

        expect(holes("1m")).toEqual([{ from: gone.from - MINUTE, to: gone.to + MINUTE }]);
        expect(series("1m").every((k) => k.volume.gt(0))).toBe(true);
    });

    it("does not call a hole the venue's after an empty answer", async () => {
        seed("1m", candles(NOW - 10 * HOUR, NOW - 5 * HOUR, MINUTE), [candle(NOW)]);
        fetchKlines.mockResolvedValueOnce([]);

        await fetcher.repairLiveSeries(SYMBOL, "1m");
        expect(holes("1m")).toHaveLength(1);

        vi.mocked(Date.now).mockReturnValue(NOW + 11_000);
        await fetcher.repairLiveSeries(SYMBOL, "1m");
        expect(holes("1m")).toEqual([]);
    });

    it("waits longer after every failure, up to a limit", async () => {
        seed("1m", candles(NOW - 10 * HOUR, NOW - 5 * HOUR, MINUTE), [candle(NOW)]);
        fetchKlines.mockRejectedValue(new Error("429"));

        let at = NOW;
        const attempts: number[] = [];
        for (let i = 0; i < 8; i++) {
            vi.mocked(Date.now).mockReturnValue(at);
            const before = fetchKlines.mock.calls.length;
            await fetcher.repairLiveSeries(SYMBOL, "1m");
            if (fetchKlines.mock.calls.length > before) attempts.push(at);
            at += 15_000;
        }

        // 10 s, then 20 s, 40 s ... apart: far fewer than one try per check.
        expect(attempts.length).toBeLessThanOrEqual(4);
        expect(attempts.length).toBeGreaterThanOrEqual(2);
    });

    it("runs one live repair at a time, whatever the series", async () => {
        seed("1m", candles(NOW - 10 * HOUR, NOW - 5 * HOUR, MINUTE), [candle(NOW)]);
        seed("3m", candles(NOW - 35 * HOUR, NOW - 5 * HOUR, 3 * MINUTE), [candle(NOW)]);
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        const serve = fetchKlines.getMockImplementation()!;
        fetchKlines.mockImplementationOnce(async (...args) => {
            await held;
            return serve(...args);
        });

        const first = fetcher.repairLiveSeries(SYMBOL, "1m");
        await fetcher.repairLiveSeries(SYMBOL, "3m");

        expect(fetchKlines).toHaveBeenCalledTimes(1);
        expect(fetchKlines.mock.calls[0][1]).toBe("1m");
        // Its own lock: loading history is not told "already loading".
        expect(fetcher.isRepairing(SYMBOL, "1m")).toBe(true);
        expect(fetcher.historyLocks.has(`${SYMBOL}:1m`)).toBe(false);

        release();
        await first;
        await fetcher.repairLiveSeries(SYMBOL, "3m");
        expect(fetchKlines.mock.calls.at(-1)?.[1]).toBe("3m");
    });

    it("leaves a hole alone that lies behind the chart's window", async () => {
        settingsState.chartHistoryLimit = 5000; // keep all of it while seeding
        seed(
            "1m",
            candles(NOW - 40 * HOUR, NOW - 35 * HOUR, MINUTE),
            candles(NOW - 30 * HOUR, NOW, MINUTE),
        );
        expect(holes("1m")).toHaveLength(1);
        settingsState.chartHistoryLimit = 1000;

        await fetcher.repairLiveSeries(SYMBOL, "1m");

        expect(fetchKlines).not.toHaveBeenCalled();
    });

    it("keeps the first request of a repair inside the page budget too", async () => {
        // 150 missing 6m candles are 900 one-minute candles, 5 pages; a live
        // repair may spend 3, which pay for 100 candles of 6m.
        const six = 6 * MINUTE;
        const at = Math.floor(NOW / six) * six;
        seed("6m", candles(at - 400 * six, at - 250 * six, six), candles(at - 100 * six, at, six));
        expect(holes("6m")).toHaveLength(1);

        await fetcher.repairLiveSeries(SYMBOL, "6m");

        expect(fetchKlines).toHaveBeenCalledTimes(1);
        expect(fetchKlines.mock.calls[0][2]).toBeLessThanOrEqual(100);
    });

    it("does not repair the same holes twice when a chart opens during a live repair", async () => {
        settingsState.chartHistoryLimit = 100;
        seed("1m", candles(NOW - 10 * HOUR, NOW - 5 * HOUR, MINUTE), [candle(NOW)]);
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        const serve = fetchKlines.getMockImplementation()!;
        fetchKlines.mockImplementationOnce(async (...args) => {
            await held;
            return serve(...args);
        });

        const live = fetcher.repairLiveSeries(SYMBOL, "1m");
        await vi.waitFor(() => expect(fetcher.isRepairing(SYMBOL, "1m")).toBe(true));
        await marketWatcher.ensureHistory(SYMBOL, "1m");

        expect(fetchKlines).toHaveBeenCalledTimes(1);
        release();
        await live;
        expect(holes("1m")).toEqual([]);
    });

    it("counts a synthetic timeframe by the base candles it costs", async () => {
        // 100 missing 6m candles are 600 one-minute candles: three pages, the
        // whole budget of a live repair. A second hole waits for the next one.
        const at = Math.floor(NOW / (6 * MINUTE)) * 6 * MINUTE;
        const six = 6 * MINUTE;
        seed(
            "6m",
            candles(at - 500 * six, at - 400 * six, six),
            candles(at - 300 * six, at - 200 * six, six),
            candles(at - 100 * six, at, six),
        );
        expect(holes("6m")).toHaveLength(2);

        await fetcher.repairLiveSeries(SYMBOL, "6m");

        expect(fetchKlines).toHaveBeenCalledTimes(1);
        expect(holes("6m")).toHaveLength(1);
    });
});
