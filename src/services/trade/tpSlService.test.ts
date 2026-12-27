/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * The port contract of `createTpSlService`, pinned locally.
 *
 * The five methods are covered end to end by `tradeService_tpslModify` and
 * `tradeService_tpslPlacement`, and those do catch a miswired gate — but
 * through the service, which cannot tell a wrong port from a right one
 * reached the long way round. Here the ports are the subject: what the module
 * asks of them, and what it refuses to do without them.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("../logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../omsService", () => ({
    omsService: {
        getPositions: vi.fn(() => [] as Array<{ symbol: string }>),
        getSessionPositionSymbols: vi.fn(() => [] as string[]),
    },
}));

vi.mock("../tpslNormalize", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../tpslNormalize")>()),
    normalizeTpSlRows: (rows: unknown[]) => rows,
}));

import { asVenueOrderId, TpSlPartialReadError } from "../tpslNormalize";
import { omsService } from "../omsService";
import {
    createTpSlService,
    type TpSlPorts,
    type TpSlService,
} from "./tpSlService";

const ORDER = { sourceOrderId: "row-7", orderId: "row-7-tp", symbol: "BTCUSDT", planType: "PROFIT" };

/** The venue row a modify of order "1" finds: a partial plan with one leg. */
function restingAt(planType: "PROFIT" | "LOSS") {
    const row =
        planType === "PROFIT"
            ? { id: "1", positionId: "p1", tpPrice: "51000", tpStopType: "MARK_PRICE", tpQty: "1" }
            : { id: "1", positionId: "p1", slPrice: "48000", slStopType: "MARK_PRICE", slQty: "1" };
    return async () => ({ rows: [row] });
}

function makePorts(overrides: Partial<TpSlPorts> = {}) {
    const gatedRequest = vi.fn(async () => ({ ok: true }));
    const signedRequest = vi.fn(async () => ({ rows: [] }));
    const ports: TpSlPorts = {
        gatedRequest: gatedRequest as unknown as TpSlPorts["gatedRequest"],
        signedRequest: signedRequest as unknown as TpSlPorts["signedRequest"],
        activeVenue: () => "bitunix",
        hasActiveKeys: () => true,
        isPaperMode: () => false,
        activeSymbol: () => "BTCUSDT",
        readPositionSize: async () => undefined,
        pinSession: () => () => undefined,
        ...overrides,
    };
    return { ports, gatedRequest, signedRequest };
}

