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
import { formatDynamicDecimal } from "../../utils/utils";

const separatorCache = new Map<string, { group: string; decimal: string }>();

/**
 * The group and decimal separators of a locale tag, looked up once per tag:
 * grid rows format several figures on every price tick, and building an
 * `Intl.NumberFormat` for each costs far more than the digits do.
 */
function separatorsFor(tag: string): { group: string; decimal: string } {
  const cached = separatorCache.get(tag);
  if (cached) return cached;
  const parts = new Intl.NumberFormat(tag).formatToParts(1234567.5);
  const found = {
    group: parts.find((part) => part.type === "group")?.value ?? ",",
    decimal: parts.find((part) => part.type === "decimal")?.value ?? ".",
  };
  separatorCache.set(tag, found);
  return found;
}

/**
 * A `Decimal` at a fixed number of places, written the way the app's language
 * writes numbers (`1.234,50` in German, `1,234.50` in English).
 *
 * The digits come from `Decimal` itself and only the separators come from
 * `Intl`: handing the value to `Number` or `Intl.NumberFormat.format` would
 * round a money figure through a binary float. A value that rounds to zero is
 * written without a sign, so a loss of `-0.004` does not read as `-0.00`.
 *
 * Display only. Never parse the result back into a number.
 */
export function formatDecimalFixed(
  value: Decimal,
  places: number,
  tag: string,
  options: { signed?: boolean; rounding?: Decimal.Rounding } = {},
): string {
  const rounded =
    options.rounding === undefined
      ? value.toDecimalPlaces(places)
      : value.toDecimalPlaces(places, options.rounding);
  const [integer, fraction] = rounded.abs().toFixed(places).split(".");

  const { group, decimal } = separatorsFor(tag);

  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  const body = fraction === undefined ? grouped : `${grouped}${decimal}${fraction}`;

  if (rounded.isZero()) return body;
  if (rounded.isNegative()) return `-${body}`;
  return options.signed ? `+${body}` : body;
}

/**
 * `formatDynamicDecimal` written the way the app's language writes numbers:
 * the same digits, rounded at `maxPlaces` with trailing zeros dropped, but
 * `1.234,5` in German and `1,234.5` in English.
 *
 * The digits are taken from `formatDynamicDecimal` and only the separators
 * change, so the journal shows the same figures it always did. A value that
 * cannot be read stays `"-"`, and a value that rounds to zero loses its sign
 * (`-0` becomes `0`), as in `formatDecimalFixed`.
 *
 * Display only. Never parse the result back into a number.
 */
export function formatDecimalDynamic(
  value: Decimal | string | number | null | undefined,
  maxPlaces: number,
  tag: string,
): string {
  const plain = formatDynamicDecimal(value, maxPlaces);
  if (plain === "-") return plain;
  const places = plain.includes(".") ? plain.split(".")[1].length : 0;
  return formatDecimalFixed(new Decimal(plain), places, tag);
}
