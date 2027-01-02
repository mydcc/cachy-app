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
import { OrderRefusedError } from "../orderGate";
import { getDisplayMessage } from "../../utils/errorUtils";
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
        marginModeKnown: true,
        positionId: "pos-1",
        // The lane tests below pin the hedge shape; BUG-1001 below pins one-way.
        positionMode: "hedge",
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
        pinSession: () => () => {},
        ensurePositionFreshness: async () => position(),
        gatedRequest: () => {
            throw new Error("unexpected gatedRequest");
        },
        bitgetUtaCloseFields: () => {
            throw new Error("unexpected bitgetUtaCloseFields");
        },
        activeVenue: () => "bitunix",
        accountPositionMode: () => undefined,
        refreshAccountPositionMode: async () => {},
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
        const seenModes: Array<string | undefined> = [];
        const hedgeSvc = createClosePositionService(
            ports({
                gatedRequest,
                activeVenue: () => "bitget",
                bitgetUtaCloseFields: (positionSide, marginMode) => {
                    seenModes.push(marginMode);
                    return {
                    side: positionSide === "long" ? ("SELL" as const) : ("BUY" as const),
                    posSide: positionSide === "long" ? ("LONG" as const) : ("SHORT" as const),
                    reduceOnly: false,
                    marginMode: "isolated",
                    };
                },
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
                bitgetUtaCloseFields: (positionSide, marginMode) => {
                    seenModes.push(marginMode);
                    return {
                    side: positionSide === "long" ? ("SELL" as const) : ("BUY" as const),
                    reduceOnly: true,
                    marginMode: "isolated",
                    };
                },
            }),
        );

        await oneWaySvc.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
        });

        expect(seen).toHaveLength(2);
        // BUG-1117: both closes carry the margin mode of the position fixture.
        expect(seenModes).toEqual(["isolated", "isolated"]);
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

/**
 * BUG-1001 — live 2026-12-18 on a one-way Bitunix account: a 50 % close of a
 * 3 SOL long went out as BUY + tradeSide CLOSE + reduceOnly false and bought
 * 1.5 SOL. One-way ignores tradeSide, so the close must run against the
 * position with reduceOnly true; an unknown mode must refuse, not guess.
 */
