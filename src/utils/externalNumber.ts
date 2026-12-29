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
 * BUG-1067: the one reader for numbers in text nobody typed here (AI answers,
 * imported files). It refuses instead of guessing what a separator means.
 *
 * - A point is the decimal sign: "1.250" is 1.25.
 * - A single comma before exactly three digits is refused ("65,000"), except
 *   after a lone zero ("0,125"), which cannot be a thousands group.
 * - Any other single comma is the decimal sign: "1,5", also before an exponent
 *   after a single digit and not before three digits: "1,23E-05".
 * - Both separators, or a repeated one, must form proper groups of three.
 *
 * Venue responses and stored values are machine-written with a point and stay
 * with `parseDecimal`. Keyboard and clipboard input is BUG-1028.
 */

import { Decimal } from "decimal.js";

const PLAIN = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;
const SINGLE_COMMA = /^[+-]?(\d+),(\d+)$/;
// A scientific mantissa. Three digits after the comma may still be a thousands
// group ("1,000E3"), so those are refused.
const COMMA_MANTISSA = /^[+-]?\d,(?!\d{3}[eE])\d+[eE][+-]?\d+$/;
const POINT_GROUPS_COMMA_DECIMAL = /^[+-]?[1-9]\d{0,2}(\.\d{3})+,\d+$/;
const COMMA_GROUPS_POINT_DECIMAL = /^[+-]?[1-9]\d{0,2}(,\d{3})+\.\d+$/;
const COMMA_GROUPS = /^[+-]?[1-9]\d{0,2}(,\d{3}){2,}$/;
const POINT_GROUPS = /^[+-]?[1-9]\d{0,2}(\.\d{3}){2,}$/;

// Far beyond any price or amount; anything larger is a broken or hostile cell.
const MAX_LENGTH = 100;
const MAX_EXPONENT = 30;

/** `text` with a point as its only separator, or null when that needs a guess. */
function toPlain(text: string): string | null {
  if (PLAIN.test(text)) return text;
  if (COMMA_MANTISSA.test(text)) return text.replace(",", ".");

  const single = SINGLE_COMMA.exec(text);
  if (single) {
    const [, head, tail] = single;
    return head !== "0" && tail.length === 3 ? null : text.replace(",", ".");
  }

  if (POINT_GROUPS_COMMA_DECIMAL.test(text)) {
    return text.replace(/\./g, "").replace(",", ".");
  }
  if (COMMA_GROUPS_POINT_DECIMAL.test(text) || COMMA_GROUPS.test(text)) {
    return text.replace(/,/g, "");
  }
  return POINT_GROUPS.test(text) ? text.replace(/\./g, "") : null;
}

/** The number `text` states, or null when it is not readable without guessing. */
export function parseExternalNumber(text: string): Decimal | null {
  if (text.length > MAX_LENGTH) return null;
  const plain = toPlain(text.trim());
  if (plain === null) return null;
  const value = new Decimal(plain);
  // Underflow turns "1e-9999999999999999" into zero: that is not what it says.
  if (value.isZero() && /^[+-]?[\d.]*[1-9]/.test(plain)) return null;
  return value.isFinite() && Math.abs(value.e) <= MAX_EXPONENT ? value : null;
}
