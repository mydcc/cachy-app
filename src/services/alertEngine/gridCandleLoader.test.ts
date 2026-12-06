import { Decimal } from "decimal.js";
import { describe, expect, it, vi } from "vitest";
import type { Kline } from "../technicalsTypes";
import { loadGridCandles, type GridCandleSource } from "./gridCandleLoader";

const MIN = 60_000;
const NOW = 100_000 * 60 * MIN; // aligned to the hour, so 1h candles sit on it

function kline(time: number): Kline {
    const p = new Decimal(100);
    return { time, open: p, high: p, low: p, close: p, volume: new Decimal(1) };
}

/** A venue holding every `step`-ms candle in (`oldest`, `NOW`]. */
function venue(step: number, oldest: number) {
    const fetch = vi.fn(async (_v: string, _s: string, _tf: string, limit: number, endMs?: number) => {
        const end = endMs ?? NOW;
        const out: Kline[] = [];
        for (let t = Math.floor(end / step) * step; out.length < limit && t > oldest; t -= step) {
            out.push(kline(t));
        }
        return out.reverse();
    });
    return fetch;
}

function source(over: Partial<GridCandleSource> = {}): GridCandleSource & {
    write: ReturnType<typeof vi.fn>;
} {
    return {
        read: async () => [],
        write: vi.fn(async () => undefined),
        fetch: venue(60 * MIN, 0),
        ...over,
    } as GridCandleSource & { write: ReturnType<typeof vi.fn> };
}

const req = (windowCandles: number, over = {}) => ({
    venue: "bitunix",
    symbol: "BTCUSDT",
    timeframe: "1h",
    windowMs: windowCandles * 60 * MIN,
    nowMs: NOW,
    ...over,
});

describe("loadGridCandles", () => {
    it("pages back from now until the window is filled and caches what it fetched", async () => {
        const src = source();
        const res = await loadGridCandles(req(2500), src);

        expect(res.klines).toHaveLength(2500);
        // The candle open at NOW is still forming, so the newest one is the hour before.
        expect(res.klines.at(-1)!.time).toBe(NOW - 60 * MIN);
        expect(res.fetchFailed).toBe(false);
        expect(res.shorterThanAsked).toBe(false);
        // 2500 candles at 1000 per request is three requests, each ending before the last began.
        expect(vi.mocked(src.fetch).mock.calls.map((c) => c[3])).toEqual([1000, 1000, 500]);
        expect(src.write).toHaveBeenCalledTimes(1);
    });

    it("fetches nothing when the cache covers the window and is fresh", async () => {
        const cached = Array.from({ length: 200 }, (_, i) => kline(NOW - (199 - i) * 60 * MIN));
        const src = source({ read: async () => cached });
        const res = await loadGridCandles(req(150), src);

        expect(src.fetch).not.toHaveBeenCalled();
        expect(res.klines).toHaveLength(150);
    });

    it("does not trust a cache with a hole in the middle, even when both ends fit", async () => {
        const cached = Array.from({ length: 200 }, (_, i) => kline(NOW - (199 - i) * 60 * MIN)).filter(
            (_, i) => i < 90 || i > 110,
        );
        const fetch = venue(60 * MIN, NOW - 400 * 60 * MIN);
        const res = await loadGridCandles(req(200), source({ read: async () => cached, fetch }));

        expect(fetch).toHaveBeenCalled();
        const times = res.klines.map((k) => k.time);
        expect(times.every((t, i) => i === 0 || t - times[i - 1] === 60 * MIN)).toBe(true);
    });

    it("refetches when the cache is stale", async () => {
        const cached = Array.from({ length: 200 }, (_, i) => kline(NOW - (299 - i) * 60 * MIN));
        const src = source({ read: async () => cached });
        await loadGridCandles(req(150), src);

        expect(src.fetch).toHaveBeenCalled();
    });

    it("says so when the venue holds less history than asked", async () => {
        const src = source({ fetch: venue(60 * MIN, NOW - 100 * 60 * MIN) });
        const res = await loadGridCandles(req(500), src);

        expect(res.klines).toHaveLength(99);
        expect(res.shorterThanAsked).toBe(true);
        expect(res.coveredFromMs).toBe(res.klines[0].time);
    });

    it("keeps what it gathered and reports a failed fetch", async () => {
        let calls = 0;
        const inner = venue(60 * MIN, 0);
        const src = source({
            fetch: async (...args) => {
                calls += 1;
                if (calls === 2) throw new Error("network");
                return inner(...args);
            },
        });
        const res = await loadGridCandles(req(2500), src);

        expect(res.fetchFailed).toBe(true);
        expect(res.klines).toHaveLength(1000);
        // Shorter than asked, and `fetchFailed` is what names the cause.
        expect(res.shorterThanAsked).toBe(true);
    });

    it("caps the window instead of flooding the device, and says so", async () => {
        const src = source();
        const res = await loadGridCandles(req(5000, { maxCandles: 1200 }), src);

        expect(res.klines).toHaveLength(1200);
        expect(res.shorterThanAsked).toBe(true);
    });

    it("stops fetching once aborted", async () => {
        const ctl = new AbortController();
        const inner = venue(60 * MIN, 0);
        const src = source({
            fetch: vi.fn(async (...args: Parameters<typeof inner>) => {
                const out = await inner(...args);
                ctl.abort();
                return out;
            }),
        });
        await loadGridCandles(req(5000, { signal: ctl.signal }), src);

        expect(src.fetch).toHaveBeenCalledTimes(1);
        expect(src.write).not.toHaveBeenCalled();
    });

    it("never returns the candle that is still forming, even from the cache", async () => {
        const now = NOW + 30 * MIN; // half way through the candle that opened at NOW
        const cached = Array.from({ length: 50 }, (_, i) => kline(NOW - (48 - i) * 60 * MIN));
        const res = await loadGridCandles(req(20, { nowMs: now }), source({ read: async () => cached }));

        expect(res.klines.at(-1)!.time).toBe(NOW - 60 * MIN);
        expect(res.klines.every((k) => k.time + 60 * MIN <= now)).toBe(true);
    });

    it("returns nothing for a timeframe it cannot size", async () => {
        const src = source();
        const res = await loadGridCandles(req(10, { timeframe: "banana" }), src);

        expect(res.klines).toEqual([]);
        expect(src.fetch).not.toHaveBeenCalled();
    });

    it("reports progress", async () => {
        const seen: number[] = [];
        await loadGridCandles(req(2500, { onProgress: (p: { loaded: number }) => seen.push(p.loaded) }), source());

        expect(seen).toEqual([1000, 2000, 2500]);
    });
});
