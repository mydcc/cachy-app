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
/** Contracts settle at least every 8 hours; a wider step is a pause. */
const MAX_STEP_MS = 9 * HOUR_MS;
/** Settlement stamps can be late; half the narrowest interval tells them apart. */
const TOLERANCE_MS = HOUR_MS / 2;

export interface FundingWeek<T> {
  /** The settlements of the last 7 days without a pause, oldest first. */
  items: T[];
  /** Their average rate; `null` without any. */
  avg7d: Decimal | null;
  /**
   * Their funding per day, by the time they cover, so it needs no interval of
   * the contract and holds where that changed. `null` without any.
   */
  perDay: Decimal | null;
  /** The days they cover: 7, or fewer where there is no more. */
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

  const since = newest - DAYS * DAY_MS + TOLERANCE_MS;
  const follows = (i: number) => i > 0 && rows[i].fundingTime - rows[i - 1].fundingTime <= MAX_STEP_MS;
  let first = rows.length - 1;
  while (follows(first) && rows[first - 1].fundingTime > since) first--;
  const items = rows.slice(first);
  // The first one pays for the time since the one before it, or else as long as the next.
  if (!follows(first) && items.length < 2) return none;
  const from = follows(first) ? rows[first - 1].fundingTime : 2 * items[0].fundingTime - items[1].fundingTime;

  const covered = newest - from;
  if (covered <= 0) return none;

  const sum = items.reduce((total, row) => total.plus(row.fundingRate), new Decimal(0));
  return {
    items,
    avg7d: sum.dividedBy(items.length),
    perDay: sum.times(DAY_MS).dividedBy(covered),
    coveredDays: Math.min(DAYS, Math.round((10 * covered) / DAY_MS) / 10),
  };
}
