// @vitest-environment node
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

import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { normalizeJournalEntry, withResultAsked } from "./journalEntry";

describe("normalizeJournalEntry", () => {
  it("returns a minimal fallback entry for non-object inputs", () => {
    const entry = normalizeJournalEntry(null);
    expect(entry.symbol).toBe("UNKNOWN");
    expect(entry.tradeType).toBe("long");
    expect(entry.status).toBe("Closed");
    expect(entry.tags).toEqual([]);
    expect(typeof entry.id).toBe("string");
  });

  it("does not turn an unread funding fee into a zero (BUG-1044)", () => {
    const stored = { id: "a", date: "2026-12-26T10:00:00.000Z", status: "Won" };
    expect(normalizeJournalEntry({ ...stored, fundingFee: null }).fundingFee).toBeUndefined();
    expect(normalizeJournalEntry({ ...stored, fundingFee: "" }).fundingFee).toBeUndefined();
    expect(String(normalizeJournalEntry({ ...stored, fundingFee: "0" }).fundingFee)).toBe("0");
  });

  it("keeps the mark of a missing result (BUG-1047)", () => {
    const stored = { id: "a", date: "2026-12-24T10:00:00.000Z", status: "Open", unresolvedSince: "2026-12-26T17:00:00.000Z" };
    const loaded = normalizeJournalEntry(JSON.parse(JSON.stringify(stored)));
    expect(loaded).toMatchObject({ status: "Open", unresolvedSince: stored.unresolvedSince });
  });

  it("does not turn an unknown entry price into a zero (BUG-1048)", () => {
    const stored = { id: "a", date: "2026-12-26T10:00:00.000Z", status: "Open", tradeType: "unknown" };
    expect(normalizeJournalEntry({ ...stored, entryPrice: undefined }).entryPrice).toBeUndefined();
    expect(normalizeJournalEntry({ ...stored, entryPrice: null }).entryPrice).toBeUndefined();
    expect(normalizeJournalEntry(stored)).toMatchObject({ tradeType: "unknown" });
    expect(String(normalizeJournalEntry({ ...stored, entryPrice: "50000" }).entryPrice)).toBe("50000");
  });

  it("keeps the net mark of a synced trade, and marks no older one (BUG-1014)", () => {
    const stored = { id: "a", date: "2026-12-26T10:00:00.000Z", status: "Won", fundingFee: "-0.00336559", resultIsNet: true };
    const loaded = normalizeJournalEntry(JSON.parse(JSON.stringify(stored)));
    expect([loaded.fundingFee?.toString(), loaded.resultIsNet]).toEqual(["-0.00336559", true]);
    expect(normalizeJournalEntry({ ...stored, resultIsNet: undefined }).resultIsNet).toBeUndefined();
  });

  describe("closing a synced open position by its status (BUG-1014)", () => {
    const now = Date.parse("2026-12-27T12:00:00.000Z");
    const open = { status: "Open", resultIsNet: true } as JournalEntry;

    it.each(["Won", "Lost", "Closed"] as const)("asks for the result instead of taking the unrealised amount: %s", (status) => {
      expect(withResultAsked(open, { status }, now)).toEqual({ status: "Open", unresolvedSince: "2026-12-27T12:00:00.000Z" });
    });

    it("does not move a mark that is already there", () => {
      const unresolvedSince = "2026-12-26T09:00:00.000Z";
      expect(withResultAsked({ ...open, unresolvedSince }, { status: "Lost" }, now)).toEqual({ status: "Open", unresolvedSince });
    });

    it.each([
      ["a clock behind the venue's", undefined, "2026-12-27T12:01:00.000Z", "2026-12-27T12:01:00.000Z"],
      ["a mark from before it opened", "2026-12-26T09:00:00.000Z", "2026-12-26T10:00:00.000Z", "2026-12-27T12:00:00.000Z"],
      // Kept as written: the daily limit holds on a mark it cannot date.
      ["a mark that is no time", "1", "2026-12-26T10:00:00.000Z", "1"],
    ])("sets no mark before the opening: %s", (_case, unresolvedSince, date, expected) => {
      expect(withResultAsked({ ...open, date, unresolvedSince }, { status: "Lost" }, now).unresolvedSince).toBe(expected);
    });

    it.each([
      ["a result entered with it", open, { status: "Lost", totalNetProfit: new Decimal(-5) }],
      ["another field", open, { notes: "x" }],
      ["staying open", open, { status: "Open" }],
      ["a closed synced trade", { ...open, status: "Won" }, { status: "Lost" }],
      ["a manual, paper or grid trade", { status: "Open" }, { status: "Won" }],
    ] as Array<[string, JournalEntry, Partial<JournalEntry>]>)("leaves the update as it is for %s", (_case, trade, updates) => {
      expect(withResultAsked(trade, updates, now)).toBe(updates);
    });
  });

  it("normalizes id, decimal fields, nested targets, and defaults", () => {
    const entry = normalizeJournalEntry({
      id: 42,
      date: "2026-01-10T00:00:00.000Z",
      symbol: "BTCUSDT",
      tradeType: "long",
      entryPrice: "50000.5",
      exitPrice: 51000,
      positionSize: "0.25",
      targets: [{ price: "52000", percent: 50, isLocked: 1 }],
      calculatedTpDetails: [{ netProfit: "125.5", riskRewardRatio: "2.5" }],
    });

    expect(entry.id).toBe("42");
    expect(entry.entryPrice).toBeInstanceOf(Decimal);
    expect(entry.entryPrice?.toString()).toBe("50000.5");
    expect(entry.exitPrice?.toString()).toBe("51000");
    expect(entry.positionSize?.toString()).toBe("0.25");
    expect(entry.targets?.[0].price).toBeInstanceOf(Decimal);
    expect(entry.targets?.[0].isLocked).toBe(true);
    expect(entry.calculatedTpDetails?.[0].netProfit).toBeInstanceOf(Decimal);
    expect(entry.isManual).toBe(true);
    expect(entry.tags).toEqual([]);
  });

  it("coerces unknown status to Closed and backfills exitDate only for closed entries", () => {
    const closed = normalizeJournalEntry({
      id: "1",
      date: "2026-01-10",
      status: "legacy-unknown-status",
    });
    expect(closed.status).toBe("Closed");
    expect(closed.exitDate).toBe("2026-01-10");

    const open = normalizeJournalEntry({
      id: "2",
      date: "2026-01-10",
      status: "Open",
    });
    expect(open.status).toBe("Open");
    expect(open.exitDate).toBeUndefined();
  });
});
