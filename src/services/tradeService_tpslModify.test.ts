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

/*
 * BUG-0293 — `modifyTpSlOrder` sent a wire body `POST /tpsl/modify_order`
 * does not document: `{orderId, symbol, planType, triggerPrice, qty}`. The
 * venue reads `tpPrice`/`slPrice` (at least one required), each with its own
 * stop type, order type/price and quantity. Every call the old shape made
 * would have violated that "at least one" rule — this proves the wire it
 * builds now actually matches the documented endpoint.
 */

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Decimal } from "decimal.js";
import { OrderRefusedError } from "./orderGate";
import { asVenueOrderId } from "./tpslNormalize";
import { tradeService } from "./tradeService";
import { accountEpoch } from "./accountEpoch.svelte";
import { TpSlRequestSchema } from "../types/apiSchemas";

vi.mock("./omsService", () => ({
    omsService: {
        getPositions: vi.fn(() => []),
        updatePosition: vi.fn(),
        addOptimisticOrder: vi.fn(),
        removeOrder: vi.fn(),
        getOrder: vi.fn(),
        updateOrder: vi.fn(),
    },
}));

vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitunix",
        ...migrateAccounts({ apiKeys: { bitunix: { key: "test-key", secret: "test-secret" } } }),
        appAccessToken: "test-token",
        secretsReady: Promise.resolve(),
    },
}));

vi.mock("../stores/market.svelte", async () => {
    const { Decimal } = await import("decimal.js");
    return {
        marketState: {
            data: { BTCUSDT: { lastPrice: new Decimal(60000) } },
            symbolMeta: {},
        },
    };
});

