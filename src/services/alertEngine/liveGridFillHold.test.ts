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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";

import { CONSTANTS } from "../../lib/constants";
import { setGridJournalPort } from "./gridBookBus";
import { gridJournalHold } from "./liveGridFillHold";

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

    expect(gridJournalHold("g-1")).toBe("unreadable");
  });
});
