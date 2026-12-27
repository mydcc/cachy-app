/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
import { UNKNOWN_DIRECTION, directionOfSide, isTradeDirection, normalizeTradeDirection } from "./tradeDirection";

describe("normalizeTradeDirection", () => {
  it("trims and lowercases canonical directions", () => {
    expect(normalizeTradeDirection(" SHORT ")).toBe("short");
    expect(isTradeDirection(normalizeTradeDirection(" LONG "))).toBe(true);
  });

  it("preserves unknown values so consumers can fail closed", () => {
    expect(normalizeTradeDirection("sideways")).toBe("sideways");
    expect(isTradeDirection(normalizeTradeDirection("sideways"))).toBe(false);
  });

  it("rejects non-string input without inventing a direction", () => {
    expect(normalizeTradeDirection(null)).toBe("");
    expect(normalizeTradeDirection(42)).toBe("");
    expect(isTradeDirection("")).toBe(false);
  });
});

describe("directionOfSide (BUG-1048)", () => {
  it.each([["LONG", "long"], [" buy ", "long"], ["SHORT", "short"], ["Sell", "short"]])("reads %s as %s", (side, direction) => {
    expect(directionOfSide(side)).toBe(direction);
  });

  it.each([undefined, null, "", 1, "BOTH", "LONG/SHORT", UNKNOWN_DIRECTION])("guesses none for %s", (side) => {
    expect(directionOfSide(side)).toBeUndefined();
  });
});
