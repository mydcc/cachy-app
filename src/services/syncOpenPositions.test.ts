/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */


import { Decimal } from "decimal.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEntry } from "../stores/types";
import {
    bookedInGrid,
    closedElsewhere,
    closeOpenEntry,
    gridBookedResult,
    holdsFiguresOf,
    markFor,
    readClosedPositions,
    venueResult,
    withoutResult,
} from "./syncOpenPositions";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const entry = (tradeId: string, over: Partial<JournalEntry> = {}) =>
  ({ id: `e-${tradeId}`, tradeId, symbol: "BTCUSDT", accountId: "a-1", status: "Open", date: "2026-12-26T10:00:00.000Z", ...over }) as JournalEntry;

const stopNote = (stop: string) => `Stop before close: ${stop}`;

describe("readClosedPositions — bounded reads (BUG-1047)", () => {
  let limits: number[];
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    limits = [];
    // Node's own timer behind `AbortSignal.timeout` is not a fake one.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      limits.push(ms);
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("timeout")), ms);
      return controller.signal;
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Each read answers after `ms`, or fails when its signal ends it first. */
  async function run(ids: string[], ms: number) {
    const starts: Array<[string, number]> = [];
    const read = (id: string, signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        starts.push([id, Date.now() - NOW]);
        setTimeout(() => resolve(id), ms);
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    const result = readClosedPositions(ids.map((id) => entry(id)), read, { current: () => true, progress: () => {} });
    await vi.runAllTimersAsync();
    return { ...(await result), starts, took: Math.max(...starts.map(([, at], i) => at + Math.min(ms, limits[i]))) };
  }

  it("leaves a pause between two reads", async () => {
    const { starts, complete } = await run(["A", "B", "C"], 0);
    expect(starts).toEqual([["A", 0], ["B", 150], ["C", 300]]);
    expect(complete).toBe(true);
  });

  it("gives up on a read after ten seconds, and on all after three", async () => {
    const { closed, complete, starts } = await run(["A", "B", "C", "D"], 3_600_000);
    expect(limits).toEqual([10_000, 10_000, 10_000]);
    expect(starts).toHaveLength(3);
    expect({ closed, complete }).toEqual({ closed: [], complete: false });
  });

  it("takes a minute at most, also when the last read is still running", async () => {
    const { closed, complete, took } = await run(["A", "B", "C", "D", "E", "F", "G"], 9_500);
    expect(closed).toHaveLength(6);
    expect(complete).toBe(false);
    expect(took).toBe(60_000);
  });

  it("asks once for a position two entries hold", async () => {
    const { starts } = await run(["A", "A", "A", "B"], 3_600_000);
    expect(starts.map(([id]) => id)).toEqual(["A", "B"]);
  });
});

