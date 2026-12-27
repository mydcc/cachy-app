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

import { describe, it, expect, vi } from "vitest";

import { Decimal } from "decimal.js";
import type { NormalizedOrder, NormalizedPosition } from "../../types/exchange";
import type { OMSPosition } from "../omsTypes";
import {
  liveBookOrderOf,
  omsPositionOf,
  venueTradesOf,
  readAllTrades,
  readAllPendingOrders,
  syncOmsPositions,
  closedPositionFundingOf,
} from "./liveGridVenueReads";

function rest(over: Partial<NormalizedOrder> = {}): NormalizedOrder {
  return {
    id: "o-1",
    orderId: "o-1",
    clientId: "grid:g-1:s2:open",
    symbol: "BTCUSDT",
    type: "LIMIT",
    side: "BUY",
    price: "41000",
    amount: "0.01",
    filled: "0",
    status: "NEW",
    time: 1000,
    mtime: 1_700_000_000_000,
    fee: "0",
    realizedPNL: "0",
    ...over,
  };
}

describe("FEAT-0879 — a venue order as the live book reads it", () => {
  it("dates a fill from a seconds-based mtime in milliseconds", () => {
    expect(liveBookOrderOf(rest({ mtime: 1_700_000_000 })).updatedAt).toBe(1_700_000_000_000);
  });

  it("keeps the ids, the size, the fill and the change time", () => {
    expect(liveBookOrderOf(rest({ status: "PART_FILLED", filled: "0.004", avgPrice: "40990" }))).toEqual({
      orderId: "o-1",
      clientId: "grid:g-1:s2:open",
      symbol: "BTCUSDT",
      side: "BUY",
      tradeSide: "OPEN",
      reduceOnly: false,
      qty: "0.01",
      price: "41000",
      filledQty: "0.004",
      avgPrice: "40990",
      updatedAt: 1_700_000_000_000,
      fee: "0",
      status: "PARTIALLY_FILLED",
    });
  });

  it.each([
    ["INIT", "NEW"],
    ["NEW", "NEW"],
    ["PART_FILLED", "PARTIALLY_FILLED"],
    ["FILLED", "FILLED"],
    ["CANCELED", "CANCELED"],
    ["PART_FILLED_CANCELED", "CANCELED"],
  ])("reads the venue's %s as %s", (venue, book) => {
    expect(liveBookOrderOf(rest({ status: venue })).status).toBe(book);
  });

  it("reads a status it does not know as still resting: the slot stays held", () => {
    expect(liveBookOrderOf(rest({ status: "SOMETHING_NEW" })).status).toBe("NEW");
  });

  it("leaves out an average the venue reports as zero, so the limit price stands in", () => {
    expect(liveBookOrderOf(rest({ avgPrice: "0" })).avgPrice).toBeUndefined();
  });

  it("names the leg from the grid's clientId, and a closing order as reduce-only", () => {
    const close = liveBookOrderOf(rest({ clientId: "grid:g-1:s2:close", side: "SELL", reduceOnly: true }));

    expect(close.tradeSide).toBe("CLOSE");
    expect(close.reduceOnly).toBe(true);
    expect(close.side).toBe("SELL");
  });

  it("refuses a missing, empty, or unrecognized order side instead of defaulting to BUY", () => {
    expect(() => liveBookOrderOf(rest({ side: "" }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: "   " }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: "UNKNOWN" }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: "BUYER" }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: "RESELL" }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: "NOTBUY" }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: "long" }))).toThrow("order-side-unknown");
    expect(() => liveBookOrderOf(rest({ side: undefined as unknown as string }))).toThrow(
      "order-side-unknown",
    );
  });
});

