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

import type { LiveBookOrder, LiveBookPosition } from "./liveGridBook";
import { createVenueReconciler, readVenueSnapshot } from "./liveGridReconcile";
import { createLiveVenueBook } from "./liveVenueBook";
import type { VenueTrade } from "./liveGridVenueReads";
import { Decimal } from "decimal.js";

function order(over: Partial<LiveBookOrder> = {}): LiveBookOrder {
  return {
    orderId: "o-1",
    clientId: "grid:g-1:s0:open",
    symbol: "BTCUSDT",
    side: "BUY",
    tradeSide: "OPEN",
    qty: "0.01",
    price: "41000",
    filledQty: "0",
    status: "NEW",
    ...over,
  };
}

function trade(over: Partial<VenueTrade> = {}): VenueTrade {
  return {
    tradeId: "t-1",
    orderId: "o-1",
    side: "SELL",
    qty: new Decimal("0.01"),
    price: new Decimal("39000"),
    fee: new Decimal("0.1"),
    at: 1000,
    ...over,
    ...(typeof over.qty === "string" ? { qty: new Decimal(over.qty) } : {}),
    ...(typeof over.price === "string" ? { price: new Decimal(over.price) } : {}),
    ...(typeof over.fee === "string" ? { fee: new Decimal(over.fee) } : {}),
  } as VenueTrade;
}

const position: LiveBookPosition = {
  symbol: "BTCUSDT",
  side: "long",
  qty: "0.01",
  positionId: "pos-1",
};

describe("FEAT-0879 H3 — reading the venue's book", () => {
  it("takes the pending orders and the positions as they are", async () => {
    const snapshot = await readVenueSnapshot([], {
      pendingOrders: async () => [order()],
      positions: async () => [position],
      orderDetail: vi.fn(),
    });

    expect(snapshot.orders.map((o) => o.orderId)).toEqual(["o-1"]);
    expect(snapshot.positions).toEqual([position]);
  });

  it("asks for the detail of a resting grid order that left the pending list", async () => {
    // It filled or was cancelled while nobody listened. The pending list no
    // longer names it, so only its detail can say which, and how much filled.
    const orderDetail = vi.fn(async () => order({ status: "FILLED", filledQty: "0.01", avgPrice: "40990" }));

    const snapshot = await readVenueSnapshot([order()], {
      pendingOrders: async () => [],
      positions: async () => [position],
      orderDetail,
    });

    expect(orderDetail).toHaveBeenCalledWith("o-1");
    expect(snapshot.orders).toEqual([order({ status: "FILLED", filledQty: "0.01", avgPrice: "40990" })]);
  });

  it("asks nothing about an order that is not the grid's or no longer rested", async () => {
    const orderDetail = vi.fn();

    await readVenueSnapshot(
      [order({ orderId: "m-1", clientId: "manual-1" }), order({ orderId: "o-2", status: "FILLED" })],
      { pendingOrders: async () => [], positions: async () => [], orderDetail },
    );

    expect(orderDetail).not.toHaveBeenCalled();
  });

  it("fails the read when a vanished order's detail cannot be had", async () => {
    await expect(
      readVenueSnapshot([order()], {
        pendingOrders: async () => [],
        positions: async () => [],
        orderDetail: async () => null,
      }),
    ).rejects.toThrow("order-detail-missing:o-1");
  });
});

