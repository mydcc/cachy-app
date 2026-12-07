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
 * A positive rate means longs pay shorts, so `paid` is positive when the grid
 * pays. A settlement inside a candle has no known order against that candle's
 * fills; the position before or after them counts, whichever pays more.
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

const MAX_PAGES = 20;

/**
 * Every settlement of the window, ascending, or `null` unless the history
 * reaches back to its start: a partial sum would understate the cost.
 */
export async function loadFundingSettlements(
  fromMs: number,
  toMs: number,
  page: FundingPage,
): Promise<FundingSettlement[] | null> {
  const byTime = new Map<number, FundingSettlement>();
  let endTime = toMs;
  try {
    for (let i = 0; i < MAX_PAGES; i++) {
      const rows = (await page(endTime)).filter((s) => s.fundingTime > 0 && s.fundingTime <= endTime);
      if (rows.length === 0) return null;
      for (const row of rows) byTime.set(row.fundingTime, row);
      const oldest = Math.min(...rows.map((s) => s.fundingTime));
      if (oldest <= fromMs) {
        return [...byTime.values()]
          .filter((s) => s.fundingTime >= fromMs)
          .sort((a, b) => a.fundingTime - b.fundingTime);
      }
      endTime = oldest - 1;
    }
  } catch {
    return null;
  }
  return null;
}

export function estimateGridFunding(input: {
  fills: readonly GridReplayFill[];
  /** Open times of the candles the replay read, ascending. */
  candleOpenTimes: readonly number[];
  candleMs: number;
  settlements: readonly FundingSettlement[];
}): GridFundingEstimate | null {
  const { fills, candleOpenTimes, candleMs } = input;
  const end = candleOpenTimes.length === 0 ? 0 : candleOpenTimes[candleOpenTimes.length - 1] + candleMs;
  /** Net position once the candles up to `index` have filled; long is positive. */
  const netAfter = (index: number) =>
    fills.reduce(
      (net, f) =>
        f.candleIndex > index ? net : f.side === "buy" ? net.plus(f.quantity) : net.minus(f.quantity),
      new Decimal(0),
    );

  let paid = new Decimal(0);
  let settlements = 0;
  for (const { fundingTime, fundingRate, markPrice } of input.settlements) {
    if (candleOpenTimes.length === 0 || fundingTime <= candleOpenTimes[0] || fundingTime > end) continue;
    const closed = candleOpenTimes.filter((open) => open + candleMs <= fundingTime).length - 1;
    const open = candleOpenTimes[closed + 1];
    const inside = open !== undefined && open < fundingTime;
    const held = [netAfter(closed), ...(inside ? [netAfter(closed + 1)] : [])];
    if (held.every((net) => net.isZero())) continue;
    if (!markPrice || markPrice.lte(0)) return null;
    paid = paid.plus(Decimal.max(...held.map((net) => net.times(markPrice).times(fundingRate))));
    settlements += 1;
  }
  return { paid, settlements };
}
