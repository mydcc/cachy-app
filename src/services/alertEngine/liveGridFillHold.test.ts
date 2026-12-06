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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

import { CONSTANTS } from "../../lib/constants";
import { setGridJournalPort } from "./gridBookBus";
import { discardUnreadableGridFills, fillMarksStore, gridJournalHold, unreadableGridFills } from "./liveGridFillHold";
import { createLiveFillBook } from "./liveGridVenue";
import { createLiveVenueBook } from "./liveVenueBook";

const fill = {
  gridId: "g-1",
  slotIndex: 0,
  leg: "open",
  orderId: "o-1",
  qty: "0.01",
  price: "40000",
  at: 1,
  cumulative: "0.01",
};

const storeMarks = (queued: unknown[]) =>
  localStorage.setItem(
    CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
    JSON.stringify({ "o-1": { cum: "0.01", notional: "400", fee: "0", feeThrough: "0", queued } }),
  );
const storeJournal = (ids: string[]) =>
  localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(ids.map((id) => ({ id }))));
const inMemory = () =>
  setGridJournalPort({
    queued: (gridId) =>
      gridId === "g-1"
        ? [{ ...fill, leg: "open", qty: new Decimal("0.01"), price: new Decimal("40000"), cumulative: new Decimal("0.01") }]
        : [],
    journalOrphaned: () => undefined,
  });

describe("BUG-0887 — whether a grid still owes the journal a fill", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => setGridJournalPort(null));

  it("reads the stored fills without any live engine", () => {
    storeMarks([fill]);

    expect(gridJournalHold("g-1")).toBe("waiting");
    expect(gridJournalHold("g-2")).toBeNull();
  });

  it("counts a fill only this page remembers", () => {
    inMemory();

    expect(gridJournalHold("g-1")).toBe("waiting");
  });

  it("releases a fill the stored journal holds, whatever a stale copy says", () => {
    storeMarks([fill]);
    inMemory();
    storeJournal(["live:o-1:0.01"]);

    expect(gridJournalHold("g-1")).toBeNull();
  });

  it.each(["{not json", "[]", "7"])("holds every grid while the stored fills read %s", (raw) => {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY, raw);

    expect(gridJournalHold("g-1")).toBe("unreadable");
  });

  it("holds the grid of a stored fill it cannot read, and only that one", () => {
    storeMarks([{ ...fill, qty: "garbage" }]);

    expect(gridJournalHold("g-1")).toBe("unreadable");
    expect(gridJournalHold("g-2")).toBeNull();
  });

  it("holds a waiting fill while the stored journal cannot be read", () => {
    storeMarks([fill]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, "{not json");

    expect(gridJournalHold("g-1")).toBe("journal-unreadable");
    expect(unreadableGridFills("g-1")).toBe("");
  });
});