describe("FEAT-0879 H3 — reconciling the cached book", () => {
  it("prices a recovered close without a price by its own trades (review #3)", async () => {
    // A stop-out's close is a market order: its detail carries a filled
    // quantity but neither a limit nor an average price.
    const close = order({ orderId: "c-1", clientId: "grid:g-1:s-1:close", side: "SELL", price: undefined });
    const orderTrades = vi.fn(async () => [
      trade({ orderId: "c-1", qty: "0.004", price: "39000", fee: "0.08" }),
      trade({ orderId: "c-1", qty: "0.006", price: "38900", fee: "0.12" }),
    ]);

    const snapshot = await readVenueSnapshot([close], {
      pendingOrders: async () => [],
      positions: async () => [],
      orderDetail: async () => ({ ...close, status: "FILLED", filledQty: "0.01", price: "" }),
      orderTrades,
    });

    expect(orderTrades).toHaveBeenCalledWith("c-1", "SELL");
    // (0.004 × 39000 + 0.006 × 38900) / 0.01
    expect(snapshot.orders[0].avgPrice).toBe("38940");
    expect(snapshot.orders[0].fee).toBe("0.2");
  });

  it("leaves a close unpriced when its trades do not cover its fill", async () => {
    const close = order({ orderId: "c-1", clientId: "grid:g-1:s-1:close", side: "SELL", price: undefined });

    const snapshot = await readVenueSnapshot([close], {
      pendingOrders: async () => [],
      positions: async () => [],
      orderDetail: async () => ({ ...close, status: "FILLED", filledQty: "0.01" }),
      orderTrades: async () => [trade({ orderId: "c-1", qty: "0.004" })],
    });

    // Half a fill priced is not the fill's price: the book stays owed instead.
    expect(snapshot.orders[0].avgPrice).toBeUndefined();
  });

  it("recovers the fill of an order that filled during the gap", async () => {
    const book = createLiveVenueBook(() => 7);
    book.applySnapshot({ orders: [order()], positions: [] });
    book.markGap();
    const reconciler = createVenueReconciler(book, {
      pendingOrders: async () => [],
      positions: async () => [position],
      orderDetail: async () => order({ status: "FILLED", filledQty: "0.01", avgPrice: "40990" }),
    });

    expect(await reconciler.ensure()).toBe(true);

    expect(book.needsReconcile()).toBe(false);
    expect(book.drainFills("g-1").map((f) => [f.qty.toString(), f.price.toString()])).toEqual([
      ["0.01", "40990"],
    ]);
    expect(book.positions()).toEqual([position]);
  });

  it("reads once for callers that ask at the same time", async () => {
    const book = createLiveVenueBook();
    const pendingOrders = vi.fn(async () => [] as LiveBookOrder[]);
    const reconciler = createVenueReconciler(book, {
      pendingOrders,
      positions: async () => [],
      orderDetail: async () => null,
    });

    await Promise.all([reconciler.ensure(), reconciler.ensure()]);

    expect(pendingOrders).toHaveBeenCalledTimes(1);
  });

  it("does not read while nothing is owed", async () => {
    const book = createLiveVenueBook();
    book.applySnapshot({ orders: [], positions: [] });
    const pendingOrders = vi.fn(async () => [] as LiveBookOrder[]);
    const reconciler = createVenueReconciler(book, {
      pendingOrders,
      positions: async () => [],
      orderDetail: async () => null,
    });

    expect(await reconciler.ensure()).toBe(true);
    expect(pendingOrders).not.toHaveBeenCalled();
  });

  it("keeps the book owed and reports the failure when the read fails", async () => {
    const book = createLiveVenueBook();
    const onError = vi.fn();
    const reconciler = createVenueReconciler(
      book,
      {
        pendingOrders: async () => {
          throw new Error("429");
        },
        positions: async () => [],
        orderDetail: async () => null,
      },
      onError,
    );

    expect(await reconciler.ensure()).toBe(false);

    expect(book.bookUnreadable()).toBe(true);
    expect(book.needsReconcile()).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("keeps a message that arrived during the read over the older snapshot", async () => {
    const book = createLiveVenueBook(() => 7);
    let release: (orders: LiveBookOrder[]) => void = () => undefined;
    const reconciler = createVenueReconciler(book, {
      pendingOrders: () =>
        new Promise<LiveBookOrder[]>((resolve) => {
          release = resolve;
        }),
      positions: async () => [],
      orderDetail: async () => null,
    });

    const running = reconciler.ensure();
    // The channel reports the fill while the REST read is still on its way…
    book.applyOrderMessage({
      clientId: "grid:g-1:s0:open",
      orderId: "o-1",
      status: "FILLED",
      filledQty: "0.01",
      avgPrice: "40990",
      at: 5,
      symbol: "BTCUSDT",
      side: "BUY",
      tradeSide: "OPEN",
      qty: "0.01",
      price: "41000",
    });
    // …which then answers with what it saw before the fill.
    release([order()]);
    await running;

    expect(book.orders().map((o) => o.status)).toEqual(["FILLED"]);
  });
});

describe("BUG-0883 — an order the venue no longer answers for", () => {
  const ports = (over: Record<string, unknown> = {}) => ({
    pendingOrders: async () => [],
    positions: async () => [],
    orderDetail: async (): Promise<LiveBookOrder | null> => {
      throw new Error("venue: order not found");
    },
    orderTrades: async () => [] as VenueTrade[],
    ...over,
  });

  function setup(over: Record<string, unknown> = {}, cached: Partial<LiveBookOrder> = {}) {
    const book = createLiveVenueBook(() => 5000);
    book.applySnapshot({ orders: [order(cached)], positions: [] });
    book.markGap();
    return { book, reconciler: createVenueReconciler(book, ports(over)) };
  }

  it("names the order that halts the book, and keeps the book owed", async () => {
    const { book, reconciler } = setup();

    expect(await reconciler.ensure()).toBe(false);

    expect(reconciler.unsettled().map((o) => o.orderId)).toEqual(["o-1"]);
    expect(book.needsReconcile()).toBe(true);
  });

  it("settles it as cancelled once the trader confirmed and no trade names it", async () => {
    const { book, reconciler } = setup();
    await reconciler.ensure();

    reconciler.confirmGone("o-1");

    expect(await reconciler.ensure()).toBe(true);
    expect(book.orders()).toMatchObject([{ orderId: "o-1", status: "CANCELED", filledQty: "0" }]);
    expect(book.drainFills("g-1")).toEqual([]);
    expect(reconciler.unsettled()).toEqual([]);
  });

  it.each([
    ["0.004", "CANCELED"],
    ["0.01", "FILLED"],
  ])("books the %s its trades prove and ends it as %s", async (qty, status) => {
    const { book, reconciler } = setup({ orderTrades: async () => [trade({ side: "BUY", qty } as never)] });
    await reconciler.ensure();

    reconciler.confirmGone("o-1");
    await reconciler.ensure();

    expect(book.orders()[0].status).toBe(status);
    const fills = book.drainFills("g-1");
    expect(fills.map((f) => [f.qty.toString(), f.price.toString(), f.fee?.toString()])).toEqual([[qty, "39000", "0.1"]]);
  });

  it.each([
    ["the trades cannot be read", async () => { throw new Error("trades-unreadable"); }, {}],
    ["a trade names another order", async () => [trade({ orderId: "o-9" })], {}],
    ["the trades prove less than was already booked", async () => [], { filledQty: "0.004", avgPrice: "41000", status: "PARTIALLY_FILLED" }],
  ])("stays halted although confirmed when %s", async (_case, orderTrades, cached) => {
    const { book, reconciler } = setup({ orderTrades }, cached);
    await reconciler.ensure();

    reconciler.confirmGone("o-1");

    expect(await reconciler.ensure()).toBe(false);
    expect(book.needsReconcile()).toBe(true);
    expect(reconciler.unsettled().map((o) => o.orderId)).toEqual(["o-1"]);
  });

  it("takes the venue's answer over the confirmation when there is one again", async () => {
    let known = false;
    const { book, reconciler } = setup({
      orderDetail: async () => {
        if (!known) throw new Error("venue: busy");
        return order({ status: "FILLED", filledQty: "0.01", avgPrice: "40990" });
      },
    });
    await reconciler.ensure();
    reconciler.confirmGone("o-1");
    known = true;

    await reconciler.ensure();

    expect(book.orders()[0].status).toBe("FILLED");
  });

  it("takes no confirmation for an order it has not named", async () => {
    const { reconciler } = setup();

    reconciler.confirmGone("o-1");

    expect(await reconciler.ensure()).toBe(false);
    expect(reconciler.unsettled().map((o) => o.orderId)).toEqual(["o-1"]);
  });
});

describe("BUG-0884 — one order cache per account", () => {
  function setup() {
    let account: string | undefined = "acc-1";
    const book = createLiveVenueBook(() => 5000, undefined, () => account);
    book.applySnapshot({ orders: [order()], positions: [] });
    return {
      book,
      switchTo: (next: string | undefined) => {
        account = next;
      },
    };
  }

  it("shows the second account none of the first one's orders and is unread there", () => {
    const { book, switchTo } = setup();

    switchTo("acc-2");

    expect(book.orders()).toEqual([]);
    expect(book.bookUnreadable()).toBe(true);
    expect(book.needsReconcile()).toBe(true);
  });

  it("gives the first account its orders back, owed a read", () => {
    const { book, switchTo } = setup();
    switchTo("acc-2");
    book.applySnapshot({ orders: [], positions: [] });

    switchTo("acc-1");

    expect(book.orders().map((o) => o.orderId)).toEqual(["o-1"]);
    expect(book.needsReconcile()).toBe(true);
  });

  it("keeps the cache while no account executes", () => {
    const { book, switchTo } = setup();

    switchTo(undefined);

    expect(book.orders()).toHaveLength(1);
    expect(book.needsReconcile()).toBe(false);
  });

  it("drops a read that began under another account", () => {
    const { book, switchTo } = setup();
    book.beginRead();

    switchTo("acc-2");
    book.applySnapshot({ orders: [order()], positions: [] });

    expect(book.orders()).toEqual([]);
    expect(book.needsReconcile()).toBe(true);
  });
});
