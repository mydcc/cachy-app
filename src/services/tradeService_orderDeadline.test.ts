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

/*
 * BUG-0781 — the client-side deadline on the money path.
 *
 * A half-open link used to hold an order request until the browser gave up,
 * minutes later, and the failure then said nothing about whether the order
 * had reached the venue — so a retry could open a second position. The fix
 * gives every mutating dispatch a 15 s `AbortSignal.timeout` and turns its
 * abort into `OrderStatusUnknownError`, which the UI reads as "check your open
 * orders" rather than "try again". Reads keep their own, longer behaviour.
 *
 * The write half is driven through `closePosition` on Bitget, the public call
 * that places the closing order. Its position read takes a separate path, so
 * the read half calls `signedRequest` directly with the order route's
 * `pending` read: the same transport and the same `isMutating` decision.
 */

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tradeService } from "./tradeService";
import { omsService } from "./omsService";
import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import { BitunixApiError, OrderStatusUnknownError } from "./trade/tradeErrors";
import type { OMSPosition } from "./omsTypes";

vi.mock("./omsService", () => ({
    omsService: {
        getPositions: vi.fn(() => []),
        updatePosition: vi.fn(),
        removePosition: vi.fn(),
        addOptimisticOrder: vi.fn(),
        removeOrder: vi.fn(),
        getOrder: vi.fn(),
        updateOrder: vi.fn(),
    },
}));

vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitget",
        ...migrateAccounts({
            apiKeys: {
                bitget: { key: "test-key", secret: "test-secret", passphrase: "test-pass" },
                bitunix: { key: "test-key", secret: "test-secret" },
            },
        }),
        appAccessToken: "test-token",
        secretsReady: Promise.resolve(),
    },
}));

vi.mock("../stores/market.svelte", () => ({
    marketState: { symbolMeta: {}, data: {} },
}));

vi.mock("../stores/account.svelte", () => ({
    accountState: { hydratePositions: vi.fn() },
}));

vi.mock("../utils/exchange/browserSigning", () => ({
    exchangeSignedFetch: vi.fn(),
    SIGNING_ERRORS: {},
}));