describe("BUG-0889 — unreadable fills go only on the trader's word", () => {
  beforeEach(() => localStorage.clear());

  const key = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY;
  const garbled = { ...fill, orderId: "o-bad", qty: "garbage" };
  /** The engine books the next fill and rewrites its store. */
  const nextFill = () =>
    createLiveFillBook(fillMarksStore(localStorage)).apply({
      clientId: "grid:g-2:s0:open",
      orderId: "o-2",
      side: "BUY",
      filledQty: "0.01",
      avgPrice: "40000",
      at: 2,
    });

  it.each([
    ["an unparsable store", () => localStorage.setItem(key, "{not json"), "unreadable"],
    ["an unreadable entry", () => storeMarks([garbled]), "waiting"],
    ["an unreadable mark", () => localStorage.setItem(key, JSON.stringify({ "o-1": { cum: "x", queued: [fill] } })), "waiting"],
    [
      "a queue that is no list",
      () => localStorage.setItem(key, JSON.stringify({ "o-1": { cum: "1", notional: "1", fee: "0", feeThrough: "0", queued: 7 } })),
      "unreadable",
    ],
    // Damage that names no grid holds every grid, also the one that just filled.
  ] as const)("keeps %s through the engine's next write", (_name, arrange, other) => {
    arrange();

    nextFill();

    expect(gridJournalHold("g-1")).toBe("unreadable");
    expect(gridJournalHold("g-2")).toBe(other);
  });

  it("writes nothing over a damaged store it cannot set aside", () => {
    localStorage.setItem(key, "{not json");
    const full = {
      length: 0,
      key: () => null,
      getItem: (name: string) => localStorage.getItem(name),
      setItem: (name: string, value: string) => {
        if (name !== key) throw new Error("quota");
        localStorage.setItem(name, value);
      },
    } as unknown as Storage;

    expect(() => fillMarksStore(full).write({})).toThrow("quota");

    expect(localStorage.getItem(key)).toBe("{not json");
  });

  /** The venue reports order `o-1` filled up to 0.02. */
  const reportOrder = () =>
    createLiveFillBook(fillMarksStore(localStorage)).apply({
      clientId: "grid:g-1:s0:open",
      orderId: "o-1",
      side: "BUY",
      filledQty: "0.02",
      avgPrice: "40000",
      at: 3,
    });
  const lostMark = { cum: "x", notional: "0", fee: "0", feeThrough: "0" };

  it("never books anew an order whose mark cannot be read, after a reload either", () => {
    localStorage.setItem(key, JSON.stringify({ "o-1": lostMark }));
    nextFill();

    expect(gridJournalHold("g-1")).toBe("unreadable");
    expect(reportOrder()).toEqual({ kind: "unreadable" });
    expect(reportOrder()).toEqual({ kind: "unreadable" });
    expect(unreadableGridFills("g-1")).toContain("o-1");
  });

  it("does not bring a discarded mark back with the engine's next write", () => {
    localStorage.setItem(key, JSON.stringify({ "o-1": lostMark }));
    const book = createLiveFillBook(fillMarksStore(localStorage));

    expect(discardUnreadableGridFills("g-1", unreadableGridFills("g-1"))).toBe(true);
    book.apply({ clientId: "grid:g-2:s0:open", orderId: "o-2", side: "BUY", filledQty: "0.01", avgPrice: "40000", at: 2 });

    expect(gridJournalHold("g-1")).toBeNull();
  });

  const pendingOrder = {
    orderId: "o-1",
    clientId: "grid:g-1:s0:open",
    symbol: "BTCUSDT",
    side: "BUY",
    qty: "0.04",
    price: "40000",
    filledQty: "0.02",
    status: "PARTIALLY_FILLED",
  };

  it("halts only the grid of an order it cannot book, not the whole book", () => {
    localStorage.setItem(key, JSON.stringify({ "o-1": lostMark }));
    const venue = createLiveVenueBook(() => 1, fillMarksStore(localStorage));

    venue.applySnapshot({ orders: [pendingOrder], positions: [] });

    expect(venue.needsReconcile()).toBe(false);
    expect(venue.fillsUnreadable("g-1")).toBe(true);
    expect(venue.fillsUnreadable("g-2")).toBe(false);
  });

  it("halts the grid a stored fill of an unreadable mark names, before any report", () => {
    localStorage.setItem(key, JSON.stringify({ "o-1": { ...lostMark, queued: [fill] } }));

    expect(createLiveFillBook(fillMarksStore(localStorage)).unreadableFor("g-1")).toBe(true);
  });

  it("releases the grid in the running book once the mark is discarded", () => {
    localStorage.setItem(key, JSON.stringify({ "o-1": { ...lostMark, queued: [fill] } }));
    const book = createLiveFillBook(fillMarksStore(localStorage));

    expect(discardUnreadableGridFills("g-1", unreadableGridFills("g-1"))).toBe(true);

    expect(book.unreadableFor("g-1")).toBe(false);
    expect(
      book.apply({ clientId: "grid:g-1:s0:open", orderId: "o-1", side: "BUY", filledQty: "0.02", avgPrice: "40000", at: 3 }).kind,
    ).toBe("fill");
  });

  it("halts the grid of one unreadable fill in a readable mark, across writes and reloads, until discarded", () => {
    const { cumulative: _none, ...nameless } = fill;
    storeMarks([nameless]);
    const boot = () => createLiveFillBook(fillMarksStore(localStorage));
    const book = boot();
    expect(book.unreadableFor("g-1")).toBe(true);
    expect(book.unreadableFor("g-2")).toBe(false);

    nextFill();

    expect(boot().unreadableFor("g-1")).toBe(true);
    expect(discardUnreadableGridFills("g-1", unreadableGridFills("g-1"))).toBe(true);
    expect(book.unreadableFor("g-1")).toBe(false);
    expect(boot().unreadableFor("g-1")).toBe(false);
  });

  it("halts every grid while a whole stored text cannot be read: any order may be in it", () => {
    localStorage.setItem(key, "{not json");
    const book = createLiveFillBook(fillMarksStore(localStorage));
    expect(book.unreadableFor("g-1")).toBe(true);

    nextFill();

    expect(createLiveFillBook(fillMarksStore(localStorage)).unreadableFor("g-3")).toBe(true);
    expect(discardUnreadableGridFills("g-1", unreadableGridFills("g-1"))).toBe(true);
    expect(book.unreadableFor("g-3")).toBe(false);
  });

  it("shows a stored fill nothing could ever match in the journal", () => {
    const { cumulative: _none, ...nameless } = fill;
    storeMarks([nameless]);

    expect(gridJournalHold("g-1")).toBe("unreadable");
    expect(discardUnreadableGridFills("g-1", unreadableGridFills("g-1"))).toBe(true);
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("sets aside only what the write would lose, never a readable fill", () => {
    storeMarks([garbled, { ...fill, orderId: "o-kept" }]);

    nextFill();
    nextFill();

    const aside = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "").filter((name) =>
      name.startsWith(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_DAMAGE_PREFIX),
    );
    expect(aside).toHaveLength(1);
    expect(localStorage.getItem(aside[0])).toContain("o-bad");
    expect(localStorage.getItem(aside[0])).not.toContain("o-kept");
  });

  it("offers the discard although the journal cannot be read", () => {
    storeMarks([garbled]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, "{not json");

    expect(gridJournalHold("g-1")).toBe("unreadable");
    expect(discardUnreadableGridFills("g-1", unreadableGridFills("g-1"))).toBe(true);
    expect(gridJournalHold("g-1")).toBeNull();
  });

  it("answers, rather than throws, while the storage cannot be read", () => {
    const blocked = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      expect(gridJournalHold("g-1")).toBe("unreadable");
      expect(unreadableGridFills("g-1")).toBe("");
    } finally {
      blocked.mockRestore();
    }
  });

  it("discards what was shown, and no fill that can still be read", () => {
    storeMarks([garbled, fill, { ...garbled, gridId: "g-3" }]);
    const shown = unreadableGridFills("g-1");
    expect(shown).toContain("o-bad");

    expect(discardUnreadableGridFills("g-1", shown)).toBe(true);

    expect(gridJournalHold("g-1")).toBe("waiting");
    expect(gridJournalHold("g-3")).toBe("unreadable");
  });

  it("discards the copy kept of an unparsable store", () => {
    localStorage.setItem(key, "{not json");
    nextFill();
    expect(gridJournalHold("g-2")).toBe("unreadable");
    const shown = unreadableGridFills("g-1");
    expect(shown).toContain("{not json");

    expect(discardUnreadableGridFills("g-1", shown)).toBe(true);

    expect(gridJournalHold("g-1")).toBeNull();
    expect(gridJournalHold("g-2")).toBe("waiting");
  });

  it("discards nothing the trader was not shown", () => {
    storeMarks([garbled]);
    const shown = unreadableGridFills("g-1");
    storeMarks([garbled, { ...garbled, orderId: "o-later" }]);

    expect(discardUnreadableGridFills("g-1", shown)).toBe(false);

    expect(unreadableGridFills("g-1")).toContain("o-later");
  });
});
