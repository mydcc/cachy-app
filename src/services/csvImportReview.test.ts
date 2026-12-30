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
/** The plan after the trader chose to replace every listed trade. */
const forced = (text: string, journal: JournalEntry[]) => {
  const choices = emptyChoices();
  for (const c of plan(text, journal).changes) choices.changes.set(c.key, { choice: "replace", seen: c.fingerprint });
  return plan(text, journal, choices);
};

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
    const result = plan(file(row("1", "Open", "51000")), stored(file(row("1", "Open"))));
    expect(result.changes.map((c) => [c.choice, c.columns.includes("Einstieg")])).toEqual([["replace", true]]);
    expect(result.writes.map((e) => e.entryPrice?.toString())).toEqual(["51000"]);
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
    const result = forced(file(row("1", "Lost")), journal);
    expect(result.writes[0].date).toBe("2026-02-01T10:00:00.789Z");
  });

  it("matches a UUID in either case and keeps the stored spelling", () => {
    const uuid = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
    const journal = stored(file(row(uuid, "Open")));
    journal[0].id = uuid;
    const result = forced(file(row(uuid.toLowerCase(), "Lost")), journal);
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
    const result = forced(file(row("1", "Lost", "0.123456789012345678")), journal);
    expect(result.writes[0].entryPrice).toEqual(new Decimal("0.123456789012345678"));
  });
});

describe("CSV import review: what a replace may not destroy", () => {
  const openRow = (status: string) => file(row("1", status));

  it("keeps the stored trade when a choice no longer fits it, open or not", () => {
    const journal = stored(openRow("Open"));
    const text = openRow("Lost");
    const first = plan(text, journal);
    const choices = emptyChoices();
    choices.changes.set("1", { choice: "keep", seen: first.changes[0].fingerprint });
    journal[0].notes = "synced meanwhile";

    const result = plan(text, journal, choices);
    expect(result.changes[0].choice).toBe("keep");
    expect(result.writes).toEqual([]);
  });

  it("recognises the stored trade among rows that differ in status only", () => {
    const journal = stored(openRow("Lost"));
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const result = plan(file(row("1", "Won"), row("1", "Lost")), journal, choices);
    expect(result.unchanged).toBe(1);
    expect(result.added.map((e) => e.status)).toEqual(["Won"]);
    expect(result.changes).toEqual([]);
  });

  it("finds the same rows again in another order", () => {
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const first = plan(file(row("1", "Won"), row("1", "Lost")), [], choices);
    const again = plan(file(row("1", "Lost"), row("1", "Won")), first.writes, choices);
    expect(again.writes).toEqual([]);
    expect(again.unchanged).toBe(2);
  });

  it("does not offer all rows when it cannot tell which one is stored", () => {
    const journal = stored(openRow("Open"));
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const result = plan(file(row("1", "Won"), row("1", "Lost")), journal, choices);
    expect(result.conflicts[0].allAllowed).toBe(false);
    expect(result.writes).toEqual([]);
    expect(result.skippedCount).toBe(2);
  });

  it("does not bring back a trade deleted under the dialog", () => {
    const choices = emptyChoices();
    choices.known.add("1");
    const result = plan(openRow("Lost"), [], choices);
    expect(result.writes).toEqual([]);
    expect(result.vanished).toBe(1);
  });

  it("keeps what a CSV cannot hold", () => {
    const journal = stored(file(`1,2026-02-01,10:00:00,BTCUSDT,Long,Open,50000`));
    Object.assign(journal[0], { feeMode: "taker_maker", calculatedTpDetails: [{ kept: true }] });
    const [written] = forced(openRow("Lost"), journal).writes;
    expect(written).toMatchObject({ status: "Lost", feeMode: "taker_maker", calculatedTpDetails: [{ kept: true }] });
  });

  it("keeps every field the file has no column for", () => {
    const journal = stored(openRow("Open"));
    Object.assign(journal[0], {
      notes: "mine",
      tags: ["a"],
      leverage: new Decimal(10),
      isPaper: true,
      accountId: "acc",
    });
    const [written] = forced(openRow("Lost"), journal).writes;
    expect(written).toMatchObject({ notes: "mine", tags: ["a"], isPaper: true, accountId: "acc" });
    expect(written.leverage?.toString()).toBe("10");
  });

  it("keeps the close day and the missing-result mark the file does not settle", () => {
    const header = `${HEADER},Exit Date,Unresolved Since`;
    const journal = stored(openRow("Open"));
    Object.assign(journal[0], { unresolvedSince: "2026-02-02T00:00:00.000Z" });
    const blank = [header, `${row("1", "Open", "51000")},,`].join("\n");
    expect(plan(blank, journal).writes[0].unresolvedSince).toBe("2026-02-02T00:00:00.000Z");

    const closed = stored(openRow("Lost"));
    closed[0].exitDate = "2026-02-03T00:00:00.000Z";
    const text = [header, `${row("1", "Lost", "51000")},,`].join("\n");
    const choices = emptyChoices();
    const first = plan(text, closed);
    choices.changes.set("1", { choice: "replace", seen: first.changes[0].fingerprint });
    expect(plan(text, closed, choices).writes[0].exitDate).toBe("2026-02-03T00:00:00.000Z");
  });

  it("asks for the result when a status alone closes a synced position", () => {
    const journal = stored(openRow("Open"));
    Object.assign(journal[0], { resultIsNet: true, totalNetProfit: new Decimal(7) });
    const result = plan(file(row("1", "Lost", "51000")), journal);
    expect(result.writes[0].status).toBe("Open");
    expect(result.writes[0].unresolvedSince).toEqual(expect.any(String));
    expect(result.changes[0].incoming.status).toBe("Open");
  });

  it("refuses two writes under one ID", () => {
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const split = plan(file(row("1", "Won"), row("1", "Lost")), [], choices).writes[1].id;
    const result = plan(file(row("1", "Won"), row("1", "Lost"), row(String(split), "Won", "9")), [], choices);
    expect(result.collision).toBe(true);
  });

  it("names a repeated row as repeated and only the columns that were left out", () => {
    const result = plan(file(row("1"), row("1")), []);
    expect(result.unreadable).toEqual([{ row: 3, column: "ID", value: "1", duplicate: true }]);
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const resolved = plan(file(row("1", "Won"), row("1", "Lost"), row("2", "Won", "abc")), [], choices);
    expect(resolved.skippedColumns).toEqual(["Einstieg"]);
  });
});

