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

/**
 * FEAT-0867 — where a grid's position would liquidate on a venue, walked
 * along the path that fills it.
 *
 * The paper account never liquidates, so a grid that would be wiped out on a
 * venue runs on happily in the simulator. The editor shows this estimate
 * before start so the trader sees the gap.
 *
 * The model is isolated margin on a linear (USDT-margined) contract: each
 * fill posts its notional divided by the leverage as margin, less its opening
 * fee, and the position liquidates where its equity meets the maintenance
 * margin. A static average over the whole ladder would miss that a highly
 * levered ladder liquidates *inside* the range, before its lower levels are
 * ever reached; walking the fills one level at a time does not.
 */

import { Decimal } from "decimal.js";
import type { GridDirection } from "../rules/types";
import type { GridSlot } from "./gridLadder";
import type { PositionTier } from "../../stores/market/types";

/**
 * BUG-0902 — what a venue charges or does that the path model leaves out, so
 * a gate's verdict names its blind spots instead of passing for complete.
 */
export const GRID_LIQUIDATION_UNMODELLED = [
  /** Funding accrues over the run and is not known at the start. */
  "funding",
  /** One maintenance rate is used for the whole ladder, from the tier of its total notional. */
  "tier-per-fill",
  /** The venue's tiered partial reductions before a full liquidation. */
  "partial-reduction",
] as const;
export type GridLiquidationUnmodelled = (typeof GRID_LIQUIDATION_UNMODELLED)[number];

export interface GridPathLiquidationInput {
  leverage: Decimal;
  /** As a fraction: 0.5 % is `0.005`. `0` when the venue's tier is unknown. */
  maintenanceMarginRate: Decimal;
  /** Fee as a fraction: taken out of the posted margin on each opening, and paid again by the liquidating close (BUG-0902). */
  feeRate: Decimal;
  /** The grid's stop-out price, when the editor can derive one. */
  stopOutPrice: Decimal | null;
}

export interface GridPathLiquidation {
  /** Where the position liquidates; `null` when it cannot (no leverage). */
  price: Decimal | null;
  /** Opening levels filled before the liquidation, or all of them. */
  filledLevels: number;
  /** The liquidation comes before the last opening level fills. */
  truncated: boolean;
  /** The liquidation price lies between the lowest and highest line. */
  insideRange: boolean;
  /**
   * The liquidation is reached before the stop-out price, so the stop-out
   * would never fire on a venue. A liquidation on the stop price itself counts
   * as before it: the price touches both at once and the venue liquidates
   * first. `null` without a stop-out price.
   */
  beforeStopOut: boolean | null;
}

export type GridPathLiquidationResult =
  | { ok: true; value: GridPathLiquidation }
  | { ok: false; reason: "invalid-input" };

/**
 * The worst-case path: the price sweeps through every opening level from the
 * far side, so a long fills top-down and a short bottom-up. After each fill
 * the liquidation price is recomputed from the position so far; the next
 * level fills only if the price reaches it before that liquidation.
 *
 * Long:  equity M + Q·(P − EP) − f·Q·P = Q·P·MMR  →  P = (cost − M) / (Q·(1 − MMR − f))
 * Short: equity M + Q·(EP − P) − f·Q·P = Q·P·MMR  →  P = (cost + M) / (Q·(1 + MMR + f))
 *
 * `f` is the fee of the liquidating close (BUG-0902). The venue's own worked
 * example leaves fees and funding out, so a start the model calls clear could
 * still be liquidated once the close is paid; the close fee is counted here
 * and the terms that stay out are listed in `GRID_LIQUIDATION_UNMODELLED`.
 */
export function gridPathLiquidation(
  side: GridDirection,
  slots: readonly GridSlot[],
  input: GridPathLiquidationInput,
): GridPathLiquidationResult {
  const { leverage, maintenanceMarginRate: mmr, feeRate, stopOutPrice } = input;
  if (
    slots.length === 0 ||
    !leverage.isFinite() ||
    leverage.lte(0) ||
    !mmr.isFinite() ||
    mmr.lt(0) ||
    mmr.gte(1) ||
    !feeRate.isFinite() ||
    feeRate.lt(0) ||
    mmr.plus(feeRate).gte(1)
  ) {
    return { ok: false, reason: "invalid-input" };
  }

  const isLong = side === "long";
  const ordered = [...slots].sort((a, b) =>
    isLong ? b.openPrice.comparedTo(a.openPrice) : a.openPrice.comparedTo(b.openPrice),
  );

  let quantity = new Decimal(0);
  let cost = new Decimal(0);
  let margin = new Decimal(0);
  let liquidation: Decimal | null = null;
  let filledLevels = 0;

  for (const slot of ordered) {
    if (liquidation !== null) {
      const reachedFirst = isLong
        ? liquidation.gte(slot.openPrice)
        : liquidation.lte(slot.openPrice);
      if (reachedFirst) break;
    }
    const notional = slot.quantity.times(slot.openPrice);
    quantity = quantity.plus(slot.quantity);
    cost = cost.plus(notional);
    margin = margin.plus(notional.div(leverage)).minus(notional.times(feeRate));
    filledLevels += 1;
    if (quantity.lte(0)) continue;
    const raw = isLong
      ? cost.minus(margin).div(quantity.times(new Decimal(1).minus(mmr).minus(feeRate)))
      : cost.plus(margin).div(quantity.times(new Decimal(1).plus(mmr).plus(feeRate)));
    liquidation = raw.isFinite() && raw.gt(0) ? raw : null;
  }

  const lowest = Decimal.min(...slots.map((s) => Decimal.min(s.openPrice, s.closePrice)));
  const highest = Decimal.max(...slots.map((s) => Decimal.max(s.openPrice, s.closePrice)));
  const insideRange =
    liquidation !== null && liquidation.gte(lowest) && liquidation.lte(highest);
  let beforeStopOut: boolean | null = null;
  if (stopOutPrice !== null) {
    beforeStopOut =
      liquidation !== null &&
      (isLong ? liquidation.gte(stopOutPrice) : liquidation.lte(stopOutPrice));
  }

  return {
    ok: true,
    value: {
      price: liquidation,
      filledLevels,
      truncated: filledLevels < ordered.length,
      insideRange,
      beforeStopOut,
    },
  };
}

export interface GridTier {
  maintenanceMarginRate: Decimal;
  maxLeverage: Decimal;
}

/**
 * The venue tier a position of `notional` falls in: its maintenance rate and
 * the highest leverage it allows. `null` without tiers or without a matching
 * tier that states both numbers — the editor then says the rate is unknown
 * rather than guessing one.
 */
export function tierForNotional(
  tiers: readonly PositionTier[] | undefined,
  notional: Decimal,
): GridTier | null {
  if (!tiers || tiers.length === 0 || !notional.isFinite()) return null;
  const match = tiers.find(
    (tier) =>
      (tier.startValue === null || notional.gte(tier.startValue)) &&
      (tier.endValue === null || notional.lt(tier.endValue)),
  );
  if (
    !match ||
    match.maintenanceMarginRate === null ||
    match.leverage === undefined ||
    !(match.leverage > 0)
  ) {
    return null;
  }
  return {
    maintenanceMarginRate: match.maintenanceMarginRate,
    maxLeverage: new Decimal(match.leverage),
  };
}
