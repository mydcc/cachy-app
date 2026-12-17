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
function ports(overrides: Partial<CloseAllPositionsPorts> = {}): CloseAllPositionsPorts {
    return {
        activeVenue: () => "bitunix",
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
        cachedPositions: () => {
            throw new Error("unexpected cachedPositions");
        },
        reportCloseAllFailure: () => {
            throw new Error("unexpected reportCloseAllFailure");
        },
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

        expect(result).toEqual({ code: "0" });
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

        expect(readFreshPositions).toHaveBeenCalledWith("bitunix");
        expect(seen).toHaveLength(2);
        expect(seen.map((i) => i.payload)).toEqual([
            { type: "close-all-positions", symbol: "BTCUSDT" },
            { type: "close-all-positions", symbol: "ETHUSDT" },
        ]);
        expect(seen.map((i) => i.displayed)).toEqual([
            { symbol: "BTCUSDT" },
            { symbol: "ETHUSDT" },
        ]);
        expect(paceBulkClose).toHaveBeenCalledTimes(1);
        expect(events).toEqual([
            "close:BTCUSDT",
            "pace",
            "close:ETHUSDT",
            "verifyFlat",
        ]);
        expect(verifyFlat).toHaveBeenCalledWith("bitunix", undefined);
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
