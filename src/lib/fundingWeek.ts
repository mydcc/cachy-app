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

import { Decimal } from "decimal.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DAYS = 7;
/** Contracts settle at least every 8 hours. An hour more allows for a late stamp; beyond it is a pause. */
const MAX_STEP_MS = 9 * HOUR_MS;
/** Settlement stamps can be late; half the narrowest interval tells them apart. */
const TOLERANCE_MS = HOUR_MS / 2;
/** So late a stamp may be without taking a tenth off the days. */
const JITTER_MS = 60_000;

export interface FundingWeek<T> {
  /**
   * The settlements of the last 7 days without a pause, oldest first. The one
   * they start after is not among them: the time its rate pays for is before.
   */
  items: T[];
  /** Their average rate; `null` without any. */
  avg7d: Decimal | null;
  /**
   * Their funding per day, by the time they cover, so it needs no interval of
   * the contract and holds where that changed. `null` without any.
   */
  perDay: Decimal | null;
  /** The days they cover, rounded down: 7, or fewer where there is no more. */
  coveredDays: number;
}

/**
 * The last 7 days of `history` (oldest first), counted back from the newest
 * settlement rather than from the device's clock. That one only tells whether
 * the contract still settles.
 */
export function fundingWeek<T extends { fundingRate: Decimal; fundingTime: number }>(
  history: readonly T[],
  now: number,
): FundingWeek<T> {
  const none: FundingWeek<T> = { items: [], avg7d: null, perDay: null, coveredDays: 0 };
  const rows = history.filter((row) => row.fundingTime > 0);
  const newest = rows.at(-1)?.fundingTime ?? 0;
  if (now - newest > DAY_MS) return none;

  // Each settlement pays for the time since the one before it, so the run starts
  // after a settlement that is only known by its time.
  const since = newest - DAYS * DAY_MS + TOLERANCE_MS;
  let start = rows.length - 1;
  while (
    start > 0 &&
    rows[start].fundingTime > since &&
    rows[start].fundingTime - rows[start - 1].fundingTime <= MAX_STEP_MS
  ) {
    start--;
  }
  const items = rows.slice(start + 1);
  const covered = newest - rows[start].fundingTime;
  const coveredDays = Math.min(DAYS, Math.floor((10 * (covered + JITTER_MS)) / DAY_MS) / 10);
  if (coveredDays === 0) return none;

  const sum = items.reduce((total, row) => total.plus(row.fundingRate), new Decimal(0));
  return {
    items,
    avg7d: sum.dividedBy(items.length),
    perDay: sum.times(DAY_MS).dividedBy(covered),
    coveredDays,
  };
}
