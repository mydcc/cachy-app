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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { bitunixVenue } from "./bitunix";
import type { PresignedEnvelope } from "../presignedEnvelope";
import type { NormalizedOrder } from "../../../types/exchange";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const envelope: PresignedEnvelope = {
  apiKey: "test-key",
  signature: "test-signature",
  timestamp: "1791034226097",
  nonce: "test-nonce",
  query: "orderId=o-1",
};

function okOrderDetail(data: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ code: 0, msg: "Success", data }),
  };
}

function baseOrder(overrides: Record<string, unknown> = {}) {
  return {
    orderId: "o-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "50000",
    qty: "1",
    status: "NEW",
    ...overrides,
  };
}

describe("bitunixVenue order-detail normalization (IDEA-0566)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("preserves explicit finite tradeQty and emits empty string when omitted or invalid", async () => {
    for (const [tradeQty, expected] of [
      ["0", "0"],
      [0, "0"],
      ["0.00", "0"],
      ["0.25", "0.25"],
    ] as const) {
      fetchMock.mockResolvedValueOnce(okOrderDetail(baseOrder({ tradeQty })));
      const order = (await bitunixVenue.executeOrder(
        envelope,
        { exchange: "bitunix", type: "order-detail", orderId: "o-1" },
        "",
      )) as NormalizedOrder;
      expect(order.filled).toBe(expected);
    }

    for (const badTradeQty of [undefined, null, "", "NaN", "Infinity", "bogus"]) {
      const raw = baseOrder();
      if (badTradeQty !== undefined) {
        (raw as Record<string, unknown>).tradeQty = badTradeQty;
      }
      fetchMock.mockResolvedValueOnce(okOrderDetail(raw));
      const order = (await bitunixVenue.executeOrder(
        envelope,
        { exchange: "bitunix", type: "order-detail", orderId: "o-1" },
        "",
      )) as NormalizedOrder;
      expect(order.filled).toBe("");
    }
  });

  it("parses reduceOnly strictly as === true", async () => {
    fetchMock.mockResolvedValueOnce(okOrderDetail(baseOrder({ reduceOnly: true })));
    const trueOrder = (await bitunixVenue.executeOrder(
      envelope,
      { exchange: "bitunix", type: "order-detail", orderId: "o-1" },
      "",
    )) as NormalizedOrder;
    expect(trueOrder.reduceOnly).toBe(true);

    for (const nonTrue of [false, "false", "true", 1, undefined]) {
      const raw = baseOrder();
      if (nonTrue !== undefined) {
        (raw as Record<string, unknown>).reduceOnly = nonTrue;
      }
      fetchMock.mockResolvedValueOnce(okOrderDetail(raw));
      const order = (await bitunixVenue.executeOrder(
        envelope,
        { exchange: "bitunix", type: "order-detail", orderId: "o-1" },
        "",
      )) as NormalizedOrder;
      expect(order.reduceOnly).toBe(false);
    }
  });
});