describe("bookedInGrid — a result the grid books itself (BUG-1047)", () => {
  const marked = entry("POS-1", { unresolvedSince: "2026-12-26T11:00:00.000Z" });
  const row = (over: Partial<JournalEntry> = {}) =>
    entry("", { id: "g", tradeId: undefined, origin: "bot", isPaper: false, entryDate: "2026-12-26T10:30:00.000Z", ...over });
  const byId = { venuePositionId: "POS-1" };
  const close = { status: "Lost", exitOrigin: "bot", totalNetProfit: new Decimal(-20), exitDate: "2026-12-26T10:50:00.000Z" } as const;

  it.each<[string, "yes" | "maybe" | "no", Array<Partial<JournalEntry>>]>([
    ["its position, still open", "yes", [byId]],
    ["its result, until a sync has compared it", "maybe", [{ ...byId, status: "Closed", resultInCloseRow: true }, { ...byId, ...close }]],
    ["a part of its result, the rest still open", "yes", [{ ...byId, ...close }, byId]],
    ["its opening closed by hand, without a result", "no", [{ ...byId, status: "Closed" }]],
    ["another position", "no", [{ venuePositionId: "POS-2" }, { ...close, venuePositionId: "POS-2" }]],
    ["an open row of the symbol in its lifetime, without an id", "yes", [{}]],
    ["a result of the symbol in its lifetime, without an id", "maybe", [close]],
    ["the same from an export without the exit origin", "maybe", [{ ...close, exitOrigin: undefined }]],
    ["a result of the symbol written differently", "maybe", [{ ...close, symbol: "btcusdt" }]],
    ["a trade from before", "no", [{ ...close, entryDate: "2026-12-26T09:00:00.000Z", exitDate: "2026-12-26T09:30:00.000Z" }]],
    ["a trade that only ended as it opened", "no", [{ ...close, entryDate: "2026-12-26T09:00:00.000Z", exitDate: "2026-12-26T10:00:02.000Z" }]],
    ["a close as it opened, the opening unknown", "maybe", [{ ...close, entryDate: "2026-12-26T10:00:02.000Z", exitDate: "2026-12-26T10:00:02.000Z" }]],
    ["a close seconds after the mark, the opening unknown", "maybe", [{ ...close, entryDate: undefined, date: "2026-12-26T11:00:03.000Z", exitDate: "2026-12-26T11:00:03.000Z" }]],
    ["a close later after the mark, the opening unknown", "no", [{ ...close, entryDate: undefined, date: "2026-12-26T11:00:06.000Z", exitDate: "2026-12-26T11:00:06.000Z" }]],
    ["a trade from after the mark", "no", [{ entryDate: "2026-12-26T11:30:00.000Z" }]],
    ["another symbol", "no", [{ symbol: "ETHUSDT" }]],
    ["another account", "no", [{ accountId: "a-2" }]],
    ["a paper position", "no", [{ ...byId, isPaper: true }]],
  ])("a grid with %s: %s", (_case, expected, rows) => {
    expect(bookedInGrid(marked, [marked, ...rows.map(row)])).toBe(expected);
  });

  it("finds the grid's rows for an entry that never learned its position id or account", () => {
    const nameless = { ...marked, tradeId: "OPEN-BTCUSDT-1", accountId: undefined };
    expect(bookedInGrid(nameless, [row(byId)])).toBe("yes");
    expect(bookedInGrid(nameless, [row({ ...byId, ...close })])).toBe("maybe");
  });

  it("does not hide the form for good when the mark carries no usable date", () => {
    expect(bookedInGrid({ ...marked, unresolvedSince: "someday" }, [row()])).toBe("maybe");
  });
});

describe("gridBookedResult — an entry only goes for a result the venue confirms (BUG-1047)", () => {
  const at = (time: string) => Date.parse(`2026-12-26T${time}:00.000Z`);
  const closed = { positionId: "POS-1", symbol: "BTCUSDT", side: "long", ctime: at("10:00"), mtime: at("11:00"), realizedPnl: new Decimal(-20), costs: new Decimal(1) } as const;
  const result = (amount: number, over: Partial<JournalEntry> = {}) =>
    entry("", { id: `g${amount}`, tradeId: undefined, tradeType: "long", origin: "bot", status: "Lost", exitOrigin: "bot", totalNetProfit: new Decimal(amount), venuePositionId: "POS-1", entryDate: "2026-12-26T10:10:00.000Z", exitDate: "2026-12-26T10:50:00.000Z", ...over });
  const opening = (over: Partial<JournalEntry> = {}) => result(0, { id: "o", status: "Closed", exitOrigin: undefined, ...over });
  const nameless = { venuePositionId: undefined };

  it.each<[string, boolean, JournalEntry[]]>([
    ["the whole result in several rows", true, [result(-5), result(-15), opening({ resultInCloseRow: true })]],
    ["the result up to the fee", true, [result(-21)]],
    ["the result, with an opening closed by hand", true, [result(-20), opening()]],
    // The other half was in a row that was deleted: its size could not tell.
    ["a part of it, whatever rows are left", false, [result(-5), opening({ resultInCloseRow: true })]],
    ["the result, but a row still open", false, [result(-20), opening({ status: "Open" })]],
    ["no result", false, [opening()]],
    ["the result of another position", false, [result(-20, { venuePositionId: "POS-2" })]],
    ["the result in its lifetime, without an id", true, [result(-20, nameless)]],
    ["the result of a trade seconds before", false, [result(-7, { ...nameless, entryDate: "2026-12-26T09:00:00.000Z", exitDate: "2026-12-26T09:59:57.000Z" })]],
    ["the result of a trade that opened after it closed", false, [result(-20, { ...nameless, entryDate: "2026-12-26T11:00:02.000Z", exitDate: "2026-12-26T11:00:04.000Z" })]],
    ["the result in its lifetime, the opening unknown", true, [result(-20, { ...nameless, entryDate: undefined })]],
    ["the result as it opened, the opening unknown", false, [result(-20, { ...nameless, entryDate: undefined, exitDate: "2026-12-26T10:00:02.000Z" })]],
    ["the result as it closed, the opening unknown", true, [result(-20, { ...nameless, entryDate: undefined, exitDate: "2026-12-26T11:00:02.000Z" })]],
    ["the result after it closed, the opening unknown", false, [result(-20, { ...nameless, entryDate: undefined, exitDate: "2026-12-26T11:30:00.000Z" })]],
    ["the result on the other side", false, [result(-20, { ...nameless, tradeType: "short" })]],
    ["the result on another account", false, [result(-20, { ...nameless, accountId: "a-2" })]],
    ["the result on paper", false, [result(-20, { isPaper: true })]],
  ])("a grid that booked %s: %s", (_case, booked, rows) => {
    expect(gridBookedResult(rows, closed, "a-1")).toBe(booked);
  });

  it("does not take two missing symbols for the same one", () => {
    const row = result(-20, { ...nameless, symbol: undefined });
    expect(gridBookedResult([row], { ...closed, symbol: "" }, "a-1")).toBe(false);
  });

  it("finds the grid's rows by side and time when the venue's record names no id", () => {
    const unnamed = { ...closed, positionId: undefined };
    expect(gridBookedResult([result(-20)], unnamed, "a-1")).toBe(true);
    expect(gridBookedResult([result(-20, { tradeType: "short" })], unnamed, "a-1")).toBe(false);
    // Without a side it could be the other one's (BUG-1048).
    expect(gridBookedResult([result(-20)], { ...unnamed, side: undefined }, "a-1")).toBe(false);
  });
});

