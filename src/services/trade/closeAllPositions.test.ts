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
 * The port contract for the close-all lane.
 *
 * The facade suites cover the flatten through the `tradeService`
 * singleton. That cannot reach this module's own seams: whether the
 * bitunix path verifies flat after the bulk close instead of trusting it,
 * whether the fallback flattens through the single-close lane with full
 * intent, and whether the catch tail reports exactly once through the
 * owner-side port. Injecting the ports is what makes those observable.
 */

import { describe, it, expect, vi } from "vitest";
import {
    createCloseAllPositionsService,
    type CloseAllPositionsPorts,
    type CloseAllSessionSnapshot,
} from "./closeAllPositions";
import { TRADE_ERRORS } from "./tradeErrors";

const loggerMock = vi.hoisted(() => ({
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
}));
vi.mock("../logger", () => ({
    logger: loggerMock,
}));

/**
 * Ports that fail loudly on anything they are not supposed to reach, so an
 * unexpected call is an assertion failure rather than a silent pass.
 *
 * Typed as `CloseAllPositionsPorts` with no cast: adding a required port to
 * the interface fails compilation here until a default is added, which is
 * the point — a new dependency must be a conscious choice, not a silent
 * import.
 */
function session(overrides: Partial<CloseAllSessionSnapshot> = {}): CloseAllSessionSnapshot {
    return {
        epochSeq: 1,
        provider: "bitunix",
        accountId: "acc-1",
        accountFingerprint: "fp-1",
        paperMode: false,
        ...overrides,
    };
}

function ports(overrides: Partial<CloseAllPositionsPorts> = {}): CloseAllPositionsPorts {
    const activeVenue = overrides.activeVenue ?? (() => "bitunix");
    return {
        activeVenue,
        captureSession: () => session({ provider: activeVenue() }),
        gatedRequest: () => {
            throw new Error("unexpected gatedRequest");
        },
        readFreshPositions: async () => [],
        verifyFlat: async () => ({ leftover: [], unverified: false }),
        reportFlattenShortfall: () => {
            throw new Error("unexpected reportFlattenShortfall");
        },
        closePosition: async () => {
            throw new Error("unexpected closePosition");
        },
        cachedPositions: () => [],
        reportCloseAllFailure: () => {
            throw new Error("unexpected reportCloseAllFailure");
        },
        paceBulkClose: async () => {},
        ...overrides,
    };
}

