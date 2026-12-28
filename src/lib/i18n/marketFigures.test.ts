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

import { describe, expect, it } from "vitest";
import { formatFundingRate, formatMarketPrice, formatQuoteVolume } from "./marketFigures";

describe("formatFundingRate", () => {
  it("writes the rate as a percentage with four places", () => {
    expect(formatFundingRate("0.0001")).toBe("0.0100%");
  });

  it("keeps the sign of a negative rate", () => {
    expect(formatFundingRate("-0.00025")).toBe("-0.0250%");
  });
});

describe("formatQuoteVolume", () => {
  it("shortens to B, M and K with a decimal point", () => {
    expect(formatQuoteVolume("1250000000")).toBe("$1.25B");
    expect(formatQuoteVolume("2500000")).toBe("$2.5M");
    expect(formatQuoteVolume("1500")).toBe("$1.5K");
  });

  it("groups a plain figure with a comma", () => {
    expect(formatQuoteVolume("999.6")).toBe("$1,000");
    expect(formatQuoteVolume("42")).toBe("$42");
  });
});

describe("formatMarketPrice", () => {
  it("writes a quote of one or more with two places and grouping", () => {
    expect(formatMarketPrice(61500.5)).toBe("61,500.50");
  });

  it("keeps six places below one", () => {
    expect(formatMarketPrice(0.00012)).toBe("0.000120");
  });

  it("falls back to zero for a value that is not a number", () => {
    expect(formatMarketPrice(Number.NaN)).toBe("0.00");
  });
});
