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

/**
 * A `Decimal` at a fixed number of places, written the way finance writes
 * numbers: decimal point, comma thousands (`65,000.50`), in every app language.
 *
 * The digits come from `Decimal` itself: handing the value to `Number` or
 * `Intl.NumberFormat` would round a money figure through a binary float. A value that rounds to zero is
 * written without a sign, so a loss of `-0.004` does not read as `-0.00`.
 *
 * Display only. Never parse the result back into a number.
 */
export function formatDecimalFixed(
  value: Decimal,
  places: number,
  options: { signed?: boolean; rounding?: Decimal.Rounding } = {},
): string {
  const rounded =
    options.rounding === undefined
      ? value.toDecimalPlaces(places)
      : value.toDecimalPlaces(places, options.rounding);
  const [integer, fraction] = rounded.abs().toFixed(places).split(".");

  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const body = fraction === undefined ? grouped : `${grouped}.${fraction}`;

  if (rounded.isZero()) return body;
  if (rounded.isNegative()) return `-${body}`;
  return options.signed ? `+${body}` : body;
}

/**
 * `formatDynamicDecimal` with thousands commas: the same digits, rounded at
 * `maxPlaces` with trailing zeros dropped (`1,234.5`).
 *
 * The digits are taken from `formatDynamicDecimal`, so the journal shows the
 * same figures it always did. A value that
 * cannot be read stays `"-"`, and a value that rounds to zero loses its sign
 * (`-0` becomes `0`), as in `formatDecimalFixed`.
 *
 * Display only. Never parse the result back into a number.
 */
export function formatDecimalDynamic(
  value: Decimal | string | number | null | undefined,
  maxPlaces: number,
): string {
  const plain = formatDynamicDecimal(value, maxPlaces);
  if (plain === "-") return plain;
  const places = plain.includes(".") ? plain.split(".")[1].length : 0;
  return formatDecimalFixed(new Decimal(plain), places);
}

/**
 * Comma thousands for figures already written with a point, such as the
 * calculator's result strings, which stay ungrouped because they are copied and
 * read back. Text around the figures is kept.
 *
 * Display only. Never parse the result back into a number.
 */
export function groupThousands(text: string): string {
  return text.replace(/(?<![\d.])\d{4,}/g, (integer) =>
    integer.replace(/\B(?=(\d{3})+$)/g, ","),
  );
}

const REFUSAL_FIGURES = ["limit", "actual", "expected", "step", "referencePrice", "entryPrice", "tolerance", "age"];

/**
 * The amounts of an order refusal, grouped for reading. The raw values stay
 * what the gate and the audit log hold. An id is not an amount.
 *
 * Display only. Never parse the result back into a number.
 */
export function groupRefusalFigures(values: Record<string, string>): Record<string, string> {
  const out = { ...values };
  if (/id$/i.test(out.field ?? "")) return out;
  for (const key of REFUSAL_FIGURES) {
    if (/^(?:[<>]=? )?-?\d+(?:\.\d+)?$/.test(out[key] ?? "")) out[key] = groupThousands(out[key]);
  }
  return out;
}
