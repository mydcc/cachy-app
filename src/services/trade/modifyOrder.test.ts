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
 * The port contract for the modify-order lane.
 *
 * `tradeService_modifyOrder*.test.ts` cover the amend through the
 * `tradeService` singleton with the store layer mocked. That cannot reach
 * this module's own seams: whether the qty backfill differs by venue, or
 * whether a corrupt price refuses typed instead of throwing raw past the
 * gate. Injecting the ports is what makes those observable — every sibling
 * module in this directory already ships a suite of its own for the same
 * reason.
 */

import { describe, it, expect, vi } from "vitest";
import { Decimal } from "decimal.js";
import {
    createModifyOrderService,
    type ModifyOrderPorts,
} from "./modifyOrder";
import { OrderRefusedError } from "../orderGate";
import type { NormalizedOrder } from "../../types/exchange";

function liveOrder(): NormalizedOrder {
    return {
        id: "o1",
        orderId: "o1",
        clientId: "c1",
        symbol: "BTCUSDT",
        type: "limit",
        side: "long",
        price: "50000",
        amount: "0.5",
        filled: "0",
        status: "NEW",
        time: 1,
        fee: "0",
        realizedPNL: "0",
    };
}

/**
 * Ports that fail loudly on anything they are not supposed to reach, so an
 * unexpected call is an assertion failure rather than a silent pass.
 *
 * Typed as `ModifyOrderPorts` with no cast: adding a required port to the
 * interface fails compilation here until a default is added, which is the
 * point — a new dependency must be a conscious choice, not a silent import.
 */
function ports(overrides: Partial<ModifyOrderPorts> = {}): ModifyOrderPorts {
    return {
        getOrderDetail: async () => {
            throw new Error("unexpected getOrderDetail");
        },
        gatedRequest: async () => {
            throw new Error("unexpected gatedRequest");
        },
        activeVenue: () => "bitunix",
        accountSizeText: () => "10000",
        usdtBalance: () => undefined,
        ...overrides,
    };
}

