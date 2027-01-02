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

/**
 * BUG-1118 — the cancel-all dispatch. The body matrix lives in
 * `bitgetUtaWrites.test.ts`; this pins the venue path and, above all, that a
 * failed per-order leg inside a `00000` envelope is a failure, not a success
 * the flash-close cleanup reads past.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { bitgetVenue } from "./bitget";
import type { PresignedEnvelope } from "../presignedEnvelope";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const envelope: PresignedEnvelope = {
  apiKey: "test-key",
  signature: "test-signature",
  timestamp: "1791099421047",
  passphrase: "test-passphrase",
};

function requestedUrl(call = 0): URL {
  return new URL(fetchMock.mock.calls[call][0] as string);
}

describe("Bitget UTA cancel-all dispatch (BUG-1118)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("posts to the UTA cancel-symbol-order path", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          code: "00000",
          msg: "success",
          data: [{ orderId: "1", clientOid: "c1", code: "00000", msg: "" }],
        }),
    });

    await bitgetVenue.executeOrder(
      envelope,
      { exchange: "bitget", type: "cancel-all" } as never,
      JSON.stringify({ category: "USDT-FUTURES", symbol: "BTCUSDT" }),
    );

    expect(requestedUrl().pathname).toBe("/api/v3/trade/cancel-symbol-order");
  });

  it("fails when a per-order leg failed inside a 00000 envelope", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          code: "00000",
          msg: "success",
          data: [{ orderId: "1", clientOid: "c1", code: "24056", msg: "notExisted" }],
        }),
    });

    const error = await bitgetVenue
      .executeOrder(
        envelope,
        { exchange: "bitget", type: "cancel-all" } as never,
        JSON.stringify({ category: "USDT-FUTURES", symbol: "BTCUSDT" }),
      )
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(error).toBeInstanceOf(Error);
    expect((error as { venueCode?: string }).venueCode).toBe("24056");
  });

  it("surfaces a venue refusal with the venue code attached", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({ code: "40001", msg: "Invalid Request", data: null }),
    });

    const error = await bitgetVenue
      .executeOrder(envelope, { exchange: "bitget", type: "cancel-all" } as never, "{}")
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect((error as { venueCode?: string }).venueCode).toBe("40001");
  });
});
