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
    ])("fails closed with BitunixApiError on malformed code (%s) on non-mutating HTTP 200", async (_label, code) => {
        const err = await parseVenueResponseEnvelope(
            mockResponse(JSON.stringify({ code, msg: "success" }), true, 200),
            "Bitunix",
            { isMutating: false },
        ).catch((e) => e);

        expect(err).toBeInstanceOf(BitunixApiError);
        expect(err).not.toBeInstanceOf(OrderStatusUnknownError);
        expect((err as BitunixApiError).code).toBe(-1);
    });

    it.each([
        ["empty string", ""],
        ["whitespace", "   "],
        ["null", null],
        ["boolean", true],
        ["object", {}],
    ])(
        "maps malformed code (%s) on mutating HTTP 200 to OrderStatusUnknownError",
        async (_label, code) => {
            const err = await parseVenueResponseEnvelope(
                mockResponse(JSON.stringify({ code, msg: "success" }), true, 200),
                "Bitunix",
                { isMutating: true },
            ).catch((e) => e);

            expect(err).toBeInstanceOf(OrderStatusUnknownError);
            expect((err as OrderStatusUnknownError).cause).toBeInstanceOf(BitunixApiError);
            expect(((err as OrderStatusUnknownError).cause as BitunixApiError).code).toBe(-1);
        },
    );

    it("permits JSON array bodies only when allowArray is true on non-mutating HTTP 200", async () => {
        const rows = [{ id: "123", symbol: "BTCUSDT" }];
        const okRes = await parseVenueResponseEnvelope<typeof rows>(
            mockResponse(JSON.stringify(rows), true, 200),
            "Bitunix",
            { isMutating: false, allowArray: true },
        );
        expect(okRes).toEqual(rows);

        const mutatingErr = await parseVenueResponseEnvelope(
            mockResponse(JSON.stringify(rows), true, 200),
            "Bitunix",
            { isMutating: true, allowArray: true },
        ).catch((e) => e);
        expect(mutatingErr).toBeInstanceOf(OrderStatusUnknownError);

        const httpErr = await parseVenueResponseEnvelope(
            mockResponse(JSON.stringify(rows), false, 502),
            "Bitunix",
            { isMutating: false, allowArray: true },
        ).catch((e) => e);
        expect(httpErr).toBeInstanceOf(BitunixApiError);
        expect((httpErr as BitunixApiError).code).toBe(502);
    });

    it("maps response.text() rejection fail-closed while preserving caller aborts", async () => {
        const streamAbort = () =>
            ({
                ok: true,
                status: 200,
                text: async () => {
                    throw new DOMException("aborted", "AbortError");
                },
            }) as unknown as Response;

        const mutatingErr = await parseVenueResponseEnvelope(streamAbort(), "Bitunix", {
            isMutating: true,
        }).catch((e) => e);
        expect(mutatingErr).toBeInstanceOf(OrderStatusUnknownError);
        expect((mutatingErr as OrderStatusUnknownError).cause).toMatchObject({
            name: "BitunixApiError",
            code: 200,
            message: "apiErrors.invalidResponse",
        });

        const readErr = await parseVenueResponseEnvelope(streamAbort(), "Bitunix", {
            isMutating: false,
        }).catch((e) => e);
        expect(readErr).toBeInstanceOf(BitunixApiError);
        expect(readErr).not.toBeInstanceOf(OrderStatusUnknownError);
        expect(readErr).toMatchObject({ code: 200, message: "apiErrors.invalidResponse" });

        const badStatusErr = await parseVenueResponseEnvelope(
            {
                ok: false,
                status: 502,
                text: async () => {
                    throw new DOMException("aborted", "AbortError");
                },
            } as unknown as Response,
            "Bitunix",
            { isMutating: true },
        ).catch((e) => e);
        expect(badStatusErr).toBeInstanceOf(BitunixApiError);
        expect(badStatusErr).not.toBeInstanceOf(OrderStatusUnknownError);
        expect(badStatusErr).toMatchObject({ code: 502, message: "apiErrors.invalidResponse" });

        const controller = new AbortController();
        controller.abort("user-cancel");
        const abortErr = new DOMException("aborted", "AbortError");
        const callerAborted = await parseVenueResponseEnvelope(
            {
                ok: true,
                status: 200,
                text: async () => {
                    throw abortErr;
                },
            } as unknown as Response,
            "Bitunix",
            { isMutating: true, callerSignal: controller.signal },
        ).catch((e) => e);
        expect(callerAborted).toBe(abortErr);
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

    it("maps response.text() rejection to invalidVenueResponseError while preserving caller aborts", async () => {
        const streamErr = await readApiEnvelopeResponse(
            {
                ok: false,
                status: 502,
                text: async () => {
                    throw new DOMException("aborted", "AbortError");
                },
            } as unknown as Response,
            "Bitunix",
        ).catch((e) => e);
        expect(streamErr).toBeInstanceOf(BitunixApiError);
        expect(streamErr).toMatchObject({
            code: 502,
            message: "apiErrors.invalidResponse",
            rawMessage: "Bitunix Error: 502",
        });

        const controller = new AbortController();
        controller.abort("cancel");
        const abortErr = new DOMException("aborted", "AbortError");
        const callerAborted = await readApiEnvelopeResponse(
            {
                ok: true,
                status: 200,
                text: async () => {
                    throw abortErr;
                },
            } as unknown as Response,
            "Bitunix",
            { callerSignal: controller.signal },
        ).catch((e) => e);
        expect(callerAborted).toBe(abortErr);
    });

    it("treats non-boolean success values as fail-closed no-data", async () => {
        for (const success of ["false", 0, null, "true"]) {
            const res = await readApiEnvelopeResponse(
                mockResponse(
                    JSON.stringify({
                        success,
                        data: { positions: [{ symbol: "BTCUSDT" }] },
                        error: { code: "BAD_FLAG", message: "Non-boolean success" },
                    }),
                    true,
                    200,
                ),
                "Bitunix",
            );
            expect(res.data).toBeNull();
            expect(res.code).toBe("BAD_FLAG");
            expect(res.message).toBe("Non-boolean success");
        }
    });

    it("caps long proxy error text at 200 chars and strips sensitive tokens back to the status label", async () => {
        const longText = "X".repeat(300);
        const capped = await readApiEnvelopeResponse(
            mockResponse(JSON.stringify({ success: false, error: { message: longText } }), false, 502),
            "Bitunix",
        ).catch((e) => e);
        expect(capped).toBeInstanceOf(BitunixApiError);
        expect((capped as BitunixApiError).rawMessage.length).toBeLessThanOrEqual(200);
        expect((capped as BitunixApiError).rawMessage.endsWith("…")).toBe(true);

        for (const leaky of [
            "SIGNING_INVALID_KEY rejected",
            "Authorization Bearer supersecrettoken123",
            "apiKey=my-live-key-value failed",
            "sig 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        ]) {
            const err = await readApiEnvelopeResponse(
                mockResponse(JSON.stringify({ success: false, error: { message: leaky } }), false, 502),
                "Bitunix",
            ).catch((e) => e);
            expect(err).toBeInstanceOf(BitunixApiError);
            expect((err as BitunixApiError).rawMessage).toBe("Bitunix Error: 502");

            const okFailed = await readApiEnvelopeResponse(
                mockResponse(JSON.stringify({ success: false, error: { code: "E1", message: leaky } }), true, 200),
                "Bitunix",
            );
            expect(okFailed.data).toBeNull();
            expect(okFailed.message).toBeUndefined();
        }
    });

    it("detects >=32-char hex secrets straddling the 200-char boundary before truncation and sanitizes envelope codes", async () => {
        const straddlingHex = `${"A".repeat(185)}0123456789abcdef0123456789abcdef`;
        const err = await readApiEnvelopeResponse(
            mockResponse(
                JSON.stringify({ success: false, error: { message: straddlingHex } }),
                false,
                502,
            ),
            "Bitunix",
        ).catch((e) => e);
        expect(err).toBeInstanceOf(BitunixApiError);
        expect((err as BitunixApiError).rawMessage).toBe("Bitunix Error: 502");
        expect((err as BitunixApiError).rawMessage).not.toContain("0123456789");

        const sensitiveCode = await readApiEnvelopeResponse(
            mockResponse(
                JSON.stringify({
                    success: false,
                    error: {
                        code: "SIGNING_SECRET_LEAK",
                        message: "Upstream error",
                    },
                }),
                true,
                200,
            ),
            "Bitunix",
        );
        expect(sensitiveCode.data).toBeNull();
        expect(sensitiveCode.code).toBeUndefined();
        expect(sensitiveCode.message).toBe("Upstream error");

        const longCode = await readApiEnvelopeResponse(
            mockResponse(
                JSON.stringify({
                    success: false,
                    error: {
                        code: "ERR_".repeat(30),
                        message: "Upstream error",
                    },
                }),
                true,
                200,
            ),
            "Bitunix",
        );
        expect(longCode.data).toBeNull();
        expect(typeof longCode.code).toBe("string");
        expect(String(longCode.code).length).toBeLessThanOrEqual(64);
    });
});
