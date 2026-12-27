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
import { Decimal } from "decimal.js";
import { fundingWeek } from "./fundingWeek";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-27T12:00:00.000Z");
const at = (hoursAgo: number, rate = "0.0001") => ({ fundingRate: new Decimal(rate), fundingTime: NOW - hoursAgo * HOUR });
/** `count` settlements, the newest `age` hours ago, oldest first; `rate` by index from the newest. */
const settled = (count: number, interval: number, rate: (i: number) => string = () => "0.0001", age = 0.5) =>
  Array.from({ length: count }, (_, i) => at(age + i * interval, rate(i))).reverse();
const NONE = { items: [], avg7d: null, perDay: null, coveredDays: 0 };

describe("fundingWeek (BUG-1042)", () => {
  // A fixed count of 30 was 10 days at 8 hours, and only 5 at 4.
  it.each([[8, 21, "0.0006"], [4, 42, "0.0012"], [2, 84, "0.0024"], [1, 168, "0.0048"]])(
    "covers the last 7 days of a contract settling every %i h",
    (interval, inWeek, perDay) => {
      const week = fundingWeek(settled(200, interval, (i) => (i < inWeek ? "0.0002" : "0.9")), NOW);
      expect(week.items).toHaveLength(inWeek);
      expect(week.avg7d?.toString()).toBe("0.0002");
      expect(week.perDay?.toString()).toBe(perDay);
      expect(week.coveredDays).toBe(7);
    },
  );

  it("is not thrown off by stamps that are half a second late", () => {
    const rows = settled(40, 8).map((row, i) => ({ ...row, fundingTime: row.fundingTime + (i < 30 ? 504 : 0) }));
    const week = fundingWeek(rows, NOW);
    expect(week.items).toHaveLength(21);
    expect(week.coveredDays).toBe(7);
  });

  it("takes a settlement half an hour late for no pause", () => {
    const rows = settled(40, 8).map((row, i) => ({ ...row, fundingTime: row.fundingTime + (i === 30 ? HOUR / 2 : 0) }));
    const week = fundingWeek(rows, NOW);
    expect(week.items).toHaveLength(21);
    expect(week.coveredDays).toBe(7);
  });

  it.each([
    ["three days old", settled(10, 8), 3],
    ["whose days would round up", settled(3, 8), 0.6],
    ["an hour short of a week", settled(168, 1), 6.9],
    ["three hours old", settled(4, 1), 0.1],
    ["with a row of no readable time", [{ fundingRate: new Decimal(9), fundingTime: 0 }, ...settled(10, 8)], 3],
    ["that paused within the week", [...settled(30, 8, () => "9", 24 * 4), ...settled(10, 8)], 3],
  ])("names the days of a contract %s", (_case, rows, days) => {
    const week = fundingWeek(rows, NOW);
    expect(week.avg7d?.toString()).toBe("0.0001");
    expect(week.coveredDays).toBe(days);
  });

  it("does not invent the time before the first settlement of a new contract", () => {
    // Nothing tells how long the first rate was paid for, so it only marks the start.
    const week = fundingWeek([at(16.5, "9"), at(8.5, "0.0002"), at(0.5, "0.0004")], NOW);
    expect(week.items).toHaveLength(2);
    expect(week.avg7d?.toString()).toBe("0.0003");
    // 0.0006 in 16 hours
    expect(week.perDay?.toString()).toBe("0.0009");
  });

  it("weighs a changed interval by time", () => {
    // Four days at 4 h (6 a day), then three at 1 h (24 a day).
    const rows = [...settled(60, 4, () => "0.0004", 72.5), ...settled(72, 1, () => "0.0001")];
    const week = fundingWeek(rows, NOW);
    expect(week.coveredDays).toBe(7);
    // (24 x 0.0004 + 72 x 0.0001) / 7
    expect(week.perDay?.toFixed(6)).toBe("0.002400");
  });

  it("counts the first settlement from the one before it, and never more than 7 days", () => {
    // Hourly for 160 hours, then steps of 4 and 8 hours: the last one reaches past the 7 days.
    const rows = [at(172.5, "9"), at(164.5), ...settled(161, 1)];
    const week = fundingWeek(rows, NOW);
    expect(week.items).toHaveLength(162);
    expect(week.coveredDays).toBe(7);
    // 162 x 0.0001 in 172 hours
    expect(week.perDay?.toFixed(10)).toBe(new Decimal("0.0162").times(24).dividedBy(172).toFixed(10));
  });

  it("skips a row whose time cannot be read", () => {
    const rows = settled(9, 8);
    const broken = { fundingRate: new Decimal(9), fundingTime: Number.NaN };
    expect(fundingWeek([...rows.slice(0, 5), broken, ...rows.slice(5)], NOW)).toEqual(fundingWeek(rows, NOW));
  });

  it.each([-30, 20])("does not depend on a device clock %i hours off", (hours) => {
    const rows = settled(40, 8);
    expect(fundingWeek(rows, NOW + hours * HOUR)).toEqual(fundingWeek(rows, NOW));
  });

  it.each([
    ["no settlement at all", []],
    ["one settlement, which names no span", settled(1, 8)],
    ["less than a tenth of a day", settled(3, 1)],
    ["two rows of one moment", [at(1), at(1)]],
    ["one settlement after a pause", [...settled(9, 8, undefined, 40), at(1)]],
    ["no settlement for more than a day", settled(20, 8, undefined, 25)],
  ])("gives nothing for %s", (_case, rows) => {
    expect(fundingWeek(rows, NOW)).toEqual(NONE);
  });
});