describe("closePosition — Bitunix position mode (BUG-1001)", () => {
    function capture(overrides: Partial<ClosePositionPorts> = {}) {
        const seen: Array<{
            kind: string;
            payload: Record<string, unknown>;
            displayed: Record<string, unknown>;
        }> = [];
        const notified: string[] = [];
        const svc = createClosePositionService(
            ports({
                gatedRequest: vi.fn().mockImplementation(async (intent) => {
                    seen.push(intent as (typeof seen)[number]);
                    return { code: "0" };
                }),
                notifyTradeResult: (kind) => {
                    notified.push(kind);
                },
                ...overrides,
            }),
        );
        return { svc, seen, notified };
    }

    it("closes part of a one-way long by selling reduce-only, never by buying", async () => {
        const { svc, seen } = capture({
            ensurePositionFreshness: async () => ({
                ...position(),
                symbol: "SOLUSDT",
                amount: new Decimal("3"),
                positionMode: "one_way",
            }),
        });

        await svc.closePosition({
            symbol: "SOLUSDT",
            positionSide: "long",
            amount: new Decimal("1.5"),
        });

        expect(seen).toHaveLength(1);
        const { kind, payload, displayed } = seen[0]!;
        expect(kind).toBe("reduce");
        expect(payload["side"]).toBe("SELL");
        expect(payload["reduceOnly"]).toBe(true);
        expect(payload["tradeSide"]).toBe("CLOSE");
        expect(payload["positionId"]).toBe("pos-1");
        expect(payload["positionMode"]).toBe("ONE_WAY");
        expect(payload["qty"]).toBe("1.5");
        // The gate's display keeps the position convention: BUY names the long.
        expect(displayed["side"]).toBe("BUY");
        expect(displayed["fullClose"]).toBe(false);
    });

    it("closes a one-way short by buying reduce-only", async () => {
        const { svc, seen } = capture({
            ensurePositionFreshness: async () => ({
                ...position(),
                side: "short",
                positionMode: "one_way",
            }),
        });

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "short", forceFullClose: true });

        expect(seen[0]!.payload["side"]).toBe("BUY");
        expect(seen[0]!.payload["reduceOnly"]).toBe(true);
        expect(seen[0]!.displayed["side"]).toBe("SELL");
    });

    it("keeps the documented same-side shape for a hedge position", async () => {
        const { svc, seen } = capture();

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(seen[0]!.payload["side"]).toBe("BUY");
        expect(seen[0]!.payload["reduceOnly"]).toBe(false);
        expect(seen[0]!.payload["tradeSide"]).toBe("CLOSE");
        expect(seen[0]!.payload["positionMode"]).toBe("HEDGE");
    });

    it("falls back to the account's mode when the position names none", async () => {
        const { svc, seen } = capture({
            ensurePositionFreshness: async () => ({ ...position(), positionMode: undefined }),
            accountPositionMode: () => "ONE_WAY",
        });

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(seen[0]!.payload["side"]).toBe("SELL");
        expect(seen[0]!.payload["reduceOnly"]).toBe(true);
        expect(seen[0]!.payload["positionMode"]).toBe("ONE_WAY");
    });

    it("refuses before sending when no mode is known", async () => {
        const { svc, seen, notified } = capture({
            ensurePositionFreshness: async () => ({ ...position(), positionMode: undefined }),
        });

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { field: "positionMode", messageKey: "tradeErrors.positionModeUnknown" },
        });
        expect(seen).toHaveLength(0);
        expect(notified).toHaveLength(0);
    });

    it("renders the refusal as the translated sentence, not the raw key", async () => {
        const { svc } = capture({
            ensurePositionFreshness: async () => ({ ...position(), positionMode: undefined }),
        });

        const error = await svc
            .closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true })
            .catch((e: unknown) => e);

        const shown = getDisplayMessage(error, (key: string) =>
            key === "tradeErrors.positionModeUnknown" ? "Close not sent: mode unknown" : key,
        );
        expect(shown).toBe("Close not sent: mode unknown");
    });

    it("re-reads the account once and closes when that settles the mode", async () => {
        let mode: string | undefined;
        const refresh = vi.fn(async () => {
            mode = "ONE_WAY";
        });
        const { svc, seen } = capture({
            ensurePositionFreshness: async () => ({ ...position(), positionMode: undefined }),
            accountPositionMode: () => mode,
            refreshAccountPositionMode: refresh,
        });

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(seen[0]!.payload["side"]).toBe("SELL");
        expect(seen[0]!.payload["reduceOnly"]).toBe(true);
    });

    it("heals a stale contradicting account mode with the re-read", async () => {
        let mode: string | undefined = "ONE_WAY";
        const refresh = vi.fn(async () => {
            mode = "HEDGE";
        });
        const { svc, seen } = capture({
            accountPositionMode: () => mode,
            refreshAccountPositionMode: refresh,
        });

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(seen[0]!.payload["side"]).toBe("BUY");
        expect(seen[0]!.payload["positionMode"]).toBe("HEDGE");
    });

    it("does not re-read when the mode is already known", async () => {
        const refresh = vi.fn(async () => {});
        const { svc } = capture({ refreshAccountPositionMode: refresh });

        await svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true });

        expect(refresh).not.toHaveBeenCalled();
    });

    it("still refuses when the re-read throws", async () => {
        const { svc, seen } = capture({
            ensurePositionFreshness: async () => ({ ...position(), positionMode: undefined }),
            refreshAccountPositionMode: async () => {
                throw new Error("network");
            },
        });

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true }),
        ).rejects.toMatchObject({ name: "OrderRefusedError" });
        expect(seen).toHaveLength(0);
    });

    it("refuses before sending when position and account disagree", async () => {
        const { svc, seen } = capture({ accountPositionMode: () => "ONE_WAY" });

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true }),
        ).rejects.toMatchObject({ name: "OrderRefusedError", refusal: { reason: "mismatch" } });
        expect(seen).toHaveLength(0);
    });
});

/**
 * BUG-1007 — the position, its mode and the account are read one after the
 * other; a switch in between must not send one account's position as another's.
 */
describe("closePosition — account switch while preparing (BUG-1007)", () => {
    function switching() {
        let account = "a1";
        const gatedRequest = vi.fn().mockResolvedValue({ code: "0" });
        const notifyTradeResult = vi.fn();
        return {
            gatedRequest,
            notifyTradeResult,
            switchAccount: () => {
                account = "a2";
            },
            pinSession: () => {
                const pinned = account;
                return () => {
                    if (account === pinned) return;
                    throw new OrderRefusedError({
                        field: "account",
                        reason: "mismatch",
                        messageKey: "orderGate.sessionChanged",
                        values: {},
                    });
                };
            },
        };
    }

    it("refuses when the account switches during the fresh mode read", async () => {
        const { switchAccount, ...lane } = switching();
        let mode: string | undefined;
        const svc = createClosePositionService(
            ports({
                ...lane,
                ensurePositionFreshness: async () => ({ ...position(), positionMode: undefined }),
                accountPositionMode: () => mode,
                refreshAccountPositionMode: async () => {
                    switchAccount();
                    // The other account's mode: it settles the shape, wrongly.
                    mode = "HEDGE";
                },
            }),
        );

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true }),
        ).rejects.toMatchObject({ refusal: { messageKey: "orderGate.sessionChanged" } });
        expect(lane.gatedRequest).not.toHaveBeenCalled();
        expect(lane.notifyTradeResult).not.toHaveBeenCalled();
    });

    it("refuses when the account switches during the position read", async () => {
        const { switchAccount, ...lane } = switching();
        const svc = createClosePositionService(
            ports({
                ...lane,
                ensurePositionFreshness: async () => {
                    switchAccount();
                    return position();
                },
            }),
        );

        await expect(
            svc.closePosition({ symbol: "BTCUSDT", positionSide: "long", forceFullClose: true }),
        ).rejects.toMatchObject({ refusal: { messageKey: "orderGate.sessionChanged" } });
        expect(lane.gatedRequest).not.toHaveBeenCalled();
    });
});