describe("CSV import review: an old figure is no result", () => {
  it("does not take the unrealised amount when only the status changes", () => {
    const journal = stored(file(row("1", "Open")));
    Object.assign(journal[0], { resultIsNet: true, totalNetProfit: new Decimal(7) });
    const text = csvService.generateCSVContent(journal).replace(",Open,", ",Lost,");
    const [written] = plan(text, journal).writes;
    expect(written.status).toBe("Open");
    expect(written.unresolvedSince).toEqual(expect.any(String));
  });
});

describe("CSV import review: an empty cell states nothing", () => {
  const wide = `${HEADER},Trade ID,Gesamt Netto-Gewinn,Hebel,Stop Loss,Is Paper,Account ID,TP1 Preis,TP1 %,Unresolved Since`;
  const sheet = (status: string, cells = ",,,,,,,,", entry = "50000") =>
    [wide, `${row("1", status, entry)},${cells}`].join("\n");
  const linked = (status = "Open") => {
    const journal = stored(sheet(status, "918273645,-50,20,48000,true,acc-9,60000,100,"));
    Object.assign(journal[0], { calculatedTpDetails: [{ kept: true }] });
    return journal;
  };
  const replaced = (text: string, journal: JournalEntry[]) => {
    const choices = emptyChoices();
    choices.changes.set("1", { choice: "replace", seen: plan(text, journal).changes[0].fingerprint });
    return plan(text, journal, choices).writes[0];
  };

  it("keeps the venue link, the amounts, the flags and the targets", () => {
    const written = replaced(sheet("Open", ",,,,,,,,", "51000"), linked());
    expect(written).toMatchObject({ tradeId: "918273645", isPaper: true, accountId: "acc-9" });
    expect([written.totalNetProfit, written.leverage, written.stopLossPrice].map(String)).toEqual(["-50", "20", "48000"]);
    expect(written.targets).toHaveLength(1);
    expect(written.calculatedTpDetails).toEqual([]);
  });

  it("does not close a synced position at zero", () => {
    const journal = linked();
    Object.assign(journal[0], { resultIsNet: true });
    const written = replaced(sheet("Closed"), journal);
    expect(written.status).toBe("Open");
    expect(written.totalNetProfit?.toString()).toBe("-50");
    expect(written.exitDate).toBeUndefined();
  });

  it("keeps the targets when only half of a pair is stated", () => {
    expect(replaced(sheet("Open", ",,,,,,70000,,", "51000"), linked()).targets).toHaveLength(1);
  });

  it("does not move the day a result has been missing since", () => {
    const journal = linked();
    Object.assign(journal[0], { unresolvedSince: "2026-02-02T00:00:00.000Z" });
    const written = replaced(sheet("Open", ",,,,,,,,2026-02-09T00:00:00.000Z", "51000"), journal);
    expect(written.unresolvedSince).toBe("2026-02-02T00:00:00.000Z");
  });

  it("drops the mark once the file states a finished result", () => {
    const journal = linked();
    Object.assign(journal[0], { resultIsNet: true, unresolvedSince: "2026-02-02T00:00:00.000Z" });
    const written = replaced(sheet("Lost", ",-80,,,,,,,"), journal);
    expect([written.status, written.unresolvedSince]).toEqual(["Lost", undefined]);
  });

  it("keeps the mark a file states for a result it does not give", () => {
    const journal = linked();
    Object.assign(journal[0], { resultIsNet: true });
    const written = replaced(sheet("Lost", ",,,,,,,,2026-02-05T00:00:00.000Z"), journal);
    expect(written.unresolvedSince).toBe("2026-02-05T00:00:00.000Z");
  });

  it("does not preselect replacing when the file names another instrument", () => {
    const result = plan(file(row("1", "Open", "3000", "ETHUSDT")), stored(file(row("1", "Open"))));
    expect(result.changes[0].choice).toBe("keep");
  });

  it("drops a choice when the row it was made for changes", () => {
    const journal = stored(file(row("1", "Open")));
    const choices = emptyChoices();
    choices.changes.set("1", { choice: "replace", seen: plan(file(row("1", "Lost")), journal).changes[0].fingerprint });
    expect(plan(file(row("1", "Won")), journal, choices).changes[0].choice).toBe("keep");
  });
});

