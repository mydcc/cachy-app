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
  it("writes the rate as a percentage with four places in both languages", () => {
    expect(formatFundingRate("0.0001", "en-US")).toBe("0.0100%");
    expect(formatFundingRate("0.0001", "de-DE")).toBe("0,0100%");
  });

  it("keeps the sign of a negative rate", () => {
    expect(formatFundingRate("-0.00025", "de-DE")).toBe("-0,0250%");
  });
});

describe("formatQuoteVolume", () => {
  it("shortens to B, M and K with the language's decimal mark", () => {
    expect(formatQuoteVolume("1250000000", "en-US")).toBe("$1.25B");
    expect(formatQuoteVolume("1250000000", "de-DE")).toBe("$1,25B");
    expect(formatQuoteVolume("2500000", "de-DE")).toBe("$2,5M");
    expect(formatQuoteVolume("1500", "de-DE")).toBe("$1,5K");
  });

  it("groups a plain figure below one thousand without a mark", () => {
    expect(formatQuoteVolume("999.6", "de-DE")).toBe("$1.000");
    expect(formatQuoteVolume("42", "en-US")).toBe("$42");
  });
});

describe("formatMarketPrice", () => {
  it("writes a quote of one or more with two places and grouping", () => {
    expect(formatMarketPrice(61500.5, "en-US")).toBe("61,500.50");
    expect(formatMarketPrice(61500.5, "de-DE")).toBe("61.500,50");
  });

  it("keeps six places below one", () => {
    expect(formatMarketPrice(0.00012, "de-DE")).toBe("0,000120");
  });

  it("falls back to zero for a value that is not a number", () => {
    expect(formatMarketPrice(Number.NaN, "de-DE")).toBe("0,00");
  });
});
