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
 * FEAT-0874 — the liquidation gate of a grid start (ADR-0027 point 17).
 *
 * Pure: the ladder, the leverage the grid fills at, the venue's tiers and the
 * stop protecting each direction in, a verdict out. The editor and the runtime
 * both ask here, so the start the editor offers is the start the runtime takes.
 *
 * - `refused`: a direction liquidates before its stop, or the leverage is above
 *   the venue's limit for its notional. `maxSafeLeverage` is the highest whole
 *   leverage that clears both, `null` when none does.
 * - `confirm`: nothing proves the start unsafe, but a direction has no price
 *   stop or the tiers are unknown; the trader must accept that by name.
 * - `clear`: every direction liquidates beyond its stop.
 */

import { Decimal } from "decimal.js";

import type { GridSlot } from "./gridLadder";
import {
  GRID_LIQUIDATION_UNMODELLED,
  gridPathLiquidation,
  tierForNotional,
  type GridLiquidationUnmodelled,
  type GridTier,
} from "./gridLiquidation";
import type { PositionTier } from "../../stores/market/types";
import type { GridDirection } from "../rules/types";

/** The highest leverage a grid may state (core: `GRID_MAX_LEVERAGE`). */
export const GRID_MAX_LEVERAGE = 125;

export type GridLiquidationRisk = "no-price-stop" | "tiers-unknown";
export type GridLiquidationRefusal = "liquidation-before-stop" | "leverage-above-limit";

export interface GridLiquidationCheck {
  direction: GridDirection;
  stopPrice: Decimal | null;
  /** `null` when the path cannot be computed or reaches no liquidation. */
  liquidationPrice: Decimal | null;
  /**
   * False when the venue's figures do not let the path be computed (a
   * maintenance rate outside 0–100 %, for one): the estimate is unknown, a
   * risk to confirm, never a clear start.
   */
  computed: boolean;
  beforeStop: boolean;
  tier: GridTier | null;
  aboveLimit: boolean;
}

export type GridLiquidationGate =
  | { verdict: "clear"; checks: GridLiquidationCheck[]; unmodelled: readonly GridLiquidationUnmodelled[] }
  | {
      verdict: "confirm";
      risks: GridLiquidationRisk[];
      checks: GridLiquidationCheck[];
      unmodelled: readonly GridLiquidationUnmodelled[];
    }
  | {
      verdict: "refused";
      reason: GridLiquidationRefusal;
      maxSafeLeverage: Decimal | null;
      checks: GridLiquidationCheck[];
      unmodelled: readonly GridLiquidationUnmodelled[];
    };

export interface GridLiquidationGateInput {
  slots: readonly GridSlot[];
  leverage: Decimal;
  feeRate: Decimal;
  tiers: readonly PositionTier[] | undefined;
  /** The stop each direction is stopped at first; see `protectiveStopPrices`. */
  stops: { long: Decimal | null; short: Decimal | null };
}

function notionalOf(slots: readonly GridSlot[]): Decimal {
  return slots.reduce((sum, s) => sum.plus(s.quantity.times(s.openPrice)), new Decimal(0));
}

function directionsOf(slots: readonly GridSlot[]): GridDirection[] {
  const present = new Set(slots.map((s) => s.side));
  return (["long", "short"] as const).filter((d) => present.has(d));
}

function check(
  input: GridLiquidationGateInput,
  direction: GridDirection,
  leverage: Decimal,
): GridLiquidationCheck {
  const own = input.slots.filter((s) => s.side === direction);
  const tier = tierForNotional(input.tiers, notionalOf(own));
  const stopPrice = input.stops[direction];
  const path = gridPathLiquidation(direction, own, {
    leverage,
    maintenanceMarginRate: tier?.maintenanceMarginRate ?? new Decimal(0),
    feeRate: input.feeRate,
    stopOutPrice: stopPrice,
  });
  return {
    direction,
    stopPrice,
    liquidationPrice: path.ok ? path.value.price : null,
    computed: path.ok,
    beforeStop: path.ok && path.value.beforeStopOut === true,
    tier,
    aboveLimit: tier !== null && leverage.gt(tier.maxLeverage),
  };
}

function checksAt(input: GridLiquidationGateInput, leverage: Decimal): GridLiquidationCheck[] {
  return directionsOf(input.slots).map((d) => check(input, d, leverage));
}

/**
 * The highest whole leverage at which no direction liquidates before its stop
 * or exceeds its tier. Liquidation moves toward the entry as the leverage
 * rises, so the safe leverages are `1..k` and a binary search finds `k`.
 */
export function maxSafeGridLeverage(input: GridLiquidationGateInput): Decimal | null {
  const safe = (leverage: number): boolean =>
    checksAt(input, new Decimal(leverage)).every((c) => c.computed && !c.beforeStop && !c.aboveLimit);
  if (!safe(1)) return null;
  let low = 1;
  let high = GRID_MAX_LEVERAGE;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (safe(mid)) low = mid;
    else high = mid - 1;
  }
  return new Decimal(low);
}

export function gridLiquidationGate(input: GridLiquidationGateInput): GridLiquidationGate {
  const checks = checksAt(input, input.leverage);
  const refusal: GridLiquidationRefusal | null = checks.some((c) => c.aboveLimit)
    ? "leverage-above-limit"
    : checks.some((c) => c.beforeStop)
      ? "liquidation-before-stop"
      : null;
  if (refusal !== null) {
    return {
      verdict: "refused",
      reason: refusal,
      maxSafeLeverage: maxSafeGridLeverage(input),
      checks,
      unmodelled: GRID_LIQUIDATION_UNMODELLED,
    };
  }
  const risks: GridLiquidationRisk[] = [];
  if (checks.some((c) => c.stopPrice === null)) risks.push("no-price-stop");
  if (checks.some((c) => c.tier === null || !c.computed)) risks.push("tiers-unknown");
  return risks.length > 0
    ? { verdict: "confirm", risks, checks, unmodelled: GRID_LIQUIDATION_UNMODELLED }
    : { verdict: "clear", checks, unmodelled: GRID_LIQUIDATION_UNMODELLED };
}

/** The runtime's refusal reason for an unaccepted risk: `liquidation-unconfirmed:<risks>`. */
export function liquidationUnconfirmedReason(risks: readonly GridLiquidationRisk[]): string {
  return `liquidation-unconfirmed:${risks.join(",")}`;
}