describe("FEAT-0879 — every pending order, not the first page", () => {
  const listOf = (n: number) => Array.from({ length: n }, (_, i) => rest({ orderId: `a-${i}` }));

  it("reads page after page until one comes back short", async () => {
    const venue = listOf(191);
    const readPage = vi.fn(async (skip: number) => venue.slice(skip, skip + 100));

    const orders = await readAllPendingOrders(readPage);

    expect(readPage.mock.calls.map(([skip]) => skip)).toEqual([0, 90, 180]);
    expect(orders).toEqual(venue);
  });

  // BUG-1036: the list moves up when an order ends between two pages.
  it.each([
    ["one before the page ended", 0, 1, 2],
    ["nine before the page ended", 0, 9, 2],
    ["the last one read ended", 99, 1, 2],
    ["ten ended, so nothing joins the pages and all is read again", 0, 10, 4],
    ["fifty ended", 20, 50, 4],
  ])("misses no order when %s", async (_case, from, ended, pages) => {
    const venue = listOf(170);
    const stillResting = venue.filter((_, i) => i < from || i >= from + ended);
    let list = venue;
    const readPage = vi.fn(async (skip: number) => {
      const page = list.slice(skip, skip + 100);
      list = stillResting;
      return page;
    });

    const ids = (await readAllPendingOrders(readPage)).map((o) => o.orderId);

    expect(ids).toEqual(expect.arrayContaining(stillResting.map((o) => o.orderId)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(readPage).toHaveBeenCalledTimes(pages);
  });

  it("takes each order once when new ones came meanwhile, as the later page has it", async () => {
    let list = listOf(120);
    const readPage = async (skip: number) => {
      const page = list.slice(skip, skip + 100);
      list = [rest({ orderId: "new" }), ...list.map((o) => ({ ...o, filled: "1" }))];
      return page;
    };

    const orders = await readAllPendingOrders(readPage);

    expect(orders).toHaveLength(120);
    expect(orders.find((o) => o.orderId === "a-95")?.filled).toBe("1");
  });

  it("refuses a list that keeps moving", async () => {
    let round = 0;
    const readPage = vi.fn(async () => {
      round += 1;
      return Array.from({ length: 100 }, (_, i) => rest({ orderId: `${round}-${i}` }));
    });

    await expect(readAllPendingOrders(readPage)).rejects.toThrow("pending-orders-moved");
    expect(readPage).toHaveBeenCalledTimes(6);
  });

  it("refuses an account whose pending list does not end: a partial book is no book", async () => {
    const full = Array.from({ length: 100 }, (_, i) => rest({ orderId: `a-${i}` }));

    await expect(readAllPendingOrders(async () => full)).rejects.toThrow("pending-orders-unbounded");
  });
});

const venuePosition = (over: Partial<NormalizedPosition> = {}): NormalizedPosition => ({
  positionId: "pos-1",
  symbol: "BTCUSDT",
  side: "LONG",
  size: "0.05",
  entryPrice: "41000",
  leverage: "5",
  marginMode: "ISOLATION",
  ...over,
});

describe("FEAT-0879 review #7 — the account's positions, read from the venue", () => {
  it("keeps the venue's own position id, side and size", () => {
    const position = omsPositionOf(venuePosition({ side: "SHORT" }), 7);

    expect(position.positionId).toBe("pos-1");
    expect(position.side).toBe("short");
    expect(position.amount.toString()).toBe("0.05");
    expect(position.entryPrice.toString()).toBe("41000");
    expect(position.marginMode).toBe("isolated");
    expect(position.lastUpdated).toBe(7);
  });

  it("carries the venue's funding, and none when it states none (FEAT-0904)", () => {
    expect(omsPositionOf(venuePosition({ funding: "-0.2" }), 7).funding?.toString()).toBe("-0.2");
    expect(omsPositionOf(venuePosition(), 7).funding).toBeUndefined();
  });

  it("refuses a position whose size it cannot read, rather than reading it as flat", () => {
    expect(() => omsPositionOf(venuePosition({ size: "n/a" }), 0)).toThrow();
    expect(() => omsPositionOf(venuePosition({ size: undefined }), 0)).toThrow();
  });

  describe("a read that contradicts a push made moments ago (BUG-1037)", () => {
    const pushed = (over: Partial<OMSPosition> = {}) =>
      ({ symbol: "BTCUSDT", side: "long", amount: new Decimal(1), positionId: "new", pushedAt: 10_000, ...over }) as OMSPosition;
    const sync = (fresh: OMSPosition[], held: OMSPosition, now: number) => {
      const update = vi.fn();
      const remove = vi.fn();
      const lagging = syncOmsPositions(fresh, [held], { update, remove }, now);
      return { lagging, updated: update.mock.calls.length, removed: remove.mock.calls.length };
    };

    it("keeps a new position the read does not list yet, and says it is still open", () => {
      expect(sync([], pushed(), 11_000)).toEqual({ lagging: ["BTCUSDT"], updated: 0, removed: 0 });
    });

    it("keeps the pushed size and id over the ones before the fill", () => {
      const older = omsPositionOf({ ...venuePosition(), positionId: "new", size: "0.5" }, 1);
      expect(sync([older], pushed(), 11_000)).toEqual({ lagging: ["BTCUSDT"], updated: 0, removed: 0 });
      const other = omsPositionOf({ ...venuePosition(), positionId: "old", size: "1" }, 1);
      expect(sync([other], pushed(), 11_000)).toEqual({ lagging: ["BTCUSDT"], updated: 0, removed: 0 });
    });

    it("never holds a turned position on both sides", () => {
      const before = omsPositionOf({ ...venuePosition(), side: "SHORT", positionId: "new", size: "1" }, 1);
      expect(sync([before], pushed(), 11_000)).toEqual({ lagging: ["BTCUSDT"], updated: 0, removed: 0 });
      expect(sync([before], pushed(), 15_000)).toEqual({ lagging: [], updated: 1, removed: 1 });
    });

    it("keeps a push that came after the read was requested", () => {
      expect(sync([], pushed(), 9_000)).toEqual({ lagging: ["BTCUSDT"], updated: 0, removed: 0 });
    });

    it("takes the read once it agrees", () => {
      const same = omsPositionOf({ ...venuePosition(), positionId: "new", size: "1" }, 1);
      expect(sync([same], pushed(), 11_000)).toEqual({ lagging: [], updated: 1, removed: 0 });
    });

    it("believes the venue's read once the push is old", () => {
      expect(sync([], pushed(), 15_000)).toEqual({ lagging: [], updated: 0, removed: 1 });
    });
  });

  it("makes the OMS hold what the venue holds: updates the listed, drops the rest", () => {
    const held = (symbol: string, side: "long" | "short") =>
      ({ symbol, side, amount: new Decimal(1) }) as OMSPosition;
    const update = vi.fn();
    const remove = vi.fn();

    syncOmsPositions(
      [omsPositionOf(venuePosition(), 1)],
      [held("BTCUSDT", "long"), held("ETHUSDT", "short")],
      { update, remove },
    );

    expect(update.mock.calls.map(([p]) => `${p.symbol}:${p.side}`)).toEqual(["BTCUSDT:long"]);
    expect(remove.mock.calls).toEqual([["ETHUSDT", "short"]]);
  });
});

describe("FEAT-0879 review #5 — the venue's trades of one position or order", () => {
  it("reads each trade's price, size, fee, side and order", () => {
    const trades = venueTradesOf({
      data: [
        {
          tradeId: "t-1",
          orderId: "o-9",
          qty: "0.01",
          price: "39000",
          side: "SELL",
          fee: "0.2",
          clientId: "",
          reduceOnly: true,
          ctime: "1700000000000",
        },
      ],
    });

    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ tradeId: "t-1", orderId: "o-9", side: "SELL", at: 1700000000000 });
    expect(trades[0].clientId).toBeUndefined();
    expect(trades[0].qty.toString()).toBe("0.01");
    expect(trades[0].price.toString()).toBe("39000");
    expect(trades[0].fee.toString()).toBe("0.2");
  });

  it("reads a fee stated as a deduction as the cost it is (review 2, N9)", () => {
    const [trade] = venueTradesOf({
      data: [{ tradeId: "t-1", orderId: "o-1", qty: "0.01", price: "39000", side: "SELL", fee: "-0.2", ctime: 1 }],
    });

    expect(trade.fee.toString()).toBe("0.2");
  });

  it("refuses an answer it cannot read rather than reading it as no trades", () => {
    expect(() => venueTradesOf({ error: "nope" })).toThrow("trades-unreadable");
    expect(() => venueTradesOf({ data: [{ tradeId: "t-1", qty: "x", price: "1", side: "SELL" }] })).toThrow(
      "trades-unreadable",
    );
  });
});