it("leaves neither a result nor costs in a second entry of a position (BUG-1014)", () => {
  const second = closedElsewhere(entry("POS-1", { totalNetProfit: new Decimal(7), totalFees: new Decimal(1), fundingFee: new Decimal("0.5"), entryFee: new Decimal("0.4"), exitFee: new Decimal("0.6") }));
  expect([second.totalNetProfit, second.totalFees, second.fundingFee, second.entryFee, second.exitFee].map(String)).toEqual(["0", "0", "0", "undefined", "undefined"]);
});

describe("a closed position without a result (BUG-1014)", () => {
    const now = Date.parse("2026-12-27T12:00:00.000Z");
    const closedAt = Date.parse("2026-12-26T09:00:00.000Z");
    beforeEach(() => void vi.useFakeTimers({ now, toFake: ["Date"] }));
    afterEach(() => void vi.useRealTimers());

    it.each([
        ["the venue's close time", { symbol: "SOLUSDT", mtime: closedAt }, closedAt],
        ["now, without one", { symbol: "SOLUSDT" }, now],
        ["now, for a zero", { symbol: "SOLUSDT", mtime: 0 }, now],
        ["now, for an entry the venue does not list", undefined, now],
        ["its opening, when this clock is behind", { symbol: "SOLUSDT", ctime: now + 60_000 }, now + 60_000],
    ])("is marked at %s", (_case, position, at) => {
        expect(markFor(position)).toBe(new Date(at).toISOString());
    });

    const closed = {
        id: "new", tradeId: "SOL-1", symbol: "SOLUSDT", status: "Lost",
        date: "2026-12-26T09:00:00.000Z", entryDate: "2026-12-24T10:00:00.000Z", exitDate: "2026-12-26T09:00:00.000Z",
        totalRR: new Decimal(3), efficiency: new Decimal("0.5"), totalFees: new Decimal("0.04"),
    } as unknown as JournalEntry;
    const waiting = withoutResult(closed, { positionId: "SOL-1", symbol: "SOLUSDT", mtime: closedAt });

    it("holds no figure that measures one", () => {
        expect(waiting).toMatchObject({ status: "Open", date: closed.entryDate, exitDate: undefined, efficiency: undefined });
        expect(waiting.totalRR.toString()).toBe("0");
        expect(waiting.totalFees?.toString()).toBe("0.04");
    });

    describe("is not written again once it holds what the venue names", () => {
        const venue = { closePrice: "60.03", fee: "-0.04", funding: "0.003" };
        const has = {
            unresolvedSince: "2026-12-26T09:00:00.000Z",
            exitPrice: new Decimal("60.03"), totalFees: new Decimal("0.04"), fundingFee: new Decimal("-0.003"),
        } as JournalEntry;

        it.each([
            ["all of it", has, venue, true],
            ["nothing named, nothing held", { unresolvedSince: has.unresolvedSince } as JournalEntry, { closePrice: "" }, true],
            ["a price the record no longer names", has, { fee: "0.04" }, true],
            ["no exit price yet", { ...has, exitPrice: new Decimal(0) }, venue, false],
            ["no fee yet", { ...has, totalFees: new Decimal(0) }, venue, false],
            ["the funding of an older version", { ...has, fundingFee: new Decimal("0.003") }, venue, false],
            ["no mark yet", { ...has, unresolvedSince: undefined }, venue, false],
        ])("%s", (_case, entry, position, held) => {
            expect(holdsFiguresOf(entry, position)).toBe(held);
        });
    });

    it("keeps the opening of the entry that waited", () => {
        const open = { ...closed, id: "old", status: "Open", date: "2026-12-24T11:00:00.000Z", entryDate: undefined, notes: "mine" } as JournalEntry;
        expect(closeOpenEntry(open, waiting, stopNote)).toMatchObject({ id: "old", date: open.date, entryDate: undefined, notes: "mine" });
    });

    const settled = {
        ...closed, tradeType: "long", entryPrice: new Decimal("100"), positionSize: new Decimal("2"), totalNetProfit: new Decimal("-10"),
        stopLossPrice: new Decimal(0), riskAmount: new Decimal(0), totalRR: new Decimal(0),
    } as JournalEntry;
    const held = { ...settled, id: "old", status: "Open", stopLossPrice: new Decimal("95") } as JournalEntry;
    const figures = (entry: JournalEntry) => [entry.stopLossPrice, entry.riskAmount, entry.totalRR].map(String);

    const found = { ...settled, stopLossPrice: new Decimal("90"), riskAmount: new Decimal("20"), totalRR: new Decimal("-0.5"), notes: "synced" };

    it("takes the closed entry's stop and keeps a differing earlier one in the notes (BUG-1045)", () => {
        const after = closeOpenEntry({ ...held, notes: "mine" }, found, stopNote);
        expect(figures(after)).toEqual(["90", "20", "-0.5"]);
        expect(after.notes).toBe("mine\nStop before close: 95");
    });

    it.each([
        ["long", "95"], ["long", "101"], ["short", "105"], ["short", "99"],
    ])("takes no R from a %s open stop of %s where the entry order's is unknown (BUG-1045)", (tradeType, openStop) => {
        const after = closeOpenEntry(
            { ...held, stopLossPrice: new Decimal(openStop), notes: "Open Position. Funding: 0.1000" },
            { ...settled, tradeType, notes: "synced" },
            stopNote,
        );
        expect(figures(after)).toEqual(["0", "0", "0"]);
        expect(after.notes).toBe(`synced\nStop before close: ${openStop}`);
    });

    it("writes the replaced stop once, not again when the result arrives (BUG-1045)", () => {
        const unread = { ...settled, unresolvedSince: "2026-12-26T09:00:00.000Z", notes: "synced" } as JournalEntry;
        const waits = closeOpenEntry({ ...held, notes: "mine" }, unread, stopNote);
        expect(closeOpenEntry(waits, { ...settled, notes: "synced" }, stopNote).notes).toBe("mine\nStop before close: 95");
    });

    it.each([["90"], ["0"]])("adds no note for an open stop of %s beside a closed stop of 90 (BUG-1045)", (openStop) => {
        expect(closeOpenEntry({ ...held, stopLossPrice: new Decimal(openStop), notes: "mine" }, found, stopNote).notes).toBe("mine");
    });

    it.each([
        [{ realizedPNL: "-1", realizedPnl: "-2", pnl: "-3" }, "-1"],
        [{ realizedPnl: "-2", pnl: "-3" }, "-2"],
        [{ realizedPNL: "", pnl: "-3" }, "-3"],
        [{}, undefined],
    ])("reads the result from the first field that names one: %j", (position, result) => {
        expect(venueResult(position)?.toString()).toBe(result);
    });
});
