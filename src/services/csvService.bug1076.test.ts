// @vitest-environment happy-dom
/*
 * BUG-1076 — importing a file twice books its trades once. A row whose ID the
 * journal cannot use gets an id derived from what the file says, not a random one.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { csvService } from "./csvService";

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
