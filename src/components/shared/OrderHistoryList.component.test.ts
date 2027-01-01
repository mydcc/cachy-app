// @vitest-environment happy-dom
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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import en from "../../locales/locales/en.json";
import OrderHistoryList from "./OrderHistoryList.svelte";
import type { NormalizedOrder } from "../../types/exchange";

vi.mock("../../services/logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const dictionary = en as Record<string, unknown>;
function getNestedTranslation(path: string): string {
  const parts = path.split(".");
  let current: unknown = dictionary;
  for (const part of parts) {
    if (!current || typeof current !== "object") return path;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : path;
}

vi.mock("../../locales/i18n", () => {
  const translate = (key: string) => getNestedTranslation(key);
  return {
    _: {
      subscribe: (fn: (val: typeof translate) => void) => {
        fn(translate);
        return () => {};
      },
    },
    locale: {
      subscribe: (fn: (val: string) => void) => {
        fn("en");
        return () => {};
      },
    },
  };
});

describe("FEAT-0201: OrderHistoryList Component Tests", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
  });

  afterEach(() => {
    if (component) {
      unmount(component);
      component = null;
    }
    if (target && target.parentNode) {
      target.parentNode.removeChild(target);
    }
    vi.clearAllMocks();
  });

  const mockOrders: NormalizedOrder[] = [
    {
      id: "ord-1",
      orderId: "ord-1",
      symbol: "BTCUSDT",
      type: "LIMIT",
      side: "BUY",
      price: "50000",
      amount: "1",
      filled: "1",
      avgPrice: "50000",
      realizedPNL: "100",
      fee: "0.01",
      status: "FILLED",
      time: 1700500000000,
    },
  ];

  it("renders time range presets toolbar and triggers onrangechange on preset click", async () => {
    const onrangechange = vi.fn();
    const onrefresh = vi.fn();

    component = mount(OrderHistoryList, {
      target,
      props: {
        orders: mockOrders,
        onrangechange,
        onrefresh,
      },
    });
    flushSync();

    // Verify preset buttons exist
    const buttons = target.querySelectorAll("button");
    const todayBtn = Array.from(buttons).find((b) => b.textContent?.trim().includes("Today"));
    expect(todayBtn).toBeTruthy();

    // Click Today preset
    todayBtn?.click();
    flushSync();

    expect(onrangechange).toHaveBeenCalledTimes(1);
    const rangeArg = onrangechange.mock.calls[0][0];
    expect(rangeArg.preset).toBe("today");
    expect(typeof rangeArg.startTime).toBe("number");
    expect(typeof rangeArg.endTime).toBe("number");
  });

  it("shows custom date inputs and applies custom UTC range", async () => {
    const onrangechange = vi.fn();

    component = mount(OrderHistoryList, {
      target,
      props: {
        orders: mockOrders,
        onrangechange,
      },
    });
    flushSync();

    // Click Custom preset
    const buttons = target.querySelectorAll("button");
    const customBtn = Array.from(buttons).find((b) => b.textContent?.trim().includes("Custom"));
    expect(customBtn).toBeTruthy();
    customBtn?.click();
    flushSync();

    // Custom inputs should now appear
    const inputs = target.querySelectorAll("input[type='date']");
    expect(inputs.length).toBe(2);

    const startInput = inputs[0] as HTMLInputElement;
    const endInput = inputs[1] as HTMLInputElement;
    startInput.value = "2026-08-01";
    startInput.dispatchEvent(new Event("input"));
    endInput.value = "2026-08-10";
    endInput.dispatchEvent(new Event("input"));
    flushSync();

    // Click Apply (icon button, accessible name kept from i18n key)
    const applyLabel = getNestedTranslation("dashboard.orderHistory.applyRange");
    const applyBtn = target.querySelector(`button[aria-label='${applyLabel}']`);
    expect(applyBtn).toBeTruthy();
    applyBtn?.click();
    flushSync();

    expect(onrangechange).toHaveBeenCalledWith({
      startTime: Date.UTC(2026, 7, 1, 0, 0, 0, 0),
      endTime: Date.UTC(2026, 7, 10, 23, 59, 59, 999),
      preset: "custom",
    });
  });

  it("clears custom range via Clear icon button and emits preset all", async () => {
    const onrangechange = vi.fn();

    component = mount(OrderHistoryList, {
      target,
      props: {
        orders: mockOrders,
        onrangechange,
      },
    });
    flushSync();

    // Click Custom preset
    const buttons = target.querySelectorAll("button");
    const customBtn = Array.from(buttons).find((b) => b.textContent?.trim().includes("Custom"));
    expect(customBtn).toBeTruthy();
    customBtn?.click();
    flushSync();

    expect(target.querySelectorAll("input[type='date']").length).toBe(2);

    // Click Clear (icon button, accessible name kept from i18n key)
    const clearLabel = getNestedTranslation("dashboard.orderHistory.clearRange");
    const clearBtn = target.querySelector(`button[aria-label='${clearLabel}']`);
    expect(clearBtn).toBeTruthy();
    clearBtn?.click();
    flushSync();

    expect(onrangechange).toHaveBeenCalledWith({
      startTime: undefined,
      endTime: undefined,
      preset: "all",
    });
    // Custom row is gone once the preset resets to all
    expect(target.querySelectorAll("input[type='date']").length).toBe(0);
  });

  it("renders load more button when hasMore is true and triggers onloadmore", async () => {
    const onloadmore = vi.fn();

    component = mount(OrderHistoryList, {
      target,
      props: {
        orders: mockOrders,
        hasMore: true,
        onloadmore,
      },
    });
    flushSync();

    const loadMoreBtn = Array.from(target.querySelectorAll("button")).find((b) =>
      b.textContent?.trim().includes("Load older orders"),
    );
    expect(loadMoreBtn).toBeTruthy();

    loadMoreBtn?.click();
    flushSync();

    expect(onloadmore).toHaveBeenCalledTimes(1);
  });
});

