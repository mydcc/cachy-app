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

import { describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";
import type { GridDocument } from "../../lib/rules/types";
import type { Kline } from "../technicalsTypes";
import {
  backtestGridOnCache,
  GRID_BACKTEST_NO_CANDLES,
  GRID_BACKTEST_TIMEFRAME_UNSUPPORTED,
  type GridBacktestSetup,
} from "./gridBacktestOnCache";
import { logger } from "../logger";

const D = (v: string | number) => new Decimal(v);
const HOUR = 3_600_000;

function makeGrid(overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "grid-1",
    name: "BTC Range Grid",
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "44000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "4000" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "38000" },
        timeframe: "1h",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1700000000000 },
    leverage: "2",
    ...overrides,
  };
}

const kline = (i: number, o: number, h: number, l: number, c: number): Kline => ({
  time: i * HOUR,
  open: D(o),
  high: D(h),
  low: D(l),
  close: D(c),
  volume: D(1),
});

const setup: GridBacktestSetup = {
  venue: "bitunix",
  symbol: "BTCUSDT",
  steps: {},
  makerFeeRate: D("0.0002"),
  takerFeeRate: D("0.0006"),
  asOfMs: 1_000 * HOUR,
};

describe("backtestGridOnCache — candles come from the venue-keyed cache", () => {
  it("asks the cache for the venue, the symbol and the grid's own timeframe", async () => {
    const load = vi.fn().mockResolvedValue([kline(0, 42500, 42600, 42400, 42500), kline(1, 42500, 42600, 40900, 41000)]);

    await backtestGridOnCache(makeGrid({ evaluation_timeframe: "1h" }), setup, load);

    expect(load).toHaveBeenCalledWith("bitunix", "BTCUSDT", "1h");
  });

  it("starts at the first cached close and replays the candles after it", async () => {
    const load = vi.fn().mockResolvedValue([
      kline(0, 42500, 42600, 42400, 42500),
      kline(1, 42500, 42600, 40900, 41000),
      kline(2, 41000, 41100, 40500, 40800),
    ]);

    const outcome = await backtestGridOnCache(makeGrid(), setup, load);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.report.replay.candlesRead).toBe(2);
    expect(outcome.report.replay.fills.length).toBeGreaterThan(0);
  });

  it("sorts and de-duplicates the cache before the replay reads it", async () => {
    const load = vi.fn().mockResolvedValue([
      kline(2, 41000, 41100, 40500, 40800),
      kline(0, 42500, 42600, 42400, 42500),
      kline(1, 42500, 42600, 40900, 41000),
      kline(1, 42500, 42600, 40900, 41000),
    ]);

    const outcome = await backtestGridOnCache(makeGrid(), setup, load);

    expect(outcome.ok && outcome.report.replay.candlesRead).toBe(2);
  });

  it("refuses with a named reason when the cache holds too few candles", async () => {
    const load = vi.fn().mockResolvedValue([kline(0, 42500, 42600, 42400, 42500)]);

    expect(await backtestGridOnCache(makeGrid(), setup, load)).toEqual({
      ok: false,
      reason: GRID_BACKTEST_NO_CANDLES,
    });
  });

  it("refuses a calendar-month timeframe instead of guessing its length", async () => {
    const load = vi.fn();

    expect(
      await backtestGridOnCache(makeGrid({ evaluation_timeframe: "1M" }), setup, load),
    ).toEqual({ ok: false, reason: GRID_BACKTEST_TIMEFRAME_UNSUPPORTED });
    expect(load).not.toHaveBeenCalled();
  });

  it("names a hole in the cached candles as unmodelled", async () => {
    const load = vi.fn().mockResolvedValue([
      kline(0, 42500, 42600, 42400, 42500),
      kline(1, 42500, 42600, 40900, 41000),
      kline(5, 41000, 41100, 40500, 40800),
    ]);

    const outcome = await backtestGridOnCache(makeGrid(), setup, load);

    expect(outcome.ok && outcome.report.unmodelled).toContain("candle-gap");
  });

  it("does not name a gap for an unbroken cache", async () => {
    const load = vi.fn().mockResolvedValue([
      kline(0, 42500, 42600, 42400, 42500),
      kline(1, 42500, 42600, 40900, 41000),
    ]);

    const outcome = await backtestGridOnCache(makeGrid(), setup, load);

    expect(outcome.ok && outcome.report.unmodelled).not.toContain("candle-gap");
  });

  it("names the document hash, the window, the data source and the fill model", async () => {
    const load = vi.fn().mockResolvedValue([
      kline(0, 42500, 42600, 42400, 42500),
      kline(1, 42500, 42600, 40900, 41000),
      kline(2, 41000, 41100, 40500, 40800),
    ]);

    const outcome = await backtestGridOnCache(makeGrid(), setup, load);

    expect(outcome.ok && outcome.source).toMatchObject({
      venue: "bitunix",
      symbol: "BTCUSDT",
      timeframe: "1h",
      fromMs: 1 * HOUR,
      toMs: 2 * HOUR,
      fillModel: 1,
    });
    expect(outcome.ok && outcome.source.documentHash).toMatch(/^[0-9a-f]{12}$/);
  });

  it("hashes the document by content: the same grid twice agrees, an edited one does not", async () => {
    const load = vi.fn().mockResolvedValue([
      kline(0, 42500, 42600, 42400, 42500),
      kline(1, 42500, 42600, 40900, 41000),
    ]);
    const hashOf = async (g: GridDocument) => {
      const o = await backtestGridOnCache(g, setup, load);
      return o.ok ? o.source.documentHash : null;
    };

    const base = await hashOf(makeGrid());

    expect(await hashOf(makeGrid())).toBe(base);
    expect(await hashOf(makeGrid({ lower_price: "39000" }))).not.toBe(base);
  });

  it("does not read a cache failure as an empty cache", async () => {
    const load = vi.fn().mockRejectedValue(new Error("idb down"));

    await expect(backtestGridOnCache(makeGrid(), setup, load)).rejects.toThrow("idb down");
  });
});