describe("closeAllPositions lane", () => {
    it("sends the native bulk close on bitunix when symbol-scoped and verifies flat", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const verifyFlat = vi.fn(async () => ({ leftover: [], unverified: false }));
        const reportFlattenShortfall = vi.fn();
        const svc = createCloseAllPositionsService(
            ports({ gatedRequest, verifyFlat, reportFlattenShortfall }),
        );

        const result = await svc.closeAllPositions("BTCUSDT");

        expect(result).toEqual({ closedCount: 1, responses: [{ code: "0" }] });
        expect(seen).toHaveLength(1);
        const intent = seen[0] as {
            kind: unknown;
            payload: Record<string, unknown>;
            displayed: Record<string, unknown>;
        };
        expect(intent.kind).toBe("bulk");
        expect(intent.payload["type"]).toBe("close-all-positions");
        expect(intent.payload["symbol"]).toBe("BTCUSDT");
        expect(intent.displayed["symbol"]).toBe("BTCUSDT");
        // Verified after the bulk close: a mid-flatten race or partial fill
        // must not report success while anything remains open.
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", "BTCUSDT");
        expect(reportFlattenShortfall).not.toHaveBeenCalled();
    });

    it("BUG-0970: closes account-wide Bitunix positions per fresh unique symbol sequentially, never sending symbol-less {}", async () => {
        const events: string[] = [];
        const seen: Array<{ kind: unknown; payload: Record<string, unknown>; displayed: Record<string, unknown> }> = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: {
            kind: unknown;
            payload: Record<string, unknown>;
            displayed: Record<string, unknown>;
        }) => {
            events.push(`close:${String(intent.payload["symbol"])}`);
            seen.push(intent);
            return { code: "0" };
        });
        const paceBulkClose = vi.fn(async () => {
            events.push("pace");
        });
        const readFreshPositions = vi.fn(async () => [
            { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
            { symbol: "BTCUSDT", side: "SHORT", marginMode: "CROSS" },
            { symbol: "ETHUSDT", side: "SHORT", marginMode: "ISOLATED" },
        ]);
        const verifyFlat = vi.fn(async () => {
            events.push("verifyFlat");
            return { leftover: [], unverified: false };
        });
        const svc = createCloseAllPositionsService(
            ports({ readFreshPositions, gatedRequest, paceBulkClose, verifyFlat }),
        );

        await svc.closeAllPositions();

        expect(readFreshPositions).toHaveBeenCalledWith("bitunix", undefined);
        expect(seen).toHaveLength(2);
        expect(seen.map((i) => i.payload)).toEqual([
            { type: "close-all-positions", symbol: "BTCUSDT" },
            { type: "close-all-positions", symbol: "ETHUSDT" },
        ]);
        expect(seen.map((i) => i.displayed)).toEqual([
            { symbol: "BTCUSDT" },
            { symbol: "ETHUSDT" },
        ]);
        expect(paceBulkClose).toHaveBeenCalledTimes(2);
        expect(events).toEqual([
            "pace",
            "close:BTCUSDT",
            "pace",
            "close:ETHUSDT",
            "verifyFlat",
        ]);
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", undefined);
    });

    it("BUG-0970: succeeds with zero close calls when both fresh read and cache are empty", async () => {
        const gatedRequest = vi.fn();
        const verifyFlat = vi.fn(async () => ({ leftover: [], unverified: false }));
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [],
                cachedPositions: () => [],
                gatedRequest,
                verifyFlat,
            }),
        );

        const res = await svc.closeAllPositions();

        expect(res).toEqual({ closedCount: 0, responses: [] });
        expect(gatedRequest).not.toHaveBeenCalled();
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", undefined);
    });

    it("BUG-0970: closes cached symbols and marks unverified with cache-mismatch reason when fresh read returns [] while cache has open positions (no false-flat)", async () => {
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            return { code: "0" };
        });
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [],
                cachedPositions: () => [
                    { symbol: "BTCUSDT", side: "long" },
                    { symbol: "ETHUSDT", side: "short" },
                ],
                gatedRequest,
                verifyFlat: async () => ({ leftover: [], unverified: false }),
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(seenSymbols).toEqual(["BTCUSDT", "ETHUSDT"]);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                unverified: true,
                failedCount: 0,
                leftover: [],
                failureCauses: [expect.objectContaining({ message: "trade.closeAllCacheMismatch" })],
            }),
        );
    });

    it("BUG-0970: never dispatches ghost closes for stale cached symbols absent from a non-empty fresh read, and closes largest notional first", async () => {
        const seenSymbols: unknown[] = [];
        const progress: Array<{ completed: number; total: number; currentSymbol?: string }> = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            return { code: "0" };
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [
                    { symbol: "ETHUSDT", side: "LONG", size: "0.1", markPrice: "1000", marginMode: "CROSS" },
                    { symbol: "BTCUSDT", side: "SHORT", size: "2", markPrice: "50000", marginMode: "CROSS" },
                ],
                cachedPositions: () => [
                    { symbol: "GHOSTUSDT", side: "long" },
                    { symbol: "ETHUSDT", side: "long" },
                ],
                gatedRequest,
                verifyFlat: async () => ({ leftover: [], unverified: false }),
            }),
        );

        const res = await svc.closeAllPositions(undefined, {
            onProgress: (p) => progress.push(p),
        });

        // BTCUSDT ($100k) closes before ETHUSDT ($100); GHOSTUSDT is never dispatched.
        expect(seenSymbols).toEqual(["BTCUSDT", "ETHUSDT"]);
        expect(res).toEqual({
            closedCount: 2,
            responses: [{ code: "0" }, { code: "0" }],
        });
        // Emits once per symbol pre-dispatch (no duplicate post-close emission).
        expect(progress).toEqual([
            { completed: 0, total: 2, currentSymbol: "BTCUSDT" },
            { completed: 1, total: 2, currentSymbol: "ETHUSDT" },
        ]);
    });

    it("BUG-0970: closes cached symbols on pre-read throw and succeeds when verifyFlat proves the exchange flat", async () => {
        const readErr = new Error(TRADE_ERRORS.FETCH_FAILED);
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            return { code: "0" };
        });
        const verifyFlat = vi.fn(async () => ({ leftover: [], unverified: false }));
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => {
                    throw readErr;
                },
                cachedPositions: () => [{ symbol: "SOLUSDT", side: "long" }],
                gatedRequest,
                verifyFlat,
            }),
        );

        const res = await svc.closeAllPositions();
        expect(seenSymbols).toEqual(["SOLUSDT"]);
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", undefined);
        expect(res).toEqual({ closedCount: 1, responses: [{ code: "0" }] });
    });

    it("BUG-0970: reports shortfall with pre-read cause when pre-read throws and verifyFlat also fails", async () => {
        const readErr = new Error(TRADE_ERRORS.FETCH_FAILED);
        const gatedRequest = vi.fn(async () => ({ code: "0" }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => {
                    throw readErr;
                },
                cachedPositions: () => [{ symbol: "SOLUSDT", side: "long" }],
                gatedRequest,
                verifyFlat: async () => ({ leftover: [], unverified: true }),
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                unverified: true,
                failureCauses: [readErr],
            }),
        );
    });

    it("BUG-0970: trips the circuit breaker after 3 consecutive transport/timeout errors while continuing past business/refusal errors", async () => {
        const timeoutErr = Object.assign(new Error("orderEntry.errors.statusUnknown"), {
            name: "OrderStatusUnknownError",
        });
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            throw timeoutErr;
        });
        const verifyFlat = vi.fn(async () => ({ leftover: ["SOLUSDT", "XRPUSDT"], unverified: false }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "BNBUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "SOLUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "XRPUSDT", side: "LONG", marginMode: "CROSS" },
                ],
                gatedRequest,
                verifyFlat,
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);
        // Stops after 3 consecutive transport timeouts rather than waiting through all 5.
        expect(seenSymbols).toEqual(["BTCUSDT", "ETHUSDT", "BNBUSDT"]);
        expect(verifyFlat).toHaveBeenCalledTimes(1);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                failedSymbols: ["BTCUSDT", "ETHUSDT", "BNBUSDT"],
                leftover: ["SOLUSDT", "XRPUSDT"],
                unverified: true,
            }),
        );
    });

    it("BUG-0953: treats HTTP 503 with venue code \"0\" from venueEnvelopeFailure as a transport failure for the circuit breaker", async () => {
        const { venueEnvelopeFailure } = await import("./tradeErrors");
        const envelopeErr = venueEnvelopeFailure({
            ok: false,
            status: 503,
            code: "0",
            msg: undefined,
            error: undefined,
            venueLabel: "Bitunix",
        });
        expect(envelopeErr).not.toBeNull();
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            throw envelopeErr;
        });
        const verifyFlat = vi.fn(async () => ({ leftover: ["SOLUSDT"], unverified: false }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "BNBUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "SOLUSDT", side: "LONG", marginMode: "CROSS" },
                ],
                gatedRequest,
                verifyFlat,
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);
        expect(seenSymbols).toEqual(["BTCUSDT", "ETHUSDT", "BNBUSDT"]);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                failedSymbols: ["BTCUSDT", "ETHUSDT", "BNBUSDT"],
                leftover: ["SOLUSDT"],
                unverified: true,
            }),
        );
    });

    it("BUG-0970: drops post-verify leftover symbols from the new account if session switches during verifyFlat", async () => {
        let current = session({ epochSeq: 1, accountId: "acc-1", accountFingerprint: "fp-1" });
        const gatedRequest = vi.fn(async () => ({ code: "0" }));
        const verifyFlat = vi.fn(async () => {
            current = session({ epochSeq: 2, accountId: "acc-2", accountFingerprint: "fp-2" });
            return { leftover: ["NEWACCOUNTUSDT"], unverified: false };
        });
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                captureSession: () => current,
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                ],
                gatedRequest,
                verifyFlat,
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                leftover: [],
                unverified: true,
                failureCauses: [expect.objectContaining({ message: "orderGate.sessionRotated" })],
            }),
        );
    });

    it("BUG-0970: covers scoped Bitunix abort, session switch, post-verify switch, and OrderStatusUnknownError", async () => {
        // 1. Pre-aborted signal skips gatedRequest, runs verifyFlat, reports shortfall.
        const controller = new AbortController();
        controller.abort("cancelled");
        const gatedRequest = vi.fn();
        const verifyFlat = vi.fn(async () => ({ leftover: ["BTCUSDT"], unverified: false }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc1 = createCloseAllPositionsService(
            ports({ gatedRequest, verifyFlat, reportFlattenShortfall }),
        );
        await expect(
            svc1.closeAllPositions("BTCUSDT", { signal: controller.signal }),
        ).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);
        expect(gatedRequest).not.toHaveBeenCalled();
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", "BTCUSDT");
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({ leftover: ["BTCUSDT"], unverified: true }),
        );

        // 2. Scoped session switch during verifyFlat drops new-account leftover.
        let current = session({ epochSeq: 1, accountId: "acc-1" });
        const reportShortfall2 = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc2 = createCloseAllPositionsService(
            ports({
                captureSession: () => current,
                gatedRequest: vi.fn(async () => ({ code: "0" })),
                verifyFlat: vi.fn(async () => {
                    current = session({ epochSeq: 2, accountId: "acc-2" });
                    return { leftover: ["BTCUSDT"], unverified: false };
                }),
                reportFlattenShortfall: reportShortfall2,
            }),
        );
        await expect(svc2.closeAllPositions("BTCUSDT")).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);
        expect(reportShortfall2).toHaveBeenCalledWith(
            expect.objectContaining({ leftover: [], unverified: true }),
        );

        // 3. Scoped OrderStatusUnknownError still verifies flat and reports shortfall.
        const unknownErr = Object.assign(new Error("orderEntry.errors.statusUnknown"), {
            name: "OrderStatusUnknownError",
        });
        const verifyFlat3 = vi.fn(async () => ({ leftover: ["BTCUSDT"], unverified: false }));
        const reportShortfall3 = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc3 = createCloseAllPositionsService(
            ports({
                gatedRequest: vi.fn(async () => {
                    throw unknownErr;
                }),
                verifyFlat: verifyFlat3,
                reportFlattenShortfall: reportShortfall3,
            }),
        );
        await expect(svc3.closeAllPositions("BTCUSDT")).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);
        expect(verifyFlat3).toHaveBeenCalledWith("bitunix", "BTCUSDT");
        expect(reportShortfall3).toHaveBeenCalledWith(
            expect.objectContaining({
                failedCount: 1,
                failedSymbols: ["BTCUSDT"],
                leftover: ["BTCUSDT"],
                failureCauses: [unknownErr],
            }),
        );
    });

    it("BUG-0970: aborts fail-closed without closing or verifying on the new account when session switches mid-run", async () => {
        let current = session({ epochSeq: 1, accountId: "acc-1", accountFingerprint: "fp-1" });
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            // Simulate account switch right after closing the first symbol.
            current = session({ epochSeq: 2, accountId: "acc-2", accountFingerprint: "fp-2" });
            return { code: "0" };
        });
        const verifyFlat = vi.fn(async () => ({ leftover: [], unverified: false }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                captureSession: () => current,
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "SHORT", marginMode: "CROSS" },
                ],
                gatedRequest,
                verifyFlat,
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        // ETHUSDT must never be dispatched to acc-2, and verifyFlat must not trust acc-2's book.
        expect(seenSymbols).toEqual(["BTCUSDT"]);
        expect(verifyFlat).not.toHaveBeenCalled();
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({ unverified: true }),
        );
    });

    it("BUG-0970: stops dispatching on AbortSignal mid-loop, still runs verifyFlat, and reports shortfall", async () => {
        const controller = new AbortController();
        const seenSymbols: unknown[] = [];
        const progress: Array<{ completed: number; total: number; currentSymbol?: string }> = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            controller.abort("user cancelled");
            return { code: "0" };
        });
        const verifyFlat = vi.fn(async () => ({ leftover: ["ETHUSDT"], unverified: false }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "SHORT", marginMode: "CROSS" },
                ],
                gatedRequest,
                verifyFlat,
                reportFlattenShortfall,
            }),
        );

        await expect(
            svc.closeAllPositions(undefined, {
                signal: controller.signal,
                onProgress: (p) => progress.push(p),
            }),
        ).rejects.toThrow(TRADE_ERRORS.CLOSE_ALL_FAILED);

        expect(seenSymbols).toEqual(["BTCUSDT"]);
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", undefined);
        expect(progress).toEqual([
            { completed: 0, total: 2, currentSymbol: "BTCUSDT" },
        ]);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({ leftover: ["ETHUSDT"], unverified: true }),
        );
    });

    it("BUG-0970: refuses whitespace-only symbol instead of widening scope to account-wide", async () => {
        const readFreshPositions = vi.fn();
        const gatedRequest = vi.fn();
        const reportCloseAllFailure = vi.fn((sym: unknown, err: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: [sym, err] });
        });
        const svc = createCloseAllPositionsService(
            ports({ readFreshPositions, gatedRequest, reportCloseAllFailure }),
        );

        await expect(svc.closeAllPositions("   ")).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(readFreshPositions).not.toHaveBeenCalled();
        expect(gatedRequest).not.toHaveBeenCalled();
        expect(reportCloseAllFailure).toHaveBeenCalledTimes(1);
        expect(reportCloseAllFailure).toHaveBeenCalledWith(
            "   ",
            expect.objectContaining({ message: TRADE_ERRORS.INVALID_SYMBOL }),
        );
    });

    it("BUG-0970: still runs verifyFlat when paceBulkClose rejects mid-loop", async () => {
        const paceErr = new Error("limiter failure");
        let calls = 0;
        const paceBulkClose = vi.fn(async () => {
            calls += 1;
            if (calls === 2) throw paceErr;
        });
        const gatedRequest = vi.fn(async () => ({ code: "0" }));
        const verifyFlat = vi.fn(async () => ({ leftover: ["ETHUSDT"], unverified: false }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "SHORT", marginMode: "CROSS" },
                ],
                paceBulkClose,
                gatedRequest,
                verifyFlat,
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", undefined);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                failedSymbols: ["ETHUSDT"],
                leftover: ["ETHUSDT"],
                failureCauses: [paceErr],
            }),
        );
    });

    it("BUG-0970: continues closing remaining Bitunix symbols after one fails and passes failureCauses to shortfall report", async () => {
        const boom = new Error("Parameter Error");
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            if (intent.payload["symbol"] === "BTCUSDT") throw boom;
            return { code: "0" };
        });
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "SHORT", marginMode: "CROSS" },
                ],
                gatedRequest,
                verifyFlat: async () => ({ leftover: ["BTCUSDT"], unverified: false }),
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(seenSymbols).toEqual(["BTCUSDT", "ETHUSDT"]);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({
                failedCount: 1,
                failedSymbols: ["BTCUSDT"],
                leftover: ["BTCUSDT"],
                unverified: false,
                failureCauses: [boom],
            }),
        );
    });

    it("BUG-0970: falls back to cachedPositions on Bitunix account-wide when readFreshPositions returns null and keeps unverified guard", async () => {
        const seenSymbols: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: { payload: Record<string, unknown> }) => {
            seenSymbols.push(intent.payload["symbol"]);
            return { code: "0" };
        });
        const cachedPositions = vi.fn(() => [
            { symbol: "SOLUSDT", side: "LONG", marginMode: "CROSS" },
        ]);
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                readFreshPositions: async () => null,
                cachedPositions,
                gatedRequest,
                verifyFlat: async () => ({ leftover: [], unverified: true }),
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(cachedPositions).toHaveBeenCalled();
        expect(seenSymbols).toEqual(["SOLUSDT"]);
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({ unverified: true }),
        );
    });

    it("names the shortfall when the bulk close leaves anything open", async () => {
        const gatedRequest = vi.fn(async () => ({ code: "0" }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                gatedRequest,
                verifyFlat: async () => ({ leftover: ["ETHUSDT"], unverified: false }),
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({ leftover: ["ETHUSDT"] }),
        );
    });

    it("flattens through the single-close lane with full intent on the fallback path", async () => {
        const closed: unknown[] = [];
        const closePosition = vi.fn(async (params: unknown) => {
            closed.push(params);
            return { code: "0" };
        });
        const svc = createCloseAllPositionsService(
            ports({
                activeVenue: () => "bitget",
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                    { symbol: "ETHUSDT", side: "SHORT", marginMode: "ISOLATED" },
                ],
                closePosition,
                verifyFlat: async () => ({ leftover: [], unverified: false }),
                reportFlattenShortfall: () => {
                    throw new Error("should stay flat");
                },
            }),
        );

        await svc.closeAllPositions();

        expect(closed).toEqual([
            { symbol: "BTCUSDT", positionSide: "long", forceFullClose: true },
            { symbol: "ETHUSDT", positionSide: "short", forceFullClose: true },
        ]);
    });

    it("reports once through the owner-side port when the run itself fails", async () => {
        const cause = new Error("boom");
        const gatedRequest = vi.fn(async (): Promise<unknown> => {
            throw cause;
        });
        const reported: unknown[] = [];
        const reportCloseAllFailure = vi.fn((symbol: unknown, e: unknown): never => {
            reported.push([symbol, e]);
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: e });
        });
        const reportFlattenShortfall = vi.fn();
        const svc = createCloseAllPositionsService(
            ports({ gatedRequest, reportCloseAllFailure, reportFlattenShortfall }),
        );

        // Already-reported shortfalls rethrow untouched (no second toast);
        // anything else funnels into the single owner-side report.
        await expect(svc.closeAllPositions("BTCUSDT")).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(reported).toEqual([["BTCUSDT", cause]]);
        expect(reportFlattenShortfall).not.toHaveBeenCalled();
    });

    it("treats an unconfirmable run as a shortfall even with no leftovers", async () => {
        const gatedRequest = vi.fn(async () => ({ code: "0" }));
        const reportFlattenShortfall = vi.fn((args: unknown): never => {
            throw new Error(TRADE_ERRORS.CLOSE_ALL_FAILED, { cause: args });
        });
        const svc = createCloseAllPositionsService(
            ports({
                gatedRequest,
                verifyFlat: async () => ({ leftover: [], unverified: true }),
                reportFlattenShortfall,
            }),
        );

        // The second half of the `|| unverified` disjunction: nothing
        // provably open, but flat unconfirmable — still no success.
        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
        expect(reportFlattenShortfall).toHaveBeenCalledWith(
            expect.objectContaining({ unverified: true }),
        );
    });

    it("falls back to the cached book when no read is possible", async () => {
        const closed: unknown[] = [];
        const closePosition = vi.fn(async (params: unknown) => {
            closed.push(params);
            return { code: "0" };
        });
        const cachedPositions = vi.fn(() => [
            { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
        ]);
        const svc = createCloseAllPositionsService(
            ports({
                activeVenue: () => "bitget",
                readFreshPositions: async () => null,
                cachedPositions,
                closePosition,
                verifyFlat: async () => ({ leftover: [], unverified: false }),
                reportFlattenShortfall: () => {
                    throw new Error("should stay flat");
                },
            }),
        );

        // No keys to sign with: proceed on the cache best-effort (the
        // closes then refuse at signing) rather than flattening blind.
        await svc.closeAllPositions();

        expect(cachedPositions).toHaveBeenCalled();
        expect(closed).toEqual([
            { symbol: "BTCUSDT", positionSide: "long", forceFullClose: true },
        ]);
    });

    it("never reports success when a shortfall report returns instead of throwing", async () => {
        const gatedRequest = vi.fn(async () => ({ code: "0" }));
        const reportFlattenShortfall = vi.fn(() => {});
        const svc = createCloseAllPositionsService(
            ports({
                gatedRequest,
                verifyFlat: async () => ({ leftover: ["ETHUSDT"], unverified: false }),
                reportFlattenShortfall,
            }),
        );

        // Contract violation by the port (typed void, implemented to
        // throw): the lane's fallthrough guard still refuses.
        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
    });

    it("never reports success on the fallback when a shortfall report returns", async () => {
        const closePosition = vi.fn(async () => ({ code: "0" }));
        const reportFlattenShortfall = vi.fn(() => {});
        const svc = createCloseAllPositionsService(
            ports({
                activeVenue: () => "bitget",
                readFreshPositions: async () => [
                    { symbol: "BTCUSDT", side: "LONG", marginMode: "CROSS" },
                ],
                closePosition,
                verifyFlat: async () => ({ leftover: [], unverified: true }),
                reportFlattenShortfall,
            }),
        );

        await expect(svc.closeAllPositions()).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
    });

    it("never resolves when the catch-tail report returns instead of throwing", async () => {
        const cause = new Error("boom");
        const gatedRequest = vi.fn(async (): Promise<unknown> => {
            throw cause;
        });
        const reportCloseAllFailure = vi.fn(() => {});
        const svc = createCloseAllPositionsService(
            ports({ gatedRequest, reportCloseAllFailure }),
        );

        await expect(svc.closeAllPositions("BTCUSDT")).rejects.toThrow(
            TRADE_ERRORS.CLOSE_ALL_FAILED,
        );
    });
});