vi.mock("./logger", () => ({
    logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const POSITIONS_BODY = JSON.stringify({
    success: true,
    data: {
        positions: [
            {
                symbol: "BTCUSDT",
                side: "long",
                size: "0.5",
                entryPrice: "50000",
                markPrice: "51000",
                leverage: "10",
                marginMode: "cross",
            },
        ],
    },
});

function respond(body: string): Response {
    return {
        ok: true,
        json: async () => JSON.parse(body),
        text: async () => body,
    } as unknown as Response;
}

type Dispatch = { cachyPath: string; payload: Record<string, unknown>; signal?: AbortSignal };

/**
 * The read answers with one open long; the write does whatever `onWrite`
 * says. Every dispatch is recorded with the signal it carried.
 */
function useVenue(onWrite: () => Promise<Response>): Dispatch[] {
    const seen: Dispatch[] = [];
    vi.mocked(exchangeSignedFetch).mockImplementation(async (args: unknown) => {
        const dispatch = args as Dispatch;
        seen.push(dispatch);
        if (dispatch.cachyPath === "/api/positions") return respond(POSITIONS_BODY);
        return onWrite();
    });
    return seen;
}

const close = () =>
    tradeService.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

/**
 * The OMS as `closePosition` uses it: the venue read writes the fresh
 * position in, and the close sizes off what it reads back.
 */
function useLiveOmsStore() {
    let store: OMSPosition[] = [];
    vi.mocked(omsService.getPositions).mockImplementation(() => [...store]);
    vi.mocked(omsService.updatePosition).mockImplementation((p) => {
        const at = store.findIndex((e) => e.symbol === p.symbol && e.side === p.side);
        if (at >= 0) store[at] = { ...store[at], ...(p as OMSPosition) };
        else store.push({ ...(p as OMSPosition) });
    });
    vi.mocked(omsService.removePosition).mockImplementation((symbol, side) => {
        store = store.filter((e) => !(e.symbol === symbol && e.side === side));
    });
}

describe("BUG-0781 — client-side deadline on mutating dispatches", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useLiveOmsStore();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("gives the write a 15 s abort deadline", async () => {
        const timeout = vi.spyOn(AbortSignal, "timeout");
        const seen = useVenue(async () =>
            respond(JSON.stringify({ code: "0", data: { orderId: "1" } })),
        );

        await close();

        const write = seen.find((d) => d.payload?.type === "place-order");
        expect(write).toBeDefined();
        expect(write?.signal).toBeInstanceOf(AbortSignal);
        const writeTimeoutIndex = timeout.mock.calls.findIndex(([ms]) => ms === 15_000);
        expect(writeTimeoutIndex).toBeGreaterThanOrEqual(0);
        expect(timeout.mock.calls.filter(([ms]) => ms === 15_000)).toHaveLength(1);
        expect(write?.signal).toBe(timeout.mock.results[writeTimeoutIndex].value);
    });

    // `closePosition`'s position read takes its own path, so the read half of
    // the split is driven through `signedRequest` itself, with the order
    // route's `pending` read — same transport, same `isMutating` decision.
    it("gives a read through the same transport no deadline", async () => {
        const timeout = vi.spyOn(AbortSignal, "timeout");
        const seen = useVenue(async () => respond(JSON.stringify({ code: "0", data: [] })));

        await tradeService.signedRequest("/api/orders", { type: "pending", symbol: "BTCUSDT" });

        expect(seen).toHaveLength(1);
        expect(seen[0].cachyPath).toContain("/api/orders");
        expect(seen[0].signal).toBeUndefined();
        expect(timeout).not.toHaveBeenCalled();
    });

    it.each(["TimeoutError", "AbortError"])(
        "reports a write aborted by %s as status unknown, not as a failure to retry",
        async (name) => {
            const abort = new DOMException("deadline", name);
            useVenue(async () => {
                throw abort;
            });

            const outcome = close();

            await expect(outcome).rejects.toBeInstanceOf(OrderStatusUnknownError);
            await expect(outcome).rejects.toMatchObject({
                code: "ORDER_STATUS_UNKNOWN",
                cause: abort,
            });
        },
    );

    it("passes a write's non-abort transport failure through unchanged", async () => {
        const refused = new TypeError("Failed to fetch");
        useVenue(async () => {
            throw refused;
        });

        await expect(close()).rejects.toBe(refused);
    });

    it("never reports an aborted read as an unknown order status", async () => {
        const abort = new DOMException("deadline", "TimeoutError");
        const seen = useVenue(async () => {
            throw abort;
        });

        const outcome = tradeService.signedRequest("/api/orders", {
            type: "pending",
            symbol: "BTCUSDT",
        });

        await expect(outcome).rejects.toBe(abort);
        expect(seen).toHaveLength(1);
    });
});

describe("BUG-0953 — signedRequest preserves venue error code when message is absent", () => {
    it("preserves proxy JSON error text and code on HTTP 502", async () => {
        useVenue(async () => ({
            ok: false,
            status: 502,
            text: async () =>
                JSON.stringify({
                    error: "Bitunix Error: 10002 Parameter error",
                    code: "10002",
                }),
        } as unknown as Response));

        await expect(
            tradeService.signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" }),
        ).rejects.toMatchObject({
            name: "BitunixApiError",
            code: "10002",
            rawMessage: "Bitunix Error: 10002 Parameter error",
        });
    });

    it("includes the venue code in rawMessage instead of 'Unknown API Error' when msg/error are absent", async () => {
        const { settingsState } = await import("../stores/settings.svelte");
        const prev = settingsState.apiProvider;
        settingsState.apiProvider = "bitunix";
        try {
            useVenue(async () => ({
                ok: false,
                status: 502,
                text: async () => JSON.stringify({ code: "10002" }),
            } as unknown as Response));

            const err = await tradeService
                .signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" })
                .catch((e) => e);
            expect(err).toBeInstanceOf(BitunixApiError);
            expect((err as BitunixApiError).code).toBe("10002");
            expect((err as BitunixApiError).rawMessage).toBe("Bitunix Error: 10002");
        } finally {
            settingsState.apiProvider = prev;
        }
    });

    it("fails closed on a malformed code on HTTP 200 instead of returning the body as success", async () => {
        for (const code of ["", "   ", null]) {
            useVenue(async () =>
                ({
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify({ code, msg: "success" }),
                }) as unknown as Response,
            );
            const err = await tradeService
                .signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" })
                .catch((e) => e);
            expect(err).toBeInstanceOf(BitunixApiError);
            expect((err as BitunixApiError).code).toBe(-1);
            expect((err as BitunixApiError).rawMessage).not.toContain("null");
        }
    });

    it("preserves the HTTP status when a failed layer carries venue code \"0\" or 0 (transport classification)", async () => {
        for (const code of ["0", 0]) {
            useVenue(async () =>
                ({
                    ok: false,
                    status: 503,
                    text: async () => JSON.stringify({ code }),
                }) as unknown as Response,
            );

            await expect(
                tradeService.signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" }),
            ).rejects.toMatchObject({ name: "BitunixApiError", code: 503, rawMessage: "Bitget Error: 503" });
        }
    });

    it("falls back to the HTTP status when a failed response omits code and has whitespace msg/error", async () => {
        useVenue(async () =>
            ({
                ok: false,
                status: 502,
                text: async () => JSON.stringify({ msg: "   ", error: "\t" }),
            }) as unknown as Response,
        );

        await expect(
            tradeService.signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" }),
        ).rejects.toMatchObject({ name: "BitunixApiError", code: 502, rawMessage: "Bitget Error: 502" });
    });

    it("ignores whitespace msg/error and preserves a nonzero venue code", async () => {
        useVenue(async () =>
            ({
                ok: false,
                status: 400,
                text: async () => JSON.stringify({ code: "10002", msg: "   ", error: " " }),
            }) as unknown as Response,
        );

        await expect(
            tradeService.signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" }),
        ).rejects.toMatchObject({ name: "BitunixApiError", code: "10002", rawMessage: "Bitget Error: 10002" });
    });

    it("rejects a nonzero venue code on HTTP 200", async () => {
        useVenue(async () =>
            ({
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ code: "10002", msg: "Parameter error" }),
            }) as unknown as Response,
        );

        await expect(
            tradeService.signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" }),
        ).rejects.toMatchObject({ name: "BitunixApiError", code: "10002", rawMessage: "Parameter error" });
    });

    it("labels a codeless failure with the venue that answered (Bitget)", async () => {
        // The module mock's default provider is bitget.
        useVenue(async () =>
            ({
                ok: false,
                status: 400,
                text: async () => JSON.stringify({ code: "40001" }),
            }) as unknown as Response,
        );

        const err = await tradeService
            .signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" })
            .catch((e) => e);
        expect((err as BitunixApiError).rawMessage).toBe("Bitget Error: 40001");
    });

    it("keeps the HTTP status on a non-JSON 502", async () => {
        useVenue(async () =>
            ({
                ok: false,
                status: 502,
                text: async () => "<html>Bad Gateway</html>",
            }) as unknown as Response,
        );

        await expect(
            tradeService.signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" }),
        ).rejects.toMatchObject({
            name: "BitunixApiError",
            code: 502,
            message: "apiErrors.invalidResponse",
            rawMessage: "Bitget Error: 502",
        });
    });

    it.each([
        ["HTML non-JSON", "<html>CDN OK</html>"],
        ["empty string", ""],
        ["JSON null", "null"],
        ["JSON array", "[]"],
        ["JSON primitive", "123"],
    ])(
        "FEAT-0988: throws OrderStatusUnknownError on mutating HTTP 200 %s instead of failing open",
        async (_label, body) => {
            useVenue(async () =>
                ({
                    ok: true,
                    status: 200,
                    text: async () => body,
                }) as unknown as Response,
            );

            const err = await close().catch((e) => e);
            expect(err).toBeInstanceOf(OrderStatusUnknownError);
            expect((err as OrderStatusUnknownError).cause).toBeInstanceOf(BitunixApiError);
            expect((err as OrderStatusUnknownError).cause).toMatchObject({
                code: 200,
                message: "apiErrors.invalidResponse",
                rawMessage: "Bitget Error: 200",
            });
        },
    );

    it.each([
        ["HTML non-JSON", "<html>CDN OK</html>"],
        ["empty string", ""],
        ["JSON null", "null"],
        ["JSON array", "[]"],
        ["JSON primitive", '"ok"'],
    ])(
        "FEAT-0988: throws invalidVenueResponseError on non-mutating HTTP 200 %s",
        async (_label, body) => {
            useVenue(async () =>
                ({
                    ok: true,
                    status: 200,
                    text: async () => body,
                }) as unknown as Response,
            );

            const err = await tradeService
                .signedRequest("/api/orders", { type: "pending", symbol: "SOLUSDT" })
                .catch((e) => e);
            expect(err).toBeInstanceOf(BitunixApiError);
            expect(err).not.toBeInstanceOf(OrderStatusUnknownError);
            expect(err).toMatchObject({
                code: 200,
                message: "apiErrors.invalidResponse",
                rawMessage: "Bitget Error: 200",
            });
        },
    );

    it("FEAT-0988: accepts documented array and { rows } shapes on /api/tpsl reads through signedRequest", async () => {
        const { settingsState } = await import("../stores/settings.svelte");
        const prev = settingsState.apiProvider;
        settingsState.apiProvider = "bitunix";
        try {
            const rows = [{ id: "123", symbol: "BTCUSDT", slPrice: "50000" }];
            useVenue(async () =>
                ({
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify(rows),
                }) as unknown as Response,
            );
            const fromArray = await tradeService.signedRequest("/api/tpsl", {
                exchange: "bitunix",
                action: "pending",
                params: {},
            });
            expect(fromArray).toEqual(rows);

            useVenue(async () =>
                ({
                    ok: true,
                    status: 200,
                    text: async () => JSON.stringify({ rows }),
                }) as unknown as Response,
            );
            const fromWrapped = await tradeService.signedRequest("/api/tpsl", {
                exchange: "bitunix",
                action: "pending",
                params: {},
            });
            expect(fromWrapped).toEqual({ rows });
        } finally {
            settingsState.apiProvider = prev;
        }
    });

    it("FEAT-0988: maps malformed code on mutating HTTP 200 to OrderStatusUnknownError and logs debug detail", async () => {
        const { logger } = await import("./logger");
        const debugSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
        try {
            for (const code of [null, "", "   ", true, {}]) {
                useVenue(async () =>
                    ({
                        ok: true,
                        status: 200,
                        text: async () => JSON.stringify({ code, msg: "success" }),
                    }) as unknown as Response,
                );
                const err = await close().catch((e) => e);
                expect(err).toBeInstanceOf(OrderStatusUnknownError);
                expect((err as OrderStatusUnknownError).cause).toBeInstanceOf(BitunixApiError);
                expect(((err as OrderStatusUnknownError).cause as BitunixApiError).code).toBe(-1);
            }
            expect(debugSpy).toHaveBeenCalledWith(
                "api",
                expect.stringContaining("Order status unknown:"),
            );
        } finally {
            debugSpy.mockRestore();
        }
    });

    it("FEAT-0988: maps response.text() AbortError to OrderStatusUnknownError on mutating HTTP 200 while preserving caller abort", async () => {
        useVenue(async () =>
            ({
                ok: true,
                status: 200,
                text: async () => {
                    throw new DOMException("aborted", "AbortError");
                },
            }) as unknown as Response,
        );

        const err = await close().catch((e) => e);
        expect(err).toBeInstanceOf(OrderStatusUnknownError);
        expect((err as OrderStatusUnknownError).cause).toBeInstanceOf(BitunixApiError);

        const controller = new AbortController();
        controller.abort("caller-cancelled");
        const callerAbortErr = new DOMException("aborted", "AbortError");
        useVenue(async () =>
            ({
                ok: true,
                status: 200,
                text: async () => {
                    throw callerAbortErr;
                },
            }) as unknown as Response,
        );
        const aborted = await tradeService
            .signedRequest(
                "/api/orders",
                { type: "pending", symbol: "SOLUSDT" },
                undefined,
                undefined,
                undefined,
                undefined,
                controller.signal,
            )
            .catch((e) => e);
        expect(aborted).toBe(callerAbortErr);
    });

    it("FEAT-0988: falls back to the sanitized venue error label in debug logs when signedRequest venue msg contains sensitive tokens", async () => {
        const { logger } = await import("./logger");
        const debugSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
        debugSpy.mockClear();
        const straddlingHex = `${"P".repeat(185)}0123456789abcdef0123456789abcdef`;
        try {
            useVenue(async () =>
                new Response(
                    JSON.stringify({
                        code: "10002",
                        msg: `apiKey=sk_live_secret_xyz ${straddlingHex}`,
                    }),
                    { status: 200 },
                ),
            );
            const rejected = await close().catch((e) => e);
            expect(rejected).toBeInstanceOf(BitunixApiError);
            expect(debugSpy).toHaveBeenCalledWith(
                "api",
                "[Bitget] API Exception: Bitget Error: 10002",
            );

            debugSpy.mockClear();
            useVenue(async () =>
                new Response(
                    JSON.stringify({
                        code: null,
                        msg: `SIGNING_PRIVATE_FAIL ${straddlingHex}`,
                    }),
                    { status: 200 },
                ),
            );
            const unknown = await close().catch((e) => e);
            expect(unknown).toBeInstanceOf(OrderStatusUnknownError);
            expect(debugSpy).toHaveBeenCalledWith(
                "api",
                "[Bitget] Order status unknown: Bitget Error: -1",
            );
            for (const call of debugSpy.mock.calls) {
                const line = String(call[1] ?? "");
                expect(line).not.toContain("sk_live_secret_xyz");
                expect(line).not.toContain("SIGNING_PRIVATE_FAIL");
                expect(line).not.toContain("0123456789");
            }
        } finally {
            debugSpy.mockRestore();
        }
    });
});