describe("holdPositionStop — a bot's stop beside the trader's (BUG-1039)", () => {
    const TP = { tpPrice: "46000", tpStopType: "LAST_PRICE" };
    const plan = (over: Record<string, unknown> = {}) => ({
        id: "1",
        symbol: "BTCUSDT",
        positionId: "p1",
        slPrice: "38000",
        slStopType: "MARK_PRICE",
        ...over,
    });
    function holding(answers: unknown[], over: Partial<TpSlPorts> = {}) {
        const made = makePorts(over);
        const last = answers[answers.length - 1];
        let reads = 0;
        made.signedRequest.mockImplementation((async () => {
            const answer = answers[reads++] ?? last;
            if (answer instanceof Error) throw answer;
            return answer;
        }) as never);
        const svc = createTpSlService(made.ports);
        const hold = (ask: Partial<Parameters<TpSlService["holdPositionStop"]>[0]> = {}) =>
            svc.holdPositionStop({
                symbol: "BTCUSDT",
                positionId: "p1",
                side: "long",
                price: new Decimal(38000),
                entryPrice: new Decimal(41000),
                mark: () => new Decimal(42000),
                auditBotId: "g-1",
                ...ask,
            });
        const sent = () =>
            (made.gatedRequest.mock.calls as unknown as [{ auditBotId?: string; payload: Record<string, unknown> }][]).map(
                ([intent]) => ({ action: intent.payload.action, params: intent.payload.params, bot: intent.auditBotId }),
            );
        return { ...made, hold, sent };
    }

    it.each([
        ["long", "39000", "38000", "42000"],
        ["short", "45000", "46000", "42000"],
    ] as const)("sends nothing over a closer stop on a %s", async (side, theirs, price, mark) => {
        const { hold, sent } = holding([{ rows: [plan({ slPrice: theirs, ...(side === "long" ? TP : {}) })] }]);

        await expect(hold({ side, price: new Decimal(price), mark: () => new Decimal(mark) })).resolves.toEqual({
            kind: "kept",
            price: new Decimal(theirs),
            verdict: "kept",
        });
        expect(sent()).toEqual([]);
    });

    it("moves a wider stop in place and sends the take-profit back as it rests", async () => {
        const { hold, sent } = holding([{ rows: [plan({ slPrice: "37000", ...TP })] }]);

        await expect(hold()).resolves.toEqual({ kind: "sent", previous: new Decimal(37000) });
        expect(sent()).toEqual([
            {
                action: "modify-position",
                params: {
                    symbol: "BTCUSDT",
                    positionId: "p1",
                    slPrice: "38000",
                    slStopType: "MARK_PRICE",
                    tpPrice: "46000",
                    tpStopType: "LAST_PRICE",
                },
                bot: "g-1",
            },
        ]);
    });

    it("adds the stop to a plan that carries only a take-profit", async () => {
        const { hold, sent } = holding([{ rows: [{ id: "1", positionId: "p1", ...TP }] }]);

        await expect(hold()).resolves.toEqual({ kind: "sent" });
        expect(sent()[0]).toMatchObject({ action: "modify-position", params: { slPrice: "38000", ...TP } });
    });

    it("places the stop alone where no plan rests: a deleted take-profit does not come back", async () => {
        const { hold, sent } = holding([{ rows: [plan({ slPrice: "37000", ...TP })] }, { rows: [] }]);
        await hold();
        await hold();

        expect(sent()[1]).toEqual({
            action: "place-position",
            params: { symbol: "BTCUSDT", positionId: "p1", slPrice: "38000", slStopType: "MARK_PRICE" },
            bot: "g-1",
        });
    });

    it("judges what rests when its turn comes, not when it was asked", async () => {
        let rests = plan({ slPrice: "37000" });
        const made = makePorts();
        made.signedRequest.mockImplementation((async () => ({ rows: [rests] })) as never);
        let release: () => void = () => undefined;
        made.gatedRequest.mockImplementationOnce((() => new Promise((resolve) => (release = () => resolve({})))) as never);
        const svc = createTpSlService(made.ports);
        const ask = {
            symbol: "BTCUSDT",
            positionId: "p1",
            side: "long" as const,
            price: new Decimal(38000),
            entryPrice: new Decimal(41000),
            mark: () => new Decimal(42000),
        };
        const ahead = svc.holdPositionStop(ask);
        const behind = svc.holdPositionStop(ask);
        await vi.waitFor(() => expect(made.gatedRequest).toHaveBeenCalledTimes(1));

        // The trader tightens while the first one is still on its way.
        rests = plan({ slPrice: "40000" });
        release();
        await ahead;

        await expect(behind).resolves.toMatchObject({ kind: "kept", price: new Decimal(40000) });
        expect(made.gatedRequest).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["a read that fails", new Error("down")],
        ["an answer without a list", { code: 0 }],
        ["two plans for the whole position", { rows: [plan(), plan({ id: "2", slPrice: "39000" })] }],
        ["a plan that names no position", { rows: [plan({ positionId: undefined })] }],
        ["a row it cannot read at all", { rows: [null] }],
        ["a quantity that is no number", { rows: [plan({ slPrice: "37000", slQty: "n/a" })] }],
        ["a take-profit without a trigger type", { rows: [plan({ slPrice: "37000", tpPrice: "46000" })] }],
    ])("sends nothing on %s", async (_case, answer) => {
        const { hold, sent } = holding([answer]);

        await expect(hold()).resolves.toEqual({ kind: "unread" });
        expect(sent()).toEqual([]);
    });

    it("places the first stop of a new position unread, and says a take-profit may be lost", async () => {
        const { hold, sent } = holding([new Error("down"), { rows: [plan()] }]);

        await expect(hold({ first: true })).resolves.toEqual({ kind: "sent", takeProfitMayBeLost: true });
        expect(sent().map((s) => s.action)).toEqual(["place-position"]);
    });

    it("hands the queue on once an unread first stop is out, without reading again", async () => {
        const { hold, signedRequest } = holding([new Error("down")]);
        await hold({ first: true });

        expect(signedRequest).toHaveBeenCalledTimes(1);
    });

    const elsewhere = (count: number) =>
        Array.from({ length: count }, (_, i) => ({ id: `x${i}`, positionId: `q${i}`, slPrice: "1", slQty: "1" }));

    it("does not place even the first stop over one it saw before the read broke off", async () => {
        const { hold, sent } = holding([{ rows: [plan({ slPrice: "40000" }), ...elsewhere(99)] }, new Error("down")]);

        await expect(hold({ first: true })).resolves.toEqual({ kind: "unread" });
        expect(sent()).toEqual([]);
    });

    it("waits three seconds for the first stop's read in all, not for every page", async () => {
        vi.useFakeTimers();
        try {
            const { hold, signedRequest, sent } = holding([]);
            signedRequest.mockImplementation((() =>
                new Promise((resolve) => setTimeout(() => resolve({ rows: elsewhere(100) }), 2_000))) as never);
            void hold({ first: true });
            await vi.advanceTimersByTimeAsync(3_100);

            expect(sent().map((s) => s.action)).toEqual(["place-position"]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("names the stop it read when the trader moves it during the write", async () => {
        let rests = "37000";
        const made = holding([]);
        made.signedRequest.mockImplementation((async () => ({ rows: [plan({ slPrice: rests })] })) as never);
        made.gatedRequest.mockImplementation((async () => {
            rests = "40000";
            return {};
        }) as never);

        await expect(made.hold()).resolves.toEqual({ kind: "sent", previous: new Decimal(37000) });
        expect(made.sent()).toHaveLength(1);
    });

    it("does not place even the first stop over one it saw but could not tell apart", async () => {
        const { hold, sent } = holding([{ rows: [plan(), plan({ id: "2", slPrice: "39000" })] }]);

        await expect(hold({ first: true })).resolves.toEqual({ kind: "unread" });
        expect(sent()).toEqual([]);
    });

    it("leaves a stop the mark has passed, and restores its own only when told the position is still there", async () => {
        const { hold, sent } = holding([{ rows: [plan({ slPrice: "42500", ...TP })] }]);

        await expect(hold()).resolves.toEqual({ kind: "passed" });
        expect(sent()).toEqual([]);
        await expect(hold({ restorePassed: true })).resolves.toEqual({ kind: "sent", previous: new Decimal(42500) });
        expect(sent()[0]).toMatchObject({ action: "modify-position", params: { slPrice: "38000", ...TP } });
    });

    it("sets its own stop beside one for part of the position", async () => {
        const { hold, sent } = holding([{ rows: [plan({ slPrice: "40000", slQty: "0.001" })] }]);

        await expect(hold()).resolves.toEqual({ kind: "sent" });
        expect(sent()[0].action).toBe("place-position");
    });

    it("sends nothing when the account changed during the read", async () => {
        let switched = false;
        const made = holding([{ rows: [] }], {
            pinSession: () => () => {
                if (switched) throw new Error("account switched");
            },
        });
        made.signedRequest.mockImplementation((async () => {
            switched = true;
            return { rows: [] };
        }) as never);

        await expect(made.hold()).rejects.toThrow("account switched");
        expect(made.sent()).toEqual([]);
    });
});

describe("savePositionTpSl — the trader's levels for a whole position (BUG-1040)", () => {
    const D = (value: string) => new Decimal(value);
    /** The position plan with a stop only, as Bitunix's own window leaves it. */
    const STOP_PLAN = {
        id: "7",
        symbol: "BTCUSDT",
        positionId: "p1",
        tpPrice: null,
        tpQty: "0.27",
        slPrice: "38000",
        slStopType: "MARK_PRICE",
        slQty: "0.27",
    };
    const BRACKET = { ...STOP_PLAN, tpPrice: "46000", tpStopType: "MARK_PRICE" };
    const PARTIAL_STOP = { ...STOP_PLAN, id: "8", tpQty: null };
    const TP = { price: D("45000") };
    const SL = { price: D("38000") };

    /** `answers` are the pending rows, read after read; the last one repeats. */
    function saving(answers: unknown[], over: Partial<TpSlPorts> = {}) {
        const made = makePorts(over);
        let reads = 0;
        made.signedRequest.mockImplementation((async () => {
            const answer = answers[Math.min(reads++, answers.length - 1)];
            if (answer instanceof Error) throw answer;
            return Array.isArray(answer) ? { rows: answer } : answer;
        }) as never);
        const save = (ask: Partial<Parameters<TpSlService["savePositionTpSl"]>[0]>) =>
            createTpSlService(made.ports).savePositionTpSl({ symbol: "BTCUSDT", positionId: "p1", shown: {}, ...ask });
        const sent = () =>
            (made.gatedRequest.mock.calls as unknown as [{ payload: Record<string, unknown> }][]).map(([intent]) => [
                intent.payload.action,
                intent.payload.params,
            ]);
        return { ...made, save, sent, reads: () => reads };
    }

    it("sends a new take-profit together with the stop that rests", async () => {
        const { save, sent } = saving([[STOP_PLAN]]);

        await expect(save({ takeProfit: TP, stopLoss: SL, shown: { stopLoss: D("38000") } })).resolves.toEqual({ lost: [] });
        expect(sent()).toEqual([
            [
                "modify-position",
                {
                    symbol: "BTCUSDT",
                    positionId: "p1",
                    tpPrice: "45000",
                    tpStopType: "MARK_PRICE",
                    slPrice: "38000",
                    slStopType: "MARK_PRICE",
                },
            ],
        ]);
    });

    it("places a plan where none rests", async () => {
        const { save, sent, reads } = saving([[]]);

        await expect(save({ takeProfit: TP })).resolves.toEqual({ lost: [] });
        expect(sent().map(([action]) => action)).toEqual(["place-position"]);
        expect(reads()).toBe(1);
    });

    it.each([
        ["a stop the form did not show", [STOP_PLAN], { takeProfit: TP, shown: {} }, "tpSlPlanChanged"],
        ["a stop that was moved since", [STOP_PLAN], { stopLoss: SL, shown: { stopLoss: D("37000") } }, "tpSlPlanChanged"],
        ["a stop the form shows and leaves out", [STOP_PLAN], { takeProfit: TP, shown: { stopLoss: D("38000") } }, "tpSlPlanChanged"],
        ["a stop that is gone", [], { stopLoss: SL, shown: { stopLoss: D("38000") } }, "tpSlPlanChanged"],
        // Same price, but it now covers a part only: the form showed the whole.
        [
            "a stop that became a partial one",
            [PARTIAL_STOP],
            { stopLoss: SL, shown: { stopLoss: D("38000") } },
            "tpSlPlanChanged",
        ],
        [
            "a target the form did not show beside the stop it did",
            [BRACKET],
            { stopLoss: SL, shown: { stopLoss: D("38000") } },
            "tpSlPlanChanged",
        ],
        ["an answer without a list, even for a stop", { total: 1 }, { stopLoss: SL }, "tpSlReadFailed"],
        ["a plan it cannot attribute", [{ ...STOP_PLAN, positionId: null }], { stopLoss: SL }, "tpSlPlanAmbiguous"],
        [
            "a plan with a limit leg",
            [{ ...BRACKET, slOrderType: "LIMIT" }],
            { takeProfit: TP, stopLoss: SL, shown: { takeProfit: D("46000"), stopLoss: D("38000") } },
            "tpSlLegUnreadable",
        ],
    ] as const)("sends nothing over %s", async (_name, rows, ask, reason) => {
        const { save, sent } = saving([rows], { readPositionSize: async () => D("0.27") });

        await expect(save(ask)).rejects.toThrow(`tradeErrors.${reason}`);
        expect(sent()).toEqual([]);
    });

    it("sends nothing when the read fails, even for a stop", async () => {
        const { save, sent } = saving([new Error("offline")]);

        await expect(save({ stopLoss: SL })).rejects.toThrow("offline");
        expect(sent()).toEqual([]);
    });

    it("reads the position's size only for a row that needs it", async () => {
        const readPositionSize = vi.fn(async () => D("0.27"));
        const shown = { takeProfit: D("46000"), stopLoss: D("38000") };
        const both = saving([[BRACKET]], { readPositionSize });
        await both.save({ takeProfit: TP, stopLoss: SL, shown });
        expect(both.sent().map(([action]) => action)).toEqual(["modify-position"]);
        expect(readPositionSize.mock.calls).toEqual([["p1"]]);

        await saving([[STOP_PLAN]], { readPositionSize }).save({ stopLoss: SL, shown: { stopLoss: D("38000") } });
        expect(readPositionSize).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["is not listed", async () => undefined, "tpSlScopeUnclear"],
        ["is larger than the plan", async () => D("0.5"), "tpSlScopeUnclear"],
        ["cannot be read", async () => Promise.reject(new Error("offline")), "tpSlReadFailed"],
    ] as const)("sends nothing over a bracket when the position's size %s", async (_name, readPositionSize, reason) => {
        const { save, sent } = saving([[BRACKET]], { readPositionSize });

        await expect(save({ takeProfit: TP })).rejects.toThrow(`tradeErrors.${reason}`);
        expect(sent()).toEqual([]);
    });

    it("says which level a new plan cost", async () => {
        const stays = saving([[PARTIAL_STOP], [PARTIAL_STOP, { ...STOP_PLAN, slPrice: null, tpPrice: "45000" }]]);
        await expect(stays.save({ takeProfit: TP })).resolves.toEqual({ lost: [] });

        const gone = saving([[PARTIAL_STOP], [{ ...PARTIAL_STOP, slPrice: null, tpPrice: "45000" }]]);
        await expect(gone.save({ takeProfit: TP })).resolves.toEqual({
            lost: [{ leg: "stopLoss", price: D("38000") }],
        });
        expect(gone.sent().map(([action]) => action)).toEqual(["place-position"]);
    });

    it("changes a plan that holds a take-profit only in place", async () => {
        const target = { ...BRACKET, slPrice: null };
        const { save, sent } = saving([[target]]);

        await save({ takeProfit: TP, stopLoss: SL, shown: { takeProfit: D("46000") } });
        expect(sent().map(([action]) => action)).toEqual(["modify-position"]);
    });

    it("counts a stop as lost when only another one rests afterwards", async () => {
        const other = { ...PARTIAL_STOP, id: "9", slPrice: "37000" };
        const { save } = saving([[PARTIAL_STOP], [other]]);

        await expect(save({ takeProfit: TP })).resolves.toEqual({
            lost: [{ leg: "stopLoss", price: D("38000") }],
        });
    });

    it("moves nothing when a second row may be the position's plan too", async () => {
        const made = makePorts({ readPositionSize: async () => D("0.27") });
        const bracket = { ...BRACKET, id: "9", tpQty: "0.5", slQty: "0.5" };
        const plan = { ...STOP_PLAN, slQty: null, tpQty: null };
        made.signedRequest.mockImplementation((async () => ({ rows: [plan, bracket] })) as never);

        await expect(
            createTpSlService(made.ports).modifyTpSlOrder({
                orderId: asVenueOrderId("7"),
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "39000",
            }),
        ).rejects.toThrow("tradeErrors.tpSlPlanAmbiguous");
        expect(made.gatedRequest).not.toHaveBeenCalled();
    });

    it("says when it could not look for the other levels afterwards", async () => {
        const { save } = saving([[PARTIAL_STOP], new Error("offline")]);

        await expect(save({ takeProfit: TP })).resolves.toEqual({ lost: [], unchecked: true });
    });

    it("says it could not look when the account changed after the new plan", async () => {
        let switched = false;
        const { save, gatedRequest } = saving([[PARTIAL_STOP]], {
            pinSession: () => () => {
                if (switched) throw new Error("account changed");
            },
        });
        gatedRequest.mockImplementation((async () => {
            switched = true;
            return {};
        }) as never);

        await expect(save({ takeProfit: TP })).resolves.toEqual({ lost: [], unchecked: true });
    });

    it("does not count a level the request itself replaces as lost", async () => {
        const { save, reads } = saving([[PARTIAL_STOP], []]);

        await expect(save({ stopLoss: { price: D("39000") } })).resolves.toEqual({ lost: [] });
        expect(reads()).toBe(1);
    });

    it("sends nothing when the account changed during the read", async () => {
        let switched = false;
        const { save, sent, signedRequest } = saving([[]], {
            pinSession: () => () => {
                if (switched) throw new Error("account changed");
            },
        });
        signedRequest.mockImplementation((async () => {
            switched = true;
            return { rows: [] };
        }) as never);

        await expect(save({ stopLoss: SL })).rejects.toThrow("account changed");
        expect(sent()).toEqual([]);
    });

    it("waits behind a drag of the same symbol", async () => {
        let land: () => void = () => undefined;
        const made = makePorts();
        made.signedRequest.mockImplementation((async () => ({ rows: [STOP_PLAN] })) as never);
        made.gatedRequest.mockImplementationOnce((() => new Promise((resolve) => (land = () => resolve({})))) as never);
        const svc = createTpSlService(made.ports);
        const drag = svc.modifyTpSlOrder({
            orderId: asVenueOrderId("7"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "38500",
        });
        const save = svc.savePositionTpSl({
            symbol: "BTCUSDT",
            positionId: "p1",
            stopLoss: SL,
            shown: { stopLoss: D("38000") },
        });
        await vi.waitFor(() => expect(made.gatedRequest).toHaveBeenCalledTimes(1));
        expect(made.signedRequest).toHaveBeenCalledTimes(1);
        land();
        await Promise.all([drag, save]);
        expect(made.signedRequest).toHaveBeenCalledTimes(2);
    });

    it("moves a level of the plan Bitunix set, and keeps the other one", async () => {
        const made = makePorts({ readPositionSize: async () => D("0.27") });
        made.signedRequest.mockImplementation((async () => ({ rows: [BRACKET] })) as never);
        const drag = (qty?: string) =>
            createTpSlService(made.ports).modifyTpSlOrder({
                orderId: asVenueOrderId("7"),
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "47000",
                ...(qty === undefined ? {} : { qty }),
            });
        const sent = () => (made.gatedRequest.mock.calls as unknown as [{ payload: unknown }][]).map(([i]) => i.payload);

        await drag();
        await drag("0.27");
        for (const payload of sent()) {
            expect(payload).toMatchObject({
                action: "modify-position",
                params: { positionId: "p1", tpPrice: "47000", slPrice: "38000" },
            });
        }
        await expect(drag("0.1")).rejects.toThrow("tradeErrors.tpSlQtyOnPositionPlan");
        expect(sent()).toHaveLength(2);
    });

    it("moves nothing when the size cannot tell which plan it is", async () => {
        const made = makePorts();
        made.signedRequest.mockImplementation((async () => ({ rows: [BRACKET] })) as never);

        await expect(
            createTpSlService(made.ports).modifyTpSlOrder({
                orderId: asVenueOrderId("7"),
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "39000",
            }),
        ).rejects.toThrow("tradeErrors.tpSlScopeUnclear");
        expect(made.gatedRequest).not.toHaveBeenCalled();
    });

    it("keeps the take-profit Bitunix set when a bot puts its stop beside it", async () => {
        const made = makePorts();
        const target = { ...BRACKET, slPrice: null };
        made.signedRequest.mockImplementation((async () => ({ rows: [target] })) as never);

        await createTpSlService(made.ports).holdPositionStop({
            symbol: "BTCUSDT",
            positionId: "p1",
            side: "long",
            price: D("38000"),
            entryPrice: D("41000"),
            mark: () => D("42000"),
        });
        expect(made.gatedRequest.mock.calls[0]).toMatchObject([
            { payload: { action: "modify-position", params: { slPrice: "38000", tpPrice: "46000" } } },
        ]);
    });
});

describe("createTpSlService — write ports", () => {
    let svc: TpSlService;
    let gatedRequest: ReturnType<typeof vi.fn>;
    let signedRequest: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        const made = makePorts();
        svc = createTpSlService(made.ports);
        gatedRequest = made.gatedRequest;
        signedRequest = made.signedRequest;
    });

    it("routes every write through the gate port, never the transport", async () => {
        signedRequest.mockImplementation(restingAt("PROFIT"));
        const leg = { price: new Decimal("49000"), qty: new Decimal("1") };
        await svc.cancelTpSlOrder(ORDER as never);
        await svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "52000",
        });
        await svc.savePositionTpSl({ symbol: "BTCUSDT", positionId: "p1", stopLoss: leg, shown: {} });
        await svc.placeTpSlOrder({ symbol: "BTCUSDT", positionId: "p1", stopLoss: leg });

        expect(gatedRequest).toHaveBeenCalledTimes(4);
        // The transport answers reads of the resting plan only (BUG-1003,
        // BUG-1040). A write arriving here means one of the four
        // skipped the gate, which this module must not be able to do.
        expect(new Set(signedRequest.mock.calls.map((call) => call[1].action))).toEqual(new Set(["pending"]));
    });

    // Setting a stop reduces exposure and must keep working while the kill
    // switch is engaged — which is why the kind is "modify" and not "open".
    it("declares every place as a modify, never an open", async () => {
        signedRequest.mockImplementation(restingAt("LOSS"));
        const leg = { price: new Decimal("49000"), qty: new Decimal("1") };
        await svc.placeTpSlOrder({ symbol: "BTCUSDT", positionId: "p1", stopLoss: leg });
        await svc.savePositionTpSl({ symbol: "BTCUSDT", positionId: "p1", stopLoss: leg, shown: {} });
        await svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "49000",
        });

        expect(gatedRequest).toHaveBeenCalledTimes(3);
        for (const [intent] of gatedRequest.mock.calls) {
            expect(intent.kind).toBe("modify");
            expect(intent.endpoint).toBe("/api/tpsl");
        }
    });

    it("cancels the row id, not the leg id the app invented", async () => {
        // BUG-0292: `orderId` on a normalised plan ("row-7-tp") is something
        // the venue has never heard of. The row it was split from is what
        // cancels something.
        await svc.cancelTpSlOrder(ORDER as never);

        const [intent] = gatedRequest.mock.calls[0];
        expect(intent.payload.orderId).toBe("row-7");
        expect(intent.payload.params.orderId).toBe("row-7");
    });

    // The venue reads tpPrice/slPrice per leg; a planType+triggerPrice switch
    // is a body the endpoint does not document (BUG-0293).
    it("sends per-leg price and quantity fields, not planType+triggerPrice", async () => {
        signedRequest.mockImplementation(restingAt("LOSS"));
        await svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "49000",
            qty: "2",
        });

        const [intent] = gatedRequest.mock.calls[0];
        expect(intent.payload.params).toEqual({
            orderId: "1",
            slPrice: "49000",
            slStopType: "MARK_PRICE",
            slQty: "2",
        });
        expect(intent.payload.params.planType).toBeUndefined();
        expect(intent.payload.params.triggerPrice).toBeUndefined();
        // Compile-time `ModifyTpSlParams["orderId"]` brand guard lives in
        // `src/services/tpslNormalize.typecheck.ts` (included in tsconfig.json).
    });

    // Both callers can hand over exponential notation: the chart drag uses
    // `Decimal.toString()`, the edit modal `String(number)` from a
    // `type="number"` input. Below 1e-6 that is "1e-7", which the venue
    // rejects (documented in placeOrder.ts) (BUG-0777).
    it.each([
        ["PROFIT", "tpPrice", "tpQty", "0.00000001"],
        ["LOSS", "slPrice", "slQty", "0.001"],
    ] as const)(
        "serialises a sub-micro price and quantity for %s",
        async (planType, priceField, qtyField, entryPrice) => {
            signedRequest.mockImplementation(restingAt(planType));
            const chartPrice = new Decimal("0.0000001").toString();
            const chartQty = new Decimal("0.0000001").toString();
            expect(chartPrice).toBe("1e-7");
            expect(chartQty).toBe("1e-7");

            await svc.modifyTpSlOrder({
                orderId: asVenueOrderId("1"),
                symbol: "SOLUSDT",
                planType,
                triggerPrice: chartPrice,
                qty: chartQty,
                context: { side: "long", entryPrice: new Decimal(entryPrice) },
            });

            const [intent] = gatedRequest.mock.calls[0];
            const params = intent.payload.params as Record<string, unknown>;
            expect(params[priceField]).toBe("0.0000001");
            expect(params[qtyField]).toBe("0.0000001");
            expect(JSON.stringify(params)).not.toContain("1e-7");
        },
    );

    // The serializer also normalises trailing zeros, as the other write paths
    // do; the test pins that this is intentional, not an accident.
    it("normalises trailing zeros on a modify", async () => {
        signedRequest.mockImplementation(restingAt("LOSS"));
        await svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "49000.00",
        });

        const [intent] = gatedRequest.mock.calls[0];
        expect(intent.payload.params.slPrice).toBe("49000");
    });

    // Each leg has to land in the slot the gate checks, or the gate is
    // measuring the wrong field (BUG-0505).
    it("states the take-profit and stop-loss legs in the displayed state", async () => {
        signedRequest.mockImplementation(restingAt("PROFIT"));
        await svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "52000",
            qty: "2",
            context: { side: "long", entryPrice: new Decimal("50000") },
        });

        const [intent] = gatedRequest.mock.calls[0];
        expect(intent.displayed.takeProfits).toEqual([new Decimal("52000")]);
        expect(intent.displayed.stopLossPrice).toBeUndefined();
        expect(intent.displayed.takeProfitQty).toEqual(new Decimal("2"));
        expect(intent.priceFields).toEqual({
            stopLoss: "params.slPrice",
            takeProfit: "params.tpPrice",
        });
    });

    it("refuses a plan with no leg at all", async () => {
        await expect(
            svc.placeTpSlOrder({ symbol: "BTCUSDT", positionId: "p1" }),
        ).rejects.toThrow("apiErrors.tpslNoLeg");
        await expect(
            svc.savePositionTpSl({ symbol: "BTCUSDT", positionId: "p1", shown: {} }),
        ).rejects.toThrow("apiErrors.tpslNoLeg");
        expect(gatedRequest).not.toHaveBeenCalled();
    });

    // The caller's quantity is handed to the wire unrounded: `closePosition`
    // rounds because it derives a number, this one was given one.
    it("passes a fixed-quantity leg through without rounding it", async () => {
        await svc.placeTpSlOrder({
            symbol: "BTCUSDT",
            positionId: "p1",
            stopLoss: { price: new Decimal("49000.12345678"), qty: new Decimal("0.30000000001") },
        });

        const [intent] = gatedRequest.mock.calls[0];
        expect(intent.payload.params.slPrice).toBe("49000.12345678");
        expect(intent.payload.params.slQty).toBe("0.30000000001");
    });
});

