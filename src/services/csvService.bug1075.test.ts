// @vitest-environment happy-dom
/*
 * BUG-1075 — an imported row never gets a status, date or symbol the file
 * does not state. Such a row is skipped and its column named.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { csvService } from "./csvService";

const HEADER = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Entry Price,Exit Date";

const row = (over: Partial<{ date: string; symbol: string; status: string }> = {}) =>
  [
    "1",
    over.date ?? "05.03.2026",
    "14:30:00",
    over.symbol ?? "BTCUSDT",
    "long",
    over.status ?? "Won",
    "65000",
    "",
  ].join(",");

const parse = (...rows: string[]) =>
  csvService.parseCSVContentDetailed([HEADER, ...rows].join("\n"), { useUtcDateParsing: true });

describe("CSV import invents nothing (BUG-1075)", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["an empty status", { status: "" }, "Status"],
    ["an unknown status", { status: "Offen" }, "Status"],
    ["an empty date", { date: "" }, "Datum"],
    ["an empty symbol", { symbol: "" }, "Symbol"],
  ])("skips a row with %s and names the column", (_name, over, column) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = parse(row(over));
    expect(result.entries).toEqual([]);
    expect(result.skippedCount).toBe(1);
    expect(result.skippedColumns).toEqual([column]);
  });

  it.each([
    ["won", "Won"],
    ["LOST", "Lost"],
    [" open ", "Open"],
    ["Planned", "Planned"],
    ["closed", "Closed"],
  ])("reads the status %j as %s", (written, status) => {
    expect(parse(row({ status: written })).entries.map((e) => e.status)).toEqual([status]);
  });

  it.each(["n/a", "-", "null"])("skips a row whose entry price is %j", (written) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const cells = row().split(",");
    cells[6] = written;
    const result = parse(cells.join(","));
    expect(result.entries).toEqual([]);
    expect(result.skippedColumns).toEqual(["Entry Price"]);
  });

  it("keeps a row without an entry price unknown, as Cachy exports it", () => {
    const cells = row().split(",");
    cells[6] = "";
    const result = parse(cells.join(","));
    expect(result.skippedCount).toBe(0);
    expect(result.entries[0].entryPrice).toBeUndefined();
  });
});
