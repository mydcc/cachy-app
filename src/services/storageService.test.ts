// @vitest-environment happy-dom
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

import { it, describe, beforeAll, vi, expect } from 'vitest';
import { Decimal } from 'decimal.js';
import type { Kline } from './technicalsTypes';

// --- Mock IndexedDB Implementation ---
/** What storageService actually stores: a keyed record it can sort by id. */
interface StoredRecord {
  id: string;
  [field: string]: unknown;
}

/**
 * The slice of IDBRequest this mock implements — a result and an onsuccess
 * callback the service assigns. Typing it beats `any` at each of the four
 * places a request is created.
 */
interface MockRequest<T> {
  result?: T;
  onsuccess?: (event?: { target: MockRequest<T> }) => void;
  onerror?: () => void;
}

const storeMap = new Map<string, StoredRecord>();

/** Resolves the request on the next tick, as IndexedDB does. */
function resolveLater<T>(compute: () => T): MockRequest<T> {
    const req: MockRequest<T> = {};
    setTimeout(() => {
        req.result = compute();
        if (req.onsuccess) req.onsuccess();
    }, 1);
    return req;
}

const mockStore = {
    get: (key: string) => resolveLater(() => storeMap.get(key)),
    put: (val: StoredRecord) => resolveLater(() => {
        storeMap.set(val.id, val);
        return undefined;
    }),
    getAll: (range?: { lower: unknown; upper: unknown }) =>
        resolveLater(() =>
            Array.from(storeMap.values())
                .filter((r) => !range || (r.id >= (range.lower as string) && r.id <= (range.upper as string)))
                .sort((a, b) => a.id.localeCompare(b.id)),
        ),
    getAllKeys: (range?: { lower: unknown; upper: unknown }) =>
        resolveLater(() =>
            Array.from(storeMap.keys())
                .filter((k) => !range || (k >= (range.lower as string) && k <= (range.upper as string)))
                .sort(),
        ),
    delete: (key: string) => resolveLater(() => {
        storeMap.delete(key);
        return undefined;
    }),
    clear: () => {
         storeMap.clear();
    }
};

const mockTxFactory = () => {
    const tx: { objectStore: () => typeof mockStore; oncomplete: (() => void) | null; onerror: ((e?: unknown) => void) | null; onabort: ((e?: unknown) => void) | null } = {
        objectStore: () => mockStore,
        oncomplete: null,
        onerror: null,
        onabort: null,
    };
    // Fire oncomplete on the next tick after requests settle (mock parity for
    // the transaction-completion awaits added in PA-06).
    setTimeout(() => {
        if (tx.oncomplete) tx.oncomplete();
    }, 20);
    return tx;
};

const mockDB = {
    objectStoreNames: {
        contains: () => true
    },
    createObjectStore: () => {},
    transaction: () => mockTxFactory(),
    deleteObjectStore: () => {}
};

const mockIDB = {
    open: () => {
        const req: MockRequest<typeof mockDB> = {};
        setTimeout(() => {
            req.result = mockDB;
            if (req.onsuccess) req.onsuccess({ target: req });
        }, 1);
        return req;
    }
};

global.indexedDB = mockIDB as unknown as IDBFactory;
global.IDBKeyRange = { bound: (l: IDBValidKey, h: IDBValidKey) => ({ lower: l, upper: h }) } as unknown as typeof IDBKeyRange;

// Mock Window
// We must ensure 'indexedDB' in window works
global.window = { indexedDB: mockIDB } as unknown as Window & typeof globalThis;

// Mock Navigator
Object.defineProperty(global, 'navigator', {
    value: { storage: { estimate: async () => ({ usage: 0, quota: 100 }) } },
    writable: true,
    configurable: true
});

// Mock browser environment
vi.mock('$app/env', () => ({ browser: true, dev: true, building: false, version: 'test' }));

// Mock Logger
vi.mock('./logger', () => ({
    logger: {
        log: vi.fn(),
        warn: vi.fn(),
        error: vi.fn((...args) => console.error('LOGGER ERROR', ...args)),
    }
}));

// --- Test ---

let storageService: typeof import('./storageService')['storageService'];

function generateKlines(count: number, startTimestamp: number): Kline[] {
    const klines: Kline[] = [];
    for (let i = 0; i < count; i++) {
        klines.push({
            time: startTimestamp + i * 60000,
            open: new Decimal(100 + i),
            high: new Decimal(105 + i),
            low: new Decimal(95 + i),
            close: new Decimal(102 + i),
            volume: new Decimal(1000 + i)
        });
    }
    return klines;
}

describe('StorageService Optimization', () => {
    const venue = 'bitunix';
    const symbol = 'BTCUSDT';
    const tf = '1m';

    beforeAll(async () => {
        const mod = await import('./storageService');
        storageService = mod.storageService;
        // Force support since we mocked everything
        (storageService as unknown as { isSupported: boolean }).isSupported = true;
        await storageService.clearAll();
    });

    it('saves new data correctly', async () => {
        const klines = generateKlines(1000, 1600000000000);
        await storageService.saveKlines(venue, symbol, tf, klines);

        const stored = await storageService.getKlines(venue, symbol, tf);
        expect(stored.length).toBe(1000);
        expect(stored[0].time).toBe(1600000000000);
    });

    it('updates existing data efficiently without duplicates', async () => {
        const klines = generateKlines(1000, 1600000000000);
        await storageService.saveKlines(venue, symbol, tf, klines);

        const storedBefore = await storageService.getKlines(venue, symbol, tf);
        const lastCandle = storedBefore[storedBefore.length - 1];

        const updateCandle: Kline[] = [{
            time: lastCandle.time,
            open: new Decimal(999),
            high: new Decimal(999),
            low: new Decimal(999),
            close: new Decimal(999),
            volume: new Decimal(999)
        }];

        await storageService.saveKlines(venue, symbol, tf, updateCandle);

        const storedAfter = await storageService.getKlines(venue, symbol, tf);

        expect(storedAfter.length).toBe(1000);
        expect(storedAfter[999].close.toNumber()).toBe(999);
    });

    it('handles new chunks correctly', async () => {
         const futureTime = 1600000000000 + 60000000 * 5;
         const newChunkCandle = generateKlines(1, futureTime);

         await storageService.saveKlines(venue, symbol, tf, newChunkCandle);

         const stored = await storageService.getKlines(venue, symbol, tf);
         expect(stored.length).toBe(1001);
         expect(stored[stored.length - 1].time).toBe(futureTime);
    });

    // ADR-0033 point 8: candles of two venues for one symbol differ, so a read
    // under one venue's name must never return the other's.
    it('keeps a venue\'s candles apart from another venue\'s', async () => {
        await storageService.clearAll();
        await storageService.saveKlines('bitunix', symbol, tf, generateKlines(10, 1600000000000));
        await storageService.saveKlines('bitget', symbol, tf, generateKlines(3, 1600000000000));

        expect((await storageService.getKlines('bitunix', symbol, tf)).length).toBe(10);
        expect((await storageService.getKlines('bitget', symbol, tf)).length).toBe(3);
        expect(await storageService.getKlines('binance', symbol, tf)).toEqual([]);
    });

    it('never reads an entry stored under the old venue-less key', async () => {
        await storageService.clearAll();
        storeMap.set('BTCUSDT:1m:01600000000000', {
            id: 'BTCUSDT:1m:01600000000000',
            symbol,
            tf,
            data: [],
            lastUpdated: 0,
        });

        expect(await storageService.getKlines(venue, symbol, tf)).toEqual([]);
        expect(storeMap.has('BTCUSDT:1m:01600000000000')).toBe(true);
    });
});
