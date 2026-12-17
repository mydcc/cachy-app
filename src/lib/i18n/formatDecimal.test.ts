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

import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";
import { formatDecimalFixed } from "./formatDecimal";

describe("formatDecimalFixed", () => {
  it("writes a German number with a decimal comma and dotted thousands", () => {
    expect(formatDecimalFixed(new Decimal("1234.5"), 2, "de-DE")).toBe("1.234,50");
    expect(formatDecimalFixed(new Decimal("12.345"), 2, "de-DE")).toBe("12,35");
  });

  it("writes an English number with a decimal point and comma thousands", () => {
    expect(formatDecimalFixed(new Decimal("1234567.891"), 2, "en-US")).toBe("1,234,567.89");
  });

  it("keeps digits a binary float would lose", () => {
    const wide = new Decimal("123456789012345678.12");
    expect(formatDecimalFixed(wide, 2, "en-US")).toBe("123,456,789,012,345,678.12");
  });

  it("signs a loss, and a gain only when asked", () => {
    expect(formatDecimalFixed(new Decimal("-3.5"), 2, "de-DE")).toBe("-3,50");
    expect(formatDecimalFixed(new Decimal("3.5"), 2, "de-DE")).toBe("3,50");
    expect(formatDecimalFixed(new Decimal("3.5"), 2, "de-DE", { signed: true })).toBe("+3,50");
  });

  it("writes a value that rounds to zero without a sign", () => {
    expect(formatDecimalFixed(new Decimal("-0.004"), 2, "en-US")).toBe("0.00");
    expect(formatDecimalFixed(new Decimal("0.004"), 2, "en-US", { signed: true })).toBe("0.00");
  });

  it("honours the requested rounding mode", () => {
    const value = new Decimal("1.96");
    expect(formatDecimalFixed(value, 1, "en-US")).toBe("2.0");
    expect(formatDecimalFixed(value, 1, "en-US", { rounding: Decimal.ROUND_DOWN })).toBe("1.9");
  });

  it("writes a whole number without a separator when no places are asked for", () => {
    expect(formatDecimalFixed(new Decimal("1234.6"), 0, "de-DE")).toBe("1.235");
  });

  it("looks the separators of a locale up once, not on every figure", () => {
    // A tag no other test uses, so the first call is a miss whatever ran before.
    const construct = vi.spyOn(Intl, "NumberFormat");
    try {
      for (let i = 0; i < 25; i += 1) formatDecimalFixed(new Decimal(i), 2, "sv-SE");

      expect(construct).toHaveBeenCalledTimes(1);
      expect(formatDecimalFixed(new Decimal("1234.5"), 2, "sv-SE")).toBe("1\u00a0234,50");
    } finally {
      construct.mockRestore();
    }
  });
});
