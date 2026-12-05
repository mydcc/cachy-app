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

/** BUG-0883 / BUG-0884 — how far the trader's word about a forgotten order reaches. */

import { Decimal } from "decimal.js";
import { describe, expect, it, vi } from "vitest";

import type { LiveBookOrder } from "./liveGridBook";
import { createVenueReconciler } from "./liveGridReconcile";
import type { VenueTrade } from "./liveGridVenueReads";
import { createLiveVenueBook } from "./liveVenueBook";

vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const order = (over: Partial<LiveBookOrder> = {}): LiveBookOrder => ({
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
});

const trade = (qty: string, price: string): VenueTrade => ({
  tradeId: "t-1",
  orderId: "o-1",
  side: "BUY",
  qty: new Decimal(qty),
  price: new Decimal(price),
  fee: new Decimal("0.1"),
  at: 1000,
});

function setup(cached: LiveBookOrder[] = [order()]) {
  const state = {
    account: "acc-1",
    trades: [] as VenueTrade[],
    tradesFail: false,
    duringTrades: () => {},
    tradeReads: [] as string[],
  };
  const book = createLiveVenueBook(() => 5000, undefined, () => state.account);
  book.applySnapshot({ orders: cached, positions: [] });
  const reconciler = createVenueReconciler(book, {
    pendingOrders: async () => [],
    positions: async () => [],
    orderDetail: async () => {
      throw new Error("order not found");
    },
    orderTrades: async (orderId) => {
      state.tradeReads.push(orderId);
      state.duringTrades();
      if (state.tradesFail) throw new Error("trades-unreadable");
      return state.trades.filter((t) => t.orderId === orderId);
    },
  });
  const halt = async () => {
    book.markGap();
    await reconciler.ensure();
  };
  const listed = () => reconciler.unsettled().map((o) => o.orderId);
  return { state, book, reconciler, halt, listed };
}

describe("the trader's word reaches one read, one account", () => {
  it("is spent by a settlement that failed", async () => {
    const t = setup();
    await t.halt();
    t.reconciler.confirmGone("o-1");
    t.state.tradesFail = true;
    await t.reconciler.ensure();
    t.state.tradesFail = false;

    expect(await t.reconciler.ensure()).toBe(false);

    expect(t.book.orders()[0].status).toBe("NEW");
    expect(t.listed()).toEqual(["o-1"]);
  });

  it("does not survive an account switch", async () => {
    const t = setup();
    await t.halt();
    t.reconciler.confirmGone("o-1");
    t.state.account = "acc-2";
    expect(t.listed()).toEqual([]);
    t.state.account = "acc-1";
    expect(t.listed()).toEqual([]);

    expect(await t.reconciler.ensure()).toBe(false);

    expect(t.state.tradeReads).toEqual([]);
  });

  it("applies nothing from a read the account left and came back to", async () => {
    const t = setup();
    await t.halt();
    t.reconciler.confirmGone("o-1");
    t.state.duringTrades = () => {
      t.state.account = "acc-2";
      t.book.needsReconcile();
      t.state.account = "acc-1";
    };

    await t.reconciler.ensure();

    expect(t.book.orders()[0].status).toBe("NEW");
    expect(t.book.needsReconcile()).toBe(true);
  });

  it("settles two forgotten orders one after the other", async () => {
    const t = setup([order(), order({ orderId: "o-2", clientId: "grid:g-1:s1:open" })]);
    await t.halt();

    t.reconciler.confirmGone("o-1");
    await t.reconciler.ensure();
    expect(t.listed()).toEqual(["o-2"]);
    t.reconciler.confirmGone("o-2");

    expect(await t.reconciler.ensure()).toBe(true);
    expect(t.book.orders().map((o) => o.status)).toEqual(["CANCELED", "CANCELED"]);
  });
});

describe("settling an order that was partly booked", () => {
  const partly = () => order({ filledQty: "0.004", avgPrice: "41000", status: "PARTIALLY_FILLED" });

  it("books only what the trades prove beyond it", async () => {
    const t = setup([partly()]);
    expect(t.book.drainFills("g-1").map((f) => f.qty.toString())).toEqual(["0.004"]);
    t.state.trades = [trade("0.006", "40900")];
    await t.halt();

    t.reconciler.confirmGone("o-1");
    await t.reconciler.ensure();

    expect(t.book.orders()[0].status).toBe("CANCELED");
    expect(t.book.drainFills("g-1").map((f) => [f.qty.toString(), f.price.toString()])).toEqual([["0.002", "40700"]]);
  });

  it("settles nothing when the trades prove less than was booked, whatever the cache says", async () => {
    const t = setup([partly()]);
    // A stale row after the channel had reported more.
    t.book.applySnapshot({ orders: [order()], positions: [] });
    t.state.trades = [trade("0.002", "41000")];
    await t.halt();

    t.reconciler.confirmGone("o-1");

    expect(await t.reconciler.ensure()).toBe(false);
    expect(t.listed()).toEqual(["o-1"]);
  });
});
