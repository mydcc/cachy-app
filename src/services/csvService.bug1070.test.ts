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

import { afterEach, describe, expect, it, vi } from "vitest";
import { csvService } from "./csvService";

const HEADER = ["ID", "Datum", "Uhrzeit", "Symbol", "Typ", "Status", "Entry Price", "Notizen"];

const file = (separator: string, ...rows: string[][]) =>
  [HEADER, ...rows].map((cells) => cells.join(separator)).join("\n");

const row = (id: string, entry: string, over: Partial<{ date: string; type: string }> = {}) => [
  id,
  over.date ?? "05.03.2026",
  "14:30:00",
  "BTCUSDT",
  over.type ?? "long",
  "Closed",
  entry,
  "",
];

const parse = (text: string) => csvService.parseCSVContentDetailed(text, { useUtcDateParsing: true });

describe("CSV import refusals (BUG-1070)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads a semicolon-separated file with decimal commas", () => {
    const { entries, skippedCount } = parse(file(";", row("1", "65000,5"), row("2", "65.000,50")));
    expect(skippedCount).toBe(0);
    expect(entries.map((e) => e.entryPrice?.toString())).toEqual(["65000.5", "65000.5"]);
    expect(entries[0].date).toBe("2026-03-05T14:30:00.000Z");
  });

  it("keeps a semicolon inside a quoted cell", () => {
    const cells = row("1", "1,5");
    cells[7] = '"a;b"';
    expect(parse(file(";", cells)).entries[0].notes).toBe("a;b");
  });

  it("refuses a lone point before three digits in a semicolon file", () => {
    const result = parse(file(";", row("1", "65.000"), row("2", "0.125")));
    expect(result.entries.map((e) => e.entryPrice?.toString())).toEqual(["0.125"]);
    expect(result.skippedColumns).toEqual(["Entry Price"]);
  });

  it("still reads a point as the decimal sign in a comma file", () => {
    expect(parse(file(",", row("1", "65.125"))).entries[0].entryPrice?.toString()).toBe("65.125");
  });

  it("names each affected column once, as the file writes it", () => {
    const result = parse(
      file(
        ",",
        row("1", "abc"),
        row("2", "def"),
        row("3", "1", { type: "sideways" }),
        row("4", "1", { date: "someday" }),
      ),
    );
    expect(result.skippedCount).toBe(4);
    expect(result.skippedColumns).toEqual(["Entry Price", "Typ", "Datum"]);
  });

  it("warns on the console once, without cell contents", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    parse(file(",", row("1", "secret-a"), row("2", "secret-b")));
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0].join(" ");
    expect(message).toContain("Entry Price (rows 2, 3)");
    expect(message).not.toContain("secret");
  });
});
