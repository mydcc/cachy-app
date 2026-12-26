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


import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEntry } from "../stores/types";
import { gridStillHolds, readClosedPositions } from "./syncOpenPositions";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const entry = (tradeId: string, over: Partial<JournalEntry> = {}) =>
  ({ id: `e-${tradeId}`, tradeId, symbol: "BTCUSDT", accountId: "a-1", status: "Open", date: "2026-12-26T10:00:00.000Z", ...over }) as JournalEntry;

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

describe("gridStillHolds", () => {
  const marked = entry("POS-1", { unresolvedSince: "2026-12-26T11:00:00.000Z" });
  const row = (over: Partial<JournalEntry>) =>
    entry("", { id: "g", tradeId: undefined, origin: "bot", isPaper: false, entryDate: "2026-12-26T10:30:00.000Z", ...over });

  it.each<[string, Partial<JournalEntry>, boolean]>([
    ["its position by id", { venuePositionId: "POS-1" }, true],
    ["another position", { venuePositionId: "POS-2" }, false],
    ["the symbol in its lifetime, without an id", {}, true],
    ["a position from before", { entryDate: "2026-12-26T09:00:00.000Z" }, false],
    ["a position from after the mark", { entryDate: "2026-12-26T11:30:00.000Z" }, false],
    ["another symbol", { symbol: "ETHUSDT" }, false],
    ["another account", { accountId: "a-2" }, false],
    ["a paper position", { isPaper: true, venuePositionId: "POS-1" }, false],
    ["its position, already closed", { venuePositionId: "POS-1", status: "Closed" }, false],
  ])("tells whether a grid row holds %s", (_case, over, holds) => {
    expect(gridStillHolds(marked, [marked, row(over)])).toBe(holds);
  });
});