describe("BUG-1063 / BUG-1038: the order history names what did not fill", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
  });

  function order(over: Partial<NormalizedOrder>): NormalizedOrder {
    return {
      id: "o", orderId: "o", symbol: "BTCUSDT", type: "LIMIT", side: "SELL",
      price: "50000", amount: "2", filled: "2", status: "FILLED",
      fee: "0", realizedPNL: "0", time: 1700500000000, ...over,
    };
  }

  function row(over: Partial<NormalizedOrder>) {
    component = mount(OrderHistoryList, { target, props: { orders: [order(over)] } });
    flushSync();
    const text = (id: string) =>
      target.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/g, " ").trim();
    return {
      status: text("order-status"),
      quantity: text("order-quantity"),
      notExecuted: target.querySelector('[data-not-executed="true"]') !== null,
    };
  }

  it("shows a completely filled order as before", () => {
    expect(row({})).toEqual({ status: undefined, quantity: "2", notExecuted: false });
  });

  it.each([
    ["CANCELED", "0", "Cancelled", "0 / 2", true],
    ["EXPIRED", "0", "Expired", "0 / 2", true],
    ["REJECTED", "0", "Rejected", "0 / 2", true],
    ["PART_FILLED_CANCELED", "0.5", "Partly filled, cancelled", "0.5 / 2", false],
    ["CANCELED", "0.5", "Partly filled, cancelled", "0.5 / 2", false],
    ["EXPIRED", "0.5", "Partly filled, expired", "0.5 / 2", false],
    ["PART_FILLED", "0.5", "Partly filled", "0.5 / 2", false],
    ["NEW", "0", "Open", "0 / 2", false],
    ["SOME_VENUE_STATE", "0", "SOME_VENUE_STATE", "0 / 2", false],
    ["UNKNOWN", "0", "Status unknown", "0 / 2", false],
    ["", "0", "Status unknown", "0 / 2", false],
    ["FILLED", "1", "Filled", "1 / 2", false],
  ])("%s with %s filled", (status, filled, label, quantity, notExecuted) => {
    expect(row({ status, filled })).toEqual({ status: label, quantity, notExecuted });
  });

  it("does not read an unreadable filled quantity as zero", () => {
    expect(row({ status: "CANCELED", filled: "" })).toEqual({
      status: "Cancelled",
      quantity: "— / 2",
      notExecuted: false,
    });
  });
});
