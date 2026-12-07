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
 * FEAT-0880 / ADR-0033 point 8 — a backtest on the candles the device already
 * cached, keyed by venue, symbol and timeframe. The first cached candle only
 * anchors the run (its close is the start price and a relative range's
 * anchor); the replay reads the candles after it. Nothing here leaves the
 * device: the cache is read, the document and the report stay local.
 */

import type { Decimal } from "decimal.js";
import type { EvaluationCandle, GridDocument } from "../../lib/rules/types";
import { timeframeDurationMs } from "../../utils/chartDisplay";
import type { PositionTier } from "../../stores/market/types";
import type { Kline } from "../technicalsTypes";
import type { GridLadderSteps } from "./gridDocumentLadder";
import { GRID_REPLAY_MODEL_VERSION } from "../../lib/calculators/gridBacktest";
import { estimateGridFunding, type FundingSettlement } from "../../lib/calculators/gridFundingEstimate";
import { logger } from "../logger";
import { runGridBacktest, type GridBacktestReport } from "./gridBacktestReport";

export const GRID_BACKTEST_NO_CANDLES = "no-candles";
export const GRID_BACKTEST_TIMEFRAME_UNSUPPORTED = "timeframe-unsupported";
/** The venue could not be reached for the candles; trying again may work. */
export const GRID_BACKTEST_CANDLES_UNAVAILABLE = "candles-unavailable";
/** A hole in the cached candles: the replay cannot know what the market did there. */
export const GRID_BACKTEST_CANDLE_GAP = "candle-gap";

export interface GridBacktestSetup {
  /** The venue the cached candles belong to. */
  venue: string;
  /** The symbol as the cache keys it. */
  symbol: string;
  steps: GridLadderSteps;
  makerFeeRate: Decimal;
  takerFeeRate: Decimal;
  tiers?: readonly PositionTier[];
  asOfMs: number;
  /** FEAT-0904 — the venue's settlements of a window, `null` when incomplete. */
  funding?: (fromMs: number, toMs: number) => Promise<readonly FundingSettlement[] | null>;
}

/** What a report names about its input (ADR-0033 point 10); stays on the device. */
export interface GridBacktestSource {
  /** Short SHA-256 of the document as run. */
  documentHash: string;
  venue: string;
  symbol: string;
  timeframe: string;
  /** Open time of the first and the last candle the replay read. */
  fromMs: number;
  toMs: number;
  fillModel: number;
}

export type GridBacktestCacheOutcome =
  | {
      ok: true;
      report: GridBacktestReport;
      source: GridBacktestSource;
      /** Set when the replay ran on less history than asked, or loading broke off. */
      partial?: { coveredDays: number; askedDays: number; failed: boolean };
    }
  | { ok: false; reason: string };

const HASH_LENGTH = 12;

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(",")}}`;
}

async function documentHashOf(grid: GridDocument): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(grid));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, HASH_LENGTH);
}

export type KlineLoader = (venue: string, symbol: string, timeframe: string) => Promise<Kline[]>;

function toCandle(k: Kline): EvaluationCandle {
  return {
    open_time_ms: k.time,
    open: k.open.toString(),
    high: k.high.toString(),
    low: k.low.toString(),
    close: k.close.toString(),
    volume: k.volume.toString(),
  };
}

export async function backtestGridOnCache(
  grid: GridDocument,
  setup: GridBacktestSetup,
  load: KlineLoader,
): Promise<GridBacktestCacheOutcome> {
  const candleMs = timeframeDurationMs(grid.evaluation_timeframe);
  if (candleMs === null) return { ok: false, reason: GRID_BACKTEST_TIMEFRAME_UNSUPPORTED };

  const loaded = await load(setup.venue, setup.symbol, grid.evaluation_timeframe);
  const byTime = new Map<number, Kline>();
  for (const k of loaded) byTime.set(k.time, k);
  const klines = [...byTime.values()].sort((a, b) => a.time - b.time);
  const [anchor, ...rest] = klines;
  if (anchor === undefined || rest.length === 0) return { ok: false, reason: GRID_BACKTEST_NO_CANDLES };

  const outcome = runGridBacktest(grid, {
    rangeAnchor: anchor.close.toString(),
    startPrice: anchor.close,
    steps: setup.steps,
    candles: rest.map(toCandle),
    candleMs,
    asOfMs: setup.asOfMs,
    makerFeeRate: setup.makerFeeRate,
    takerFeeRate: setup.takerFeeRate,
    feeRate: setup.takerFeeRate,
    tiers: setup.tiers,
  });
  if (!outcome.ok) return outcome;

  const gap = klines.some((k, i) => i > 0 && k.time - klines[i - 1].time !== candleMs);
  let report: GridBacktestReport = gap
    ? { ...outcome.report, unmodelled: [...outcome.report.unmodelled, GRID_BACKTEST_CANDLE_GAP] }
    : outcome.report;
  if (setup.funding) {
    const candleOpenTimes = rest
      .filter((k) => k.time + candleMs <= setup.asOfMs)
      .slice(0, report.replay.candlesRead)
      .map((k) => k.time);
    let settlements: readonly FundingSettlement[] | null = null;
    if (candleOpenTimes.length > 0) {
      try {
        settlements = await setup.funding(candleOpenTimes[0], candleOpenTimes[candleOpenTimes.length - 1] + candleMs);
      } catch (e) {
        // The estimate is an extra line: its failure must not cost the backtest.
        logger.warn("alerts", "[Automation] The funding history of a grid backtest could not be read", e);
      }
    }
    const funding =
      settlements === null
        ? null
        : estimateGridFunding({ fills: report.replay.fills, candleOpenTimes, candleMs, settlements });
    report = {
      ...report,
      funding,
      unmodelled: funding === null ? report.unmodelled : report.unmodelled.filter((r) => r !== "funding"),
    };
  }
  const lastRead = rest[Math.max(report.replay.candlesRead, 1) - 1] ?? rest[0];
  return {
    ok: true,
    report,
    source: {
      documentHash: await documentHashOf(grid),
      venue: setup.venue,
      symbol: setup.symbol,
      timeframe: grid.evaluation_timeframe,
      fromMs: rest[0].time,
      toMs: lastRead.time,
      fillModel: GRID_REPLAY_MODEL_VERSION,
    },
  };
}
