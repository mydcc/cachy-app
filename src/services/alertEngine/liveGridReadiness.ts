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
 * FEAT-0879 stage 1 — ADR-0031 decision 6.
 *
 * A live grid starts only when the trader has set every limit it runs under.
 * This check is pure: it reads the limits it is handed and names *every*
 * missing limit and every breach at once, so the trader fixes them in one
 * pass instead of one refusal at a time. An unset limit (`null`) means "no
 * live grid", never "no limit"; a limit of zero refuses everything.
 *
 * Budgets are a grid's quote budget (`sizing.amount`, the ladder's notional),
 * all `Decimal`.
 */

import type { Decimal } from "decimal.js";

/** The limits a live grid needs, in the order the trader is told about them. */
export const LIVE_GRID_LIMIT_KEYS = [
  "maxLeverage",
  "maxDailyLossUsdt",
  "autoEngageDailyLossUsdt",
  "maxLiveGridBudgetUsdt",
  "maxLiveGridsTotalBudgetUsdt",
] as const;

export type LiveGridLimitKey = (typeof LIVE_GRID_LIMIT_KEYS)[number];

/** A snapshot of the trader's settings; `null` is an unset (or unusable) limit. */
export type LiveGridLimits = { enabled: boolean } & Record<LiveGridLimitKey, Decimal | null>;

/** The grid a start, arming or resume is asked for. */
export interface LiveGridRequest {
  /** This grid's quote budget. */
  budget: Decimal;
  /** This grid's own leverage (ADR-0027 point 18). */
  leverage: Decimal;
  /** The budgets of every other live grid already holding a reservation. */
  otherLiveBudgets: Decimal;
}

export type LiveGridRefusal =
  | { code: "live-grids-off" }
  | { code: "limit-unset"; limit: LiveGridLimitKey }
  | { code: "budget-above-grid-limit"; budget: string; limit: string }
  | { code: "budget-above-total-limit"; total: string; limit: string }
  | { code: "leverage-above-limit"; leverage: string; limit: string };

/**
 * Every reason a live grid may not start, or `[]` when it may. Without a
 * `request` only the setup is checked: the opt-in and the unset limits, which
 * is what the settings panel lists.
 */
export function liveGridReadiness(
  limits: LiveGridLimits,
  request?: LiveGridRequest,
): LiveGridRefusal[] {
  const refusals: LiveGridRefusal[] = [];
  if (!limits.enabled) refusals.push({ code: "live-grids-off" });
  for (const limit of LIVE_GRID_LIMIT_KEYS) {
    if (limits[limit] === null) refusals.push({ code: "limit-unset", limit });
  }
  if (!request) return refusals;

  const perGrid = limits.maxLiveGridBudgetUsdt;
  if (perGrid !== null && request.budget.gt(perGrid)) {
    refusals.push({
      code: "budget-above-grid-limit",
      budget: request.budget.toString(),
      limit: perGrid.toString(),
    });
  }
  const total = limits.maxLiveGridsTotalBudgetUsdt;
  const combined = request.budget.plus(request.otherLiveBudgets);
  if (total !== null && combined.gt(total)) {
    refusals.push({
      code: "budget-above-total-limit",
      total: combined.toString(),
      limit: total.toString(),
    });
  }
  const leverage = limits.maxLeverage;
  if (leverage !== null && request.leverage.gt(leverage)) {
    refusals.push({
      code: "leverage-above-limit",
      leverage: request.leverage.toString(),
      limit: leverage.toString(),
    });
  }
  return refusals;
}
