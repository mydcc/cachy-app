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
      const historyItems = settled(3, 8, (i) => ['0.0003', '0.0001', '0.9'][i]);
      const res = await load('btcusdt', historyItems);

      // The venue's maximum: more than 7 days even at hourly settlements.
      expect(apiService.fetchBitunixFundingRateHistory).toHaveBeenCalledWith('BTCUSDT', 200);
      // The oldest only marks where the time of the others starts.
      expect(res.items).toEqual(historyItems.slice(1));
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

    it('keeps the last 7 days of the settlements (BUG-1042)', async () => {
      const res = await load('SOLUSDT', settled(40, 8, (i) => (i < 21 ? '0.0002' : '0.9')));
      expect(res.items).toHaveLength(21);
      expect(res.maxRate.toString()).toBe('0.0002');
      expect(res.avg7d?.toString()).toBe('0.0002');
      expect(res.perDay?.toString()).toBe('0.0006');
      expect(res.coveredDays).toBe(7);
    });

    it('keeps them when a later read fails', async () => {
      const good = await load('ADAUSDT', settled(9, 8));
      vi.mocked(apiService.fetchBitunixFundingRateHistory).mockRejectedValue(new Error('Fetch failed'));
      const res = await fundingRateService.fetchHistory('ADAUSDT', true);
      expect(res).toEqual({ ...good, error: 'Fetch failed' });
    });

    it('handles errors gracefully without throwing', async () => {
      vi.mocked(apiService.fetchBitunixFundingRateHistory).mockRejectedValue(new Error('Fetch failed'));

      const res = await fundingRateService.fetchHistory('ETHUSDT');
      expect(res.error).toBe('Fetch failed');
      expect(res.isLoading).toBe(false);
      expect(res).toMatchObject({ avg7d: null, perDay: null, coveredDays: 0 });
    });
  });
});
