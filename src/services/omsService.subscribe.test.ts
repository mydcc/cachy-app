import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Decimal from "decimal.js";
import {
  omsService,
  registerOrderTransitionObserver,
  subscribeOrderTransitions,
} from "./omsService";
import type { OMSOrder } from "./omsTypes";

vi.mock("./logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function order(status: OMSOrder["status"]): OMSOrder {
  return {
    id: "ord-1",
    symbol: "BTCUSDT",
    side: "buy",
    type: "limit",
    price: new Decimal(50000),
    amount: new Decimal(1),
    filledAmount: new Decimal(0),
    status,
    timestamp: 1,
  };
}

// H7 of the live-grid review: one observer slot meant a live grid and the
// notifications overwrote each other, and the grid's teardown silenced both.
describe("order transitions reach every subscriber", () => {
  beforeEach(() => {
    omsService.reset();
    registerOrderTransitionObserver(null);
  });
  afterEach(() => {
    omsService.reset();
    registerOrderTransitionObserver(null);
  });

  it("tells the registered observer and a subscriber alike", () => {
    const seen: string[] = [];
    registerOrderTransitionObserver((o) => seen.push(`notify:${o.status}`));
    const unsubscribe = subscribeOrderTransitions((o) => seen.push(`grid:${o.status}`));

    omsService.updateOrder(order("pending"));

    expect(seen).toEqual(["notify:pending", "grid:pending"]);
    unsubscribe();
  });

  it("leaves the notifications in place when a subscriber leaves", () => {
    const seen: string[] = [];
    registerOrderTransitionObserver((o) => seen.push(`notify:${o.status}`));
    const unsubscribe = subscribeOrderTransitions((o) => seen.push(`grid:${o.status}`));

    unsubscribe();
    omsService.updateOrder(order("filled"));

    expect(seen).toEqual(["notify:filled"]);
  });

  it("keeps a subscriber when the observer slot is cleared", () => {
    const seen: string[] = [];
    const unsubscribe = subscribeOrderTransitions((o) => seen.push(o.status));
    registerOrderTransitionObserver(null);

    omsService.updateOrder(order("pending"));

    expect(seen).toEqual(["pending"]);
    unsubscribe();
  });

  it("reaches the next subscriber when one throws", () => {
    const seen: string[] = [];
    const first = subscribeOrderTransitions(() => {
      throw new Error("boom");
    });
    const second = subscribeOrderTransitions((o) => seen.push(o.status));

    omsService.updateOrder(order("pending"));

    expect(seen).toEqual(["pending"]);
    first();
    second();
  });

  it("tells a subscriber each time a resting order fills further, without a notification each time (review #2)", () => {
    const notified: string[] = [];
    const filled: string[] = [];
    registerOrderTransitionObserver((o) => notified.push(o.status));
    const unsubscribe = subscribeOrderTransitions((o) => filled.push(o.filledAmount.toString()));

    omsService.updateOrder(order("pending"));
    omsService.updateOrder({ ...order("pending"), filledAmount: new Decimal("0.4") });
    omsService.updateOrder({ ...order("pending"), filledAmount: new Decimal("0.4") });
    omsService.updateOrder({ ...order("pending"), filledAmount: new Decimal("0.7") });

    // A partial fill stays "pending": the grid must still see it grow.
    expect(filled).toEqual(["0", "0.4", "0.7"]);
    expect(notified).toEqual(["pending"]);
    unsubscribe();
  });
});
