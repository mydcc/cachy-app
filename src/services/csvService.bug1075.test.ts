// @vitest-environment happy-dom
/*
 * BUG-1075 — an imported row never gets a status, date or symbol the file
 * does not state. Such a row is skipped and its column named.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { csvService } from "./csvService";
import { normalizeJournalEntry } from "../lib/journalEntry";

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
  csvService.parseCSVContentDetailed([HEADER, ...rows].join("\n"));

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

describe("CSV rows sharing an id (BUG-1075)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("books none of two differing rows with one id", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = parse(row(), row({ status: "Lost" }));
    expect(result.entries).toEqual([]);
    expect(result.skippedCount).toBe(2);
    expect(result.skippedColumns).toEqual(["ID"]);
    expect(result.skippedIds).toEqual(["1", "1"]);
  });

  it("books identical rows once and counts the rest", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = parse(row(), row());
    expect(result.entries).toHaveLength(1);
    expect(result.skippedCount).toBe(1);
    expect(result.skippedColumns).toEqual(["ID"]);
  });

  it("also catches an id the journal replaces with its own", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const foreign = (status: string) => row({ status }).replace(/^1,/, "t1,");
    expect(parse(foreign("Won"), foreign("Lost")).entries).toEqual([]);
    expect(parse(foreign("Won"), foreign("Won")).entries).toHaveLength(1);
  });

  it("keeps rows whose long ids a spreadsheet shortened to the same text", () => {
    const mangled = (status: string) => row({ status }).replace(/^1,/, "1.23E+15,");
    expect(parse(mangled("Won"), mangled("Lost")).entries).toHaveLength(2);
  });

  it("reports the id of a row it skips for another reason", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(parse(row({ status: "Offen" })).skippedIds).toEqual(["1"]);
  });
});

describe("Cachy's own export comes back whole (BUG-1075)", () => {
  const roundTrip = (stored: Record<string, unknown>) =>
    csvService.parseCSVContentDetailed(
      csvService.generateCSVContent([
        normalizeJournalEntry({
          id: "7",
          date: "2026-03-05T14:30:00.000Z",
          symbol: "BTCUSDT",
          tradeType: "long",
          status: "Won",
          entryPrice: "65000",
          ...stored,
        }),
      ]),
    );

  it.each(["", "13/45/2026", "not a date, really"])("keeps the unreadable date %j as stored", (date) => {
    const result = roundTrip({ date });
    expect(result.skippedCount).toBe(0);
    expect(result.entries[0].date).toBe(date);
    expect(result.entries[0].exitDate || "").toBe(date);
  });

  it("exports a row whose fields have the wrong type", () => {
    expect(() => roundTrip({ symbol: 5, entryDate: 5 })).not.toThrow();
  });

  it("keeps a trade without a symbol, as UNKNOWN", () => {
    const result = roundTrip({ symbol: "" });
    expect(result.skippedCount).toBe(0);
    expect(result.entries[0].symbol).toBe("UNKNOWN");
  });
});

describe("BUG-1075 — the line splitter", () => {
    // A separator splits when an even number of quotes follows it.
    it.each([
        ["a,b,c", ",", ["a", "b", "c"]],
        ['a,"b,c",d', ",", ["a", '"b,c"', "d"]],
        ['"say ""hi"", then",x', ",", ['"say ""hi"", then"', "x"]],
        ['a,"b,c', ",", ['a,"b', "c"]],
        ["a;b,c;", ";", ["a", "b,c", ""]],
        ["", ",", [""]],
    ] as const)("splits %s as before", (line, separator, cells) => {
        expect(csvService.splitCSV(line, separator)).toEqual(cells);
    });

    it("stays fast on a very long line", () => {
        const started = performance.now();

        expect(csvService.splitCSV("a,".repeat(40_000))).toHaveLength(40_001);
        expect(performance.now() - started).toBeLessThan(1_000);
    });
});
