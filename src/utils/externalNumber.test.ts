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
 * BUG-1067: what every parser for non-keyboard text does with an ambiguous
 * separator. Keyboard and clipboard input is BUG-1028 and not covered here.
 */

import { describe, expect, it } from "vitest";
import { parseExternalNumber } from "./externalNumber";
import { parseAiValue, parseDecimal } from "./utils";

const read = (text: string) => parseExternalNumber(text)?.toString() ?? null;

describe("parseExternalNumber (AI and CSV text)", () => {
  it("refuses a single comma before exactly three digits", () => {
    for (const text of ["1,250", "65,000", "-1,000", "1234,567", "+12,345"]) {
      expect(read(text), text).toBeNull();
    }
  });

  it("reads a point as the decimal sign", () => {
    expect(read("1.250")).toBe("1.25");
    expect(read("65000.0000")).toBe("65000");
    expect(read("-12.5")).toBe("-12.5");
    expect(read("1e-7")).toBe("1e-7");
    expect(read(" .5 ")).toBe("0.5");
  });

  it("reads a comma that cannot separate thousands as the decimal sign", () => {
    expect(read("1,5")).toBe("1.5");
    expect(read("0,125")).toBe("0.125");
    expect(read("-0,125")).toBe("-0.125");
    expect(read("65000,50")).toBe("65000.5");
    expect(read("1,2500")).toBe("1.25");
  });

  it("reads forms that leave no doubt", () => {
    expect(read("1.200,50")).toBe("1200.5");
    expect(read("1,200.50")).toBe("1200.5");
    expect(read("1,000,000")).toBe("1000000");
    expect(read("1.200.000")).toBe("1200000");
  });

  it("refuses broken grouping and text", () => {
    for (const text of [
      "", "  ", "MARKET", "12%", "$5", "1,00,000", "1.2.3", "12,34.5",
      "1,200,50", "1.200,50.1", "5.", ",5", "0x10", "Infinity", "NaN",
    ]) {
      expect(read(text), JSON.stringify(text)).toBeNull();
    }
  });
});

describe("parseExternalNumber bounds", () => {
  it("refuses absurd magnitudes and lengths", () => {
    for (const text of ["1e999999", "1e-999999", "1e31", "9".repeat(101)]) {
      expect(read(text), text.slice(0, 20)).toBeNull();
    }
    expect(read("1e30")).not.toBeNull();
    expect(read("0")).toBe("0");
  });

  it("parseAiValue reads only text and finite numbers", () => {
    for (const value of [true, ["65000"], {}, 10n]) {
      expect(parseAiValue(value as unknown as string), String(value)).toBeNull();
    }
  });
});

describe("parsers that use it", () => {
  it("parseAiValue refuses instead of guessing", () => {
    expect(parseAiValue("65,000")).toBeNull();
    expect(parseAiValue("1,250k")).toBeNull();
    expect(parseAiValue("high")).toBeNull();
    expect(parseAiValue("1,5k")?.toString()).toBe("1500");
  });
});

describe("parseDecimal (venue and stored values, point decimal expected)", () => {
  it("keeps reading a single comma as the decimal sign", () => {
    // Venue responses and stored journal values use a point. AI and CSV text
    // must not go through this function.
    expect(parseDecimal("1,250").toString()).toBe("1.25");
    expect(parseDecimal("1.250").toString()).toBe("1.25");
  });
});

describe("comma decimal with exponent (BUG-1070)", () => {
  it.each([
    ["1,23E-05", "0.0000123"],
    ["6,5E+04", "65000"],
  ])("reads %s", (text, value) => expect(parseExternalNumber(text)?.toFixed()).toBe(value));

  it.each(["65,000E3", "1,000E3", "1,234E5", "1,2,3E4", "1.000,5E2"])("refuses %s", (text) =>
    expect(parseExternalNumber(text)).toBeNull(),
  );
});
