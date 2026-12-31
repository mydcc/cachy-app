// @vitest-environment happy-dom
/*
 * BUG-1093 — a quote inside a cell never merges two rows into one trade.
 * BUG-1094 — a header with a huge number of columns is refused.
 */

import { describe, expect, it } from "vitest";
import { csvService } from "./csvService";

const HEADER = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Notizen";

const row = (id: string, notes: string) =>
  `${id},05.03.2026,14:30:00,BTCUSDT,long,Won,65000,${notes}`;

const parse = (...lines: string[]) => csvService.parseCSVContentDetailed(lines.join("\n"));

describe("BUG-1093 — a quote inside a cell", () => {
  it("keeps two rows as two trades", () => {
    const result = parse(HEADER, row("1", 'a 5" move'), row("2", 'another 6" one'));

    expect(result.entries.map((entry) => entry.notes)).toEqual(['a 5" move', 'another 6" one']);
  });

  it("keeps two rows as two trades in a semicolon file", () => {
    const semicolon = (line: string) => line.replaceAll(",", ";");
    const result = parse(semicolon(HEADER), semicolon(row("1", '5" up')), semicolon(row("2", '6" down')));

    expect(result.entries).toHaveLength(2);
  });

  it("still splits the cells after it", () => {
    expect(csvService.splitCSV('5" move,x,y')).toEqual(['5" move', "x", "y"]);
  });

  it.each([
    ["text after the closing quote", [row("1", '"5 inch'), row("2", 'six" here')]],
    ["no closing quote", [row("1", '"open'), row("2", "ok")]],
  ])("imports nothing and names the line: %s", (_name, rows) => {
    expect(() => parse(HEADER, ...rows)).toThrow(/line 2\b/i);
  });

  it("keeps a quoted cell with line breaks and doubled quotes", () => {
    const result = parse(HEADER, row("1", '"one\n""two"", three"'), row("2", "ok"));

    expect(result.entries.map((entry) => entry.notes)).toEqual(['one\n"two", three', "ok"]);
  });
});

describe("BUG-1094 — the number of columns", () => {
  const padded = (columns: number) => {
    const extra = Array.from({ length: columns - 8 }, (_, i) => `x${i}`).join(",");
    const empty = ",".repeat(columns - 8);
    return [`${HEADER},${extra}`, `${row("1", "ok")}${empty}`];
  };

  it("reads 200 columns", () => {
    expect(parse(...padded(200)).entries).toHaveLength(1);
  });

  it("refuses 201 columns", () => {
    expect(() => parse(...padded(201))).toThrow(/201.*200/);
  });
});
