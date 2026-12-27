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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Decimal } from 'decimal.js';

vi.mock('./apiService', () => ({
  apiService: {
    fetchBitunixFundingRates: vi.fn(),
    fetchBitunixFundingRateHistory: vi.fn(),
    normalizeSymbol: vi.fn((s: string) => s.toUpperCase()),
  },
}));

vi.mock('../stores/market.svelte', () => ({
  marketState: {
    data: {} as Record<string, unknown>,
    updateSymbol: vi.fn(),
  },
}));

import { apiService, type FundingRateEntry } from './apiService';
import { marketState } from '../stores/market.svelte';
import { fundingRateService } from './fundingRateService.svelte';

describe('fundingRateService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (marketState.data as Record<string, unknown>) = {};
    fundingRateService.stop();
  });

  afterEach(() => {
    fundingRateService.stop();
  });

  it('only updates symbols already tracked in marketState (avoids LRU eviction from untracked symbols)', async () => {
    (marketState.data as Record<string, unknown>) = { BTCUSDT: {} };
    const rates = new Map([
      ['BTCUSDT', { fundingRate: new Decimal('0.0005'), nextFundingTime: '1770710400000', fundingInterval: 8 }],
      ['ETHUSDT', { fundingRate: new Decimal('0.0003'), nextFundingTime: '1770710400000', fundingInterval: 8 }],
    ]);
    vi.mocked(apiService.fetchBitunixFundingRates).mockResolvedValue(rates);

    fundingRateService.start();
    await vi.waitFor(() => {
      expect(marketState.updateSymbol).toHaveBeenCalled();
    });

    expect(marketState.updateSymbol).toHaveBeenCalledTimes(1);
    expect(marketState.updateSymbol).toHaveBeenCalledWith('BTCUSDT', {
      fundingRate: new Decimal('0.0005'),
      nextFundingTime: '1770710400000',
      fundingInterval: 8,
    });
  });

  it('does not throw when the fetch fails', async () => {
    vi.mocked(apiService.fetchBitunixFundingRates).mockRejectedValue(new Error('network error'));

    expect(() => fundingRateService.start()).not.toThrow();
    await vi.waitFor(() => {
      expect(apiService.fetchBitunixFundingRates).toHaveBeenCalled();
    });
    expect(marketState.updateSymbol).not.toHaveBeenCalled();
  });

  it('start() is idempotent (does not schedule a second interval)', () => {
    vi.mocked(apiService.fetchBitunixFundingRates).mockResolvedValue(new Map());
    fundingRateService.start();
    const callsAfterFirstStart = vi.mocked(apiService.fetchBitunixFundingRates).mock.calls.length;
    fundingRateService.start();
    expect(vi.mocked(apiService.fetchBitunixFundingRates).mock.calls.length).toBe(callsAfterFirstStart);
  });

  describe('applyCachedRateFor', () => {
    it('backfills a symbol from the last poll immediately, without waiting for the next poll', async () => {
      // Symbol not tracked yet when the poll happens (e.g. page just loaded,
      // WS hasn't populated marketState for it yet) - reproduces the "row
      // missing for up to 60s" bug.
      const rates = new Map([
        ['BTCUSDT', { fundingRate: new Decimal('0.0005'), nextFundingTime: '1770710400000', fundingInterval: 8 }],
      ]);
      let resolveFetch: ((val: Map<string, FundingRateEntry>) => void) | undefined;
      const fetchPromise = new Promise<Map<string, FundingRateEntry>>((res) => {
        resolveFetch = res;
      });
      vi.mocked(apiService.fetchBitunixFundingRates).mockReturnValue(fetchPromise);

      fundingRateService.start();
      expect(apiService.fetchBitunixFundingRates).toHaveBeenCalled();
      
      resolveFetch!(rates);
      await fetchPromise;
      await Promise.resolve(); // flush microtasks

      expect(marketState.updateSymbol).not.toHaveBeenCalled(); // not tracked yet, poll skipped it

      // Symbol now starts being tracked (e.g. WS delivers a price tick).
      fundingRateService.applyCachedRateFor('BTCUSDT');

      expect(marketState.updateSymbol).toHaveBeenCalledWith('BTCUSDT', {
        fundingRate: new Decimal('0.0005'),
        nextFundingTime: '1770710400000',
        fundingInterval: 8,
      });
    });

    it('does nothing for a symbol with no cached rate', () => {
      fundingRateService.applyCachedRateFor('UNKNOWNUSDT');
      expect(marketState.updateSymbol).not.toHaveBeenCalled();
    });

    it('clears the cache on stop(), so a stale rate is not applied after restart', async () => {
      const rates = new Map([
        ['BTCUSDT', { fundingRate: new Decimal('0.0005'), nextFundingTime: '1770710400000', fundingInterval: 8 }],
      ]);
      vi.mocked(apiService.fetchBitunixFundingRates).mockResolvedValue(rates);

      fundingRateService.start();
      await vi.waitFor(() => {
        expect(apiService.fetchBitunixFundingRates).toHaveBeenCalled();
      });
      fundingRateService.stop();

      fundingRateService.applyCachedRateFor('BTCUSDT');
      expect(marketState.updateSymbol).not.toHaveBeenCalled();
    });
  });

  describe('fetchHistory', () => {
    const NOW = Date.parse('2026-12-27T12:00:00.000Z');
    const HOUR = 3_600_000;
    /** `count` settlements, the newest `age` hours ago, oldest first; `rate` by index from the newest. */
    const settled = (count: number, interval: number, rate: (i: number) => string = () => '0.0001', age = 1) =>
      Array.from({ length: count }, (_, i) => ({
        fundingRate: new Decimal(rate(i)),
        fundingTime: NOW - (age + i * interval) * HOUR,
      })).reverse();
    const load = (symbol: string, items: ReturnType<typeof settled>) => {
      vi.mocked(apiService.fetchBitunixFundingRateHistory).mockResolvedValue(items);
      return fundingRateService.fetchHistory(symbol, true);
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('fetches history, computes the average using decimal.js, and caches the result', async () => {
      const historyItems = settled(2, 8, (i) => ['0.0003', '0.0001'][i]);
      const res = await load('btcusdt', historyItems);

      // The venue's maximum: more than 7 days even at hourly settlements.
      expect(apiService.fetchBitunixFundingRateHistory).toHaveBeenCalledWith('BTCUSDT', 200);
      expect(res.items).toEqual(historyItems);
      // (0.0001 + 0.0003) / 2 = 0.0002
      expect(res.avg7d?.toString()).toBe('0.0002');
      expect(res.minRate.toString()).toBe('0.0001');
      expect(res.maxRate.toString()).toBe('0.0003');
      expect(res.isLoading).toBe(false);
      expect(res.error).toBe(null);

      // Verify cached call doesn't call API again
      const cached = await fundingRateService.fetchHistory('btcusdt');
      expect(vi.mocked(apiService.fetchBitunixFundingRateHistory).mock.calls.length).toBe(1);
      expect(cached).toEqual(res);
    });

    // BUG-1042: a fixed count was 10 days at 8 hours, and only 5 at 4.
    it.each([[8, 21], [4, 42], [2, 84], [1, 168]])('averages the last 7 days of a contract settling every %i h', async (interval, inWeek) => {
      const res = await load(`WEEK${interval}`, settled(200, interval, (i) => (i < inWeek ? '0.0002' : '0.9'), 0.5));
      expect(res.items).toHaveLength(inWeek);
      expect(res.avg7d?.toString()).toBe('0.0002');
      expect(res.coveredDays).toBe(7);
    });

    it.each([
      ['three days old', settled(9, 8, undefined, 8), 3],
      ['ten hours old', settled(2, 8, undefined, 2), 0.4],
      ['just settled for the first time', settled(1, 8, undefined, 0), 0.1],
      ['settling so often that 200 values are fewer days', settled(200, 0.5, undefined, 0.5), 4.1],
      ['with a row of no readable time', [{ fundingRate: new Decimal('9'), fundingTime: 0 }, ...settled(9, 8, undefined, 8)], 3],
    ])('names the days covered by a contract %s', async (name, items, days) => {
      const res = await load(name, items);
      expect(res.avg7d?.toString()).toBe('0.0001');
      expect(res.coveredDays).toBe(days);
    });

    it.each([['no settlement at all', []], ['none in the last 7 days', settled(20, 8, undefined, 24 * 7)]])('gives no average for %s', async (name, items) => {
      const res = await load(name, items);
      expect(res).toMatchObject({ items: [], avg7d: null, coveredDays: 0 });
    });

    it('handles errors gracefully without throwing', async () => {
      vi.mocked(apiService.fetchBitunixFundingRateHistory).mockRejectedValue(new Error('Fetch failed'));

      const res = await fundingRateService.fetchHistory('ETHUSDT');
      expect(res.error).toBe('Fetch failed');
      expect(res.isLoading).toBe(false);
      expect(res.avg7d).toBe(null);
    });
  });
});