vi.mock("./logger", () => ({
    logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

/** Partial plans as `get_pending_orders` lists them, one per leg. */
const TP_ROW = { id: "1", positionId: "p1", symbol: "BTCUSDT", tpPrice: "65000", tpStopType: "MARK_PRICE", tpQty: "0.3" };
const SL_ROW = { id: "1", positionId: "p1", symbol: "BTCUSDT", slPrice: "50000", slStopType: "MARK_PRICE", slQty: "0.3" };

/** The transport, holding `rows` at the venue: reads list them, writes succeed. */
function spyRequest(rows: unknown[]) {
    return vi
        .spyOn(tradeService, "signedRequest")
        .mockImplementation((async (_endpoint: string, payload: Record<string, unknown>) =>
            payload.action === "pending" ? { rows } : { orderId: "1" }) as never);
}

type SentBody = { action: string; params: Record<string, unknown> };

/** What was actually written. The read of the resting plan is not a write. */
function writes(spy: ReturnType<typeof spyRequest>): SentBody[] {
    return spy.mock.calls.map((call) => call[1] as SentBody).filter((body) => body.action !== "pending");
}

function sentParams(spy: ReturnType<typeof spyRequest>): Record<string, unknown> {
    return writes(spy)[0].params;
}

beforeEach(() => {
    vi.clearAllMocks();
});

const CONTEXT = {
    side: "long" as const,
    entryPrice: new Decimal(60000),
    // BUG-0881: levels of an open position are judged against the live price.
    referencePrice: new Decimal(60000),
};

describe("modifyTpSlOrder — the real session pin (BUG-1003)", () => {
    const modify = () =>
        tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            context: CONTEXT,
            triggerPrice: "55000",
        });

    it("sends nothing when the account is switched while the plan is read", async () => {
        const spy = vi
            .spyOn(tradeService, "signedRequest")
            .mockImplementation((async (_endpoint: string, payload: Record<string, unknown>) => {
                if (payload.action !== "pending") return { orderId: "1" };
                accountEpoch.rotate("account-switch");
                return { rows: [SL_ROW] };
            }) as never);

        await expect(modify()).rejects.toMatchObject({
            refusal: { messageKey: "orderGate.sessionRotated" },
        });
        expect(writes(spy)).toEqual([]);
    });

    it("sends the modify when nothing was switched", async () => {
        const spy = spyRequest([SL_ROW]);

        await modify();

        expect(writes(spy)).toHaveLength(1);
    });
});

describe("modifyTpSlOrder — wire shape", () => {
    it("sends tpPrice, not the old triggerPrice/planType shape", async () => {
        const spy = spyRequest([TP_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            context: CONTEXT,
            triggerPrice: "70000",
        });

        const params = sentParams(spy);
        expect(params.tpPrice).toBe("70000");
        expect("triggerPrice" in params).toBe(false);
        expect("planType" in params).toBe(false);
    });

    it("sends slPrice for a LOSS leg, not tpPrice", async () => {
        const spy = spyRequest([SL_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            context: CONTEXT,
            triggerPrice: "55000",
        });

        const params = sentParams(spy);
        expect(params.slPrice).toBe("55000");
        expect("tpPrice" in params).toBe(false);
    });

    it("does not send symbol on the wire — the endpoint has no such parameter", async () => {
        const spy = spyRequest([TP_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            context: CONTEXT,
            triggerPrice: "70000",
        });

        expect("symbol" in sentParams(spy)).toBe(false);
    });

    it("keeps the resting trigger type when none is named", async () => {
        const spy = spyRequest([TP_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            context: CONTEXT,
            triggerPrice: "70000",
        });

        expect(sentParams(spy).tpStopType).toBe("MARK_PRICE");
    });

    it("honours an explicit trigger type", async () => {
        const spy = spyRequest([SL_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            context: CONTEXT,
            triggerPrice: "55000",
            stopType: "LAST_PRICE",
        });

        expect(sentParams(spy).slStopType).toBe("LAST_PRICE");
    });

    it("carries a quantity change on the same leg it prices", async () => {
        const spy = spyRequest([TP_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            context: CONTEXT,
            triggerPrice: "70000",
            qty: "0.5",
        });

        expect(sentParams(spy).tpQty).toBe("0.5");
    });

    it("sends the resting quantity when the caller gave none (BUG-1003)", async () => {
        const spy = spyRequest([TP_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            context: CONTEXT,
            triggerPrice: "70000",
        });

        expect(sentParams(spy).tpQty).toBe("0.3");
    });

    it("refuses a TP on the wrong side of the live price before transport", async () => {
        const spy = spyRequest([TP_ROW]);

        await expect(
            tradeService.modifyTpSlOrder({
                orderId: asVenueOrderId("1"),
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "55000",
                context: CONTEXT,
            }),
        ).rejects.toMatchObject({ refusal: { messageKey: "orderGate.tpSlMustBeAbove" } });
        expect(writes(spy)).toEqual([]);
    });

    it("refuses a tick-misaligned modify before transport (IDEA-0564)", async () => {
        const spy = spyRequest([{ ...TP_ROW, ...SL_ROW, slQty: "0.2" }]);
        const tickSize = new Decimal("0.1");

        const slRejection = tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "55000.05",
            context: CONTEXT,
            tickSize,
        });
        await expect(slRejection).rejects.toBeInstanceOf(OrderRefusedError);
        await expect(slRejection).rejects.toMatchObject({
            refusal: {
                field: "stopLoss",
                reason: "unsupported",
                messageKey: "orderGate.invalidTpSlLevel",
                values: expect.objectContaining({
                    field: "stopLoss",
                    actual: "55000.05",
                    side: "LONG",
                    referencePrice: "60000",
                }),
            },
        });

        const tpRejection = tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "70000.05",
            context: CONTEXT,
            tickSize,
        });
        await expect(tpRejection).rejects.toBeInstanceOf(OrderRefusedError);
        await expect(tpRejection).rejects.toMatchObject({
            refusal: {
                field: "takeProfit",
                reason: "unsupported",
                messageKey: "orderGate.invalidTpSlLevel",
                values: expect.objectContaining({
                    field: "takeProfit",
                    actual: "70000.05",
                    side: "LONG",
                    referencePrice: "60000",
                }),
            },
        });

        expect(writes(spy)).toEqual([]);
    });

    it("accepts a tick-aligned modify when tickSize is given (IDEA-0564)", async () => {
        const spy = spyRequest([SL_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "55000.1",
            context: CONTEXT,
            tickSize: new Decimal("0.1"),
        });

        expect(writes(spy)).toHaveLength(1);
        expect(sentParams(spy).slPrice).toBe("55000.1");
    });

    it.each([
        ["105", true],
        ["110", false],
        ["111", false],
    ])("long, entry 100, live 110: SL %s is signed = %s (BUG-0881)", async (triggerPrice, signed) => {
        const spy = spyRequest([SL_ROW]);
        const request = tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice,
            context: { side: "long", entryPrice: new Decimal(100), referencePrice: new Decimal(110) },
        });
        if (signed) await request;
        else await expect(request).rejects.toMatchObject({ refusal: { messageKey: "orderGate.tpSlMustBeBelow" } });
        expect(writes(spy)).toHaveLength(signed ? 1 : 0);
    });

    it.each([
        ["95", true],
        ["90", false],
        ["89", false],
    ])("short, entry 100, live 90: SL %s is signed = %s (BUG-0881)", async (triggerPrice, signed) => {
        const spy = spyRequest([SL_ROW]);
        const request = tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice,
            context: { side: "short", entryPrice: new Decimal(100), referencePrice: new Decimal(90) },
        });
        if (signed) await request;
        else await expect(request).rejects.toMatchObject({ refusal: { messageKey: "orderGate.tpSlMustBeAbove" } });
        expect(writes(spy)).toHaveLength(signed ? 1 : 0);
    });

    it.each([null, undefined])("refuses a modify without a live price (%s), sending nothing", async (referencePrice) => {
        const spy = spyRequest([SL_ROW]);
        await expect(
            tradeService.modifyTpSlOrder({
                orderId: asVenueOrderId("1"),
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
                context: { side: "long", entryPrice: new Decimal(100), referencePrice },
            }),
        ).rejects.toMatchObject({ refusal: { messageKey: "orderGate.referenceUnavailable" } });
        expect(writes(spy)).toEqual([]);
    });

    it("refuses a context-free modify as unverifiable rather than assuming a side", async () => {
        const spy = spyRequest([SL_ROW]);

        await expect(
            tradeService.modifyTpSlOrder({
                orderId: asVenueOrderId("1"),
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "55000",
            }),
        ).rejects.toMatchObject({ refusal: { field: "side" } });
        expect(writes(spy)).toEqual([]);
    });

    it("reaches the exchange rather than being refused by its own gate", async () => {
        // `priceFields` tells the FEAT-0011 gate where on the wire to find
        // the price it displayed to the trader (orderGate.ts checkPrices).
        // Point it at a field that does not exist — "triggerPrice", the old
        // one — and the gate finds nothing there and refuses the request
        // before it ever reaches `signedRequest`. This call succeeding is
        // proof `priceFields` names the field this fix actually sends.
        const spy = spyRequest([SL_ROW]);

        await tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            context: CONTEXT,
            triggerPrice: "55000",
        });

        expect(writes(spy)).toHaveLength(1);
    });
});