describe("createTpSlService — read ports", () => {
    // FEAT-0327: a simulated read goes through the seam, so it needs no
    // credentials — but the guard must not fire before the seam is reached,
    // which is what reported a protected position as unprotected.
    it("reads in paper mode with no credentials, through the seam", async () => {
        const { ports, signedRequest } = makePorts({
            hasActiveKeys: () => false,
            isPaperMode: () => true,
        });

        await expect(createTpSlService(ports).fetchTpSlOrders()).resolves.toEqual([]);
        // Reached the seam rather than stopping at the guard.
        expect(signedRequest).toHaveBeenCalled();
    });

    // The other half: live mode with no credentials must refuse, and refuse
    // before anything reaches the network.
    it("refuses a live read with no credentials", async () => {
        const { ports, signedRequest } = makePorts({ hasActiveKeys: () => false });

        await expect(createTpSlService(ports).fetchTpSlOrders()).rejects.toThrow(
            "dashboard.alerts.noApiKeys",
        );
        expect(signedRequest).not.toHaveBeenCalled();
    });

    it("asks for the active symbol and every open position", async () => {
        const { omsService } = await import("../omsService");
        (omsService.getPositions as ReturnType<typeof vi.fn>).mockReturnValue([
            { symbol: "ETHUSDT" },
        ]);
        const { ports, signedRequest } = makePorts();

        await createTpSlService(ports).fetchTpSlOrders();

        const symbols = signedRequest.mock.calls.map(
            // [endpoint, payload] — the symbol rides inside the payload's params.
            (c: [string, { params: { symbol?: string } }]) => c[1].params.symbol,
        );
        expect(symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
        (omsService.getPositions as ReturnType<typeof vi.fn>).mockReturnValue([]);
    });

    it("keeps only the venue envelope on the generic path", async () => {
        // Live-Bitget never reaches this: its adapter gates the read on
        // SUPPORTS.tpSl (false). Signing a Bitunix-only envelope with Bitget
        // keys outside paper mode is the mistake this branch avoids.
        const { ports, signedRequest } = makePorts({ activeVenue: () => "bitget" });

        await createTpSlService(ports).fetchTpSlOrders("history");

        expect(signedRequest.mock.calls[0][0]).toBe("/api/tpsl");
        expect(signedRequest.mock.calls[0][1]).toEqual({ action: "history" });
    });
});

/*
 * BUG-0663 — the drag names its policy action, and nothing else changes.
 *
 * `/api/tpsl` carries the wire action `modify`, which is not a confirmation
 * catalogue member, so the gate found nothing to ask about on a drag. The
 * fix names `modify-order` via `confirmAs` — but only on requests that
 * actually confirmed. The edit modal shares this function and has no dialog;
 * naming the policy action on its requests would make the gate refuse them
 * the moment a user switches the toggle on. These two tests pin both sides
 * of that line.
 */
describe("BUG-0663 — modifyTpSlOrder confirmation intent", () => {
    let svc: TpSlService;
    let gatedRequest: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        const made = makePorts();
        made.signedRequest.mockImplementation(restingAt("LOSS") as never);
        svc = createTpSlService(made.ports);
        gatedRequest = made.gatedRequest;
    });

    function modifyParams(extra: Record<string, unknown> = {}) {
        return {
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "49000",
            ...extra,
        } as never;
    }

    it("names the policy action and carries the timestamp when confirmed", async () => {
        await svc.modifyTpSlOrder(modifyParams({ confirmedAt: 1720000000000 }));

        expect(gatedRequest).toHaveBeenCalledTimes(1);
        const [intent] = gatedRequest.mock.calls[0];
        expect(intent.confirmAs).toBe("modify-order");
        expect(intent.confirmedAt).toBe(1720000000000);
    });

    it("leaves the intent exactly as unconfirmed as before when not confirmed", async () => {
        await svc.modifyTpSlOrder(modifyParams());

        expect(gatedRequest).toHaveBeenCalledTimes(1);
        const [intent] = gatedRequest.mock.calls[0];
        // Absent, not undefined: the gate reads `confirmAs` to pick the
        // policy question, and a present-but-undefined key would still route
        // the question differently from a missing one in a spread merge.
        expect("confirmAs" in intent).toBe(false);
        expect("confirmedAt" in intent).toBe(false);
    });
});

