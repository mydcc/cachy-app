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

/** BUG-0884 — what the live book keeps and drops across account sessions. */

import { describe, expect, it, vi } from "vitest";

import type { LiveBookOrder } from "./liveGridBook";
import { createVenueReconciler, type VenueReadPorts } from "./liveGridReconcile";
import { createLiveVenueBook } from "./liveVenueBook";

vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const order: LiveBookOrder = {
  orderId: "o-1",
  clientId: "grid:g-1:s0:open",
  symbol: "BTCUSDT",
  side: "BUY",
  tradeSide: "OPEN",
  qty: "0.01",
  price: "41000",
  filledQty: "0",
  status: "NEW",
};

function setup() {
  const state = { account: "acc-1", session: 0 };
  const book = createLiveVenueBook(
    () => 5000,
    undefined,
    () => state.account,
    () => state.session,
  );
  book.applySnapshot({ orders: [order], positions: [{ symbol: "BTCUSDT", side: "long", qty: "0.01" }] });
  return { state, book };
}

function reconciling(over: Partial<VenueReadPorts> = {}) {
  const t = setup();
  const ports: VenueReadPorts = {
    pendingOrders: async () => [],
    positions: async () => [],
    orderDetail: async () => {
      throw new Error("order not found");
    },
    orderTrades: async () => [],
    ...over,
  };
  const reconciler = createVenueReconciler(t.book, ports);
  const halt = async () => {
    t.book.markGap();
    await reconciler.ensure();
  };
  return { ...t, ports, reconciler, halt };
}

describe("a queued fill stays with the account that observed it", () => {
  it("is not handed to another account for a grid that names none", () => {
    const t = setup();
    t.book.applyOrderMessage({ ...order, filledQty: "0.01", status: "FILLED", at: 1 });

    t.state.account = "acc-2";
    t.book.orders();
    expect(t.book.drainFills("g-1", "acc-2")).toEqual([]);

    t.state.account = "acc-1";
    t.book.orders();
    expect(t.book.drainFills("g-1", "acc-1").map((f) => f.qty.toString())).toEqual(["0.01"]);
  });
});

describe("a rotated account session", () => {
  it("drops a read it began under", () => {
    const t = setup();
    t.book.markGap();
    t.book.beginRead();
    t.state.session += 1;

    expect(t.book.applySnapshot({ orders: [], positions: [] })).toBe(false);

    expect(t.book.orders()).toHaveLength(1);
    expect(t.book.needsReconcile()).toBe(true);
  });

  it("settles nothing when it rotated while the trades were read, though the account id is the same", async () => {
    let rotate = () => {};
    const t = reconciling({
      orderTrades: async () => {
        rotate();
        return [];
      },
    });
    rotate = () => {
      t.state.session += 1;
    };
    await t.halt();
    t.reconciler.confirmGone("o-1");

    expect(await t.reconciler.ensure()).toBe(false);

    expect(t.book.orders()[0].status).toBe("NEW");
  });

  it("owes a read even when nothing else changed", () => {
    const t = setup();
    expect(t.book.needsReconcile()).toBe(false);

    t.state.session += 1;

    expect(t.book.needsReconcile()).toBe(true);
  });
});

describe("what a switch leaves behind", () => {
  it("shows none of the previous account's positions", () => {
    const t = setup();

    t.state.account = "acc-2";

    expect(t.book.positions()).toEqual([]);
  });

  it("spends the trader's word when there is no way to read the trades", async () => {
    const t = reconciling({ orderTrades: undefined });
    await t.halt();
    t.reconciler.confirmGone("o-1");
    await t.reconciler.ensure();
    t.ports.orderTrades = async () => [];

    expect(await t.reconciler.ensure()).toBe(false);

    expect(t.book.orders()[0].status).toBe("NEW");
  });
});

describe("a grid bound anew", () => {
  it("hands over the fills of the account it leaves and keeps the new one's", () => {
    const t = setup();
    t.book.applyOrderMessage({ ...order, filledQty: "0.004", status: "PARTIALLY_FILLED", at: 1 });
    t.state.account = "acc-2";
    t.book.orders();
    t.book.applyOrderMessage({
      ...order,
      orderId: "o-2",
      clientId: "grid:g-1:s1:open",
      filledQty: "0.01",
      status: "FILLED",
      at: 2,
    });

    const taken = t.book.takeReboundFills("g-1", undefined, "acc-2");
    expect(taken.map((entry) => entry.account)).toEqual(["acc-1"]);
    t.book.settleFill(taken[0].fill);

    expect(t.book.drainFills("g-1").map((f) => f.orderId)).toEqual(["o-2"]);
  });
});