describe("CSV import review: closing a trade without guessing", () => {
  const head = `${HEADER},Exit Date,Gesamt Netto-Gewinn,Result In Close Row,Result Is Net,TP1 Preis,TP1 %,TP2 Preis,TP2 %`;
  const sheet = (status: string, cells = ",,,,,,,") => [head, `${row("1", status)},${cells}`].join("\n");
  const full = "2026-02-02T00:00:00.000Z,-80,,,,,,";

  it.each([
    ["no close day", ",-80,,,,,,", "noCloseDay"],
    ["no amount", "2026-02-02T00:00:00.000Z,,,,,,,", "noResult"],
  ])("does not preselect a close with %s", (_, cells, note) => {
    const result = plan(sheet("Lost", cells), stored(sheet("Open")));
    expect(result.changes[0]).toMatchObject({ choice: "keep", missing: [note] });
  });

  it("preselects a close the file states in full", () => {
    const result = plan(sheet("Lost", full), stored(sheet("Open")));
    expect(result.changes[0]).toMatchObject({ choice: "replace", missing: [] });
  });

  it("adds no close day to a finished trade that has none", () => {
    const journal = stored(sheet("Won"));
    delete journal[0].exitDate;
    const text = [`${head},Notizen`, `${row("1", "Won")},,,,,,,,,edited`].join("\n");
    expect(plan(text, journal).changes[0].incoming.exitDate).toBeUndefined();
  });

  it("clears a result flag the file states as false", () => {
    const journal = stored(sheet("Closed", "2026-02-02T00:00:00.000Z,0,true,true,,,,"));
    const written = plan(sheet("Closed", "2026-02-02T00:00:00.000Z,250,false,false,,,,"), journal).changes[0].incoming;
    expect([written.resultInCloseRow, written.resultIsNet]).toEqual([undefined, undefined]);
  });

  it.each([
    ["only the second target", ",,,,,,66000,50"],
    ["only the first of two", ",,,,61000,50,,"],
  ])("keeps both targets when the file states %s", (_, cells) => {
    const journal = stored(sheet("Open", ",,,,60000,50,65000,50"));
    const [change] = plan(sheet("Lost", cells), journal).changes;
    expect(change.incoming.targets.map((t) => String(t.price))).toEqual(["60000", "65000"]);
  });

  it("does not preselect a new entry price that would keep the old targets", () => {
    const journal = stored(sheet("Open", ",,,,60000,50,65000,50"));
    const [change] = plan(file(row("1", "Open", "62000")), journal).changes;
    expect(change).toMatchObject({ choice: "keep", missing: ["oldTargets"] });
  });
});

