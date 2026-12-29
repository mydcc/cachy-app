import { describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("../locales/i18n", () => ({
  _: {
    subscribe: (fn: (val: (key: string) => string) => void) => {
      fn((key: string) => key);
      return () => {};
    },
  },
}));

import { buildImportPlan, emptyChoices } from "./csvImportReview";
import { csvService } from "./csvService";
import type { JournalEntry } from "../stores/types";

const options = { useUtcDateParsing: true };
const HEADER = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg";
const file = (...rows: string[]) => [HEADER, ...rows].join("\n");
const row = (id: string, status = "Won", entry = "50000", symbol = "BTCUSDT") =>
  `${id},2026-02-01,10:00:00,${symbol},Long,${status},${entry}`;
const stored = (text: string): JournalEntry[] => csvService.parseCSVContent(text, options);
const plan = (text: string, journal: JournalEntry[], choices = emptyChoices()) =>
  buildImportPlan(text, journal, choices, options);

describe("CSV import review plan", () => {
  it("leaves an unchanged trade alone", () => {
    const text = file(row("1"));
    const result = plan(text, stored(text));
    expect(result.writes).toEqual([]);
    expect(result.changes).toEqual([]);
    expect(result.unchanged).toBe(1);
  });

  it("treats a Cachy export of a stored trade as unchanged", () => {
    const journal = stored(file(row("1")));
    journal[0].date = "2026-02-01T10:00:00.789Z";
    const result = plan(csvService.generateCSVContent(journal), journal);
    expect(result.unchanged).toBe(1);
    expect(result.writes).toEqual([]);
  });

  it("replaces a stored open trade by default", () => {
    const result = plan(file(row("1", "Lost")), stored(file(row("1", "Open"))));
    expect(result.changes.map((c) => [c.choice, c.columns.includes("Status")])).toEqual([["replace", true]]);
    expect(result.writes.map((e) => e.status)).toEqual(["Lost"]);
  });

  it("keeps a stored finished trade by default and replaces it on request", () => {
    const journal = stored(file(row("1", "Won")));
    const text = file(row("1", "Lost"));
    const first = plan(text, journal);
    expect(first.changes[0].choice).toBe("keep");
    expect(first.writes).toEqual([]);

    const choices = emptyChoices();
    choices.changes.set(first.changes[0].key, { choice: "replace", seen: first.changes[0].fingerprint });
    expect(plan(text, journal, choices).writes.map((e) => e.status)).toEqual(["Lost"]);
  });

  it("drops a choice made for a trade that has changed since", () => {
    const text = file(row("1", "Lost"));
    const first = plan(text, stored(file(row("1", "Open"))));
    const choices = emptyChoices();
    choices.changes.set(first.changes[0].key, { choice: "replace", seen: first.changes[0].fingerprint });

    const result = plan(text, stored(file(row("1", "Won"))), choices);
    expect(result.changes[0].choice).toBe("keep");
    expect(result.writes).toEqual([]);
  });

  it("keeps the stored time to the millisecond when replacing", () => {
    const journal = stored(file(row("1", "Open")));
    journal[0].date = "2026-02-01T10:00:00.789Z";
    const result = plan(file(row("1", "Lost")), journal);
    expect(result.writes[0].date).toBe("2026-02-01T10:00:00.789Z");
  });

  it("matches a UUID in either case and keeps the stored spelling", () => {
    const uuid = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
    const journal = stored(file(row(uuid, "Open")));
    journal[0].id = uuid;
    const result = plan(file(row(uuid.toLowerCase(), "Lost")), journal);
    expect(result.added).toEqual([]);
    expect(result.writes.map((e) => e.id)).toEqual([uuid]);
  });

  it("maps an unknown status word for every row that has it", () => {
    const text = file(row("1", "WIN"), row("2", "win"));
    const first = plan(text, []);
    expect(first.unknownStatuses).toEqual([{ key: "win", word: "WIN", rows: 2 }]);
    expect(first.writes).toEqual([]);
    expect(first.skippedCount).toBe(2);

    const choices = emptyChoices();
    choices.status.set("win", "Won");
    const mapped = plan(text, [], choices);
    expect(mapped.writes.map((e) => e.status)).toEqual(["Won", "Won"]);
    expect(mapped.unknownStatuses).toEqual(first.unknownStatuses);
    expect(mapped.skippedCount).toBe(0);
  });

  it("does not offer to map an empty status", () => {
    expect(plan(file(row("1", "")), []).unknownStatuses).toEqual([]);
  });

  it("books neither of two differing rows with one ID unless told to", () => {
    const text = file(row("1", "Won", "50000"), row("1", "Won", "51000"));
    const first = plan(text, []);
    expect(first.conflicts.map((c) => [c.id, c.choice, c.rows.map((r) => r.row)])).toEqual([["1", "none", [2, 3]]]);
    expect(first.writes).toEqual([]);
    expect(first.skippedCount).toBe(2);

    const one = emptyChoices();
    one.conflicts.set("1", 3);
    expect(plan(text, [], one).writes.map((e) => [e.id, e.entryPrice?.toString()])).toEqual([["1", "51000"]]);
  });

  it("books both rows as separate trades with ids that repeat on a second import", () => {
    const text = file(row("1", "Won", "50000"), row("1", "Won", "51000"));
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const first = plan(text, [], choices);
    expect(first.writes).toHaveLength(2);
    expect(new Set(first.writes.map((e) => e.id)).size).toBe(2);
    expect(first.skippedCount).toBe(0);

    const again = plan(text, first.writes, choices);
    expect(again.writes).toEqual([]);
    expect(again.unchanged).toBe(2);
  });

  it("gives the plain ID to the row that matches the stored trade", () => {
    const journal = stored(file(row("1", "Won", "51000")));
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const result = plan(file(row("1", "Won", "50000"), row("1", "Won", "51000")), journal, choices);
    expect(result.unchanged).toBe(1);
    expect(result.added.map((e) => e.entryPrice?.toString())).toEqual(["50000"]);
    expect(result.changes).toEqual([]);
  });

  it("lists unreadable cells with their row and column", () => {
    const result = plan(file(row("1"), row("2", "Won", "abc")), []);
    expect(result.unreadable).toEqual([{ row: 3, column: "Einstieg", value: "abc" }]);
  });

  it("counts a stored trade whose skipped row only carries its long ID", () => {
    const long = "1234567890123456789";
    const journal = stored(file(row(long)));
    const result = plan(file(`${long},not-a-date,10:00:00,BTCUSDT,Long,Won,50000`), journal);
    expect(result.keptStored).toBe(1);
  });

  it("keeps money exact through a replace", () => {
    const journal = stored(file(row("1", "Open")));
    const result = plan(file(row("1", "Lost", "0.123456789012345678")), journal);
    expect(result.writes[0].entryPrice).toEqual(new Decimal("0.123456789012345678"));
  });
});
