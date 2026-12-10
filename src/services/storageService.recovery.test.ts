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
 * BUG-0782: a failed `indexedDB.open` must not leave a permanently rejected
 * handle behind, and a quota failure on write must evict the oldest chunk of
 * that market and retry once instead of only logging. Neither recovery path
 * had a test; removing either kept the suite green.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";
import type { Kline } from "./technicalsTypes";

vi.mock("$app/env", () => ({ browser: true, dev: false, building: false, version: "test" }));

const logger = vi.hoisted(() => ({
    log: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
}));
vi.mock("./logger", () => ({ logger }));

interface Req {
    result?: unknown;
    error?: unknown;
    onsuccess?: (event?: unknown) => void;
    onerror?: (event?: unknown) => void;
    onupgradeneeded?: (event?: unknown) => void;
}

interface Record_ {
    id: string;
    data: { time: number }[];
    [field: string]: unknown;
}

/** One minute candles: a chunk holds 1000 of them (`getChunkId`). */
const CHUNK_MS = 60_000 * 1000;
const chunkId = (symbol: string, n: number) =>
    `bitunix:${symbol}:1m:${(n * CHUNK_MS).toString().padStart(14, "0")}`;

let rows: Map<string, Record_>;
let openCalls: number;
let failOpens: number;
/** Errors the next `put` calls fail with, in order. */
let putFailures: unknown[];
let putCalls: number;

function settle(req: Req, compute: () => unknown, fail?: unknown) {
    setTimeout(() => {
        if (fail !== undefined) {
            req.error = fail;
            req.onerror?.({ target: req });
            return;
        }
        req.result = compute();
        req.onsuccess?.({ target: req });
    }, 0);
    return req;
}

const inRange = (id: string, range?: { lower: string; upper: string }) =>
    !range || (id >= range.lower && id <= range.upper);

const store = {
    get: (id: string) => settle({}, () => rows.get(id)),
    put: (row: Record_) => {
        putCalls++;
        const fail = putFailures.shift();
        return settle({}, () => void rows.set(row.id, row), fail);
    },
    getAll: (range?: { lower: string; upper: string }) =>
        settle({}, () => [...rows.values()].filter((r) => inRange(r.id, range)).sort((a, b) => a.id.localeCompare(b.id))),
    getAllKeys: (range?: { lower: string; upper: string }) =>
        settle({}, () => [...rows.keys()].filter((id) => inRange(id, range)).sort()),
    delete: (id: string) => settle({}, () => void rows.delete(id)),
    clear: () => rows.clear(),
};

const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    deleteObjectStore: () => {},
    close: () => {},
    transaction: () => {
        const tx: { objectStore: () => typeof store; oncomplete: (() => void) | null; onerror: null; onabort: null } = {
            objectStore: () => store,
            oncomplete: null,
            onerror: null,
            onabort: null,
        };
        setTimeout(() => tx.oncomplete?.(), 10);
        return tx;
    },
};

const indexedDB = {
    open: () => {
        openCalls++;
        const fail = failOpens > 0 ? (failOpens--, new DOMException("blocked", "UnknownError")) : undefined;
        return settle({}, () => db, fail);
    },
};

function klines(fromChunk: number, count: number): Kline[] {
    return Array.from({ length: count }, (_, i) => {
        const v = new Decimal(100 + i);
        return { time: fromChunk * CHUNK_MS + i * 60_000, open: v, high: v, low: v, close: v, volume: v };
    });
}

