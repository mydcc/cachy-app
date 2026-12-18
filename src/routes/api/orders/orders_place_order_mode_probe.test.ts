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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "./+server";
import * as clientToken from "../../../lib/server/clientToken";
import { signedEnvelopeRequest } from "../../../tests/helpers/signedEnvelopeRequest";

// BUG-1009 — the route checks a reducing Bitunix order against the position
// mode the *venue* reports, through an account read the client presigned.
// No read, a failed or slow read, or a mode that does not fit: no order.

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const getClientAddress = () => "127.0.0.1";

type Answer = { mode?: unknown; fail?: "reject" | "venue" | "hang" };
let account: Answer = {};

const isAccountRead = (url: unknown) => String(url).includes("/futures/account");
const accountCalls = () => fetchMock.mock.calls.filter(([url]) => isAccountRead(url));
const orderCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/trade/place_order"));

beforeEach(() => {
  vi.clearAllMocks();
  account = { mode: "ONE_WAY" };
  vi.spyOn(clientToken, "checkClientToken").mockReturnValue(null);
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (!isAccountRead(url)) {
      return {
        ok: true,
        text: async () => JSON.stringify({ code: 0, data: { orderId: "1" }, msg: "Success" }),
      };
    }
    if (account.fail === "reject") throw new Error("network down");
    if (account.fail === "hang") {
      return await new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    }
    if (account.fail === "venue") {
      return { ok: true, text: async () => JSON.stringify({ code: 10003, data: null, msg: "bad key" }) };
    }
    return {
      ok: true,
      text: async () =>
        JSON.stringify({
          code: 0,
          data: [account.mode === undefined ? {} : { positionMode: account.mode }],
          msg: "Success",
        }),
    };
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const close = (over: Record<string, unknown> = {}) => ({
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
  ...over,
});

type Edit = (body: Record<string, unknown>) => void;

async function send(payload: Record<string, unknown>, edit?: Edit) {
  const { request, url } = await signedEnvelopeRequest("/api/orders?action=place-order", payload, {}, "bitunix");
  let sent = request;
  if (edit) {
    const body = JSON.parse(await request.text()) as Record<string, unknown>;
    edit(body);
    sent = new Request(url, { method: "POST", headers: request.headers, body: JSON.stringify(body) });
  }
  const response = await POST({ request: sent, url, getClientAddress } as unknown as Parameters<typeof POST>[0]);
  return { response, body: (await response.json()) as Record<string, unknown> };
}

describe("BUG-1009: a reducing Bitunix order is checked against the venue's position mode", () => {
  it("sends a close whose mode matches, after reading the account with the order's own key", async () => {
    const { response } = await send(close());

    expect(response.status).toBe(200);
    expect(accountCalls()).toHaveLength(1);
    expect(orderCalls()).toHaveLength(1);
    const readAt = fetchMock.mock.calls.findIndex(([u]) => isAccountRead(u));
    const orderAt = fetchMock.mock.calls.findIndex(([u]) => String(u).includes("/trade/place_order"));
    expect(readAt).toBeLessThan(orderAt);
    const [url, init] = accountCalls()[0];
    expect(String(url)).toContain("?marginCoin=USDT");
    expect(init.method).toBe("GET");
    expect(init.headers["api-key"]).toBe(orderCalls()[0][1].headers["api-key"]);
  });

  it("refuses a hedge-shaped close on a one-way account (the BUG-1001 shape)", async () => {
    account = { mode: "ONE_WAY" };
    const { response, body } = await send(close({ positionMode: "HEDGE", reduceOnly: false }));

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_MISMATCH");
    expect(orderCalls()).toHaveLength(0);
  });

  it("refuses a one-way-shaped close on a hedge account", async () => {
    account = { mode: "HEDGE" };
    const { response, body } = await send(close({ positionMode: "ONE_WAY", reduceOnly: true }));

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_MISMATCH");
    expect(orderCalls()).toHaveLength(0);
  });

  it("passes a hedge close on a hedge account", async () => {
    account = { mode: "HEDGE" };
    const { response } = await send(close({ positionMode: "HEDGE", reduceOnly: false }));

    expect(response.status).toBe(200);
    expect(orderCalls()).toHaveLength(1);
    expect(JSON.parse(orderCalls()[0][1].body as string)).not.toHaveProperty("positionMode");
  });

  it("refuses a reduce-only order that is not a CLOSE when it arrives without a read", async () => {
    const { response, body } = await send(
      { ...close(), tradeSide: undefined, positionId: undefined, positionMode: undefined },
      (b) => delete b.accountProbe,
    );

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_UNVERIFIED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a close that arrives without the account read, and calls nothing", async () => {
    const { response, body } = await send(close(), (b) => delete b.accountProbe);

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_UNVERIFIED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a query that is not the account read", (b: Record<string, unknown>) => ((b.accountProbe as Record<string, unknown>).query = "symbol=BTCUSDT")],
    ["a stale timestamp", (b: Record<string, unknown>) => ((b.accountProbe as Record<string, unknown>).timestamp = String(Date.now() - 3_600_000))],
    ["an empty signature", (b: Record<string, unknown>) => ((b.accountProbe as Record<string, unknown>).signature = "")],
    ["a probe that is not an object", (b: Record<string, unknown>) => (b.accountProbe = "yes")],
  ])("refuses a close whose read has %s", async (_name, edit) => {
    const { response, body } = await send(close(), edit);

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_UNVERIFIED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the read fails", { fail: "reject" }],
    ["the venue refuses the read", { fail: "venue" }],
    ["the answer holds no position mode", { mode: undefined }],
    ["the position mode is not one the route knows", { mode: "MIXED" }],
  ] as [string, Answer][])("refuses a close when %s", async (_name, answer) => {
    account = answer;
    const { response, body } = await send(close());

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_UNVERIFIED");
    expect(orderCalls()).toHaveLength(0);
  });

  it("refuses a close when the read hangs, after a deadline shorter than the order's own", async () => {
    account = { fail: "hang" };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const pending = send(close());
    // The read starts after signing; the deadline runs from there.
    await vi.waitFor(() => expect(accountCalls()).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(3999);
    expect(orderCalls()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const { response, body } = await pending;

    expect(response.status).toBe(400);
    expect(body.code).toBe("POSITION_MODE_UNVERIFIED");
    expect(orderCalls()).toHaveLength(0);
  });

  it("neither signs nor reads an account for an order that opens exposure", async () => {
    const { request } = await signedEnvelopeRequest(
      "/api/orders?action=place-order",
      {
        exchange: "bitunix",
        type: "place-order",
        symbol: "SOLUSDT",
        side: "BUY",
        orderType: "MARKET",
        qty: "1",
        reduceOnly: false,
      },
      {},
      "bitunix",
    );
    expect(JSON.parse(await request.text())).not.toHaveProperty("accountProbe");

    const { response } = await send({
      exchange: "bitunix",
      type: "place-order",
      symbol: "SOLUSDT",
      side: "BUY",
      orderType: "MARKET",
      qty: "1",
      reduceOnly: false,
    });
    expect(response.status).toBe(200);
    expect(accountCalls()).toHaveLength(0);
  });
});
