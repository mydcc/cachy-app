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

import { describe, it, expect } from "vitest";
import { parseVenueResponseEnvelope, readApiEnvelopeResponse } from "./venueResponse";
import { BitunixApiError, OrderStatusUnknownError } from "./tradeErrors";

function mockResponse(body: string, ok: boolean, status: number): Response {
    return {
        ok,
        status,
        text: async () => body,
    } as unknown as Response;
}

describe("parseVenueResponseEnvelope (FEAT-0988)", () => {
    it("returns parsed plain object on HTTP 200 with code 0 and preserves large integer precision", async () => {
        const raw = '{"code":"0","data":{"orderId":1234567890123456789},"msg":"success"}';
        const result = await parseVenueResponseEnvelope<{ data: { orderId: string } }>(
            mockResponse(raw, true, 200),
            "Bitunix",
        );

        expect(result.data.orderId).toBe("1234567890123456789");
    });

    it("throws invalidVenueResponseError on non-JSON HTTP 502 for both reads and mutating writes", async () => {
        for (const isMutating of [false, true]) {
            const err = await parseVenueResponseEnvelope(
                mockResponse("<html>502 Bad Gateway</html>", false, 502),
                "Bitunix",
                { isMutating },
            ).catch((e) => e);

            expect(err).toBeInstanceOf(BitunixApiError);
            expect(err).not.toBeInstanceOf(OrderStatusUnknownError);
            expect(err).toMatchObject({
                code: 502,
                message: "apiErrors.invalidResponse",
                rawMessage: "Bitunix Error: 502",
            });
        }
    });

    it.each([
        ["HTML non-JSON", "<html>OK</html>"],
        ["empty string", ""],
        ["whitespace only", "   \n\t "],
        ["JSON null", "null"],
        ["JSON array", "[]"],
        ["JSON number", "123"],
        ["JSON string", '"ok"'],
        ["JSON boolean", "true"],
    ])(
        "throws invalidVenueResponseError on HTTP 200 %s for non-mutating reads",
        async (_label, body) => {
            const err = await parseVenueResponseEnvelope(
                mockResponse(body, true, 200),
                "Bitunix",
                { isMutating: false },
            ).catch((e) => e);

            expect(err).toBeInstanceOf(BitunixApiError);
            expect(err).not.toBeInstanceOf(OrderStatusUnknownError);
            expect(err).toMatchObject({
                code: 200,
                message: "apiErrors.invalidResponse",
                rawMessage: "Bitunix Error: 200",
            });
        },
    );

    it.each([
        ["HTML non-JSON", "<html>CDN Page</html>"],
        ["empty string", ""],
        ["whitespace only", "   "],
        ["JSON null", "null"],
        ["JSON array", "[1,2]"],
        ["JSON number", "42"],
        ["JSON string", '"accepted"'],
        ["JSON boolean", "false"],
    ])(
        "throws OrderStatusUnknownError (with invalidVenueResponseError cause) on HTTP 200 %s for mutating writes",
        async (_label, body) => {
            const err = await parseVenueResponseEnvelope(
                mockResponse(body, true, 200),
                "Bitunix",
                { isMutating: true },
            ).catch((e) => e);

            expect(err).toBeInstanceOf(OrderStatusUnknownError);
            expect(err).toMatchObject({
                code: "ORDER_STATUS_UNKNOWN",
                message: "orderEntry.errors.statusUnknown",
            });
            expect((err as OrderStatusUnknownError).cause).toBeInstanceOf(BitunixApiError);
            expect((err as OrderStatusUnknownError).cause).toMatchObject({
                code: 200,
                message: "apiErrors.invalidResponse",
                rawMessage: "Bitunix Error: 200",
            });
        },
    );

    it.each([
        ["empty string", ""],
        ["whitespace", "   "],
        ["null", null],
        ["boolean", true],
        ["object", {}],
    ])("fails closed on malformed code (%s) on HTTP 200", async (_label, code) => {
        const err = await parseVenueResponseEnvelope(
            mockResponse(JSON.stringify({ code, msg: "success" }), true, 200),
            "Bitunix",
        ).catch((e) => e);

        expect(err).toBeInstanceOf(BitunixApiError);
        expect((err as BitunixApiError).code).toBe(-1);
    });

    it('preserves HTTP status on !ok even when venue code is "0" or 0', async () => {
        for (const code of ["0", 0]) {
            const err = await parseVenueResponseEnvelope(
                mockResponse(JSON.stringify({ code }), false, 503),
                "Bitget",
            ).catch((e) => e);

            expect(err).toBeInstanceOf(BitunixApiError);
            expect(err).toMatchObject({
                code: 503,
                message: "apiErrors.generic",
                rawMessage: "Bitget Error: 503",
            });
        }
    });

    it("rejects nonzero venue codes on HTTP 200 with venue code preserved", async () => {
        const err = await parseVenueResponseEnvelope(
            mockResponse(JSON.stringify({ code: "10002", msg: "Parameter error" }), true, 200),
            "Bitunix",
            { isMutating: true },
        ).catch((e) => e);

        expect(err).toBeInstanceOf(BitunixApiError);
        expect(err).toMatchObject({
            code: "10002",
            message: "apiErrors.generic",
            rawMessage: "Parameter error",
        });
    });
});

