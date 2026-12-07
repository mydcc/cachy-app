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
 * FEAT-0904 — what a backtest's positions would have paid in funding, from the
 * venue's rate history. An estimate on its own line, never part of the result:
 * what the venue settles on a position is a different figure.
 *
 * A positive rate means longs pay shorts (Bitunix Help Center, "Introduction
 * of Funding Rates"), so `paid` is positive when the grid pays. A settlement
 * inside a candle has no known order against that candle's fills; of every
 * position they could have left at that moment, the one paying most counts.
 */

import { Decimal } from "decimal.js";
import type { GridReplayFill } from "./gridBacktest";

export interface FundingSettlement {
  fundingTime: number;
  /** A fraction per settlement, signed. */
  fundingRate: Decimal;
  markPrice?: Decimal | null;
}

export interface GridFundingEstimate {
  /** Positive: paid by the grid. Negative: received. */
  paid: Decimal;
  /** Settlements the grid held a position through. */
  settlements: number;
}

/** One page of settlements at or before `endTime`, in any order. */
export type FundingPage = (endTime: number) => Promise<readonly FundingSettlement[]>;

/** 5000 rows: 90 days settling every half hour. More than that gives nothing. */
const MAX_PAGES = 25;
/** The widest regular spacing of a Bitunix contract. */
const MAX_INTERVAL_MS = 8 * 3_600_000;
/** Settlement stamps this close count as equally spaced. */
const JITTER_MS = 60_000;

/**
 * Whether `times` (ascending, the first at or before the window) leave no due
 * settlement out up to `toMs`. Uneven spacing cannot be told from a hole, so a
 * changed interval inside the window gives nothing either.
 */
function evenlySpaced(times: readonly number[], toMs: number): boolean {
  const deltas = times.slice(1).map((t, i) => t - times[i]);
  const interval = deltas.length === 0 ? MAX_INTERVAL_MS : Math.min(...deltas);
  if (interval > MAX_INTERVAL_MS + JITTER_MS) return false;
  if (deltas.some((d) => d - interval > JITTER_MS)) return false;
  return toMs - times[times.length - 1] < interval;
}

/**
 * Every settlement of the window, ascending, or `null` unless the history
 * covers all of it: a partial sum would understate the cost. A failed read
 * throws.
 */
export async function loadFundingSettlements(
  fromMs: number,
  toMs: number,
  page: FundingPage,
  signal?: AbortSignal,
): Promise<FundingSettlement[] | null> {
  const byTime = new Map<number, FundingSettlement>();
  let endTime = toMs;
  for (let i = 0; i < MAX_PAGES && !signal?.aborted; i++) {
    const read = await page(endTime);
    if (read.some((s) => !(s.fundingTime > 0))) return null;
    // The proxy rounds `endTime` up, so newer rows can come along.
    const rows = read.filter((s) => s.fundingTime <= endTime);
    if (rows.length === 0 || signal?.aborted) return null;
    for (const row of rows) byTime.set(row.fundingTime, row);
    const oldest = Math.min(...rows.map((s) => s.fundingTime));
    if (oldest <= fromMs) {
      const all = [...byTime.values()].sort((a, b) => a.fundingTime - b.fundingTime);
      const anchor = all.findLastIndex((s) => s.fundingTime <= fromMs);
      if (anchor < 0) return null;
      const covering = all.slice(anchor);
      if (!evenlySpaced(covering.map((s) => s.fundingTime), toMs)) return null;
      return covering.filter((s) => s.fundingTime >= fromMs);
    }
    endTime = oldest - 1;
  }
  return null;
}

export function estimateGridFunding(input: {
  fills: readonly GridReplayFill[];
  /** Open times of the candles the replay read, ascending. */
  candleOpenTimes: readonly number[];
  candleMs: number;
  /** Ascending. */
  settlements: readonly FundingSettlement[];
}): GridFundingEstimate | null {
  const { fills, candleOpenTimes, candleMs } = input;
  const zero = new Decimal(0);
  const count = candleOpenTimes.length;
  const end = count === 0 ? 0 : candleOpenTimes[count - 1] + candleMs;

  const buys = new Array<Decimal>(count).fill(zero);
  const sells = new Array<Decimal>(count).fill(zero);
  for (const f of fills) {
    const into = f.side === "buy" ? buys : sells;
    if (f.candleIndex < count) into[f.candleIndex] = into[f.candleIndex].plus(f.quantity);
  }

  let paid = zero;
  let settlements = 0;
  /** Candles closed by now, and the net position they left; long is positive. */
  let closed = 0;
  let net = zero;
  for (const { fundingTime, fundingRate, markPrice } of input.settlements) {
    if (count === 0 || fundingTime <= candleOpenTimes[0] || fundingTime > end) continue;
    for (; closed < count && candleOpenTimes[closed] + candleMs <= fundingTime; closed++) {
      net = net.plus(buys[closed]).minus(sells[closed]);
    }
    const inside = closed < count && candleOpenTimes[closed] < fundingTime;
    const low = inside ? net.minus(sells[closed]) : net;
    const high = inside ? net.plus(buys[closed]) : net;
    if (low.isZero() && high.isZero()) continue;
    if (!markPrice || markPrice.lte(0)) return null;
    // Linear in the position, so the costliest one is an end of the range.
    paid = paid.plus(Decimal.max(low.times(markPrice).times(fundingRate), high.times(markPrice).times(fundingRate)));
    settlements += 1;
  }
  return { paid, settlements };
}
