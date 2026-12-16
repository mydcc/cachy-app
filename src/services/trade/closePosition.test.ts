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
 * The port contract for the single-close lane.
 *
 * The facade suites cover the close through the `tradeService` singleton.
 * That cannot reach this module's own seams: whether an amount-less close
 * without full-close intent is refused before the gate, whether naming the
 * full amount explicitly still counts as a full close (FEAT-0256), and
 * whether the outcome is reported through the effects port. Injecting the
 * ports is what makes those observable.
 */

import { describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";
import {
    createClosePositionService,
    type ClosePositionPorts,
} from "./closePosition";
import { TRADE_ERRORS } from "./tradeErrors";
import type { OMSPosition } from "../omsTypes";

const loggerMock = vi.hoisted(() => ({
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
}));
vi.mock("../logger", () => ({
    logger: loggerMock,
}));

function position(): OMSPosition {
    return {
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal("0.5"),
        entryPrice: new Decimal(50000),
        unrealizedPnl: new Decimal(10),
        leverage: new Decimal(10),
        marginMode: "isolated",
        positionId: "pos-1",
        markPrice: new Decimal(51000),
    } as OMSPosition;
}

/**
 * Ports that fail loudly on anything they are not supposed to reach, so an
 * unexpected call is an assertion failure rather than a silent pass.
 *
 * Typed as `ClosePositionPorts` with no cast: adding a required port to the
 * interface fails compilation here until a default is added, which is the
 * point — a new dependency must be a conscious choice, not a silent import.
 */
function ports(overrides: Partial<ClosePositionPorts> = {}): ClosePositionPorts {
    return {
        ensurePositionFreshness: async () => position(),
        gatedRequest: () => {
            throw new Error("unexpected gatedRequest");
        },
        bitgetUtaCloseFields: () => {
            throw new Error("unexpected bitgetUtaCloseFields");
        },
        activeVenue: () => "bitunix",
        lookupSymbolMeta: () => undefined,
        notifyTradeResult: () => {},
        ...overrides,
    };
}

describe("closePosition lane", () => {
    it("refuses an amount-less close without full-close intent before the gate", async () => {
        const gatedRequest = vi.fn();
        const svc = createClosePositionService(ports({ gatedRequest }));

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long" }),
        ).rejects.toThrow("apiErrors.invalidAmount");
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("refuses a missing position before building anything", async () => {
        const gatedRequest = vi.fn();
        const svc = createClosePositionService(
            ports({ ensurePositionFreshness: async () => undefined, gatedRequest }),
        );

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true }),
        ).rejects.toThrow(TRADE_ERRORS.POSITION_NOT_FOUND);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("carries a bot origin and its attribution onto the close intent", async () => {
        // A grid's own stop close must reach the gate stamped as bot-owned, or the
        // bot-provenance refusals never see it and a paper toggle sends it live.
        const gatedRequest = vi.fn().mockResolvedValue({ code: "0" });
        const svc = createClosePositionService(ports({ gatedRequest }));
        const attribution = { botId: "grid-1", ruleId: "grid-1", strategyHash: "hash-1" };

        await svc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
            origin: "bot",
            attribution,
        });

        expect(gatedRequest).toHaveBeenCalledWith(
            expect.objectContaining({ kind: "reduce", origin: "bot", attribution }),
        );
    });

    it("names the close by the caller's clientId, so its fill can be booked (C5)", async () => {
        const gatedRequest = vi.fn().mockResolvedValue({ code: "0" });
        const svc = createClosePositionService(ports({ gatedRequest }));

        await svc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
            clientId: "grid:grid-1:s-1:close",
        });
        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(gatedRequest.mock.calls[0][0].payload.clientId).toBe("grid:grid-1:s-1:close");
        expect(gatedRequest.mock.calls[1][0].payload).not.toHaveProperty("clientId");
    });

    it("leaves a manual close unstamped", async () => {
        const gatedRequest = vi.fn().mockResolvedValue({ code: "0" });
        const svc = createClosePositionService(ports({ gatedRequest }));

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(gatedRequest.mock.calls[0][0].origin).toBeUndefined();
    });

    it("treats naming the full amount explicitly as a full close", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const notified: Array<{ kind: string; pnl: Decimal }> = [];
        const svc = createClosePositionService(
            ports({
                gatedRequest,
                notifyTradeResult: (kind, pnl) => {
                    notified.push({ kind, pnl });
                },
            }),
        );

        // The positions panel passes the size it read off the position —
        // that must not flip the close into a partial (FEAT-0256), or an
        // exit from a sub-step-size position would be refused.
        await svc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            amount: new Decimal("0.5"),
        });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as {
            kind: string;
            payload: Record<string, unknown>;
            displayed: Record<string, unknown>;
        };
        expect(intent.kind).toBe("reduce");
        expect(intent.payload["side"]).toBe("BUY");
        expect(intent.payload["reduceOnly"]).toBe(false);
        expect(intent.payload["tradeSide"]).toBe("CLOSE");
        expect(intent.displayed["fullClose"]).toBe(true);
        expect(intent.displayed["positionId"]).toBe("pos-1");
        // A winning close reports a win with the realised figure.
        expect(notified).toHaveLength(1);
        expect(notified[0]?.kind).toBe("trade_win");
        expect(notified[0]?.pnl.toString()).toBe("10");
    });

    it("marks a genuine partial with its minimum, and reports a loss as a loss", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const notified: string[] = [];
        const svc = createClosePositionService(
            ports({
                gatedRequest,
                ensurePositionFreshness: async () => ({
                    ...position(),
                    unrealizedPnl: new Decimal(-5),
                }),
                lookupSymbolMeta: () => ({
                    symbol: "BTCUSDT",
                    minTradeVolume: new Decimal("0.001"),
                }),
                notifyTradeResult: (kind) => {
                    notified.push(kind);
                },
            }),
        );

        await svc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            amount: new Decimal("0.1"),
        });

        const intent = seen[0] as {
            kind: string;
            payload: Record<string, unknown>;
            displayed: Record<string, unknown>;
        };
        expect(intent.kind).toBe("reduce");
        expect(intent.payload["side"]).toBe("BUY");
        expect(intent.payload["tradeSide"]).toBe("CLOSE");
        expect(intent.payload["reduceOnly"]).toBe(false);
        expect(intent.displayed["fullClose"]).toBe(false);
        expect(intent.displayed["minTradeVolume"]).toBeInstanceOf(Decimal);
        expect(notified).toEqual(["trade_loss"]);
    });

    it("adds UTA close fields on bitget for hedge and one-way accounts", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const hedgeSvc = createClosePositionService(
            ports({
                gatedRequest,
                activeVenue: () => "bitget",
                bitgetUtaCloseFields: (positionSide) => ({
                    side: positionSide === "long" ? ("SELL" as const) : ("BUY" as const),
                    posSide: positionSide === "long" ? ("LONG" as const) : ("SHORT" as const),
                    reduceOnly: false,
                    marginMode: "isolated",
                }),
            }),
        );

        await hedgeSvc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
        });

        const oneWaySvc = createClosePositionService(
            ports({
                gatedRequest,
                activeVenue: () => "bitget",
                bitgetUtaCloseFields: (positionSide) => ({
                    side: positionSide === "long" ? ("SELL" as const) : ("BUY" as const),
                    reduceOnly: true,
                    marginMode: "isolated",
                }),
            }),
        );

        await oneWaySvc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
        });

        expect(seen).toHaveLength(2);
        const hedgePayload = (seen[0] as { payload: Record<string, unknown> }).payload;
        // UTA names the side it closes; bitunix keeps its convention.
        expect(hedgePayload["side"]).toBe("SELL");
        expect(hedgePayload["posSide"]).toBe("LONG");
        expect(hedgePayload["reduceOnly"]).toBe(false);
        expect(hedgePayload["marginMode"]).toBe("isolated");

        const oneWayPayload = (seen[1] as { payload: Record<string, unknown> }).payload;
        expect(oneWayPayload["side"]).toBe("SELL");
        expect(oneWayPayload["reduceOnly"]).toBe(true);
        expect(oneWayPayload["marginMode"]).toBe("isolated");
        expect(oneWayPayload).not.toHaveProperty("posSide");
    });

    it("treats a partial amount with full-close intent as a partial", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createClosePositionService(ports({ gatedRequest }));

        // The guard passes on the explicit amount; the full-vs-partial
        // decision still measures against the position, not the flag.
        await svc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            amount: new Decimal("0.1"),
            forceFullClose: true,
        });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as {
            payload: Record<string, unknown>;
            displayed: Record<string, unknown>;
        };
        expect(intent.payload["qty"]).toBe("0.1");
        expect(intent.displayed["fullClose"]).toBe(false);
    });
});
