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
import { signedEnvelopeRequest, TEST_SIGNING_KEYS } from "../../../tests/helpers/signedEnvelopeRequest";
import { ORDER_ERRORS, type ExchangeError } from "../../../utils/exchange/orderErrors";
import { bitunixVenue } from "../../../utils/server/venues/bitunix";
import { signBitunixRequest } from "../../../utils/crypto/exchangeSigning";
import type { PresignedEnvelope } from "../../../utils/server/presignedEnvelope";

/*
 * Regression (BUG-0219): the route built its outbound payload with `type`,
 * but place_order documents the field as `orderType` and requires it
 * (docs/bitunix-api/07_trade.md:584). No order type reached the exchange.
 *
 * It went unnoticed because the only caller for a long time was
 * close-position, which sends MARKET — whatever Bitunix does with a missing
 * orderType, it happened to match what that path wanted. The first LIMIT
 * order placed through this route is what surfaced it.
 *
 * FEAT-0405 A5b — both actions are body-signed, so the cases below send a
 * pre-signed envelope; the assertions still read the bytes the venue
 * receives.
 */

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const getClientAddress = () => "127.0.0.1";

function sentBody() {
    const [, options] = fetchMock.mock.calls[0];
    return JSON.parse((options as { body: string }).body);
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(clientToken, "checkClientToken").mockReturnValue(null);
    fetchMock.mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify({ code: 0, data: { orderId: "1" }, msg: "Success" }),
    });
});

async function post(action: string, body: Record<string, unknown>) {
    const { request, url } = await signedEnvelopeRequest(
        `/api/orders?action=${action}`,
        { exchange: "bitunix", ...body },
        {},
        "bitunix",
    );
    return POST({
        request,
        url,
        getClientAddress,
    } as unknown as Parameters<typeof POST>[0]);
}