describe("createTpSlService — a symbol that could not be read (BUG-0941)", () => {
    it("reports the failed symbol beside the rows it did read", async () => {
        const { omsService } = await import("../omsService");
        (omsService.getPositions as ReturnType<typeof vi.fn>).mockReturnValue([
            { symbol: "ETHUSDT" },
        ]);
        const signedRequest = vi.fn(async (_e: string, p: { params: { symbol?: string } }) => {
            if (p.params.symbol === "ETHUSDT") throw new Error("ip not allowed");
            return { rows: [ORDER] };
        });
        const { ports } = makePorts({
            signedRequest: signedRequest as unknown as TpSlPorts["signedRequest"],
        });

        const thrown = await createTpSlService(ports).fetchTpSlOrders().catch((e) => e);
        // The store branches on `instanceof`, so identity is part of the contract.
        expect(thrown).toBeInstanceOf(TpSlPartialReadError);
        expect(thrown).toMatchObject({ orders: [ORDER], failedSymbols: ["ETHUSDT"] });
        (omsService.getPositions as ReturnType<typeof vi.fn>).mockReturnValue([]);
    });

    async function readWithVenueError(message: string) {
        const { omsService } = await import("../omsService");
        (omsService.getPositions as ReturnType<typeof vi.fn>).mockReturnValue([]);
        const signedRequest = vi.fn(async () => {
            throw new Error(message);
        });
        const { ports } = makePorts({
            signedRequest: signedRequest as unknown as TpSlPorts["signedRequest"],
        });
        return createTpSlService(ports).fetchTpSlOrders().catch((e) => e);
    }

    it("treats exactly code 2 as 'symbol not found', which is no plan", async () => {
        await expect(readWithVenueError("Bitunix API error code: 2 - no such symbol")).resolves.toEqual([]);
    });

    it("does not let a longer code that starts with 2 pass as 'symbol not found'", async () => {
        const thrown = await readWithVenueError("Bitunix API error code: 20001 - Market not exists");
        expect(thrown).toBeInstanceOf(TpSlPartialReadError);
        expect((thrown as TpSlPartialReadError).failedSymbols).toEqual(["BTCUSDT"]);
    });

    it("does not treat an unrelated message containing 'code: 2' as 'symbol not found'", async () => {
        // Anchored to the route's envelope spelling: a proxy/gateway text
        // that merely contains `code: 2` is a failed read (partial), never
        // a complete "no plan" — that reading was BUG-0941's failure class.
        const thrown = await readWithVenueError("upstream gateway code: 2 - weird");
        expect(thrown).toBeInstanceOf(TpSlPartialReadError);
        expect((thrown as TpSlPartialReadError).failedSymbols).toEqual(["BTCUSDT"]);
    });
});

