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


import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import type { JournalEntry } from "../stores/types";
import { backfillStops } from "./syncStopBackfill";

describe("BUG-1045 — stops are added only from what a list shows completely", () => {
  const opened = Date.parse("2026-12-20T10:00:00.000Z");
  const entry = (over: Partial<JournalEntry> = {}) =>
    ({
      tradeId: "POS-1",
      symbol: "BTCUSDT",
      tradeType: "long",
      status: "Won",
      resultIsNet: true,
      entryDate: new Date(opened).toISOString(),
      entryPrice: new Decimal(50000),
      positionSize: new Decimal("0.1"),
      stopLossPrice: new Decimal(0),
      totalNetProfit: new Decimal(100),
      ...over,
    }) as JournalEntry;
  const order = { orderId: "E-1", positionId: "POS-1", symbol: "BTCUSDT", side: "BUY", status: "FILLED", slPrice: "49000", ctime: opened - 1_000, mtime: opened };
  const ended = { id: "TS-1", positionId: "POS-1", symbol: "BTCUSDT", slPrice: "49700", status: "SYSTEM_CANCELED", ctime: opened + 1_000 };
  const lists = (completeFrom: number) => ({
    trade: { orders: [order], completeFrom },
    tpsl: { orders: [ended], completeFrom },
  });
  const stops = (e?: JournalEntry) => e && [String(e.stopLossPrice), String(e.currentStopPrice)];

  it("adds nothing for a current stop while its list is incomplete", () => {
    expect(backfillStops(entry({ stopLossPrice: new Decimal(49000) }), lists(Infinity))).toBeUndefined();
  });

  it("adds the current stop alone and keeps the stop R counts with", () => {
    expect(stops(backfillStops(entry({ stopLossPrice: new Decimal(48000) }), lists(0)))).toEqual(["48000", "49700"]);
  });

  it("adds the R stop alone and keeps a stored current stop", () => {
    expect(stops(backfillStops(entry({ currentStopPrice: new Decimal(49900) }), lists(0)))).toEqual(["49000", "49900"]);
  });

  it("takes a stored current stop of 0 for none", () => {
    expect(stops(backfillStops(entry({ currentStopPrice: new Decimal(0) }), lists(0)))).toEqual(["49000", "49700"]);
  });
});