describe("POST /api/orders sends the order type under the name Bitunix documents", () => {
    it("sends orderType, not type, for a LIMIT order", async () => {
        await post("place-order", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "0.02",
            price: "50000",
            effect: "GTC",
        });

        const body = sentBody();
        expect(body.orderType).toBe("LIMIT");
        // The whole defect in one assertion: `type` on the wire is not a field
        // place_order knows, so the order type was simply absent.
        expect(body.type).toBeUndefined();
    });

    it("sends orderType for a MARKET order too", async () => {
        await post("place-order", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "SELL",
            orderType: "MARKET",
            qty: "0.02",
        });

        const body = sentBody();
        expect(body.orderType).toBe("MARKET");
        expect(body.type).toBeUndefined();
    });

    it("refuses Bitunix close-position pre-signing, on direct POST /api/orders, and in bitunixVenue.executeOrder (BUG-0979)", async () => {
        // 1. Pre-signing refusal via buildVenueBody
        await expect(
            post("close-position", {
                type: "close-position",
                symbol: "BTCUSDT",
                side: "SELL",
                amount: "0.02",
            }),
        ).rejects.toThrow(ORDER_ERRORS.VALIDATION_ERROR);
        expect(fetchMock).not.toHaveBeenCalled();

        // 2. Forged direct HTTP POST to /api/orders?action=close-position
        const rawVenueBody = JSON.stringify({
            symbol: "BTCUSDT",
            side: "SELL",
            orderType: "MARKET",
            qty: "0.02",
            reduceOnly: true,
        });
        const signed = await signBitunixRequest(
            TEST_SIGNING_KEYS.apiKey,
            TEST_SIGNING_KEYS.apiSecret,
            {},
            rawVenueBody,
            { timestamp: String(Date.now()) },
        );
        const url = new URL("http://localhost/api/orders?action=close-position");
        const directRes = await POST({
            request: new Request(url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-api-key": TEST_SIGNING_KEYS.apiKey,
                    "x-api-sign": signed.signature,
                    "x-api-timestamp": signed.timestamp,
                    "x-api-nonce": signed.nonce,
                },
                body: JSON.stringify({
                    exchange: "bitunix",
                    type: "close-position",
                    symbol: "BTCUSDT",
                    side: "SELL",
                    amount: "0.02",
                    venueBody: rawVenueBody,
                }),
            }),
            url,
            getClientAddress,
        } as unknown as Parameters<typeof POST>[0]);
        expect(directRes.status).toBe(400);
        const directJson = await directRes.json();
        expect(directJson.code).toBe("VALIDATION_ERROR");
        expect(fetchMock).not.toHaveBeenCalled();

        // 3. Direct venue dispatch refusal (defense-in-depth)
        const envelope: PresignedEnvelope = {
            apiKey: TEST_SIGNING_KEYS.apiKey,
            signature: signed.signature,
            timestamp: signed.timestamp,
            nonce: signed.nonce,
        };
        let caught: unknown;
        try {
            await bitunixVenue.executeOrder(
                envelope,
                {
                    exchange: "bitunix",
                    type: "close-position",
                    symbol: "BTCUSDT",
                    side: "SELL",
                    amount: "0.02",
                    marginCoin: "USDT",
                },
                rawVenueBody,
            );
        } catch (e) {
            caught = e;
        }
        expect(caught).toBeInstanceOf(Error);
        const err = caught as ExchangeError;
        expect(err.message).toBe(ORDER_ERRORS.VALIDATION_ERROR);
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects Bitunix place-order tradeSide=CLOSE with reduceOnly=true or missing positionId before dispatch (BUG-0979)", async () => {
        // Pre-signing refusals
        await expect(
            post("place-order", {
                type: "place-order",
                symbol: "BTCUSDT",
                side: "BUY",
                orderType: "MARKET",
                qty: "0.02",
                reduceOnly: true,
                tradeSide: "CLOSE",
                positionId: "pos-1",
                positionMode: "HEDGE",
            }),
        ).rejects.toThrow(ORDER_ERRORS.VALIDATION_ERROR);

        // BUG-1001: a one-way close without reduceOnly would buy onto a long.
        await expect(
            post("place-order", {
                type: "place-order",
                symbol: "BTCUSDT",
                side: "SELL",
                orderType: "MARKET",
                qty: "0.02",
                reduceOnly: false,
                tradeSide: "CLOSE",
                positionId: "pos-1",
                positionMode: "ONE_WAY",
            }),
        ).rejects.toThrow(ORDER_ERRORS.VALIDATION_ERROR);

        // BUG-1001: a close that names no position mode cannot be checked.
        await expect(
            post("place-order", {
                type: "place-order",
                symbol: "BTCUSDT",
                side: "BUY",
                orderType: "MARKET",
                qty: "0.02",
                reduceOnly: false,
                tradeSide: "CLOSE",
                positionId: "pos-1",
            }),
        ).rejects.toThrow(ORDER_ERRORS.VALIDATION_ERROR);

        await expect(
            post("place-order", {
                type: "place-order",
                symbol: "BTCUSDT",
                side: "BUY",
                orderType: "MARKET",
                qty: "0.02",
                reduceOnly: false,
                tradeSide: "CLOSE",
            }),
        ).rejects.toThrow(ORDER_ERRORS.VALIDATION_ERROR);
        expect(fetchMock).not.toHaveBeenCalled();

        // Direct HTTP POST bypass attempt (reduceOnly=true + tradeSide=CLOSE)
        const forgedBody = JSON.stringify({
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.02",
            reduceOnly: true,
            tradeSide: "CLOSE",
            positionId: "pos-1",
        });
        const signed = await signBitunixRequest(
            TEST_SIGNING_KEYS.apiKey,
            TEST_SIGNING_KEYS.apiSecret,
            {},
            forgedBody,
            { timestamp: String(Date.now()) },
        );
        const url = new URL("http://localhost/api/orders?action=place-order");
        const directRes = await POST({
            request: new Request(url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-api-key": TEST_SIGNING_KEYS.apiKey,
                    "x-api-sign": signed.signature,
                    "x-api-timestamp": signed.timestamp,
                    "x-api-nonce": signed.nonce,
                },
                body: JSON.stringify({
                    exchange: "bitunix",
                    type: "place-order",
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: true,
                    tradeSide: "CLOSE",
                    positionId: "pos-1",
                    venueBody: forgedBody,
                }),
            }),
            url,
            getClientAddress,
        } as unknown as Parameters<typeof POST>[0]);
        expect(directRes.status).toBe(400);
        const directJson = await directRes.json();
        expect(directJson.code).toBe("VALIDATION_ERROR");
        expect(fetchMock).not.toHaveBeenCalled();

        // Direct venue executeOrder defense-in-depth:
        const envelope: PresignedEnvelope = {
            apiKey: TEST_SIGNING_KEYS.apiKey,
            signature: signed.signature,
            timestamp: signed.timestamp,
            nonce: signed.nonce,
        };

        // 1) Payload-side CLOSE contract violation isolated against a valid OPEN wire body
        await expect(
            bitunixVenue.executeOrder(
                envelope,
                {
                    exchange: "bitunix",
                    type: "place-order",
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: true,
                    tradeSide: "CLOSE",
                    positionId: "pos-1",
                    positionMode: "HEDGE",
                    marginCoin: "USDT",
                },
                JSON.stringify({
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: false,
                    tradeSide: "OPEN",
                }),
            ),
        ).rejects.toMatchObject({
            message: ORDER_ERRORS.VALIDATION_ERROR,
            code: "VALIDATION_ERROR",
            status: 400,
            details: expect.stringContaining("must set reduceOnly=false"),
        });

        // 2) Wire-side CLOSE contract violation (missing positionId)
        await expect(
            bitunixVenue.executeOrder(
                envelope,
                {
                    exchange: "bitunix",
                    type: "place-order",
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: false,
                    marginCoin: "USDT",
                },
                JSON.stringify({
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: false,
                    tradeSide: "CLOSE",
                }),
            ),
        ).rejects.toMatchObject({
            message: ORDER_ERRORS.VALIDATION_ERROR,
            code: "VALIDATION_ERROR",
            status: 400,
            details: expect.stringContaining("requires a non-empty positionId"),
        });

        // 3) Empty venueBody refused fail-closed
        await expect(
            bitunixVenue.executeOrder(
                envelope,
                {
                    exchange: "bitunix",
                    type: "place-order",
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: false,
                    tradeSide: "OPEN",
                    marginCoin: "USDT",
                },
                "",
            ),
        ).rejects.toMatchObject({
            message: ORDER_ERRORS.VALIDATION_ERROR,
            code: "VALIDATION_ERROR",
            status: 400,
            details: expect.stringContaining("Missing"),
        });

        // 4) Payload/wire mismatch (valid OPEN payload paired with valid CLOSE wire body)
        await expect(
            bitunixVenue.executeOrder(
                envelope,
                {
                    exchange: "bitunix",
                    type: "place-order",
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: false,
                    tradeSide: "OPEN",
                    marginCoin: "USDT",
                },
                JSON.stringify({
                    symbol: "BTCUSDT",
                    side: "BUY",
                    orderType: "MARKET",
                    qty: "0.02",
                    reduceOnly: false,
                    tradeSide: "CLOSE",
                    positionId: "pos-1",
                }),
            ),
        ).rejects.toMatchObject({
            message: ORDER_ERRORS.VALIDATION_ERROR,
            code: "VALIDATION_ERROR",
            status: 400,
            details: expect.stringContaining("does not match payload"),
        });

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("still routes Bitget UTA close-position through POST /api/orders untouched (BUG-0979)", async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ code: "00000", msg: "success", data: { orderId: "bg-1" } }),
        });

        const { request, url } = await signedEnvelopeRequest(
            "/api/orders?action=close-position",
            {
                exchange: "bitget",
                type: "close-position",
                symbol: "BTCUSDT",
                side: "SELL",
                amount: "0.02",
                posSide: "LONG",
                marginMode: "cross",
            },
            {},
            "bitget",
        );

        const res = await POST({
            request,
            url,
            getClientAddress,
        } as unknown as Parameters<typeof POST>[0]);

        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [upstreamUrl, options] = fetchMock.mock.calls[0];
        expect(String(upstreamUrl)).toContain("/api/v3/trade/place-order");
        const forwarded = JSON.parse((options as { body: string }).body);
        expect(forwarded.posSide).toBe("long");
        expect(forwarded.orderType).toBe("market");
        expect(forwarded.reduceOnly).toBeUndefined();
    });

    // Signed correctly, so only the order builder can refuse it.
    it.each([
        ["a triggerPrice", { orderType: "MARKET", triggerPrice: "49000" }],
        ["a trigger order type", { orderType: "STOP_MARKET" }],
    ])("refuses a Bitunix place-order with %s before anything is sent", async (_case, extra) => {
        const order = { symbol: "BTCUSDT", side: "SELL", qty: "0.02", reduceOnly: false, ...extra };
        const rawVenueBody = JSON.stringify(order);
        const signed = await signBitunixRequest(
            TEST_SIGNING_KEYS.apiKey,
            TEST_SIGNING_KEYS.apiSecret,
            {},
            rawVenueBody,
            { timestamp: String(Date.now()) },
        );
        const url = new URL("http://localhost/api/orders?action=place-order");
        const response = await POST({
            request: new Request(url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-api-key": TEST_SIGNING_KEYS.apiKey,
                    "x-api-sign": signed.signature,
                    "x-api-timestamp": signed.timestamp,
                    "x-api-nonce": signed.nonce,
                },
                body: JSON.stringify({ exchange: "bitunix", type: "place-order", ...order, venueBody: rawVenueBody }),
            }),
            url,
            getClientAddress,
        } as unknown as Parameters<typeof POST>[0]);

        expect(response.status).toBe(400);
        expect((await response.json()).code).toBe("VALIDATION_ERROR");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("still requires a price for a LIMIT order", async () => {
        // The LIMIT-price check reads the renamed field; if it had been left
        // reading `type` it would silently stop checking anything.
        //
        // FEAT-0405 A5b — the check now fires at signing time, before any
        // envelope exists: an unsignable payload is refused by the builder
        // rather than travelling to the route and failing there.
        await expect(
            post("place-order", {
                type: "place-order",
                symbol: "BTCUSDT",
                side: "BUY",
                orderType: "LIMIT",
                qty: "0.02",
            }),
        ).rejects.toThrow();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
