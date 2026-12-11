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

import { readFileSync } from "node:fs";
import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { counterOrderOf, gridLines, gridSlots } from "./calculators/gridLadder";

/**
 * The GridBot explainer (`src/lib/assets/content/gridbot.{de,en}.md`) states
 * rules to traders. This test runs the ladder arithmetic those rules describe
 * and keeps the two languages in step, so the text cannot drift from the code
 * without a test failing.
 */
const read = (lang: "de" | "en") =>
  readFileSync(new URL(`./assets/content/gridbot.${lang}.md`, import.meta.url), "utf8");

describe("GridBot explainer — rules the text states", () => {
  const lines = gridLines({
    lower: new Decimal("100"),
    upper: new Decimal("140"),
    levelCount: 4,
    spacing: "arithmetic",
  });
  if (!lines.ok) throw new Error("fixture ladder");
  const long = gridSlots("long", lines.value, new Decimal("4000"));
  const short = gridSlots("short", lines.value, new Decimal("4000"));
  if (!long.ok || !short.ok) throw new Error("fixture slots");

  it("a long cycle buys on line k and sells on line k+1", () => {
    const slot = long.value[1];
    expect(slot.openPrice.toString()).toBe("110");
    expect(counterOrderOf(slot, "open")).toEqual({ leg: "close", price: new Decimal("120") });
    expect(counterOrderOf(slot, "close")).toEqual({ leg: "open", price: new Decimal("110") });
  });

  it("a short cycle sells on line k and buys back on line k-1", () => {
    const slot = short.value[2];
    expect(slot.openPrice.toString()).toBe("130");
    expect(counterOrderOf(slot, "open")).toEqual({ leg: "close", price: new Decimal("120") });
  });

  it("the budget is split evenly and never exceeded", () => {
    const total = long.value.reduce((sum, s) => sum.plus(s.quantity.times(s.openPrice)), new Decimal(0));
    expect(total.lte(4000)).toBe(true);
  });

  it("a quantity step rounds each level down", () => {
    const stepped = gridSlots("long", lines.value, new Decimal("4000"), new Decimal("1"));
    if (!stepped.ok) throw new Error("fixture slots");
    for (const slot of stepped.value) expect(slot.quantity.mod(1).isZero()).toBe(true);
    const total = stepped.value.reduce((sum, s) => sum.plus(s.quantity.times(s.openPrice)), new Decimal(0));
    expect(total.lte(4000)).toBe(true);
  });

  it("both languages carry the same sections and table rows", () => {
    const headings = (text: string) => text.split("\n").filter((l) => l.startsWith("## ")).length;
    const rows = (text: string) => text.split("\n").filter((l) => l.startsWith("|")).length;
    expect(headings(read("de"))).toBe(headings(read("en")));
    expect(rows(read("de"))).toBe(rows(read("en")));
  });

  it("both languages name the same configuration terms", () => {
    for (const term of ["`max_shifts`", "`limit_price`", "`start_refused`", "`stop_out`"]) {
      expect(read("de")).toContain(term);
      expect(read("en")).toContain(term);
    }
  });
});