describe("FEAT-0879 review #5 — every trade of a position, not the newest hundred", () => {
  const row = (id: number, ctime: number) => ({
    tradeId: `t-${id}`,
    orderId: "o-1",
    qty: "0.001",
    price: "40000",
    side: "BUY",
    fee: "0",
    ctime,
  });

  it("pages by the documented skip until a page comes back short (N11)", async () => {
    // 250 trades, newest first, all in the same millisecond: a time cursor
    // could not tell them apart, a count can.
    const all = Array.from({ length: 250 }, (_, i) => row(250 - i, 10_000));
    const readPage = vi.fn(async (skip: number) => ({ data: all.slice(skip, skip + 100) }));

    const trades = await readAllTrades(readPage);

    expect(trades).toHaveLength(250);
    expect(readPage.mock.calls.map(([skip]) => skip)).toEqual([0, 100, 200]);
  });

  it("reads a trade twice only once when a new one pushed the list on", async () => {
    let all = Array.from({ length: 150 }, (_, i) => row(150 - i, 10_000 - i));
    const readPage = vi.fn(async (skip: number) => {
      const page = { data: all.slice(skip, skip + 100) };
      // A fill lands between the pages: everything moves one place back.
      if (skip === 0) all = [row(151, 20_000), ...all];
      return page;
    });

    const trades = await readAllTrades(readPage);

    expect(new Set(trades.map((t) => t.tradeId)).size).toBe(trades.length);
    expect(trades.map((t) => t.tradeId)).toContain("t-1");
  });

  it("refuses a history it cannot reach the start of", async () => {
    let t = 1_000_000;
    const readPage = async () => ({ data: Array.from({ length: 100 }, () => row(t, t--)) });

    await expect(readAllTrades(readPage)).rejects.toThrow("trades-unbounded");
  });
});