describe("modifyOrder lane", () => {
    it("refuses without an order reference before reading anything", async () => {
        const getOrderDetail = vi.fn();
        const svc = createModifyOrderService(ports({ getOrderDetail }));

        await expect(svc.modifyOrder({ symbol: "BTCUSDT" })).rejects.toThrow(
            "Either orderId or clientId must be provided to modify order",
        );
        expect(getOrderDetail).not.toHaveBeenCalled();
    });

    it("backfills qty from the live order on bitunix", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createModifyOrderService(
            ports({
                getOrderDetail: async () => liveOrder(),
                gatedRequest,
                activeVenue: () => "bitunix",
            }),
        );

        // Price-only amend: Bitunix requires qty, so the lane carries the
        // resting size rather than letting the venue refuse the amend.
        await svc.modifyOrder({ orderId: "o1", price: new Decimal("51000") });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as { payload: Record<string, unknown> };
        expect(intent.payload["qty"]).toBe("0.5");
        expect(intent.payload["price"]).toBe("51000");
    });

    it("omits qty on a bitget price-only amend", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createModifyOrderService(
            ports({
                getOrderDetail: async () => liveOrder(),
                gatedRequest,
                activeVenue: () => "bitget",
            }),
        );

        // Whether UTA qty replaces or adds is unverified, so under either
        // semantics omitting it on a price-only amend is the safe shape. The
        // key stays present with an undefined value (verbatim from the lane:
        // the payload is built with `qty,` unconditionally) — what matters
        // is that no quantity travels.
        await svc.modifyOrder({ orderId: "o1", price: new Decimal("51000") });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as { payload: Record<string, unknown> };
        expect(intent.payload["qty"]).toBeUndefined();
        expect(intent.payload["price"]).toBe("51000");
    });

    it("refuses a corrupt price typed instead of throwing raw past the gate", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await expect(
            svc.modifyOrder({ orderId: "o1", price: "not-a-price" }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("refuses a corrupt stop price typed instead of throwing raw past the gate", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await expect(
            svc.modifyOrder({ orderId: "o1", slPrice: "not-a-price" }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("refuses a corrupt take-profit typed instead of throwing raw past the gate", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await expect(
            svc.modifyOrder({ orderId: "o1", tpPrice: "not-a-price" }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("refuses a corrupt quantity typed instead of throwing raw past the gate", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await expect(
            svc.modifyOrder({ orderId: "o1", qty: "not-a-quantity" }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("marks the cap unmeasurable when equity is unreadable", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createModifyOrderService(
            ports({
                getOrderDetail: async () => liveOrder(),
                gatedRequest,
                accountSizeText: () => "garbage",
            }),
        );

        await svc.modifyOrder({ orderId: "o1", price: new Decimal("51000") });

        // Fail-closed: an unparseable equity travels as absent, and the gate
        // refuses what it cannot measure rather than passing it unmeasured.
        expect(seen).toHaveLength(1);
        const intent = seen[0] as { displayed: Record<string, unknown> };
        expect(intent.displayed["accountSize"]).toBeUndefined();
    });

    it("falls back to the live order symbol when none is given", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await svc.modifyOrder({ orderId: "o1", price: new Decimal("51000") });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as { payload: Record<string, unknown> };
        expect(intent.payload["symbol"]).toBe("BTCUSDT");
    });

    it("hands the gate the resting size and equity for the cap checks", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createModifyOrderService(
            ports({
                getOrderDetail: async () => liveOrder(),
                gatedRequest,
                accountSizeText: () => "10000",
            }),
        );

        await svc.modifyOrder({ orderId: "o1", qty: new Decimal("0.7") });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as { displayed: Record<string, unknown> };
        // The gate only knows an amend enlarges exposure by comparing the
        // new quantity against the resting one — both must travel.
        expect((intent.displayed["modifyQuantity"] as Decimal).toString()).toBe("0.7");
        expect((intent.displayed["previousQuantity"] as Decimal).toString()).toBe("0.5");
        expect((intent.displayed["accountSize"] as Decimal).toString()).toBe("10000");
    });

    it("refuses a missing live order without reaching the gate", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => null, gatedRequest }),
        );

        await expect(svc.modifyOrder({ orderId: "o1" })).rejects.toThrow(
            "tradeErrors.orderNotFound",
        );
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("refuses a corrupt take-profit order price typed instead of sending garbage", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await expect(
            svc.modifyOrder({ orderId: "o1", tpOrderPrice: "not-a-price" }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("refuses a corrupt stop order price typed instead of sending garbage", async () => {
        const gatedRequest = vi.fn();
        const svc = createModifyOrderService(
            ports({ getOrderDetail: async () => liveOrder(), gatedRequest }),
        );

        await expect(
            svc.modifyOrder({ orderId: "o1", slOrderPrice: "not-a-price" }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    it("forwards availableMargin, availableMarginAt, and valid live leverage to the gate", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });
        const svc = createModifyOrderService(
            ports({
                getOrderDetail: async () => ({ ...liveOrder(), leverage: "15" }),
                gatedRequest,
                usdtBalance: () => ({ available: new Decimal("2500"), at: 987654 }),
            }),
        );

        await svc.modifyOrder({ orderId: "o1", qty: new Decimal("0.7") });

        expect(seen).toHaveLength(1);
        const intent = seen[0] as { displayed: Record<string, unknown> };
        expect((intent.displayed["leverage"] as Decimal).toString()).toBe("15");
        expect((intent.displayed["availableMargin"] as Decimal).toString()).toBe("2500");
        expect(intent.displayed["availableMarginAt"]).toBe(987654);
    });

    it.each([undefined, "", "0", "-5", "bogus"])(
        "maps absent or unusable live leverage (%s) to undefined without throwing",
        async (rawLeverage) => {
            const seen: unknown[] = [];
            const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
                seen.push(intent);
                return { code: "0" };
            });
            const svc = createModifyOrderService(
                ports({
                    getOrderDetail: async () => ({ ...liveOrder(), leverage: rawLeverage }),
                    gatedRequest,
                }),
            );

            await svc.modifyOrder({ orderId: "o1", qty: new Decimal("0.7") });

            expect(seen).toHaveLength(1);
            const intent = seen[0] as { displayed: Record<string, unknown> };
            expect(intent.displayed["leverage"]).toBeUndefined();
        },
    );

    it("forwards previousPrice only when positively proven unfilled (NEW/INIT + filled===0) and forwards reduceOnly", async () => {
        const seen: unknown[] = [];
        const gatedRequest = vi.fn().mockImplementation(async (intent: unknown) => {
            seen.push(intent);
            return { code: "0" };
        });

        // Unfilled NEW / INIT non-reduceOnly -> previousPrice forwarded, reduceOnly undefined
        for (const status of ["NEW", "INIT"]) {
            seen.length = 0;
            const svcOk = createModifyOrderService(
                ports({ getOrderDetail: async () => ({ ...liveOrder(), status, filled: "0" }), gatedRequest }),
            );
            await svcOk.modifyOrder({ orderId: "o1", qty: new Decimal("0.7") });
            const displayed = (seen[0] as { displayed: Record<string, unknown> }).displayed;
            expect((displayed["previousPrice"] as Decimal).toString()).toBe("50000");
            expect(displayed["reduceOnly"]).toBeUndefined();
        }

        // Partial/ambiguous/negative fills, non-unfilled statuses, or reduceOnly -> previousPrice omitted (fail closed)
        for (const override of [
            { filled: "0.1" },
            { filled: "-1" },
            { filled: "" },
            { filled: undefined },
            { filled: "bogus" },
            { status: "PART_FILLED" },
            { status: "FILLED" },
            { status: "UNKNOWN" },
            { status: "open" },
            { reduceOnly: true },
        ]) {
            seen.length = 0;
            const svc = createModifyOrderService(
                ports({ getOrderDetail: async () => ({ ...liveOrder(), ...override }), gatedRequest }),
            );
            await svc.modifyOrder({ orderId: "o1", qty: new Decimal("0.7") });
            const displayed = (seen[0] as { displayed: Record<string, unknown> }).displayed;
            expect(displayed["previousPrice"]).toBeUndefined();
            expect(displayed["reduceOnly"]).toBe(override.reduceOnly === true ? true : undefined);
        }
    });
});
