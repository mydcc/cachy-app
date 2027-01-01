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

import { groupRefusalFigures } from "./formatDecimal";
import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { formatDecimalDynamic, formatDecimalFixed , groupThousands } from "./formatDecimal";

describe("formatDecimalFixed", () => {
  it("writes a decimal point and comma thousands, whatever the app's language", () => {
    expect(formatDecimalFixed(new Decimal("1234.5"), 2)).toBe("1,234.50");
    expect(formatDecimalFixed(new Decimal("65000.5"), 2)).toBe("65,000.50");
    expect(formatDecimalFixed(new Decimal("1234567.891"), 2)).toBe("1,234,567.89");
    expect(formatDecimalFixed(new Decimal("12.345"), 2)).toBe("12.35");
  });

  it("keeps digits a binary float would lose", () => {
    const wide = new Decimal("123456789012345678.12");
    expect(formatDecimalFixed(wide, 2)).toBe("123,456,789,012,345,678.12");
  });

  it("signs a loss, and a gain only when asked", () => {
    expect(formatDecimalFixed(new Decimal("-3.5"), 2)).toBe("-3.50");
    expect(formatDecimalFixed(new Decimal("3.5"), 2)).toBe("3.50");
    expect(formatDecimalFixed(new Decimal("3.5"), 2, { signed: true })).toBe("+3.50");
  });

  it("writes a value that rounds to zero without a sign", () => {
    expect(formatDecimalFixed(new Decimal("-0.004"), 2)).toBe("0.00");
    expect(formatDecimalFixed(new Decimal("0.004"), 2, { signed: true })).toBe("0.00");
  });

  it("honours the requested rounding mode", () => {
    const value = new Decimal("1.96");
    expect(formatDecimalFixed(value, 1)).toBe("2.0");
    expect(formatDecimalFixed(value, 1, { rounding: Decimal.ROUND_DOWN })).toBe("1.9");
  });

  it("writes a whole number without a decimal point when no places are asked for", () => {
    expect(formatDecimalFixed(new Decimal("1234.6"), 0)).toBe("1,235");
  });
});

describe("formatDecimalDynamic", () => {
  it("keeps the digits of formatDynamicDecimal and adds the thousands commas", () => {
    expect(formatDecimalDynamic("61500.5000", 4)).toBe("61,500.5");
    expect(formatDecimalDynamic(new Decimal("98.45"), 2)).toBe("98.45");
  });

  it("drops trailing zeros and the decimal point of a whole number", () => {
    expect(formatDecimalDynamic("1234.0000", 4)).toBe("1,234");
    expect(formatDecimalDynamic("0.10", 2)).toBe("0.1");
  });

  it("rounds at the requested places before writing", () => {
    expect(formatDecimalDynamic("1.23456", 4)).toBe("1.2346");
    expect(formatDecimalDynamic("-0.004", 2)).toBe("0");
  });

  it("leaves a value that cannot be read as the dash", () => {
    expect(formatDecimalDynamic("limit", 2)).toBe("-");
    expect(formatDecimalDynamic(null, 2)).toBe("-");
  });
});

describe("groupRefusalFigures (BUG-1074)", () => {
  it("groups amounts and keeps ids, names and dashes", () => {
    expect(
      groupRefusalFigures({ field: "price", actual: "65000", referencePrice: "—", side: "LONG", symbol: "1000PEPEUSDT" }),
    ).toEqual({ field: "price", actual: "65,000", referencePrice: "—", side: "LONG", symbol: "1000PEPEUSDT" });
    expect(groupRefusalFigures({ field: "orderId", actual: "12345678" }).actual).toBe("12345678");
  });

  it("groups the entry price, tolerance and age of a refusal", () => {
    expect(groupRefusalFigures({ entryPrice: "65000.5", tolerance: "1500", age: "4200" })).toEqual({
      entryPrice: "65,000.5",
      tolerance: "1,500",
      age: "4,200",
    });
    expect(groupRefusalFigures({ age: "∞" }).age).toBe("∞");
  });
});

describe("groupThousands (BUG-1074)", () => {
  it.each([
    ["65000.5", "65,000.5"],
    ["+1234567", "+1,234,567"],
    ["-1500", "-1,500"],
    ["0.123456", "0.123456"],
    ["999", "999"],
    ["-", "-"],
    ["SL = 65000 - (1234.5678 × 2) = 62530.8644", "SL = 65,000 - (1,234.5678 × 2) = 62,530.8644"],
  ])("writes %s as %s", (text, grouped) => expect(groupThousands(text)).toBe(grouped));
});