function seed(id: string, time: number) {
    rows.set(id, { id, venue: "bitunix", symbol: "", tf: "1m", data: [{ time }], lastUpdated: 0 });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function freshService() {
    vi.resetModules();
    const { storageService } = await import("./storageService");
    // The constructor's `indexedDB.open` settles on a 0 ms timer in the mock,
    // so one macrotask is enough; callers await the same `dbPromise` anyway.
    await tick();
    return storageService;
}

describe("StorageService recovery (BUG-0782)", () => {
    beforeEach(() => {
        rows = new Map();
        openCalls = 0;
        failOpens = 0;
        putFailures = [];
        putCalls = 0;
        vi.stubGlobal("indexedDB", indexedDB);
        vi.stubGlobal("window", { indexedDB });
        vi.stubGlobal("IDBKeyRange", { bound: (lower: string, upper: string) => ({ lower, upper }) });
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe("a failed open", () => {
        it("is retried on the next use instead of failing every later call", async () => {
            failOpens = 1;
            const service = await freshService();
            expect(openCalls).toBe(1);

            await service.saveKlinesOnce("bitunix", "BTCUSDT", "1m", klines(5, 3));

            expect(openCalls).toBe(2);
            expect(await service.getKlines("bitunix", "BTCUSDT", "1m")).toHaveLength(3);
        });

        it("keeps retrying while the open keeps failing", async () => {
            failOpens = 2;
            const service = await freshService();

            await expect(service.saveKlinesOnce("bitunix", "BTCUSDT", "1m", klines(5, 1))).rejects.toThrow("blocked");
            await service.saveKlinesOnce("bitunix", "BTCUSDT", "1m", klines(5, 1));

            expect(openCalls).toBe(3);
            expect(rows.has(chunkId("BTCUSDT", 5))).toBe(true);
        });
    });

    describe("a quota failure on write", () => {
        const quota = () => new DOMException("full", "QuotaExceededError");

        beforeEach(() => {
            seed(chunkId("BTCUSDT", 3), 3 * CHUNK_MS);
            seed(chunkId("BTCUSDT", 4), 4 * CHUNK_MS + 999 * 60_000);
            seed(chunkId("ETHUSDT", 1), 1 * CHUNK_MS);
            seed("bitunix:BTCUSDT:5m:00000000000000", 0);
            // Same symbol and timeframe on another venue, and older than any
            // Bitunix chunk: an eviction that ignored the venue would take it.
            seed("bitget:BTCUSDT:1m:00000000000000", 0);
        });

        it("evicts the oldest chunk of that market, then writes the candles", async () => {
            const service = await freshService();
            putFailures = [quota()];

            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 2));

            expect(rows.has(chunkId("BTCUSDT", 3))).toBe(false);
            expect(rows.has(chunkId("ETHUSDT", 1))).toBe(true);
            expect(rows.has("bitunix:BTCUSDT:5m:00000000000000")).toBe(true);
            expect(rows.has("bitget:BTCUSDT:1m:00000000000000")).toBe(true);
            expect(rows.get(chunkId("BTCUSDT", 4))?.data).toHaveLength(3);
            expect(putCalls).toBe(2);
            expect(logger.error).not.toHaveBeenCalled();
        });

        it("retries only once and reports a second failure", async () => {
            const service = await freshService();
            putFailures = [quota(), quota()];

            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 2));

            expect(putCalls).toBe(2);
            expect(logger.error).toHaveBeenCalledTimes(1);
            expect(rows.get(chunkId("BTCUSDT", 4))?.data).toHaveLength(1);
        });

        it("warns once while the quota stays exceeded, and again after a clean write", async () => {
            const service = await freshService();
            const quotaWarnings = () =>
                logger.warn.mock.calls.filter(([, message]) => String(message).includes("quota")).length;

            putFailures = [quota()];
            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 1));
            putFailures = [quota(), quota()];
            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 1));
            expect(quotaWarnings()).toBe(1);

            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 1));
            putFailures = [quota()];
            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 1));
            expect(quotaWarnings()).toBe(2);
        });

        it("evicts nothing for a write error that is not a quota error", async () => {
            const service = await freshService();
            putFailures = [new DOMException("bad key", "DataError")];
            const seeded = [...rows.keys()];

            await service.saveKlines("bitunix", "BTCUSDT", "1m", klines(4, 2));

            expect([...rows.keys()]).toEqual(seeded);
            expect(putCalls).toBe(1);
            expect(logger.error).toHaveBeenCalledTimes(1);
        });
    });
});
