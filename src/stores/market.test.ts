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


import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MarketManager } from './market.svelte';
import { settingsState } from './settings.svelte';
import { toastService } from '../services/toastService.svelte';
import { Decimal } from 'decimal.js';

describe('MarketManager', () => {
  let market: MarketManager;

  beforeEach(() => {
    market = new MarketManager();
    settingsState.chartHistoryLimit = 2000;
  });

  const createKline = (time: number, close: number) => ({
    time,
    open: new Decimal(100),
    high: new Decimal(110),
    low: new Decimal(90),
    close: new Decimal(close),
    volume: new Decimal(1000)
  });

  // symbolMeta/positionTiers are static-ish Bitunix read-only metadata
  // (trading_pairs, get_position_tiers), fetched by tradeService and kept
  // separate from `data` so a price tick never overwrites them.
  it('stores trading-pair metadata per symbol', () => {
    market.setSymbolMeta('BTCUSDT', {
      symbol: 'BTCUSDT',
      venue: "bitunix",
      basePrecision: 4,
      minLeverage: 1,
      maxLeverage: 125,
      symbolStatus: 'OPEN',
      isApiSupported: true,
    });
    expect(market.symbolMeta['BTCUSDT'].maxLeverage).toBe(125);
    expect(market.symbolMeta['ETHUSDT']).toBeUndefined();
  });

  it('stores position tiers per symbol', () => {
    market.setPositionTiers('BTCUSDT', [
      { level: 1, startValue: new Decimal(0), endValue: new Decimal(50000), leverage: 125, maintenanceMarginRate: new Decimal('0.004') },
    ]);
    expect(market.positionTiers['BTCUSDT']).toHaveLength(1);
    expect(market.positionTiers['BTCUSDT'][0].maintenanceMarginRate?.toString()).toBe('0.004');
  });

  // BUG-0501 — the fetch-state that tells "not fetched yet" apart from
  // "fetched, none available", so a transient failure retries instead of
  // permanently reading as "no precision".
  it('treats a missing entry with no attempt as due for a fetch', () => {
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix')).toBe(true);
  });

  it('treats a cached entry from the same venue as fresh', () => {
    market.setSymbolMeta('BTCUSDT', { symbol: 'BTCUSDT', venue: 'bitunix', basePrecision: 4 });
    market.noteMetaFetch('BTCUSDT', true, 'bitunix');
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix')).toBe(false);
  });

  it('blocks a retry within the cooldown after a failure, then allows it', () => {
    const at = Date.now();
    market.noteMetaFetch('BTCUSDT', false, 'bitunix', at);
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix', at + 1_000)).toBe(false);
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix', at + 60_000)).toBe(true);
  });

  it('refetches a successful entry that was evicted since', () => {
    market.setSymbolMeta('BTCUSDT', { symbol: 'BTCUSDT', venue: 'bitunix', basePrecision: 4 });
    market.noteMetaFetch('BTCUSDT', true, 'bitunix');
    delete market.symbolMeta['BTCUSDT'];
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix')).toBe(true);
  });

  // BUG-0961 — the cache key is venue-independent (BUG-0599), the entry is
  // not. A switch must read the new venue instead of rounding with the old
  // one's precision; the old entry stays until the new one lands.
  it('refetches when the cached entry belongs to the other venue', () => {
    market.setSymbolMeta('BTCUSDT', {
      symbol: 'BTCUSDT',
      venue: 'bitunix',
      basePrecision: 8,
      quotePrecision: 2,
    });
    market.noteMetaFetch('BTCUSDT', true, 'bitunix');

    expect(market.shouldFetchMeta('BTCUSDT', 'bitget')).toBe(true);
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix')).toBe(false);
  });


  it("does not let the other venue's cooldown silence the first read", () => {
    const at = Date.now();
    market.noteMetaFetch('BTCUSDT', false, 'bitunix', at);
    // Bitunix is cooling down; that says nothing about Bitget.
    expect(market.shouldFetchMeta('BTCUSDT', 'bitget', at + 1_000)).toBe(true);
    expect(market.shouldFetchMeta('BTCUSDT', 'bitunix', at + 1_000)).toBe(false);
  });

  it('prunes symbolMeta and positionTiers when a symbol is evicted', () => {
    settingsState.marketCacheSize = 2;
    const tiers = [
      { level: 1, startValue: new Decimal(0), endValue: new Decimal(50000), leverage: 125, maintenanceMarginRate: new Decimal('0.004') },
    ];
    for (const sym of ['AAA', 'BBB', 'CCC']) {
      market.setSymbolMeta(sym, {
        symbol: sym,
        venue: "bitunix",
        basePrecision: 4,
        minLeverage: 1,
        maxLeverage: 125,
        symbolStatus: 'OPEN',
        isApiSupported: true,
      });
      market.setPositionTiers(sym, tiers);
      market.noteMetaFetch(sym, false, 'bitunix', 1_000);
      market.noteMetaFetch(sym, false, 'bitget', 1_000);
      market.touchSymbol(sym);
    }
    // metadata.size = 3 > marketCacheSize = 2 → LRU 'AAA' (first inserted) is evicted
    market.cleanup();

    expect(market.symbolMeta['AAA']).toBeUndefined();
    expect(market.positionTiers['AAA']).toBeUndefined();
    // BUG-0961: the attempt records are keyed per venue; eviction must not
    // leave either behind (a stale cooldown, and an unbounded map).
    expect(market.metaFetchState['bitunix:AAA']).toBeUndefined();
    expect(market.metaFetchState['bitget:AAA']).toBeUndefined();
    expect(market.symbolMeta['BBB']).toBeDefined();
    expect(market.positionTiers['CCC']).toBeDefined();
    settingsState.marketCacheSize = 20; // restore default for shared settingsState
  });

  it('should initialize empty klines', () => {
    market.updateSymbolKlines('BTC', '1m', []);
    const data = market.data['BTC'];
    expect(data.klines['1m']).toEqual([]);
  });

  it('should append new klines to empty history', () => {
    const k1 = createKline(1000, 101);
    market.updateSymbolKlines('BTC', '1m', [k1]);

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(1);
    expect(history[0].time).toBe(1000);
    expect(history[0].close.toNumber()).toBe(101);
  });

  it('should append strictly new klines', () => {
    const k1 = createKline(1000, 101);
    market.updateSymbolKlines('BTC', '1m', [k1]);

    const k2 = createKline(2000, 102);
    market.updateSymbolKlines('BTC', '1m', [k2]);

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(2);
    expect(history[0].time).toBe(1000);
    expect(history[1].time).toBe(2000);
  });

  it('should update the latest kline (live update)', () => {
    const k1 = createKline(1000, 101);
    market.updateSymbolKlines('BTC', '1m', [k1], 'ws');

    // Update same time with new price
    const k1Update = createKline(1000, 105);
    market.updateSymbolKlines('BTC', '1m', [k1Update], 'ws');

    (market as unknown as { flushUpdates: () => void }).flushUpdates();

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(1);
    expect(history[0].time).toBe(1000);
    expect(history[0].close.toNumber()).toBe(105);
  });

  it('should handle overlap and append mixed', () => {
    const k1 = createKline(1000, 101);
    const k2 = createKline(2000, 102);
    market.updateSymbolKlines('BTC', '1m', [k1, k2], 'ws');

    const k2Update = createKline(2000, 103);
    const k3 = createKline(3000, 104);

    // Pass overlapping update + new one
    market.updateSymbolKlines('BTC', '1m', [k2Update, k3], 'ws');

    (market as unknown as { flushUpdates: () => void }).flushUpdates();

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(3);
    expect(history[0].time).toBe(1000);
    expect(history[1].time).toBe(2000);
    expect(history[1].close.toNumber()).toBe(103);
    expect(history[2].time).toBe(3000);
  });

  it('should handle backfill (older data)', () => {
    const k2 = createKline(2000, 102);
    market.updateSymbolKlines('BTC', '1m', [k2]);

    const k1 = createKline(1000, 101); // Older
    market.updateSymbolKlines('BTC', '1m', [k1]);

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(2);
    expect(history[0].time).toBe(1000);
    expect(history[1].time).toBe(2000);
  });

  it('should deduplicate mixed unsorted inputs', () => {
    const k1 = createKline(1000, 101);
    market.updateSymbolKlines('BTC', '1m', [k1]);

    const k3 = createKline(3000, 103);
    const k2 = createKline(2000, 102);
    const k1Dup = createKline(1000, 101);

    // Incoming is unsorted and has dups
    market.updateSymbolKlines('BTC', '1m', [k3, k2, k1Dup]);

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(3);
    expect(history[0].time).toBe(1000);
    expect(history[1].time).toBe(2000);
    expect(history[2].time).toBe(3000);
  });

  it('should respect MAX_HISTORY limit', () => {
     // Generate more than 2000 items (default settings limit)
     const klines = [];
     for(let i=0; i<2100; i++) {
         klines.push(createKline(i*1000, 100));
     }
     market.updateSymbolKlines('BTC', '1m', klines);

     const history = market.data['BTC'].klines['1m'];
     // Defaults to 2000 in settings.svelte.ts
     expect(history.length).toBe(2000);
     // Should keep the latest ones (end of array)
     expect(history[history.length-1].time).toBe(2099000);
  });

  it('should deduplicate internal duplicates in newKlines (slow path)', () => {
    const k1 = createKline(1000, 101);
    const k3 = createKline(3000, 105);
    market.updateSymbolKlines('BTC', '1m', [k1, k3]);

    const k2 = createKline(2000, 102);
    const k2Dup = createKline(2000, 103); // Duplicate time, different price

    // Ensure we trigger slow path: firstNewTime (2000) < lastHistTime (3000)
    market.updateSymbolKlines('BTC', '1m', [k2, k2Dup]);

    const history = market.data['BTC'].klines['1m'];
    expect(history.length).toBe(3);
    expect(history[0].time).toBe(1000);
    expect(history[1].time).toBe(2000);
    expect(history[2].time).toBe(3000);

    // safePush overwrites. First k2 pushed. Then k2Dup pushed -> safePush sees same time -> overwrites.
    expect(history[1].close.toNumber()).toBe(103);
  });

  // The store used to raise a red "market-data gap" toast whenever two kline
  // flushes were more than 10s apart. A background tab throttles the 250ms
  // flush timer, so switching away and back produced it without a single
  // candle missing — the alert loop now reports real candle gaps instead,
  // derived from open times. This pins the store to stay silent.
  //
  // The timestamp that detector compared is gone, so a pause cannot be seeded
  // any more; what is left to guard is that a flush applies its batch without
  // raising anything. The length assertion is the part that fails if
  // `flushUpdates()` ever early-returns — without it this test would stay green
  // while asserting nothing.
  it('applies a kline batch without raising a data-gap toast', async () => {
    const internals = market as unknown as { flushUpdates: () => void };
    const errorSpy = vi.spyOn(toastService, 'error');

    market.updateSymbolKlines('BTCUSDT', '1m', [createKline(1_000, 100)], 'ws');
    internals.flushUpdates();

    // The removed path created its toast from a dynamic import; give that
    // microtask chain a turn before asserting silence.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(market.data['BTCUSDT'].klines['1m']).toHaveLength(1);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

});