describe("readApiEnvelopeResponse (FEAT-0988)", () => {
    it("unwraps valid HTTP 200 ApiEnvelope payloads", async () => {
        const res = await readApiEnvelopeResponse<{ positions: string[] }>(
            mockResponse(JSON.stringify({ success: true, data: { positions: ["BTCUSDT"] } }), true, 200),
            "Bitunix",
        );

        expect(res).toEqual({ data: { positions: ["BTCUSDT"] } });
    });

    it("returns { data: null, code, message } for HTTP 200 { success: false } and { data: null } for bare {}", async () => {
        const failed = await readApiEnvelopeResponse(
            mockResponse(
                JSON.stringify({
                    success: false,
                    error: { code: "UPSTREAM_ERR", message: "Upstream rejected" },
                }),
                true,
                200,
            ),
            "Bitunix",
        );
        expect(failed).toEqual({
            data: null,
            code: "UPSTREAM_ERR",
            message: "Upstream rejected",
        });

        const bare = await readApiEnvelopeResponse(mockResponse("{}", true, 200), "Bitunix");
        expect(bare).toEqual({ data: null });
    });

    it.each([
        ["non-JSON 502 HTML", "<html>Bad Gateway</html>", false, 502],
        ["empty body 502", "", false, 502],
        ["empty body 200", "", true, 200],
        ["whitespace 200", "   ", true, 200],
        ["JSON null", "null", true, 200],
        ["JSON array", "[]", true, 200],
        ["JSON number", "123", true, 200],
        ["JSON string", '"text"', true, 200],
        ["JSON boolean", "true", true, 200],
    ])(
        "throws invalidVenueResponseError (never SyntaxError) on %s",
        async (_label, body, ok, status) => {
            const err = await readApiEnvelopeResponse(
                mockResponse(body, ok, status),
                "Bitunix",
            ).catch((e) => e);

            expect(err).toBeInstanceOf(BitunixApiError);
            expect(err).not.toBeInstanceOf(SyntaxError);
            expect(err).toMatchObject({
                code: status,
                message: "apiErrors.invalidResponse",
                rawMessage: `Bitunix Error: ${status}`,
            });
        },
    );

    it("throws BitunixApiError carrying HTTP status and envelope error.message on !ok JSON", async () => {
        const withEnvelopeMsg = await readApiEnvelopeResponse(
            mockResponse(
                JSON.stringify({
                    success: false,
                    error: { code: "GATEWAY_TIMEOUT", message: "Proxy upstream timeout" },
                }),
                false,
                502,
            ),
            "Bitunix",
        ).catch((e) => e);

        expect(withEnvelopeMsg).toBeInstanceOf(BitunixApiError);
        expect(withEnvelopeMsg).toMatchObject({
            code: 502,
            message: "apiErrors.generic",
            rawMessage: "Proxy upstream timeout",
        });

        const withoutMsg = await readApiEnvelopeResponse(
            mockResponse(JSON.stringify({ success: false }), false, 503),
            "Bitget",
        ).catch((e) => e);

        expect(withoutMsg).toBeInstanceOf(BitunixApiError);
        expect(withoutMsg).toMatchObject({
            code: 503,
            message: "apiErrors.generic",
            rawMessage: "Bitget Error: 503",
        });
    });
});