describe("CSV import review: rows that did not reach the journal (FEAT-1079)", () => {
  const head = `${HEADER},Exit Date,Is Paper`;
  const sheet = (...rows: string[]) => [head, ...rows].join("\n");

  it("lists an unreadable row and an unassigned status with what they say", () => {
    const { unresolved } = plan(
      sheet(`${row("1", "Lost", "abc")},2026-02-02T00:00:00.000Z,`, `${row("2", "WIN")},,`, `${row("3", "Open", "abc")},,`),
      [],
    );
    expect(unresolved.map((r) => [r.row, r.column, r.open, r.exitAt])).toEqual([
      [2, "Einstieg", false, "2026-02-02T00:00:00.000Z"],
      [3, "Status", false, undefined],
      [4, "Einstieg", true, undefined],
    ]);
  });

  it("leaves out paper rows, repeated rows and rows the trader decided on", () => {
    const text = sheet(
      `${row("1", "Lost", "abc")},,true`,
      `${row("2", "Won")},,`,
      `${row("2", "Won")},,`,
      `${row("3", "Won")},,`,
      `${row("3", "Lost")},,`,
    );
    expect(plan(text, []).unresolved.map((r) => r.row)).toEqual([5, 6]);

    const choices = emptyChoices();
    choices.conflicts.set("3", 6);
    expect(plan(text, [], choices).unresolved).toEqual([]);
  });

  it("settles the lines of the trades it books", () => {
    const result = plan(sheet(`${row("1", "Won")},,`, `${row("2", "Won", "abc")},,`), []);
    expect(result.settles.map((r) => r.id)).toEqual(["1"]);
    expect(result.settles[0].key).not.toBe(result.unresolved[0].key);
  });

  it("takes no close date from a cell that says it is unreadable", () => {
    const { unresolved } = plan(sheet(`${row("1", "Lost", "abc")},unreadable:1970-01-01T00:00:00.000Z,`), []);
    expect(unresolved[0].exitAt).toBeUndefined();
  });

  it("holds a close that was neither chosen nor preselected", () => {
    const journal = stored(sheet(`${row("1", "Open")},,`));
    const text = sheet(`${row("1", "Lost")},,`);
    const result = plan(text, journal);
    expect(result.unresolved.map((r) => r.id)).toEqual(["1"]);
    expect(result.settles).toEqual([]);

    const choices = emptyChoices();
    choices.changes.set("1", { choice: "keep", seen: result.changes[0].fingerprint });
    expect(plan(text, journal, choices).unresolved).toEqual([]);
    expect(plan(text, journal, choices).settles).toEqual([]);
  });

  it("settles no row whose trade was deleted during the review", () => {
    const choices = emptyChoices();
    choices.known.add("1");
    expect(plan(sheet(`${row("1", "Won")},,`), [], choices).settles).toEqual([]);
  });

  it("holds every row of a shared ID whose picked row is not booked", () => {
    const journal = stored(sheet(`${row("7", "Open")},,`));
    const choices = emptyChoices();
    choices.conflicts.set("7", 2);
    const result = plan(sheet(`${row("7", "Won")},,`, `${row("7", "Lost")},,`), journal, choices);
    expect(result.writes).toEqual([]);
    expect(result.unresolved.map((r) => r.row)).toEqual([2, 3]);
  });

  it.each([
    ["Open", [3]],
    ["Closed", []],
  ])("holds the other rows of a shared ID while the picked trade is %s", (picked, rows) => {
    const choices = emptyChoices();
    choices.conflicts.set("7", 2);
    const result = plan(sheet(`${row("7", picked)},,`, `${row("7", "Lost")},,`), [], choices);
    expect(result.unresolved.map((r) => r.row)).toEqual(rows);
  });
});

describe("BUG-1086 — a colliding import holds what it would have booked", () => {
  it("lists every row of the file as unresolved and settles none", () => {
    const choices = emptyChoices();
    choices.conflicts.set("1", "all");
    const split = plan(file(row("1", "Won"), row("1", "Lost")), [], choices).writes[1].id;
    const result = plan(file(row("1", "Won"), row("1", "Lost"), row(String(split), "Won", "9"), row("7", "Lost")), [], choices);
    expect(result.collision).toBe(true);
    expect(result.unresolved.map((r) => r.row).sort()).toEqual([2, 3, 4, 5]);
    expect(result.settles).toEqual([]);
  });
});