describe("backtestGridOnCache — funding estimate (FEAT-0904)", () => {
  const candles = [
    kline(0, 42500, 42600, 42400, 42500),
    kline(1, 42500, 42600, 40900, 41000),
    kline(2, 41000, 41100, 40950, 41000),
  ];
  const load = async () => candles;

  it("states the funding of the held positions apart from the result", async () => {
    const funding = vi.fn(async () => [{ fundingTime: 2 * HOUR, fundingRate: D("0.001"), markPrice: D(41000) }]);

    const plain = await backtestGridOnCache(makeGrid(), setup, load);
    const outcome = await backtestGridOnCache(makeGrid(), { ...setup, funding }, load);

    expect(outcome.ok && plain.ok).toBe(true);
    if (!outcome.ok || !plain.ok) return;
    expect(funding).toHaveBeenCalledWith(HOUR, 3 * HOUR);
    expect(outcome.report.funding?.paid.gt(0)).toBe(true);
    expect(outcome.report.replay.equity.toString()).toBe(plain.report.replay.equity.toString());
    expect(outcome.report.unmodelled).not.toContain("funding");
  });

  it("logs a failed history read and reports the backtest without a figure", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const funding = async () => {
      throw new Error("offline");
    };

    const outcome = await backtestGridOnCache(makeGrid(), { ...setup, funding }, load);

    expect(outcome.ok && outcome.report.funding === null).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps funding named as unmodelled when the history is not complete", async () => {
    const outcome = await backtestGridOnCache(makeGrid(), { ...setup, funding: async () => null }, load);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.report.funding).toBeNull();
    expect(outcome.report.unmodelled).toContain("funding");
  });
});