describe("FEAT-0879 review 2 N10 — a trade the venue lists without its side", () => {
  const bare = (over: Record<string, unknown> = {}) => ({
    tradeId: "t-1",
    orderId: "o-1",
    qty: "0.01",
    price: "40000",
    fee: "0.1",
    ctime: 1000,
    ...over,
  });

  it("reads the side of a grid order off its clientId's leg", () => {
    const trades = venueTradesOf(
      { data: [bare({ clientId: "grid:g-1:s0:open" }), bare({ tradeId: "t-2", clientId: "grid:g-1:s0:close" })] },
      { positionSide: "short" },
    );

    expect(trades.map((t) => t.side)).toEqual(["SELL", "BUY"]);
  });

  it("reads a reduce-only trade as the close of the position it reduced", () => {
    expect(venueTradesOf({ data: [bare({ reduceOnly: true })] }, { positionSide: "long" })[0].side).toBe("SELL");
  });

  it("takes the order's own side for the trades of one order", () => {
    expect(venueTradesOf({ data: [bare()] }, { orderSide: "SELL" })[0].side).toBe("SELL");
  });

  it("refuses to guess a side nothing proves", () => {
    // Not reduce-only is no proof of an opening: on one-way it can reduce too.
    expect(() => venueTradesOf({ data: [bare({ reduceOnly: false })] }, { positionSide: "long" })).toThrow(
      "trades-side-unknown",
    );
    expect(() => venueTradesOf({ data: [bare()] })).toThrow("trades-side-unknown");
  });

  it("still takes a side the venue does name", () => {
    expect(venueTradesOf({ data: [bare({ side: "buy" })] }, { positionSide: "short" })[0].side).toBe("BUY");
  });
});

