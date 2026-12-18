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
import { formatDecimalDynamic, formatDecimalFixed } from "./formatDecimal";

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

describe("formatDecimalDynamic", () => {
  it("keeps the digits of formatDynamicDecimal and changes only the separators", () => {
    expect(formatDecimalDynamic("61500.5000", 4, "en-US")).toBe("61,500.5");
    expect(formatDecimalDynamic("61500.5000", 4, "de-DE")).toBe("61.500,5");
    expect(formatDecimalDynamic(new Decimal("98.45"), 2, "de-DE")).toBe("98,45");
  });

  it("drops trailing zeros and the decimal mark of a whole number", () => {
    expect(formatDecimalDynamic("1234.0000", 4, "de-DE")).toBe("1.234");
    expect(formatDecimalDynamic("0.10", 2, "de-DE")).toBe("0,1");
  });

  it("rounds at the requested places before writing", () => {
    expect(formatDecimalDynamic("1.23456", 4, "de-DE")).toBe("1,2346");
    expect(formatDecimalDynamic("-0.004", 2, "de-DE")).toBe("0");
  });

  it("leaves a value that cannot be read as the dash", () => {
    expect(formatDecimalDynamic("limit", 2, "de-DE")).toBe("-");
    expect(formatDecimalDynamic(null, 2, "de-DE")).toBe("-");
  });
});
