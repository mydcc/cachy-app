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

import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "./+server";
import * as clientToken from "../../../lib/server/clientToken";
import { signedEnvelopeRequest } from "../../../tests/helpers/signedEnvelopeRequest";

// Regression (BUG-0062): PlaceOrderSchema didn't declare tradeSide/
// positionId, so the route silently dropped them from the request body
// before forwarding to Bitunix — a HEDGE-mode close order was always
// missing both fields, which Bitunix requires (docs/bitunix-api/
// 07_trade.md:583-584) and rejects the order without them.
//
// FEAT-0405 A5b — place-order is body-signed, so both cases below send a
// pre-signed envelope; the assertions still read the bytes the venue
// receives.

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const getClientAddress = () => "127.0.0.1";

async function placeRequest(payload: Record<string, unknown>) {
  return signedEnvelopeRequest("/api/orders?action=place-order", payload, {}, "bitunix");
}

// BUG-1009: a reducing order carries an account read, which the route runs
// before the order. The mock answers it with the mode a test sets.
let accountMode = "ONE_WAY";

/** The calls that reached the order endpoint, without the account read. */
const orderCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/trade/place_order"));

beforeEach(() => {
  vi.clearAllMocks();
  accountMode = "ONE_WAY";
  vi.spyOn(clientToken, "checkClientToken").mockReturnValue(null);
  fetchMock.mockImplementation(async (url: string) => ({
    ok: true,
    text: async () =>
      String(url).includes("/futures/account")
        ? JSON.stringify({ code: 0, data: [{ positionMode: accountMode }], msg: "Success" })
        : JSON.stringify({ code: 0, data: { orderId: "1" }, msg: "Success" }),
  }));
});

describe("POST /api/orders place-order forwards tradeSide/positionId", () => {
  it("includes tradeSide and positionId in the outbound Bitunix request when provided", async () => {
    accountMode = "HEDGE";
    const { request, url } = await placeRequest({
      exchange: "bitunix",
      type: "place-order",
      symbol: "XRPUSDT",
      side: "BUY",
      orderType: "MARKET",
      qty: "9.1",
      reduceOnly: false,
      tradeSide: "CLOSE",
      positionId: "662491704776252252",
      positionMode: "HEDGE",
    });
    await POST({
      request,
      url,
      getClientAddress,
    } as unknown as Parameters<typeof POST>[0]);

    const [, options] = orderCalls()[0];
    const sentBody = JSON.parse(options.body as string);
    expect(sentBody.reduceOnly).toBe(false);
    expect(sentBody.tradeSide).toBe("CLOSE");
    expect(sentBody.positionId).toBe("662491704776252252");
  });

  it("sends a one-way close inverted and reduce-only, without the Cachy-only positionMode (BUG-1001)", async () => {
    const { request, url } = await placeRequest({
      exchange: "bitunix",
      type: "place-order",
      symbol: "SOLUSDT",
      side: "SELL",
      orderType: "MARKET",
      qty: "1.5",
      reduceOnly: true,
      tradeSide: "CLOSE",
      positionId: "662491704776252252",
      positionMode: "ONE_WAY",
    });
    await POST({
      request,
      url,
      getClientAddress,
    } as unknown as Parameters<typeof POST>[0]);

    expect(orderCalls()).toHaveLength(1);
    const [, options] = orderCalls()[0];
    const sentBody = JSON.parse(options.body as string);
    expect(sentBody.side).toBe("SELL");
    expect(sentBody.reduceOnly).toBe(true);
    expect(sentBody.tradeSide).toBe("CLOSE");
    expect(sentBody.positionId).toBe("662491704776252252");
    expect(sentBody).not.toHaveProperty("positionMode");
  });

  it("omits tradeSide/positionId entirely when not provided (ONE_WAY mode)", async () => {
    const { request, url } = await placeRequest({
      exchange: "bitunix",
      type: "place-order",
      symbol: "XRPUSDT",
      side: "SELL",
      orderType: "MARKET",
      qty: "9.1",
      reduceOnly: true,
    });
    await POST({
      request,
      url,
      getClientAddress,
    } as unknown as Parameters<typeof POST>[0]);

    const [, options] = orderCalls()[0];
    const sentBody = JSON.parse(options.body as string);
    expect(sentBody.tradeSide).toBeUndefined();
    expect(sentBody.positionId).toBeUndefined();
  });
});