/*
 * BUG-1003 review follow-ups: the resting plan is read behind an await, and
 * two drags of one symbol must not read the same plan.
 */
describe("modifyTpSlOrder — session and ordering", () => {
    const MARKET_PLAN = {
        id: "1",
        positionId: "p1",
        tpPrice: "51000",
        tpStopType: "MARK_PRICE",
        // Not the stop's quantity: a partial plan, whatever the position holds.
        tpQty: "0.5",
        slPrice: "48000",
        slStopType: "MARK_PRICE",
        slQty: "1",
    };
    const drag = (svc: TpSlService, planType: "PROFIT" | "LOSS", triggerPrice: string) =>
        svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "BTCUSDT",
            planType,
            triggerPrice,
        });

    it("refuses and sends nothing when the account changed during the read", async () => {
        let moved = false;
        const made = makePorts({
            pinSession: () => () => {
                if (moved) throw new Error("orderGate.sessionChanged");
            },
        });
        made.signedRequest.mockImplementation((async () => {
            moved = true; // the account is switched while the plan is being read
            return { rows: [MARKET_PLAN] };
        }) as never);

        await expect(drag(createTpSlService(made.ports), "LOSS", "47000")).rejects.toThrow(
            "orderGate.sessionChanged",
        );
        expect(made.gatedRequest).not.toHaveBeenCalled();
    });

    it("pins the session when asked, and checks it before the read and before the send", async () => {
        const order: string[] = [];
        const made = makePorts({
            pinSession: () => {
                order.push("pin");
                return () => order.push("assert");
            },
        });
        made.signedRequest.mockImplementation((async () => {
            order.push("read");
            return { rows: [MARKET_PLAN] };
        }) as never);
        made.gatedRequest.mockImplementation((async () => {
            order.push("send");
            return {};
        }) as never);

        await drag(createTpSlService(made.ports), "LOSS", "47000");
        expect(order).toEqual(["pin", "assert", "read", "assert", "send"]);
    });

    it("refuses a modify whose account changed while it waited behind another", async () => {
        let moved = false;
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        const made = makePorts({
            pinSession: () => () => {
                if (moved) throw new Error("orderGate.sessionChanged");
            },
        });
        made.signedRequest.mockImplementation((async () => ({ rows: [MARKET_PLAN] })) as never);
        let sends = 0;
        made.gatedRequest.mockImplementation((async () => {
            if (++sends === 1) await held;
            return {};
        }) as never);
        const svc = createTpSlService(made.ports);

        const first = drag(svc, "PROFIT", "52000");
        const second = drag(svc, "LOSS", "47000");
        await vi.waitFor(() => expect(sends).toBe(1));
        moved = true; // the account is switched while the second drag is queued
        release();

        await first.catch(() => undefined);
        await expect(second).rejects.toThrow("orderGate.sessionChanged");
        // One read and one send, the first drag's: the queued one never read.
        expect(made.signedRequest).toHaveBeenCalledTimes(1);
        expect(sends).toBe(1);
    });

    it("lets the queue go on after a read that never answered", async () => {
        vi.useFakeTimers();
        try {
            const made = makePorts();
            made.signedRequest
                .mockImplementationOnce((() => new Promise(() => undefined)) as never)
                .mockImplementation((async () => ({ rows: [MARKET_PLAN] })) as never);
            const svc = createTpSlService(made.ports);

            const hung = drag(svc, "LOSS", "47000");
            const next = drag(svc, "LOSS", "47100");
            const hungResult = expect(hung).rejects.toThrow("tradeErrors.tpSlReadFailed");
            await vi.advanceTimersByTimeAsync(10_001);
            await hungResult;
            await expect(next).resolves.toBeDefined();
            expect(made.gatedRequest).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("finds a plan beyond the first hundred rows", async () => {
        const made = makePorts();
        const filler = Array.from({ length: 100 }, (_, i) => ({
            id: `x${i}`,
            positionId: `q${i}`,
            slPrice: "1",
            slQty: "1",
        }));
        made.signedRequest.mockImplementation((async (
            _endpoint: string,
            _payload: unknown,
            _pass: unknown,
            query: Record<string, string>,
        ) => ({ rows: query.skip === "100" ? [MARKET_PLAN] : filler })) as never);

        await drag(createTpSlService(made.ports), "LOSS", "47000");

        const skips = made.signedRequest.mock.calls.map((call) => (call[3] as Record<string, string>).skip);
        expect(skips).toEqual([undefined, "100"]);
        expect(made.gatedRequest).toHaveBeenCalledTimes(1);
    });

    it("refuses when the plans do not end within the pages it reads", async () => {
        const made = makePorts();
        const full = Array.from({ length: 100 }, (_, i) => ({
            id: `x${i}`,
            positionId: `q${i}`,
            slPrice: "1",
            slQty: "1",
        }));
        made.signedRequest.mockImplementation((async () => ({ rows: full })) as never);

        await expect(drag(createTpSlService(made.ports), "LOSS", "47000")).rejects.toThrow(
            "tradeErrors.tpSlReadFailed",
        );
        expect(made.gatedRequest).not.toHaveBeenCalled();
    });

    describe("what a typed quantity may be", () => {
        const dragWithQty = (qty: string, row: Record<string, unknown> = MARKET_PLAN) => {
            const made = makePorts();
            made.signedRequest.mockImplementation((async () => ({ rows: [row] })) as never);
            const result = createTpSlService(made.ports).modifyTpSlOrder({
                orderId: asVenueOrderId("1"),
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "47000",
                qty,
            });
            return { made, result };
        };

        it.each(["NaN", "Infinity", "-1", "abc"])("refuses %s and sends nothing", async (qty) => {
            const { made, result } = dragWithQty(qty);
            await expect(result).rejects.toThrow("tradeErrors.tpSlQtyInvalid");
            expect(made.gatedRequest).not.toHaveBeenCalled();
        });

        it("reads zero as none typed and sends the resting quantity", async () => {
            const { made, result } = dragWithQty("0");
            await result;
            const params = (made.gatedRequest.mock.calls[0][0] as { payload: { params: Record<string, string> } })
                .payload.params;
            expect(params.slQty).toBe("1");
        });

        it("reads zero as none typed on a position-wide plan instead of refusing it", async () => {
            const wide = { id: "1", positionId: "p1", slPrice: "48000", slStopType: "MARK_PRICE" };
            const { made, result } = dragWithQty("0", wide);
            await result;
            expect(made.gatedRequest).toHaveBeenCalledTimes(1);
        });
    });

    describe("a leg whose execution the client cannot read", () => {
        const refused = async (row: Record<string, unknown>, key: string) => {
            const made = makePorts();
            made.signedRequest.mockImplementation((async () => ({ rows: [row] })) as never);
            await expect(drag(createTpSlService(made.ports), "LOSS", "47000")).rejects.toThrow(key);
            expect(made.gatedRequest).not.toHaveBeenCalled();
        };

        it("refuses an unknown trigger type on the edited leg", async () => {
            await refused({ ...MARKET_PLAN, slStopType: "INDEX_PRICE" }, "tradeErrors.tpSlLegUnreadable");
        });

        it("refuses an unknown order type on the leg it would repeat", async () => {
            await refused({ ...MARKET_PLAN, tpOrderType: "STOP_LIMIT" }, "tradeErrors.tpSlLegUnreadable");
        });

        it("reads a limit price without an order type as a limit leg", async () => {
            await refused({ ...MARKET_PLAN, slOrderPrice: "47900" }, "tradeErrors.tpSlLimitLeg");
        });

        it("reads the venue's own spelling in any case", async () => {
            const made = makePorts();
            made.signedRequest.mockImplementation((async () => ({
                rows: [{ ...MARKET_PLAN, slOrderType: "limit" }],
            })) as never);
            await expect(drag(createTpSlService(made.ports), "LOSS", "47000")).rejects.toThrow(
                "tradeErrors.tpSlLimitLeg",
            );
        });
    });

    it("lets the second drag read the plan only after the first has landed", async () => {
        const events: string[] = [];
        let release: () => void = () => undefined;
        const firstSent = new Promise<void>((resolve) => (release = resolve));
        const made = makePorts();
        made.signedRequest.mockImplementation((async () => {
            events.push("read");
            return { rows: [MARKET_PLAN] };
        }) as never);
        let sends = 0;
        made.gatedRequest.mockImplementation((async () => {
            events.push(`send${++sends}`);
            if (sends === 1) await firstSent;
            events.push(`landed${sends}`);
            return {};
        }) as never);
        const svc = createTpSlService(made.ports);

        const first = drag(svc, "PROFIT", "52000");
        const second = drag(svc, "LOSS", "47000");
        await vi.waitFor(() => expect(events).toContain("send1"));
        expect(events).toEqual(["read", "send1"]);

        release();
        await Promise.all([first, second]);
        expect(events).toEqual(["read", "send1", "landed1", "read", "send2", "landed2"]);
    });

    it("keeps working after a modify failed", async () => {
        const made = makePorts();
        made.signedRequest
            .mockRejectedValueOnce(new Error("network down") as never)
            .mockImplementation((async () => ({ rows: [MARKET_PLAN] })) as never);
        const svc = createTpSlService(made.ports);

        await expect(drag(svc, "LOSS", "47000")).rejects.toThrow("network down");
        await expect(drag(svc, "LOSS", "47000")).resolves.toBeDefined();
    });

    it("does not make drags of different symbols wait for each other", async () => {
        const made = makePorts();
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        made.signedRequest.mockImplementation((async () => ({ rows: [MARKET_PLAN] })) as never);
        made.gatedRequest.mockImplementation((async (intent: { payload: { symbol: string } }) => {
            if (intent.payload.symbol === "BTCUSDT") await held;
            return {};
        }) as never);
        const svc = createTpSlService(made.ports);

        const btc = drag(svc, "LOSS", "47000");
        const eth = svc.modifyTpSlOrder({
            orderId: asVenueOrderId("1"),
            symbol: "ETHUSDT",
            planType: "LOSS",
            triggerPrice: "47000",
        });
        await expect(eth).resolves.toBeDefined();
        release();
        await btc;
    });
});

describe("BUG-1040 — a bot or a placement never costs a level the trader set", () => {
    const D = (value: string) => new Decimal(value);
    const position = (size: string) => ({ readPositionSize: vi.fn(async () => D(size)) });
    const BRACKET = {
        id: "7",
        symbol: "BTCUSDT",
        positionId: "p1",
        tpPrice: "46000",
        tpStopType: "MARK_PRICE",
        tpQty: "0.27",
        slPrice: "38000",
        slStopType: "MARK_PRICE",
        slQty: "0.27",
    };
    function holding(rows: unknown[] | Error, over: Partial<TpSlPorts> = {}) {
        const made = makePorts(over);
        made.signedRequest.mockImplementation((async () => {
            if (rows instanceof Error) throw rows;
            return { rows };
        }) as never);
        const hold = (ask: Partial<Parameters<TpSlService["holdPositionStop"]>[0]> = {}) =>
            createTpSlService(made.ports).holdPositionStop({
                symbol: "BTCUSDT",
                positionId: "p1",
                side: "long",
                price: D("39000"),
                entryPrice: D("41000"),
                mark: () => null,
                ...ask,
            });
        const sent = () =>
            (made.gatedRequest.mock.calls as unknown as [{ payload: Record<string, unknown> }][]).map(([intent]) => [
                intent.payload.action,
                intent.payload.params,
            ]);
        return { ...made, hold, sent };
    }

    it.each([false, true])("moves the stop of a bracket and keeps its target (first: %s)", async (first) => {
        const { hold, sent } = holding([BRACKET], position("0.27"));

        await expect(hold({ first })).resolves.toMatchObject({ kind: "sent" });
        expect(sent()).toMatchObject([["modify-position", { slPrice: "39000", tpPrice: "46000" }]]);
    });

    it("sets the entry's target only where none rests", async () => {
        const fresh = holding([]);
        await fresh.hold({ takeProfit: D("45000") });
        expect(fresh.sent()).toMatchObject([["place-position", { slPrice: "39000", tpPrice: "45000" }]]);

        const traders = holding([{ ...BRACKET, slPrice: null }]);
        await traders.hold({ takeProfit: D("45000") });
        expect(traders.sent()).toMatchObject([["modify-position", { slPrice: "39000", tpPrice: "46000" }]]);

        const stopOnly = holding([{ ...BRACKET, tpPrice: null }]);
        await stopOnly.hold({ takeProfit: D("45000") });
        expect(stopOnly.sent()).toMatchObject([["modify-position", { slPrice: "39000", tpPrice: "45000" }]]);
    });

    it("sends nothing over a plan it cannot read, unless the position is new", async () => {
        const later = holding(new Error("offline"));
        await expect(later.hold({ takeProfit: D("45000") })).resolves.toEqual({ kind: "unread" });
        expect(later.sent()).toEqual([]);

        const fresh = holding(new Error("offline"));
        await expect(fresh.hold({ takeProfit: D("45000"), first: true })).resolves.toMatchObject({ kind: "sent" });
        expect(fresh.sent()).toMatchObject([["place-position", { slPrice: "39000", tpPrice: "45000" }]]);
    });

    it.each([
        ["a limit take-profit", { tpOrderType: "LIMIT" }],
        ["a take-profit quantity that is no number", { tpQty: "x" }],
        ["a take-profit of no named position", { positionId: "" }],
    ])("does not count %s as unread for a new position", async (_name, over) => {
        const { hold, sent } = holding([{ ...BRACKET, slPrice: null, ...over }]);

        await expect(hold({ first: true })).resolves.toEqual({ kind: "unread" });
        expect(sent()).toEqual([]);
    });

    it.each([
        ["at the wanted price", "39000", "MARK_PRICE"],
        ["closer than wanted", "39500", "MARK_PRICE"],
        ["that triggers on the last price", "39000", "LAST_PRICE"],
    ])("adds a missing take-profit beside a stop %s without moving it", async (_name, slPrice, slStopType) => {
        const { hold, sent } = holding([{ ...BRACKET, tpPrice: null, slPrice, slStopType }]);

        await expect(hold({ takeProfit: D("45000") })).resolves.toMatchObject({ kind: "kept", price: D(slPrice) });
        expect(sent()).toMatchObject([["modify-position", { slPrice, slStopType, tpPrice: "45000" }]]);
    });

    it("leaves a take-profit that rests beside a kept stop", async () => {
        const { hold, sent } = holding([BRACKET], position("0.27"));

        await expect(hold({ price: D("38000"), takeProfit: D("45000") })).resolves.toMatchObject({ kind: "kept" });
        expect(sent()).toEqual([]);
    });

    it.each(["tpOrderType", "slOrderType"])("moves no level of a position plan with a limit %s", async (field) => {
        const made = makePorts(position("0.27"));
        made.signedRequest.mockImplementation((async () => ({ rows: [{ ...BRACKET, [field]: "LIMIT" }] })) as never);
        for (const planType of ["PROFIT", "LOSS"] as const) {
            await expect(
                createTpSlService(made.ports).modifyTpSlOrder({
                    orderId: asVenueOrderId("7"),
                    symbol: "BTCUSDT",
                    planType,
                    triggerPrice: "39000",
                }),
            ).rejects.toThrow("tradeErrors.tpSlLimitLeg");
        }
        expect(made.gatedRequest).not.toHaveBeenCalled();
    });

    it("reads no size for the bracket of another position", async () => {
        const readPositionSize = vi.fn(async () => Promise.reject(new Error("offline")));
        const { hold, sent } = holding(
            [{ ...BRACKET, tpPrice: null }, { ...BRACKET, id: "9", positionId: "p2" }],
            { readPositionSize },
        );

        await expect(hold()).resolves.toMatchObject({ kind: "sent" });
        expect(sent()).toHaveLength(1);
        expect(readPositionSize).not.toHaveBeenCalled();
    });

    it("counts a level as lost by its own position, row and price", async () => {
        const partial = { ...BRACKET, id: "8", tpPrice: null, tpQty: null };
        const other = { ...partial, id: "9", positionId: "p2" };
        const after = async (rows: unknown[]) => {
            const made = makePorts();
            let reads = 0;
            made.signedRequest.mockImplementation((async () => ({ rows: reads++ === 0 ? [partial] : rows })) as never);
            const { lost } = await createTpSlService(made.ports).savePositionTpSl({
                symbol: "BTCUSDT",
                positionId: "p1",
                takeProfit: { price: D("45000") },
                shown: {},
            });
            return lost.length;
        };

        expect(await after([other])).toBe(1);
        expect(await after([{ ...partial, slPrice: "37000" }])).toBe(0);
        expect(await after([{ ...partial, id: "10" }])).toBe(0);
    });
});

describe("fetchTpSlOrders — the ended plans (BUG-1017)", () => {
    const row = (id: string, symbol: string) => ({ id, orderId: id, symbol, slPrice: "1" });
    type Query = { action: string; params: Record<string, string> };

    function answering(answer: (query: Query) => unknown) {
        const made = makePorts();
        made.signedRequest.mockImplementation((async (_e: string, payload: Query) => answer(payload)) as never);
        return { ...made, svc: createTpSlService(made.ports) };
    }

    beforeEach(() => vi.mocked(omsService.getSessionPositionSymbols).mockReturnValue(["ETHUSDT"]));

    it("reads orderList, also for a symbol whose position was closed in this session", async () => {
        const { svc } = answering(({ params }) => ({ total: 1, orderList: [row(params.symbol, params.symbol)] }));

        const read = await svc.fetchTpSlOrders("history");

        expect(read.map((o) => o.symbol).sort()).toEqual(["BTCUSDT", "ETHUSDT"]);
    });

    it("does not ask a closed symbol for its pending plans", async () => {
        const { svc, signedRequest } = answering(() => ({ rows: [] }));

        await svc.fetchTpSlOrders("pending");

        expect(signedRequest).toHaveBeenCalledTimes(1);
    });

    it("keeps the other symbols' rows when one answers without a list, and names it", async () => {
        const { svc } = answering(({ params }) =>
            params.symbol === "ETHUSDT" ? { rows: [] } : { total: 1, orderList: [row("1", "BTCUSDT")] },
        );

        const error = (await svc.fetchTpSlOrders("history").catch((e: unknown) => e)) as TpSlPartialReadError;

        expect(error).toBeInstanceOf(TpSlPartialReadError);
        expect(error.failedSymbols).toEqual(["ETHUSDT"]);
        expect(error.orders).toHaveLength(1);
    });

    it("names a symbol with fewer rows than its total, and keeps its rows", async () => {
        vi.mocked(omsService.getSessionPositionSymbols).mockReturnValue([]);
        const { svc } = answering(({ params }) => ({
            total: 2,
            orderList: params.skip ? [] : [row("1", "BTCUSDT")],
        }));

        const error = (await svc.fetchTpSlOrders("history").catch((e: unknown) => e)) as TpSlPartialReadError;

        expect(error.failedSymbols).toEqual(["BTCUSDT"]);
        expect(error.orders).toHaveLength(1);
    });
});

describe("fetchTpSlOrders — the edges of the history (BUG-1017)", () => {
    type Query = { action: string; params: Record<string, string> };
    const notFound = "Bitunix API error code: 2 - symbol not found";

    function answering(answer: (query: Query) => unknown, over: Partial<TpSlPorts> = {}) {
        const made = makePorts(over);
        made.signedRequest.mockImplementation((async (_e: string, payload: Query) => answer(payload)) as never);
        return createTpSlService(made.ports);
    }

    beforeEach(() => vi.mocked(omsService.getSessionPositionSymbols).mockReturnValue([]));

    it("takes a symbol the venue does not know for one without plans", async () => {
        const svc = answering(() => ({ error: notFound }));

        await expect(svc.fetchTpSlOrders("history")).resolves.toEqual([]);
    });

    it("never takes an incomplete read without a symbol for a complete one", async () => {
        const svc = answering(() => ({ total: 3, orderList: [] }), { activeSymbol: () => undefined });

        await expect(svc.fetchTpSlOrders("history")).rejects.toBeInstanceOf(TpSlPartialReadError);
    });

    it("throws the rows away when the account changed while they were read", async () => {
        let switched = false;
        const svc = answering(
            () => {
                switched = true;
                return { total: 0, orderList: [] };
            },
            {
                pinSession: () => () => {
                    if (switched) throw new Error("session changed");
                },
            },
        );

        await expect(svc.fetchTpSlOrders("history")).rejects.toThrow("session changed");
    });
});

describe("fetchTpSlOrders — one budget for the pending list (BUG-1060)", () => {
    const symbols = Array.from({ length: 15 }, (_, i) => `S${i}USDT`);

    beforeEach(() => {
        vi.useFakeTimers({ now: 1_800_000_000_000 });
        vi.mocked(omsService.getPositions).mockReturnValue(symbols.map((symbol) => ({ symbol })) as never);
    });
    afterEach(() => {
        vi.mocked(omsService.getPositions).mockReturnValue([]);
        vi.useRealTimers();
    });

    function counting(over: Partial<TpSlPorts> = {}) {
        const made = makePorts({ activeSymbol: () => undefined, ...over });
        const at: number[] = [];
        made.signedRequest.mockImplementation((async () => {
            at.push(Date.now());
            return { rows: [] };
        }) as never);
        return { svc: createTpSlService(made.ports), at };
    }

    it("sends at most 9 requests in any second, also for two readers at once", async () => {
        const { svc, at } = counting();

        const reads = Promise.all([svc.fetchTpSlOrders("pending"), svc.fetchTpSlOrders("pending")]);
        await vi.advanceTimersByTimeAsync(10_000);
        await reads;

        expect(at).toHaveLength(30);
        for (const start of at) expect(at.filter((t) => t >= start && t < start + 1_000).length).toBeLessThanOrEqual(9);
    });

    it("lets a read somebody waits on pass the timer's reads", async () => {
        const made = makePorts({ activeSymbol: () => undefined });
        const sent: number[] = [];
        made.signedRequest.mockImplementation((async () => {
            sent.push(Date.now());
            return { rows: [] };
        }) as never);
        const svc = createTpSlService(made.ports);
        const order: string[] = [];

        const background = svc.fetchTpSlOrders("pending", { background: true }).then(() => order.push("background"));
        const waited = svc.fetchTpSlOrders("pending").then(() => order.push("waited"));
        await vi.advanceTimersByTimeAsync(10_000);
        await Promise.all([background, waited]);

        expect(order).toEqual(["waited", "background"]);
        expect(sent).toHaveLength(30);
    });

    it("spreads nothing in paper mode, which sends nothing", async () => {
        const { svc, at } = counting({ isPaperMode: () => true });

        await svc.fetchTpSlOrders("pending");

        expect(new Set(at).size).toBe(1);
    });

    it("throws the rows away when the account changed while they were read", async () => {
        let switched = false;
        const { svc } = counting({
            pinSession: () => () => {
                if (switched) throw new Error("session changed");
            },
        });

        const read = expect(svc.fetchTpSlOrders("pending")).rejects.toThrow("session changed");
        switched = true;
        await vi.advanceTimersByTimeAsync(10_000);
        await read;
    });

    it("says that a read was refused for asking too often", async () => {
        const made = makePorts({ activeSymbol: () => "BTCUSDT" });
        vi.mocked(omsService.getPositions).mockReturnValue([]);
        made.signedRequest.mockRejectedValue(new Error("Bitunix API error: 429 slow down") as never);
        made.ports.activeSymbol = () => "BTCUSDT";

        const error = await createTpSlService(made.ports)
            .fetchTpSlOrders("pending")
            .catch((e) => e);

        expect(error).toBeInstanceOf(TpSlPartialReadError);
        expect(error.rateLimited).toBe(true);
    });
});
