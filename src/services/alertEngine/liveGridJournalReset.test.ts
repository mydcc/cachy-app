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

import { CONSTANTS } from "../../lib/constants";
import { setGridJournalPort } from "./gridBookBus";
import {
  discardHeldGridFill,
  fillMarksStore,
  gridJournalHold,
  heldGridFills,
  releaseHeldGridFill,
  resetUnreadableJournal,
  unreadableJournal,
} from "./liveGridFillHold";
import { createLiveFillBook } from "./liveGridVenue";

/** ADR-0032 — an unreadable journal is saved before it is replaced, on the trader's word. */

const JOURNAL = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
const MARKS = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY;
const COPY = CONSTANTS.LOCAL_STORAGE_JOURNAL_COPY_PREFIX;
const BROKEN = "{not json";

const fillOf = (gridId: string, orderId: string) => ({
  gridId,
  slotIndex: 0,
  leg: "open",
  orderId,
  qty: "0.01",
  price: "40000",
  at: 1,
  cumulative: "0.01",
});
const mark = (gridId: string, orderId: string) => ({
  cum: "0.01",
  notional: "400",
  fee: "0",
  feeThrough: "0",
  queued: [fillOf(gridId, orderId)],
});
const storeMarks = () =>
  localStorage.setItem(MARKS, JSON.stringify({ "o-1": mark("g-1", "o-1"), "o-2": mark("g-2", "o-2") }));
const copies = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "")
    .filter((key) => key.startsWith(COPY))
    .map((key) => localStorage.getItem(key));
const marksOnDevice = () => JSON.parse(localStorage.getItem(MARKS) ?? "{}") as Record<string, { queued: unknown[] }>;

describe("ADR-0032 — resetting an unreadable journal", () => {
  beforeEach(() => {
    localStorage.clear();
    storeMarks();
    localStorage.setItem(JOURNAL, BROKEN);
  });
  afterEach(() => setGridJournalPort(null));

  it.each([BROKEN, "7", '{"a":1}'])("shows the journal text %s as it is stored", (raw) => {
    localStorage.setItem(JOURNAL, raw);

    expect(unreadableJournal()).toBe(raw);
  });

  it("shows nothing for a journal that reads, or none at all", () => {
    localStorage.setItem(JOURNAL, "[]");
    expect(unreadableJournal()).toBeNull();
    localStorage.removeItem(JOURNAL);
    expect(unreadableJournal()).toBeNull();
  });

  it("keeps the text on the device and writes an empty journal only on the shown text", () => {
    expect(resetUnreadableJournal(BROKEN, true)).toBe(true);

    expect(localStorage.getItem(JOURNAL)).toBe("[]");
    expect(copies()).toEqual([BROKEN]);
  });

  it("replaces nothing while the text changed since it was shown", () => {
    localStorage.setItem(JOURNAL, "{another");

    expect(resetUnreadableJournal(BROKEN, true)).toBe(false);

    expect(localStorage.getItem(JOURNAL)).toBe("{another");
    expect(heldGridFills("g-1")).toEqual([]);
  });

  it("replaces nothing while a grid may still trade", () => {
    expect(resetUnreadableJournal(BROKEN, false)).toBe(false);

    expect(localStorage.getItem(JOURNAL)).toBe(BROKEN);
    expect(copies()).toEqual([]);
  });

  it("replaces nothing when the text cannot be kept first", () => {
    const real = localStorage.setItem.bind(localStorage);
    const spy = vi.spyOn(localStorage, "setItem").mockImplementation((key: string, value: string) => {
      if (key.startsWith(COPY)) throw new Error("quota");
      real(key, value);
    });
    try {
      expect(resetUnreadableJournal(BROKEN, true)).toBe(false);
    } finally {
      spy.mockRestore();
    }

    expect(localStorage.getItem(JOURNAL)).toBe(BROKEN);
    expect(heldGridFills("g-1")).toEqual([]);
  });

  it("books nothing: every fill still stored waits for the trader's answer", () => {
    resetUnreadableJournal(BROKEN, true);

    expect(gridJournalHold("g-1")).toBe("decision");
    expect(gridJournalHold("g-2")).toBe("decision");
    expect(heldGridFills("g-1").map((held) => held.id)).toEqual(["live:o-1:0.01"]);
    expect(marksOnDevice()["o-1"].queued).toHaveLength(1);
  });

  it("keeps a held fill away from the engine, and from placing, until it is answered", () => {
    resetUnreadableJournal(BROKEN, true);
    const book = createLiveFillBook(fillMarksStore(localStorage));

    expect(book.drain("g-1")).toEqual([]);
    expect(book.hasQueued("g-1")).toBe(false);
    expect(book.unreadableFor("g-1")).toBe(true);
  });

  it("hands a fill to the engine once the trader chose to journal it", () => {
    resetUnreadableJournal(BROKEN, true);

    expect(releaseHeldGridFill("g-1", "live:o-1:0.01")).toBe(true);

    const book = createLiveFillBook(fillMarksStore(localStorage));
    expect(book.drain("g-1").map((fill) => fill.orderId)).toEqual(["o-1"]);
    expect(book.unreadableFor("g-1")).toBe(false);
    expect(gridJournalHold("g-1")).toBe("waiting");
    expect(gridJournalHold("g-2")).toBe("decision");
  });

  it("drops a fill only when the trader chose to discard it, and only that one", () => {
    resetUnreadableJournal(BROKEN, true);

    expect(discardHeldGridFill("g-1", "live:o-1:0.01")).toBe(true);

    expect(gridJournalHold("g-1")).toBeNull();
    expect(marksOnDevice()["o-1"].queued).toHaveLength(0);
    expect(marksOnDevice()["o-2"].queued).toHaveLength(1);
    expect(gridJournalHold("g-2")).toBe("decision");
  });

  it("answers for no fill that is not held for that grid", () => {
    resetUnreadableJournal(BROKEN, true);

    expect(releaseHeldGridFill("g-1", "live:o-2:0.01")).toBe(false);
    expect(discardHeldGridFill("g-1", "live:o-2:0.01")).toBe(false);
    expect(marksOnDevice()["o-2"].queued).toHaveLength(1);
  });

  it("holds nothing for a fill that arrives after the reset", () => {
    resetUnreadableJournal(BROKEN, true);
    localStorage.setItem(
      MARKS,
      JSON.stringify({ ...marksOnDevice(), "o-3": mark("g-3", "o-3") }),
    );

    expect(gridJournalHold("g-3")).toBe("waiting");
  });
});
