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

import { Decimal } from "decimal.js";
import { formatDecimalFixed } from "./formatDecimal";

/*
 * FEAT-0998 slice 3 — the market dashboard's figures. Display only: a funding rate or a volume
 * read with the wrong decimal mark is off by a factor of 1000, so the
 * separators come from one place.
 */

/** A funding rate as a percentage, four places: `0.0100%`. */
export function formatFundingRate(rate: Decimal.Value): string {
  return `${formatDecimalFixed(new Decimal(rate).times(100), 4)}%`;
}

/** A 24 h quote volume, shortened to B, M or K: `$1.25B`. */
export function formatQuoteVolume(volume: Decimal.Value): string {
  const d = new Decimal(volume);
  if (d.gte(1_000_000_000)) return `$${formatDecimalFixed(d.div(1_000_000_000), 2)}B`;
  if (d.gte(1_000_000)) return `$${formatDecimalFixed(d.div(1_000_000), 1)}M`;
  if (d.gte(1_000)) return `$${formatDecimalFixed(d.div(1_000), 1)}K`;
  return `$${formatDecimalFixed(d, 0)}`;
}

/** A quote below 1 keeps six places, anything above two. */
export function formatMarketPrice(price: number): string {
  if (Number.isNaN(price)) return formatDecimalFixed(new Decimal(0), 2);
  return formatDecimalFixed(new Decimal(price), price < 1 ? 6 : 2);
}
