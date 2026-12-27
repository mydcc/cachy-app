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

/*
 * BUG-1016 — two spellings of one contract keep the form, two contracts never
 * share it. The second half is the one that protects money.
 */

import { describe, expect, it } from "vitest";
import { isSameSymbol } from "./symbolInputs";

describe("isSameSymbol", () => {
  it.each([
    ["SOL", "SOLUSDT"],
    ["SOL_USDT", "SOLUSDT"],
    ["sol usdt", "SOLUSDT"],
    ["SOL / USDT", "SOLUSDT"],
    ["SOL_USDT_UMCBL", "SOLUSDT"],
    ["SOL/USDT:USDT", "SOLUSDT"],
    ["SOLUSDT_UMCBL", "SOLUSDT"],
    ["1000PEPE/USDT", "1000PEPEUSDT"],
  ])("%s is %s", (a, b) => {
    expect(isSameSymbol(a, b)).toBe(true);
  });

  it.each([
    ["1000PEPEUSDT", "PEPEUSDT"],
    ["SOLUSDC", "SOLUSDT"],
    ["BTCUSD", "BTCUSDT"],
    ["BTCUSDT", "BTCDOMUSDT"],
    ["", "BTCUSDT"],
  ])("%s is not %s", (a, b) => {
    expect(isSameSymbol(a, b)).toBe(false);
  });
});
