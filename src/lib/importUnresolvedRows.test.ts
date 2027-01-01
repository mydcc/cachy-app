// @vitest-environment happy-dom
/** BUG-1086: a held row is its hash and what it says. */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { addUnresolved, readUnresolved, releasedBy, type CsvRowFacts } from "./importUnresolvedRows";

vi.mock("$app/env", () => ({ browser: true }));

const held: CsvRowFacts = {
  key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false,
};
/** Another line under the same hash. */
const other: CsvRowFacts = { ...held, id: "2", symbol: "ETHUSDT", amount: "-500" };
const booked = [{ id: "9", status: "Lost" as const }];

describe("unresolved rows with one hash", () => {
  beforeEach(() => localStorage.clear());

  it("keeps both", () => {
    expect(addUnresolved([held])).toBe(true);
    expect(addUnresolved([other])).toBe(true);
    const { rows, damaged } = readUnresolved();
    expect(damaged).toBe(false);
    expect(rows.map((r) => r.amount)).toEqual(["-80", "-500"]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(2);
    expect(addUnresolved([other])).toBe(true);
    expect(readUnresolved().rows).toHaveLength(2);
  });

  it("releases only the line that was booked", () => {
    addUnresolved([held, other]);
    const release = releasedBy({ unresolved: [], settles: [{ row: other, id: "9" }] }, booked);
    expect(readUnresolved().rows.filter(release).map((r) => r.amount)).toEqual(["-500"]);
  });

  it("releases the line whatever row number it has now", () => {
    const release = releasedBy({ unresolved: [], settles: [{ row: { ...held, row: 7 }, id: "9" }] }, booked);
    expect(release(held)).toBe(true);
  });
});

describe("every field tells two lines apart", () => {
  beforeEach(() => localStorage.clear());

  const open: CsvRowFacts = { ...held, status: "Open" };
  const cases: [string, CsvRowFacts, Partial<CsvRowFacts>][] = [
    ["id", held, { id: "2" }],
    ["symbol", held, { symbol: "ETHUSDT" }],
    ["status", held, { status: "Won" }],
    ["amount", held, { amount: "-500" }],
    ["paper", held, { paper: true }],
    ["open", open, { open: true }],
    ["exitAt", held, { exitAt: "2026-02-01T11:00:00.000Z" }],
  ];

  it.each(cases)("%s", (_, base, change) => {
    const variant = { ...base, ...change };
    addUnresolved([base]);
    addUnresolved([variant]);
    expect(readUnresolved().rows).toHaveLength(2);
    const release = releasedBy({ unresolved: [], settles: [{ row: variant, id: "9" }] }, booked);
    expect(release(base)).toBe(false);
    expect(release(variant)).toBe(true);
  });

  it("but not the column that kept it out", () => {
    addUnresolved([{ ...held, column: "Status" }]);
    addUnresolved([{ ...held, column: "ID", row: 7 }]);
    expect(readUnresolved().rows).toHaveLength(1);
    const release = releasedBy({ unresolved: [], settles: [{ row: held, id: "9" }] }, booked);
    expect(release(readUnresolved().rows[0])).toBe(true);
  });

  it("releases a booked line while another under its hash stays held", () => {
    const release = releasedBy({ unresolved: [held], settles: [{ row: other, id: "9" }] }, booked);
    expect(release(other)).toBe(true);
    expect(release(held)).toBe(false);
  });
});