/*
 * BUG-1003 — the chart drag names one price and nothing else. `modify_order`
 * documents "at least one of tpQty/slQty required", and a position-wide plan
 * has its own endpoint, so neither kind of plan could be moved by that body.
 */
describe("BUG-1003 — a drag builds its request from the resting plan", () => {
    const BRACKET = {
        id: "1",
        positionId: "p1",
        symbol: "BTCUSDT",
        tpPrice: "65000",
        tpStopType: "LAST_PRICE",
        tpOrderType: "LIMIT",
        tpOrderPrice: "65010",
        tpQty: "0.3",
        slPrice: "55000",
        slStopType: "LAST_PRICE",
        slOrderType: "MARKET",
        slQty: "0.2",
    };
    /** The same plan with a market target, which a drag can move. */
    const MARKET_TARGET = { ...BRACKET, tpOrderType: "MARKET", tpOrderPrice: undefined };
    const POSITION_PLAN = {
        id: "1",
        positionId: "p1",
        symbol: "BTCUSDT",
        tpPrice: "65000",
        tpStopType: "LAST_PRICE",
        slPrice: "55000",
        slStopType: "LAST_PRICE",
    };

    function drag(planType: "PROFIT" | "LOSS", triggerPrice: string, extra: { qty?: string } = {}) {
        return tradeService.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType,
            triggerPrice,
            context: CONTEXT,
            ...extra,
        });
    }

    it("sends a body the documented modify_order contract accepts", async () => {
        const spy = spyRequest([BRACKET]);
        await drag("LOSS", "56000");

        const [body] = writes(spy);
        expect(body.action).toBe("modify");
        expect(TpSlRequestSchema.safeParse(body).error).toBeUndefined();
    });

    it("moves the stop and repeats the resting target unchanged", async () => {
        const spy = spyRequest([BRACKET]);
        await drag("LOSS", "56000");

        expect(sentParams(spy)).toEqual({
            orderId: "1",
            tpPrice: "65000",
            tpStopType: "LAST_PRICE",
            tpOrderType: "LIMIT",
            tpOrderPrice: "65010",
            tpQty: "0.3",
            slPrice: "56000",
            slStopType: "LAST_PRICE",
            slOrderType: "MARKET",
            slQty: "0.2",
        });
    });

    it("moves the target and repeats the resting stop unchanged", async () => {
        const spy = spyRequest([MARKET_TARGET]);
        await drag("PROFIT", "70000");

        expect(sentParams(spy)).toMatchObject({
            tpPrice: "70000",
            tpStopType: "LAST_PRICE",
            tpOrderType: "MARKET",
            tpQty: "0.3",
            slPrice: "55000",
            slStopType: "LAST_PRICE",
            slOrderType: "MARKET",
            slQty: "0.2",
        });
    });

    it.each([
        ["LOSS", "56000", { tpPrice: "65000", tpStopType: "LAST_PRICE", slPrice: "56000", slStopType: "LAST_PRICE" }],
        ["PROFIT", "70000", { tpPrice: "70000", tpStopType: "LAST_PRICE", slPrice: "55000", slStopType: "LAST_PRICE" }],
    ] as const)("addresses a position-wide plan by position (%s)", async (planType, price, legs) => {
        const spy = spyRequest([POSITION_PLAN]);
        await drag(planType, price);

        const [body] = writes(spy);
        expect(body.action).toBe("modify-position");
        expect(body.params).toEqual({ symbol: "BTCUSDT", positionId: "p1", ...legs });
        expect(TpSlRequestSchema.safeParse(body).error).toBeUndefined();
    });

    it("reads a zero quantity as a position-wide plan", async () => {
        const spy = spyRequest([{ ...POSITION_PLAN, tpQty: "0", slQty: "0" }]);
        await drag("LOSS", "56000");
        expect(writes(spy)[0].action).toBe("modify-position");
    });

    it("asks for the whole page of plans on that symbol, not the default ten", async () => {
        const spy = spyRequest([BRACKET]);
        await drag("LOSS", "56000");
        expect(spy.mock.calls[0][3]).toEqual({ symbol: "BTCUSDT", limit: "100" });
    });

    it.each([
        ["the row is gone", [{ ...BRACKET, id: "2" }], "tradeErrors.tpSlPlanGone"],
        ["the dragged leg is gone", [TP_ROW], "tradeErrors.tpSlPlanGone"],
        ["the plan names no position", [{ ...POSITION_PLAN, positionId: undefined }], "tradeErrors.tpSlPlanAmbiguous"],
        ["two plans could be the position-wide one", [POSITION_PLAN, { ...POSITION_PLAN, id: "2" }], "tradeErrors.tpSlPlanAmbiguous"],
    ])("sends nothing when %s", async (_case, rows, message) => {
        const spy = spyRequest(rows);
        await expect(drag("LOSS", "56000")).rejects.toThrow(message);
        expect(writes(spy)).toEqual([]);
    });

    describe("the edited leg keeps how it executes", () => {
        it("takes trigger type and order type from the resting leg, not from a default", async () => {
            const spy = spyRequest([{ ...BRACKET, slStopType: "LAST_PRICE", slOrderType: "MARKET" }]);
            await drag("LOSS", "56000");
            expect(sentParams(spy)).toMatchObject({
                slPrice: "56000",
                slStopType: "LAST_PRICE",
                slOrderType: "MARKET",
            });
        });

        it("names no trigger type the venue did not report, instead of guessing one", async () => {
            const { slStopType: _gone, ...noStopType } = BRACKET;
            const spy = spyRequest([noStopType]);
            await drag("LOSS", "56000");
            expect("slStopType" in sentParams(spy)).toBe(false);
        });

        it("changes the trigger type only when the caller names one", async () => {
            const spy = spyRequest([BRACKET]);
            await tradeService.modifyTpSlOrder({
                orderId: asVenueOrderId("1"),
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "56000",
                context: CONTEXT,
                stopType: "MARK_PRICE",
            });
            expect(sentParams(spy).slStopType).toBe("MARK_PRICE");
        });

        it.each([
            ["PROFIT", BRACKET],
            ["LOSS", { ...BRACKET, slOrderType: "LIMIT", slOrderPrice: "54990" }],
        ] as const)(
            "refuses to move a resting limit leg (%s): its limit price would stay behind",
            async (planType, row) => {
                const spy = spyRequest([row]);
                await expect(drag(planType, planType === "PROFIT" ? "70000" : "54000")).rejects.toThrow(
                    "tradeErrors.tpSlLimitLeg",
                );
                expect(writes(spy)).toEqual([]);
            },
        );

        it("still repeats a resting limit leg that was not edited", async () => {
            const spy = spyRequest([BRACKET]);
            await drag("LOSS", "56000");
            expect(sentParams(spy)).toMatchObject({
                tpOrderType: "LIMIT",
                tpOrderPrice: "65010",
            });
        });
    });

    describe("a partial plan never sends a leg without its quantity", () => {
        const MIXED = { ...BRACKET, slOrderType: "MARKET", tpOrderType: "MARKET", slQty: "0" };

        it.each(["PROFIT", "LOSS"] as const)(
            "refuses a mixed plan whichever leg is dragged (%s)",
            async (planType) => {
                const spy = spyRequest([MIXED]);
                await expect(drag(planType, planType === "PROFIT" ? "70000" : "54000")).rejects.toThrow(
                    "tradeErrors.tpSlQtyMissing",
                );
                expect(writes(spy)).toEqual([]);
            },
        );

        it("lets a typed quantity complete the edited leg when the other one has its own", async () => {
            const spy = spyRequest([MIXED]);
            await drag("LOSS", "54000", { qty: "0.2" });
            expect(sentParams(spy)).toMatchObject({ slQty: "0.2", tpQty: "0.3" });
        });

        it("does not let it complete the other leg", async () => {
            const spy = spyRequest([{ ...MIXED, tpQty: "0", slQty: "0.2" }]);
            await expect(drag("LOSS", "54000", { qty: "0.2" })).rejects.toThrow(
                "tradeErrors.tpSlQtyMissing",
            );
            expect(writes(spy)).toEqual([]);
        });
    });

    it("does not count another position's plan as ambiguous", async () => {
        const spy = spyRequest([POSITION_PLAN, { ...POSITION_PLAN, id: "2", positionId: "p2" }, { ...BRACKET, id: "3" }]);
        await drag("LOSS", "56000");
        expect(writes(spy)[0].params.positionId).toBe("p1");
    });

    it("refuses a typed quantity on a plan that covers the whole position", async () => {
        const spy = spyRequest([POSITION_PLAN]);
        await expect(drag("LOSS", "56000", { qty: "0.1" })).rejects.toThrow("tradeErrors.tpSlQtyOnPositionPlan");
        expect(writes(spy)).toEqual([]);
    });

    it("sends nothing when the resting plan cannot be read", async () => {
        const spy = spyRequest([]);
        spy.mockRejectedValue(new Error("network down"));
        await expect(drag("LOSS", "56000")).rejects.toThrow("network down");
        expect(spy).toHaveBeenCalledTimes(1);
    });
});
