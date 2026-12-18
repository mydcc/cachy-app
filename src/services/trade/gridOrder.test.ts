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

import { describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";
import { createGridOrderService, type GridOrderPorts } from "./gridOrder";

function ports(overrides: Partial<GridOrderPorts> = {}): GridOrderPorts {
    return {
        gatedRequest: () => {
            throw new Error("unexpected gatedRequest");
        },
        effectFor: (effect) => effect ?? "GTC",
        bitgetUtaOpenFields: () => {
            throw new Error("unexpected bitgetUtaOpenFields");
        },
        bitgetUtaCloseFields: () => {
            throw new Error("unexpected bitgetUtaCloseFields");
        },
        activeVenue: () => "bitunix",
        accountPositionMode: () => "HEDGE",
        positionModeOf: () => undefined,
        lookupSymbolMeta: () => undefined,
        usdtBalance: () => undefined,
        remoteAccountStateAt: () => undefined,
        accountSize: () => undefined,
        leverage: () => undefined,
        ...overrides,
    };
}

const ATTRIBUTION = { botId: "grid-1", ruleId: "grid-1", strategyHash: "hash-1" };

describe("gridOrder lane", () => {
    it("sends the same-side hedge shape with reduceOnly=false on a Bitunix long close leg (BUG-0971)", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createGridOrderService(ports({ gatedRequest }));

        await svc.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "long",
            leg: "close",
            price: new Decimal("50000"),
            qty: new Decimal("0.5"),
            clientId: "grid:grid-1:s0:close",
            attribution: ATTRIBUTION,
            positionId: "pos-1",
            positionAmount: new Decimal("1"),
        });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as {
            kind: string;
            payload: Record<string, unknown>;
            displayed: { positionId?: string; positionAmount?: Decimal };
        };
        expect(intent.kind).toBe("reduce");
        expect(intent.payload).toMatchObject({
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            tradeSide: "CLOSE",
            positionId: "pos-1",
            reduceOnly: false,
        });
        expect(intent.displayed.positionId).toBe("pos-1");
        expect(intent.displayed.positionAmount?.toString()).toBe("1");
    });

    it("sends SELL with reduceOnly=false on a Bitunix hedge short close leg (BUG-0971)", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createGridOrderService(ports({ gatedRequest }));

        await svc.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "short",
            leg: "close",
            price: new Decimal("50000"),
            qty: new Decimal("0.5"),
            clientId: "grid:grid-1:s0:close",
            attribution: ATTRIBUTION,
            positionId: "pos-2",
            positionAmount: new Decimal("1"),
        });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as {
            kind: string;
            payload: Record<string, unknown>;
            displayed: { positionId?: string; positionAmount?: Decimal };
        };
        expect(intent.kind).toBe("reduce");
        expect(intent.payload).toMatchObject({
            type: "place-order",
            symbol: "BTCUSDT",
            side: "SELL",
            orderType: "LIMIT",
            tradeSide: "CLOSE",
            positionId: "pos-2",
            reduceOnly: false,
        });
        expect(intent.displayed.positionId).toBe("pos-2");
        expect(intent.displayed.positionAmount?.toString()).toBe("1");
    });

    it("lets Bitget UTA close fields win for both hedge and one-way close legs", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });

        const hedgeSvc = createGridOrderService(
            ports({
                gatedRequest,
                activeVenue: () => "bitget",
                bitgetUtaCloseFields: () => ({
                    side: "SELL",
                    posSide: "LONG",
                    reduceOnly: false,
                    marginMode: "isolated",
                }),
            }),
        );
        await hedgeSvc.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "long",
            leg: "close",
            price: new Decimal("50000"),
            qty: new Decimal("0.5"),
            clientId: "grid:grid-1:s0:close",
            attribution: ATTRIBUTION,
            positionId: "pos-1",
            positionAmount: new Decimal("1"),
        });

        const oneWaySvc = createGridOrderService(
            ports({
                gatedRequest,
                activeVenue: () => "bitget",
                bitgetUtaCloseFields: () => ({
                    side: "SELL",
                    reduceOnly: true,
                    marginMode: "isolated",
                }),
            }),
        );
        await oneWaySvc.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "long",
            leg: "close",
            price: new Decimal("50000"),
            qty: new Decimal("0.5"),
            clientId: "grid:grid-1:s1:close",
            attribution: ATTRIBUTION,
            positionId: "pos-1",
            positionAmount: new Decimal("1"),
        });

        expect(seen).toHaveLength(2);
        const hedgePayload = (seen[0] as { payload: Record<string, unknown> }).payload;
        expect(hedgePayload).toMatchObject({
            side: "SELL",
            posSide: "LONG",
            reduceOnly: false,
            marginMode: "isolated",
        });
        const oneWayPayload = (seen[1] as { payload: Record<string, unknown> }).payload;
        expect(oneWayPayload).toMatchObject({
            side: "SELL",
            reduceOnly: true,
            marginMode: "isolated",
        });
        expect(oneWayPayload).not.toHaveProperty("posSide");
    });
});