describe("FEAT-0904 — the final funding of a closed position", () => {
  const answer = (...rows: unknown[]) => ({ data: rows });

  it("is the history row of that position", () => {
    const json = answer({ positionId: "1", funding: "-9" }, { positionId: "2", funding: "-0.2" });
    expect(closedPositionFundingOf(json, "2")).toBe("-0.2");
  });

  it("is unknown without the row or without a readable figure", () => {
    expect(closedPositionFundingOf(answer({ positionId: "1", funding: "-9" }), "2")).toBeUndefined();
    expect(closedPositionFundingOf(answer({ positionId: "2", funding: "" }), "2")).toBeUndefined();
    expect(closedPositionFundingOf(answer({ positionId: "2" }), "2")).toBeUndefined();
    expect(() => closedPositionFundingOf({}, "2")).toThrow("positions-history-unreadable");
    const row = answer({ positionId: "2", funding: "-1", side: "LONG", ctime: 1_000_000 });
    expect(closedPositionFundingOf(row, "2", { side: "long", since: 1_000_000 })).toBe("-1");
    expect(closedPositionFundingOf(row, "2", { side: "short" })).toBeUndefined();
    expect(closedPositionFundingOf(row, "2", { side: "long", since: 2_000_000 })).toBeUndefined();
    // Changed after the run ended, or not saying: not the run's.
    const later = answer({ positionId: "2", funding: "-1", side: "LONG", ctime: 1_000_000, mtime: 9_000_000 });
    expect(closedPositionFundingOf(later, "2", { side: "long", until: 9_000_000 })).toBe("-1");
    expect(closedPositionFundingOf(later, "2", { side: "long", until: 1_000_000 })).toBeUndefined();
    expect(closedPositionFundingOf(row, "2", { side: "long", until: 9_000_000 })).toBeUndefined();
    const bare = answer({ positionId: "2", funding: "-1" });
    expect(closedPositionFundingOf(bare, "2", { side: "long" })).toBeUndefined();
  });

  it("uses opportunistic tradeSide=CLOSE fallback when a venue row carries it without side (otherwise fails closed)", () => {
    const longClose = venueTradesOf(
      { data: [{ tradeId: "t1", qty: "1", price: "100", ctime: "1000", reduceOnly: false, tradeSide: "CLOSE" }] },
      { positionSide: "long" },
    );
    expect(longClose[0]?.side).toBe("SELL");

    const shortClose = venueTradesOf(
      { data: [{ tradeId: "t2", qty: "1", price: "100", ctime: "1000", reduceOnly: false, tradeSide: "CLOSE" }] },
      { positionSide: "short" },
    );
    expect(shortClose[0]?.side).toBe("BUY");

    expect(() =>
      venueTradesOf(
        { data: [{ tradeId: "t2b", qty: "1", price: "100", ctime: "1000", reduceOnly: false }] },
        { positionSide: "long" },
      ),
    ).toThrow("trades-side-unknown");
  });

  it("prefers reduceOnly=true over tradeSide=OPEN so a closing fill is never flipped to an opening", () => {
    const longClose = venueTradesOf(
      { data: [{ tradeId: "t3", qty: "1", price: "100", ctime: "1000", reduceOnly: true, tradeSide: "OPEN" }] },
      { positionSide: "long" },
    );
    expect(longClose[0]?.side).toBe("SELL");

    const shortClose = venueTradesOf(
      { data: [{ tradeId: "t4", qty: "1", price: "100", ctime: "1000", reduceOnly: true, tradeSide: "OPEN" }] },
      { positionSide: "short" },
    );
    expect(shortClose[0]?.side).toBe("BUY");
  });
});
