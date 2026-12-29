// @vitest-environment happy-dom
/*
 * BUG-1076 — importing a file twice books its trades once. A row whose ID the
 * journal cannot use gets an id derived from what the file says, not a random one.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { csvService } from "./csvService";

// Local parsing as on a machine an hour east of UTC: CI runs in UTC, where the
// setting would change nothing.
vi.mock("../utils/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/utils")>();
  return {
    ...actual,
    parseDateString: (date: string, time: string, useUtc: boolean) => {
      const read = actual.parseDateString(date, time, true);
      return useUtc ? read : new Date(read.getTime() - 3_600_000);
    },
  };
});

const HEADER = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Entry Price,Exit Date";

const row = (over: Partial<{ id: string; symbol: string; status: string; price: string }> = {}) =>
  [
    over.id ?? "t1",
    "05.03.2026",
    "14:30:00",
    over.symbol ?? "BTCUSDT",
    "long",
    over.status ?? "Won",
    over.price ?? "65000",
    "",
  ].join(",");

const parse = (...rows: string[]) =>
  csvService.parseCSVContentDetailed([HEADER, ...rows].join("\n"), { useUtcDateParsing: true });
const ids = (...rows: string[]) => parse(...rows).entries.map((entry) => String(entry.id));

describe("CSV import ids are stable (BUG-1076)", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["t1", "007", "", "1.23E+15"])("gives a row with id %j the same id on every import", (id) => {
    expect(ids(row({ id }))).toEqual(ids(row({ id })));
  });

  it("keeps the id of a trade that was closed since the last import", () => {
    expect(ids(row({ status: "Won" }))).toEqual(ids(row({ status: "Open" })));
  });

  it("books two trades that share a foreign id but not a symbol", () => {
    const result = parse(row(), row({ symbol: "ETHUSDT" }));
    expect(result.skippedCount).toBe(0);
    expect(new Set(result.entries.map((e) => e.id)).size).toBe(2);
  });

  it("books two identical rows without an id as two trades, stably", () => {
    const first = ids(row({ id: "" }), row({ id: "" }));
    expect(new Set(first).size).toBe(2);
    expect(ids(row({ id: "" }), row({ id: "" }))).toEqual(first);
  });

  it("keeps a numeric id as written", () => {
    expect(ids(row({ id: "42" }))).toEqual(["42"]);
  });

  it("reads its own export back under the same id", () => {
    const first = parse(row(), row({ id: "" })).entries;
    const again = csvService.parseCSVContentDetailed(csvService.generateCSVContent(first), {
      useUtcDateParsing: true,
    }).entries;
    expect(again.map((e) => String(e.id))).toEqual(first.map((e) => String(e.id)));
  });
});

describe("CSV import identity of a trade (BUG-1076)", () => {
  afterEach(() => vi.restoreAllMocks());

  const HEAD = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Entry Price,Exit Date";
  const read = (cells: string[], useUtcDateParsing = true) =>
    csvService
      .parseCSVContentDetailed([HEAD, cells.join(",")].join("\n"), { useUtcDateParsing })
      .entries.map((entry) => String(entry.id));
  const base = (id: string) => [id, "05.03.2026", "14:30:00", "BTCUSDT", "long", "Won", "65000", ""];
  const change = (cells: string[], index: number, value: string) =>
    cells.map((cell, i) => (i === index ? value : cell));

  it.each(["t1", ""])("survives a resaved file, id %j", (id) => {
    const resaved = [id, "2026-03-05", "14:30", "btc/usdt", "Long", "won", "65000.00", ""];
    expect(read(resaved)).toEqual(read(base(id)));
  });

  it.each(["BTCUSDT.P", "BTC_USDT", "BTC/USDT:USDT", "btc-usdt"])("reads %j as the BTCUSDT contract", (symbol) => {
    expect(read(change(base("t1"), 3, symbol))).toEqual(read(base("t1")));
  });

  it.each(["t1", ""])("does not depend on the time zone setting, id %j", (id) => {
    expect(read(base(id), false)).toEqual(read(base(id), true));
  });

  it("keeps the id of a trade without one that was closed since", () => {
    expect(read(change(base(""), 5, "Open"))).toEqual(read(base("")));
  });

  it.each([
    ["direction", 4, "short"],
    ["entry price", 6, "65001"],
    ["open time", 2, "14:30:01"],
  ])("tells two trades apart by their %s", (_name, index, value) => {
    expect(read(change(base("t1"), index as number, value as string))).not.toEqual(read(base("t1")));
  });

  it("treats CSV- and csv- as one id", () => {
    expect(read(base("CSV-0123456789ABCDEF"))).toEqual(["csv-0123456789abcdef"]);
  });

  it("treats an id shortened without a plus sign as no id", () => {
    expect(read(base("1.23E15"))).toEqual(read(base("")));
  });

  it("numbers twins only among the rows it books", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = csvService.parseCSVContentDetailed(
      [HEAD, change(base(""), 5, "Offen").join(","), base("").join(",")].join("\n"),
      { useUtcDateParsing: true },
    );
    expect(result.entries.map((entry) => String(entry.id))).toEqual(read(base("")));
    expect(result.skippedIds).toEqual(read(base("")));
  });

  it("reports the derived id of a skipped row", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = csvService.parseCSVContentDetailed(
      [HEAD, change(base("t1"), 5, "Offen").join(",")].join("\n"),
      { useUtcDateParsing: true },
    );
    expect(result.skippedIds).toEqual(read(base("t1")));
  });
});

describe("CSV import symbol length (FEAT-1077)", () => {
  it("skips a row whose symbol is no instrument name", () => {
    const result = parse(row({ symbol: "A".repeat(65) }), row({ symbol: "A".repeat(64) }));
    expect(result.entries.map((e) => e.symbol)).toEqual(["A".repeat(64)]);
    expect(result.skippedCount).toBe(1);
  });
});