describe("gridOrder lane — Bitunix close leg by position mode (BUG-1001)", () => {
    function closeLeg(gridSide: "long" | "short") {
        return {
            symbol: "BTCUSDT",
            gridSide,
            leg: "close" as const,
            price: new Decimal("50000"),
            qty: new Decimal("0.5"),
            clientId: "grid:grid-1:s0:close",
            attribution: ATTRIBUTION,
            positionId: "pos-1",
            positionAmount: new Decimal("1"),
        };
    }

    it.each([
        ["long", "SELL", "BUY"],
        ["short", "BUY", "SELL"],
    ] as const)(
        "inverts the side and sends reduceOnly=true on a one-way %s close leg",
        async (gridSide, payloadSide, displayedSide) => {
            const seen: unknown[] = [];
            const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
                seen.push(intent);
                return { code: "0" };
            });
            const svc = createGridOrderService(
                ports({ gatedRequest, accountPositionMode: () => "ONE_WAY" }),
            );

            await svc.placeGridOrder(closeLeg(gridSide));

            expect(seen).toHaveLength(1);
            const intent = seen[0] as {
                payload: Record<string, unknown>;
                displayed: Record<string, unknown>;
            };
            // One-way ignores tradeSide: a same-side leg would add to the
            // position, so only the inverted side with reduceOnly closes.
            expect(intent.payload).toMatchObject({
                side: payloadSide,
                tradeSide: "CLOSE",
                positionId: "pos-1",
                reduceOnly: true,
                positionMode: "ONE_WAY",
            });
            expect(intent.displayed["side"]).toBe(displayedSide);
        },
    );

    it("refuses the close leg before sending when the position mode is unknown", async () => {
        const gatedRequest = vi.fn();
        const svc = createGridOrderService(
            ports({ gatedRequest, accountPositionMode: () => undefined }),
        );

        await expect(svc.placeGridOrder(closeLeg("long"))).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { field: "positionMode", messageKey: "tradeErrors.positionModeUnknown" },
        });
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("prefers the mode the venue stamped on the position over the account snapshot", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const positionModeOf = vi.fn((id: string | undefined) => (id === "pos-1" ? "one_way" : undefined));
        const svc = createGridOrderService(
            ports({ gatedRequest, positionModeOf, accountPositionMode: () => undefined }),
        );

        await svc.placeGridOrder(closeLeg("long"));

        expect(positionModeOf).toHaveBeenCalledWith("pos-1");
        expect((seen[0] as { payload: Record<string, unknown> }).payload).toMatchObject({
            side: "SELL",
            reduceOnly: true,
            positionMode: "ONE_WAY",
        });
    });

    it("refuses when the position's mode contradicts the account's", async () => {
        const gatedRequest = vi.fn();
        const svc = createGridOrderService(
            ports({
                gatedRequest,
                positionModeOf: () => "one_way",
                accountPositionMode: () => "HEDGE",
            }),
        );

        await expect(svc.placeGridOrder(closeLeg("long"))).rejects.toMatchObject({
            refusal: { field: "positionMode", reason: "mismatch" },
        });
        expect(gatedRequest).not.toHaveBeenCalled();
    });
});
