// @vitest-environment happy-dom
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
 * FEAT-0013 — acceptance criteria for the risk limits and the kill switch.
 *
 * Every limit test goes through `orderGate.verify` or `orderGate.submit`
 * rather than calling the check directly, because the criterion is that the
 * limit is enforced *at the gate*: an order constructed programmatically,
 * bypassing every form in the app, must still be refused.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const positions = vi.hoisted(() => ({ list: [] as Array<{ symbol: string; side?: "long" | "short"; positionMode?: "one_way" | "hedge" }> }));
vi.mock("./omsService", () => ({
    omsService: { getPositions: () => positions.list },
}));

const journal = vi.hoisted(() => ({
    entries: [] as Array<Record<string, unknown>>,
    hydrationState: undefined as string | undefined,
}));
vi.mock("../stores/journal.svelte", () => ({
    journalState: {
        get entries() {
            return journal.entries;
        },
        get hydrationState() {
            return journal.hydrationState;
        },
        allStoredEntries: () => journal.entries,
    },
}));

import { rmsService, utcDayStart } from "./rmsService";
import { riskState } from "../stores/riskLimits.svelte";
import { settingsState } from "../stores/settings.svelte";
import {
    orderGate,
    OrderRefusedError,
    registerActualPositionMode,
    type OrderIntent,
} from "./orderGate";
import { CONSTANTS } from "../lib/constants";
import { liveGridJournalEntry } from "./alertEngine/liveGridOps";
import type { GridDocument } from "../lib/rules/types";

const ACCOUNT = { provider: "bitunix", accountFingerprint: "abcd…wxyz" };

/** 0.02 BTC at 50 000 = 1000 USDT notional, 500 stop distance = 10 USDT risk. */
function openIntent(): OrderIntent {
    return {
        kind: "open",
        endpoint: "/api/orders",
        payload: {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "0.02",
            price: "50000",
            slPrice: "49500",
            tpPrice: "51000",
            leverage: "10",
            marginMode: "ISOLATED",
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            side: "BUY",
            accountSize: new Decimal(1000),
            riskPercentage: new Decimal(1),
            entryPrice: new Decimal(50000),
            stopLossPrice: new Decimal(49500),
            takeProfits: [new Decimal(51000)],
            leverage: new Decimal(10),
            marginMode: "ISOLATED",
            stepSize: new Decimal("0.0001"),
            accountStateAt: Date.now(),
        },
    };
}

function closeIntent(): OrderIntent {
    return {
        kind: "reduce",
        endpoint: "/api/orders",
        payload: {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.5",
            reduceOnly: false,
            tradeSide: "CLOSE",
            positionId: "pos-1",
            positionMode: "HEDGE",
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            side: "BUY",
            positionAmount: new Decimal("0.5"),
            fullClose: true,
            positionId: "pos-1",
        },
    };
}

function cancelIntent(): OrderIntent {
    return {
        kind: "cancel",
        endpoint: "/api/orders",
        payload: { type: "cancel-order", symbol: "BTCUSDT", orderId: "o-1" },
        displayed: { ...ACCOUNT, symbol: "BTCUSDT", orderId: "o-1" },
    };
}

function tpSlModifyIntent(): OrderIntent {
    return {
        kind: "modify",
        endpoint: "/api/tpsl",
        payload: {
            action: "modify",
            symbol: "BTCUSDT",
            orderId: "tp-1",
            params: { orderId: "tp-1", symbol: "BTCUSDT", triggerPrice: "48000" },
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            orderId: "tp-1",
            stopLossPrice: new Decimal(48000),
        },
        priceFields: { stopLoss: "params.triggerPrice", takeProfit: "params.triggerPrice" },
    };
}

function pendingOrderModifyIntent(): OrderIntent {
    return {
        kind: "modify",
        endpoint: "/api/orders",
        payload: {
            type: "modify-order",
            orderId: "o-9",
            symbol: "BTCUSDT",
            qty: "1",
            price: "50000",
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            orderId: "o-9",
            entryPrice: new Decimal(50000),
        },
    };
}

/** A closed journal entry that realised `pnl` at `at`. */
function closedTrade(pnl: string, at: number, extra: Record<string, unknown> = {}) {
    return {
        id: `t-${at}-${pnl}`,
        status: new Decimal(pnl).isNegative() ? "Lost" : "Won",
        date: new Date(at).toISOString(),
        exitDate: new Date(at).toISOString(),
        totalNetProfit: new Decimal(pnl),
        ...extra,
    };
}

/** The accounts set up, all Bitunix; the first one signs the orders. */
function useAccounts(...ids: string[]): void {
    settingsState.apiProvider = "bitunix";
    settingsState.accounts = ids.map((id) => ({
        id,
        name: `Account ${id}`,
        exchange: "bitunix" as const,
        keys: { key: "k", secret: "s" },
    }));
    settingsState.activeAccountId = ids[0] ?? "";
}

beforeEach(() => {
    localStorage.clear();
    useAccounts("acc-1");
    riskState.reloadFromStorage();
    riskState.resetLimits();
    positions.list = [];
    journal.entries = [];
    rmsService.installGateHooks();
    // The account behind the hedge-shaped closes below (BUG-1005).
    registerActualPositionMode(() => "HEDGE");
});

afterEach(() => {
    registerActualPositionMode(null);
    rmsService.uninstallGateHooks();
    riskState.releaseKillSwitch({ confirmed: true });
    riskState.resetLimits();
    localStorage.clear();
});

describe("FEAT-0013 — no limits configured", () => {
    it("approves an ordinary order", () => {
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });
});

// AC: "Each limit has a test that submits an order exceeding it and asserts
// refusal with the limit named."
describe("FEAT-0013 — each limit refuses, and names itself", () => {
    it("max position size (absolute)", () => {
        riskState.setLimit("maxPositionSizeUsdt", "500"); // order is 1000
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.values.limit).toBe("500");
        expect(refusal?.values.actual).toBe("1000");
    });

    it("max position size (share of account equity)", () => {
        // 1000 USDT account, 50 % cap = 500; the order is 1000.
        riskState.setLimit("maxPositionSizePercent", "50");
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSizePercent");
        expect(refusal?.values.limit).toBe("500");
    });

    it("max leverage", () => {
        riskState.setLimit("maxLeverage", "5"); // order is 10x
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxLeverage");
        expect(refusal?.values.actual).toBe("10");
    });

    it("max loss per trade", () => {
        riskState.setLimit("maxLossPerTradeUsdt", "5"); // stop risk is 10.5558 with fees
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.values.actual).toBe("10.5558");
    });

    it("max loss per day", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        // Frozen clock: stamping the trade and assessing the day with two
        // real Date.now() calls flaked across a UTC-midnight rollover.
        const noon = Date.UTC(2026, 7, 16, 12, 0, 0);
        const nowSpy = vi.spyOn(Date, "now").mockReturnValue(noon);
        try {
            journal.entries = [closedTrade("-120", noon - 1000)];
            const refusal = orderGate.verify(openIntent()).refusal;
            expect(refusal?.field).toBe("maxDailyLoss");
            expect(refusal?.values.actual).toBe("120");
            expect(refusal?.values.limit).toBe("100");
        } finally {
            nowSpy.mockRestore();
        }
    });

    it("max concurrent open positions", () => {
        riskState.setLimit("maxOpenPositions", 2);
        positions.list = [{ symbol: "ETHUSDT" }, { symbol: "SOLUSDT" }];
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxOpenPositions");
        expect(refusal?.values.limit).toBe("2");
        expect(refusal?.values.actual).toBe("3");
    });
});

describe("FEAT-0013 — limits allow what they should", () => {
    it("approves an order exactly at the limit", () => {
        riskState.setLimit("maxPositionSizeUsdt", "1000");
        riskState.setLimit("maxLeverage", "10");
        // Fee-inclusive stop risk is 10.5558; exactly at the limit passes.
        riskState.setLimit("maxLossPerTradeUsdt", "10.5558");
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("refuses a loss exactly at the daily limit", () => {
        // Deliberate asymmetry, documented: position and per-trade limits
        // use strict gt (exactly at the limit passes, see above), the daily
        // limit refuses on lt-negation (exactly at the limit refuses).
        riskState.setLimit("maxDailyLossUsdt", "100");
        const noon = Date.UTC(2026, 7, 16, 12, 0, 0);
        const nowSpy = vi.spyOn(Date, "now").mockReturnValue(noon);
        try {
            journal.entries = [closedTrade("-100", noon - 1000)];
            const refusal = orderGate.verify(openIntent()).refusal;
            expect(refusal?.field).toBe("maxDailyLoss");
            expect(refusal?.values.actual).toBe("100");
        } finally {
            nowSpy.mockRestore();
        }
    });

    it("does not count adding to a position already held", () => {
        riskState.setLimit("maxOpenPositions", 1);
        positions.list = [{ symbol: "BTCUSDT" }];
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    // BUG-0515: in hedge mode the opposite side on a held symbol is a
    // second position, not a change to the first — the ceiling counts it.
    it("counts the opposite side on a held symbol in hedge mode", () => {
        riskState.setLimit("maxOpenPositions", 1);
        positions.list = [{ symbol: "BTCUSDT", side: "long", positionMode: "hedge" }];
        const intent = openIntent();
        intent.displayed.side = "SELL";
        intent.payload.side = "SELL";
        // BUG-0550: a SELL's protective levels sit on the other side of the
        // entry, so the flip has to carry them along.
        intent.payload.slPrice = "50500";
        intent.payload.tpPrice = "49000";
        intent.displayed.stopLossPrice = new Decimal(50500);
        intent.displayed.takeProfits = [new Decimal(49000)];
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxOpenPositions");
        expect(refusal?.values.actual).toBe("2");
    });

    it("still exempts the same side on a held symbol in hedge mode", () => {
        riskState.setLimit("maxOpenPositions", 1);
        positions.list = [{ symbol: "BTCUSDT", side: "long", positionMode: "hedge" }];
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("keeps the symbol exemption when no position proves hedge mode", () => {
        riskState.setLimit("maxOpenPositions", 1);
        positions.list = [{ symbol: "BTCUSDT", side: "long", positionMode: "one_way" }];
        const intent = openIntent();
        intent.displayed.side = "SELL";
        intent.payload.side = "SELL";
        // BUG-0550: keep the SELL's levels direction-valid so the exemption
        // is what the assertion measures, not the new TP/SL check.
        intent.payload.slPrice = "50500";
        intent.payload.tpPrice = "49000";
        intent.displayed.stopLossPrice = new Decimal(50500);
        intent.displayed.takeProfits = [new Decimal(49000)];
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses a limit it cannot measure rather than waving it through", () => {
        riskState.setLimit("maxLeverage", "5");
        const intent = openIntent();
        delete intent.displayed.leverage;
        delete intent.payload.leverage;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLeverage");
        expect(refusal?.reason).toBe("missing");
    });
});

/** 0.5 BTC held at 50 000, adding 0.1 BTC at 50 000 → resulting 30 000 USDT. */
function addIntent(positionAmount = "0.5", addQty = "0.1"): OrderIntent {
    return {
        kind: "add",
        endpoint: "/api/orders",
        payload: {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: addQty,
            reduceOnly: false,
            tradeSide: "OPEN",
            positionId: "pos-1",
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            side: "BUY",
            addQuantity: new Decimal(addQty),
            entryPrice: new Decimal(50000),
            positionAmount: new Decimal(positionAmount),
            positionId: "pos-1",
            leverage: new Decimal(10),
            marginMode: "ISOLATION",
            availableMargin: new Decimal(100000),
            accountStateAt: Date.now(),
            accountSize: new Decimal(100000),
        },
    };
}

/** The same add under a resting stop: entry price doubles as the old average. */
function protectedAddIntent(stopPrice: string): OrderIntent {
    const intent = addIntent();
    intent.displayed.positionEntryPrice = new Decimal(50000);
    intent.displayed.restingStopPrice = new Decimal(stopPrice);
    return intent;
}

describe("BUG-0508 — adds are measured against the position-size cap", () => {
    it("refuses an add that takes the resulting position past the absolute cap", () => {
        // The leg alone is 5 000, inside the cap — the resulting 30 000 is not.
        riskState.setLimit("maxPositionSizeUsdt", "25000");
        const refusal = orderGate.verify(addIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.values.limit).toBe("25000");
        expect(refusal?.values.actual).toBe("30000");
    });

    it("allows an add that stays inside the cap", () => {
        riskState.setLimit("maxPositionSizeUsdt", "30000");
        expect(orderGate.verify(addIntent()).approved).toBe(true);
    });

    it("refuses the add that cumulatively crosses the cap", () => {
        riskState.setLimit("maxPositionSizeUsdt", "25750");
        // 0.5 + 0.01 → 25 500: inside.
        expect(orderGate.verify(addIntent("0.5", "0.01")).approved).toBe(true);
        // 0.51 + 0.01 → 26 000: past it.
        const refusal = orderGate.verify(addIntent("0.51", "0.01")).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.values.actual).toBe("26000");
    });

    it("measures the percentage cap instead of refusing unmeasurable", () => {
        // 25 % of 100 000 = 25 000 < resulting 30 000.
        riskState.setLimit("maxPositionSizePercent", "25");
        const refusal = orderGate.verify(addIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSizePercent");
        expect(refusal?.values.limit).toBe("25000");
        expect(refusal?.values.actual).toBe("30000");
    });

    it("refuses an add the percentage cap cannot measure", () => {
        riskState.setLimit("maxPositionSizePercent", "25");
        const intent = addIntent();
        delete intent.displayed.accountSize;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxPositionSizePercent");
        expect(refusal?.reason).toBe("missing");
    });

    it("refuses an add that states no position to grow", () => {
        riskState.setLimit("maxPositionSizeUsdt", "25000");
        const intent = addIntent();
        delete intent.displayed.positionAmount;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.reason).toBe("missing");
    });
});

describe("BUG-0510 — adds are measured against the loss-per-trade limit", () => {
    it("refuses an add that pushes the resulting stop risk past the limit", () => {
        // 0.5 @ 50 000 plus 0.1 @ 50 000 → 0.6 @ 50 000 under a 49 000
        // stop: 600 risk, past the 500 limit. The leg alone (100) would pass.
        riskState.setLimit("maxLossPerTradeUsdt", "500");
        const refusal = orderGate.verify(protectedAddIntent("49000")).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.values.actual).toBe("624.948");
        expect(refusal?.values.limit).toBe("500");
    });

    it("allows an add that improves the average entry enough to reduce risk", () => {
        // 0.5 @ 50 000 plus 0.5 @ 49 000 → 1.0 @ 49 500 under a 49 000
        // stop: 500 risk on a 600 limit. The size doubled; the risk fell.
        riskState.setLimit("maxLossPerTradeUsdt", "600");
        const intent = protectedAddIntent("49000");
        intent.displayed.positionAmount = new Decimal("0.5");
        intent.displayed.addQuantity = new Decimal("0.5");
        intent.displayed.entryPrice = new Decimal(49000);
        intent.payload.qty = "0.5";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses an add on a stop-less position as unmeasurable, not approved", () => {
        riskState.setLimit("maxLossPerTradeUsdt", "500");
        const refusal = orderGate.verify(addIntent()).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("missing");
    });
});

describe("BUG-0500 — the per-trade loss limit includes round-trip fees", () => {
    // openIntent: 0.02 BTC at 50 000, stop 49 500. Pre-fee stop loss is 10;
    // fee-inclusive with bitunix defaults (maker 0.014 %, taker 0.042 %):
    // 10 + 1000 × 0.00014 + 990 × 0.00042 = 10.5558 (LIMIT entry is maker).
    it("refuses a pre-fee-exact order the fees push over the limit", () => {
        riskState.setLimit("maxLossPerTradeUsdt", "10");
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.values.actual).toBe("10.5558");
    });

    it("still passes a trade whose fee-inclusive loss is under the limit", () => {
        riskState.setLimit("maxLossPerTradeUsdt", "11");
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("charges the entry leg at the taker rate for a market order", () => {
        // 10 + 1000 × 0.00042 + 990 × 0.00042 = 10.8358 — pins that the
        // legs do not share one flat rate.
        riskState.setLimit("maxLossPerTradeUsdt", "5");
        const intent = openIntent();
        intent.payload.orderType = "MARKET";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.values.actual).toBe("10.8358");
    });

    it("refuses as unmeasurable when a leg's rate cannot be resolved", () => {
        const previous = settingsState.feeRates.bitunix.taker;
        try {
            settingsState.feeRates.bitunix.taker = "n/a";
            riskState.setLimit("maxLossPerTradeUsdt", "500");
            const refusal = orderGate.verify(openIntent()).refusal;
            expect(refusal?.field).toBe("maxLossPerTrade");
            expect(refusal?.reason).toBe("missing");
        } finally {
            settingsState.feeRates.bitunix.taker = previous;
        }
    });

    it("refuses an add whose pre-fee risk passes but fees push over", () => {
        // Resulting 0.6 @ 50 000 under a 49 000 stop: pre-fee 600 passes a
        // 610 limit; fee-inclusive (MARKET entry, taker both legs)
        // 600 + 12.6 + 12.348 = 624.948 does not.
        riskState.setLimit("maxLossPerTradeUsdt", "610");
        const refusal = orderGate.verify(protectedAddIntent("49000")).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.values.actual).toBe("624.948");
    });
});

// AC: "Limits are enforced at the gate, not in the form — proven by a test
// that constructs an over-limit order programmatically."
describe("FEAT-0013 — limits are enforced at the gate, not in the form", () => {
    it("refuses an over-limit order built directly, with no UI involved", async () => {
        riskState.setLimit("maxPositionSizeUsdt", "100");
        const transport = vi.fn();

        // Nothing here went near an input field.
        await expect(orderGate.submit(openIntent(), transport)).rejects.toBeInstanceOf(
            OrderRefusedError,
        );
        expect(transport).not.toHaveBeenCalled();
    });

    it("never blocks a close, whatever the limits say", () => {
        riskState.setLimit("maxPositionSizeUsdt", "1");
        riskState.setLimit("maxDailyLossUsdt", "1");
        riskState.setLimit("maxOpenPositions", 0);
        riskState.setLimit("maxLeverage", "1");
        journal.entries = [closedTrade("-9999", Date.now())];
        positions.list = [{ symbol: "BTCUSDT" }, { symbol: "ETHUSDT" }];

        // A limit that blocked getting out would leave the user over their
        // limit *and* stuck in the position.
        expect(orderGate.verify(closeIntent()).approved).toBe(true);
        expect(orderGate.verify(cancelIntent()).approved).toBe(true);
    });
});

// AC: "The kill switch blocks a live submission attempt, asserted with no
// outbound request."
describe("FEAT-0013 — kill switch", () => {
    it("blocks an opening order with no outbound request", async () => {
        riskState.engageKillSwitch();
        const transport = vi.fn();

        await expect(orderGate.submit(openIntent(), transport)).rejects.toMatchObject({
            refusal: { field: "killSwitch" },
        });
        expect(transport).not.toHaveBeenCalled();
    });

    it("makes no network call of its own", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response("{}"),
        );
        try {
            riskState.engageKillSwitch();
            await expect(orderGate.submit(openIntent(), vi.fn())).rejects.toBeInstanceOf(
                OrderRefusedError,
            );
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it("blocks a pending-order amendment", () => {
        riskState.engageKillSwitch();
        expect(orderGate.verify(pendingOrderModifyIntent()).refusal?.field).toBe(
            "killSwitch",
        );
    });

    it("lets closes, cancels and bulk closes through", () => {
        riskState.engageKillSwitch();
        expect(orderGate.verify(closeIntent()).approved).toBe(true);
        expect(orderGate.verify(cancelIntent()).approved).toBe(true);
        expect(
            orderGate.verify({
                kind: "bulk",
                endpoint: "/api/orders",
                payload: { type: "close-all-positions", symbol: undefined },
                displayed: { ...ACCOUNT },
            }).approved,
        ).toBe(true);
    });

    it("sends a bulk close while engaged — the panic path, end to end", async () => {
        // verify()-approved is not submit-succeeds: the transport, the
        // in-flight guard and the pass check all run after approval. The
        // panic button exists for exactly this state, so the whole send
        // path is pinned, not just the verdict.
        riskState.engageKillSwitch();
        const transport = vi.fn(async () => ({ closed: true }));

        await expect(
            orderGate.submit(
                {
                    kind: "bulk",
                    endpoint: "/api/orders",
                    payload: { type: "close-all-positions", symbol: undefined },
                    displayed: { ...ACCOUNT },
                },
                transport,
            ),
        ).resolves.toMatchObject({ closed: true });
        expect(transport).toHaveBeenCalledTimes(1);
    });

    it("lets a stop-loss adjustment through", () => {
        // Blocking a stop move mid-panic is worse than allowing one.
        riskState.engageKillSwitch();
        expect(orderGate.verify(tpSlModifyIntent()).approved).toBe(true);
    });

    it("is idempotent — repeated clicks keep the original timestamp", () => {
        riskState.engageKillSwitch(1000);
        riskState.engageKillSwitch(9999);
        expect(riskState.killSwitchEngagedAt).toBe(1000);
    });

    it("classifies exposure the same way for every intent kind", () => {
        expect(rmsService.increasesExposure(openIntent())).toBe(true);
        expect(rmsService.increasesExposure(pendingOrderModifyIntent())).toBe(true);
        expect(rmsService.increasesExposure(closeIntent())).toBe(false);
        expect(rmsService.increasesExposure(cancelIntent())).toBe(false);
        expect(rmsService.increasesExposure(tpSlModifyIntent())).toBe(false);
    });
});

// AC: "The switch survives reload." AC: "Clearing it requires an explicit
// confirmation."
describe("FEAT-0013 — kill switch persistence and release", () => {
    it("survives a reload", () => {
        riskState.engageKillSwitch();
        expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY)).toContain(
            "killSwitchEngagedAt",
        );

        // A fresh session reads the same storage.
        riskState.reloadFromStorage();
        expect(riskState.isKillSwitchEngaged).toBe(true);
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("killSwitch");
    });

    it("refuses to release without an explicit confirmation", () => {
        riskState.engageKillSwitch();

        expect(riskState.releaseKillSwitch({ confirmed: false } as unknown as { confirmed: true })).toBe(false);
        expect(riskState.releaseKillSwitch(undefined as unknown as { confirmed: true })).toBe(false);
        expect(riskState.releaseKillSwitch({} as unknown as { confirmed: true })).toBe(false);
        expect(riskState.isKillSwitchEngaged).toBe(true);
    });

    it("releases with an explicit confirmation", () => {
        riskState.engageKillSwitch();
        expect(riskState.releaseKillSwitch({ confirmed: true })).toBe(true);
        expect(riskState.isKillSwitchEngaged).toBe(false);

        riskState.reloadFromStorage();
        expect(riskState.isKillSwitchEngaged).toBe(false);
    });

    it("keeps limits across a reload too", () => {
        riskState.setLimit("maxLeverage", "7");
        riskState.setLimit("maxOpenPositions", 3);
        riskState.reloadFromStorage();
        expect(riskState.limit("maxLeverage")?.toString()).toBe("7");
        expect(riskState.maxOpenPositions).toBe(3);
    });
});

// AC: "The daily-loss counter is computed with Decimal and resets on a
// defined boundary stated in this item."
describe("FEAT-0013 — daily loss counter", () => {
    const noonUtc = Date.UTC(2026, 7, 16, 12, 0, 0);

    it("resets at 00:00 UTC", () => {
        expect(utcDayStart(noonUtc)).toBe(Date.UTC(2026, 7, 16));
        expect(utcDayStart(Date.UTC(2026, 7, 16, 23, 59, 59))).toBe(Date.UTC(2026, 7, 16));
        expect(utcDayStart(Date.UTC(2026, 7, 17, 0, 0, 0))).toBe(Date.UTC(2026, 7, 17));
    });

    it("ignores trades closed before the boundary", () => {
        journal.entries = [
            closedTrade("-500", Date.UTC(2026, 7, 15, 23, 59, 0)), // yesterday
            closedTrade("-40", noonUtc - 1000),
        ];
        expect(rmsService.realizedLossToday(noonUtc).toString()).toBe("40");
    });

    it("nets wins against losses", () => {
        journal.entries = [
            closedTrade("-100", noonUtc - 3000),
            closedTrade("30", noonUtc - 2000),
        ];
        expect(rmsService.realizedPnlToday(noonUtc).toString()).toBe("-70");
        expect(rmsService.realizedLossToday(noonUtc).toString()).toBe("70");
    });

    it("reports zero loss on a green day", () => {
        journal.entries = [closedTrade("250", noonUtc - 1000)];
        expect(rmsService.realizedLossToday(noonUtc).toString()).toBe("0");
    });

    it("computes with Decimal, not floating point", () => {
        // 0.1 + 0.2 in float is 0.30000000000000004.
        journal.entries = [
            closedTrade("-0.1", noonUtc - 2000),
            closedTrade("-0.2", noonUtc - 1000),
        ];
        const loss = rmsService.realizedLossToday(noonUtc);
        expect(loss).toBeInstanceOf(Decimal);
        expect(loss.toString()).toBe("0.3");
        expect(loss.eq("0.3")).toBe(true);
    });

    it("never counts paper trades", () => {
        journal.entries = [
            closedTrade("-1000", noonUtc - 2000, { isPaper: true }),
            closedTrade("-25", noonUtc - 1000),
        ];
        expect(rmsService.realizedLossToday(noonUtc).toString()).toBe("25");
    });

    it("ignores entries that are not closed", () => {
        journal.entries = [
            { ...closedTrade("-999", noonUtc - 1000), status: "Open" },
            { ...closedTrade("-999", noonUtc - 1000), status: "Planned" },
        ];
        expect(rmsService.realizedLossToday(noonUtc).toString()).toBe("0");
    });

    it("survives an unparseable date without counting it", () => {
        journal.entries = [
            { ...closedTrade("-50", noonUtc - 1000), date: "not-a-date", exitDate: undefined },
        ];
        expect(rmsService.realizedLossToday(noonUtc).toString()).toBe("0");
    });

    it("blocks at the limit, not only past it", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [closedTrade("-100", Date.now())];
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxDailyLoss");

        journal.entries = [closedTrade("-99.99", Date.now())];
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });
});

// BUG-0499 — the daily-loss limit measures the journal, so it must refuse
// when the journal cannot be measured instead of reading zero.
describe("BUG-0499 — an unmeasurable day refuses opens", () => {
    it("refuses when a Lost entry for today carries no amount", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        const entry = closedTrade("-50", Date.now());
        delete (entry as Record<string, unknown>).totalNetProfit;
        journal.entries = [entry];

        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxDailyLoss");
        expect(refusal?.reason).toBe("missing");
    });

    it("refuses when a closed entry has no exitDate to attribute it by", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            {
                id: "t-no-exit",
                status: "Lost",
                date: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
                // No exitDate: dating this by its open day would hide an
                // overnight loss from today's limit.
                totalNetProfit: new Decimal("-50"),
            },
        ];

        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxDailyLoss");
        expect(refusal?.reason).toBe("missing");
    });

    it("refuses when an entry carries a status outside the known set", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            {
                id: "t-foreign",
                status: "Breakeven",
                date: new Date(Date.now()).toISOString(),
                exitDate: new Date(Date.now()).toISOString(),
                totalNetProfit: new Decimal("0"),
            },
        ];

        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxDailyLoss");
        expect(refusal?.reason).toBe("missing");
    });

    it("refuses when synced trades exist but no history sync ran today", () => {
        riskState.setLimit("maxDailyLossUsdt", "10000");
        journal.entries = [
            { ...closedTrade("-10", Date.now()), isManual: false, isPaper: false },
        ];

        // The venue may have closed more since — the journal cannot prove
        // otherwise without a same-day sync.
        expect(orderGate.verify(openIntent()).refusal?.reason).toBe("missing");

        riskState.recordHistorySync("acc-1", Date.now());
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("counts a live grid's own fill without demanding a same-day history sync (H2)", () => {
        riskState.setLimit("maxDailyLossUsdt", "10000");
        const now = Date.now();
        const grid = { id: "g-1", symbol: "BTCUSDT", side: "long", leverage: "5" } as GridDocument;
        const common = {
            grid,
            direction: "long" as const,
            accountId: "acc-1",
            accountSize: new Decimal(1000),
            fee: new Decimal("0.1"),
            strategyHash: "ab".repeat(32),
            stopPrice: null,
        };
        // Written by Cachy from the venue's fill report, not imported by the
        // history sync: the first live entry of a day must not stop every
        // opening until a sync runs.
        journal.entries = [
            liveGridJournalEntry({
                ...common,
                id: "j-close",
                fill: { gridId: "g-1", slotIndex: 0, leg: "close", qty: new Decimal("0.01"), price: new Decimal(40000), at: now },
                opening: { price: new Decimal(41000), qty: new Decimal("0.01"), at: now - 1000 },
            }) as unknown as Record<string, unknown>,
        ];

        expect(rmsService.realizedPnlToday(now).toString()).toBe("-10.1");
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("still passes a complete journal under the limit", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [closedTrade("-40", Date.now())];
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("never blocks a close, cancel or TP/SL modification on an unmeasurable day", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        const entry = closedTrade("-50", Date.now());
        delete (entry as Record<string, unknown>).totalNetProfit;
        journal.entries = [entry];

        // A limit that blocked getting out would leave the user over their
        // limit *and* stuck in the position.
        expect(orderGate.verify(openIntent()).approved).toBe(false);
        expect(orderGate.verify(closeIntent()).approved).toBe(true);
        expect(orderGate.verify(cancelIntent()).approved).toBe(true);
        expect(orderGate.verify(tpSlModifyIntent()).approved).toBe(true);
    });

    it("attributes an overnight close to its exitDate, not its open day", () => {
        const now = Date.now();
        journal.entries = [
            {
                id: "t-overnight",
                status: "Lost",
                date: new Date(now - 24 * 3600 * 1000).toISOString(),
                exitDate: new Date(now - 1000).toISOString(),
                totalNetProfit: new Decimal("-50"),
            },
        ];
        expect(rmsService.realizedLossToday(now).toString()).toBe("50");
    });

    it("ignores history provably outside today instead of refusing on it", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        const old = new Date("2024-05-01T12:00:00Z").toISOString();
        journal.entries = [
            // A legacy row with everything filled in, but last year.
            {
                id: "t-old",
                status: "Lost",
                date: old,
                exitDate: old,
                totalNetProfit: new Decimal("-9999"),
            },
            // And a synced one: no same-day history sync, yet nothing about
            // it can belong to today either.
            {
                ...closedTrade("-9999", new Date("2024-05-02T12:00:00Z").getTime()),
                isManual: false,
                isPaper: false,
            },
        ];
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("still refuses when an old entry cannot be placed in time", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            {
                id: "t-timeless",
                status: "Lost",
                date: new Date("2024-05-01T12:00:00Z").toISOString(),
                // No exitDate and no backfill on this path: the close could
                // be anywhere, so the day stays unmeasurable.
                totalNetProfit: new Decimal("-50"),
            },
        ];
        expect(orderGate.verify(openIntent()).refusal?.reason).toBe("missing");
    });
});

// BUG-0523 — a synced zero is a measured zero, and every unmeasurable day
// names its cause.
describe("BUG-0523 — synced scratch and refusal causes", () => {
    it("keeps the day complete for a synced scratch (Lost with amount 0)", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            {
                ...closedTrade("0", Date.now()),
                id: "t-sync-scratch",
                status: "Lost",
                isManual: false,
                isPaper: false,
            },
        ];
        riskState.recordHistorySync("acc-1", Date.now());

        expect(orderGate.verify(openIntent()).approved).toBe(true);
        expect(rmsService.realizedLossToday(Date.now()).toString()).toBe("0");
    });

    it("still refuses a manual scratch (Lost with amount 0) and names the cause", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            { ...closedTrade("0", Date.now()), id: "t-manual-scratch", status: "Lost" },
        ];

        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxDailyLoss");
        expect(refusal?.reason).toBe("missing");
        expect(refusal?.messageKey).toBe("orderGate.dailyLossUnmeasurableNoAmount");
    });

    it("names a missing amount when the entry carries none at all", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        const entry = closedTrade("-50", Date.now());
        delete (entry as Record<string, unknown>).totalNetProfit;
        journal.entries = [entry];

        expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(
            "orderGate.dailyLossUnmeasurableNoAmount",
        );
    });

    it("names a missing exit date", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            {
                id: "t-no-exit",
                status: "Lost",
                date: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
                totalNetProfit: new Decimal("-50"),
            },
        ];

        expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(
            "orderGate.dailyLossUnmeasurableNoExitDate",
        );
    });

    it("names an unattributable status", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        journal.entries = [
            {
                id: "t-foreign",
                status: "Breakeven",
                date: new Date(Date.now()).toISOString(),
                exitDate: new Date(Date.now()).toISOString(),
                totalNetProfit: new Decimal("0"),
            },
        ];

        expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(
            "orderGate.dailyLossUnmeasurableUnknownStatus",
        );
    });

    it("names a stale history sync", () => {
        riskState.setLimit("maxDailyLossUsdt", "10000");
        journal.entries = [
            { ...closedTrade("-10", Date.now()), isManual: false, isPaper: false },
        ];

        expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(
            "orderGate.dailyLossUnmeasurableStaleSync",
        );

        riskState.recordHistorySync("acc-1", Date.now());
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    describe("BUG-1047: a synced position whose result is unknown", () => {
        const unresolved = (since: string, over: Record<string, unknown> = {}) => ({
            id: "t-unresolved",
            symbol: "BTCUSDT",
            status: "Open",
            isManual: false,
            date: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
            // The last figure the venue sent while it was open, not a result.
            totalNetProfit: new Decimal("7"),
            unresolvedSince: since,
            ...over,
        });
        const key = "orderGate.dailyLossUnmeasurableUnresolvedPosition";
        beforeEach(() => riskState.recordHistorySync("acc-1", Date.now()));

        it.each([
            ["still open", {}],
            ["set to Lost without a result", { status: "Lost", exitDate: new Date().toISOString() }],
            ["set to Won without a result", { status: "Won", exitDate: new Date().toISOString() }],
        ])("refuses with its own reason while it may have closed today (%s)", (_case, over) => {
            riskState.setLimit("maxDailyLossUsdt", "10000");
            journal.entries = [unresolved(new Date().toISOString(), over)];

            expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(key);
        });

        it("refuses too when only the automatic kill switch watches the day", () => {
            riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "10000");
            journal.entries = [unresolved(new Date().toISOString())];

            expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(key);
        });

        // `Date.parse` reads all but the first as some day before today.
        it.each(["not a date", "1", "2026", "01/02/2026", "2001-01-01T00:00:00.000Z"])(
            "fails closed on a mark it cannot date (%s)", (mark) => {
            riskState.setLimit("maxDailyLossUsdt", "10000");
            journal.entries = [unresolved(mark)];

            expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(key);
        });

        it("asks for no sync today over an entry marked on an earlier day", () => {
            riskState.setLimit("maxDailyLossUsdt", "10000");
            riskState.recordHistorySync("acc-1", Date.now() - 24 * 3600 * 1000);
            journal.entries = [unresolved(new Date(Date.now() - 24 * 3600 * 1000).toISOString())];

            expect(orderGate.verify(openIntent()).refusal).toBeNull();
        });

        // BUG-1048 — settled with 0 beside a grid's results; other positions can still have closed today.
        it.each([
            ["closed today", 0, false, { complete: false, cause: "stale-sync" }],
            ["closed yesterday", 1, false, { complete: true, cause: null }],
            ["without a closing time", undefined, false, { complete: true, cause: null }],
            ["closed today, but not synced", 0, true, { complete: true, cause: null }],
        ])("asks for a sync today over a synced entry another row counts for: %s", (_case, daysAgo, isManual, day) => {
            const exitDate = daysAgo === undefined ? undefined : new Date(Date.now() - daysAgo * 24 * 3600 * 1000).toISOString();
            journal.entries = [
                unresolved(new Date().toISOString(), {
                    status: "Closed", totalNetProfit: new Decimal(0), resultInCloseRow: true, unresolvedSince: undefined, exitDate, isManual,
                }),
            ];
            riskState.recordHistorySync("acc-1", Date.now() - 24 * 3600 * 1000);
            expect(rmsService.assessDailyLoss()).toMatchObject(day);
            riskState.recordHistorySync("acc-1", Date.now());
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true, cause: null });
        });

        it("does not hold up a later day, and never counts the stale figure", () => {
            riskState.setLimit("maxDailyLossUsdt", "10000");
            journal.entries = [
                unresolved(new Date(Date.now() - 24 * 3600 * 1000).toISOString(), {
                    status: "Won",
                    exitDate: new Date().toISOString(),
                }),
            ];

            const day = rmsService.assessDailyLoss();
            expect(day.complete).toBe(true);
            expect(day.loss.toString()).toBe("0");
        });
    });

    it("fails closed when the journal is still loading from IndexedDB (ADR-0036)", () => {
        riskState.setLimit("maxDailyLossUsdt", "10000");
        journal.hydrationState = "loading";
        try {
            const assessment = rmsService.assessDailyLoss();
            expect(assessment.complete).toBe(false);
            expect(assessment.cause).toBe("journal-loading");
            expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(
                "orderGate.dailyLossUnmeasurableJournalLoading",
            );
        } finally {
            journal.hydrationState = undefined;
        }
    });

    it("fails closed when the journal is unreadable or errored (ADR-0036)", () => {
        riskState.setLimit("maxDailyLossUsdt", "10000");
        try {
            for (const state of ["unreadable", "error"] as const) {
                journal.hydrationState = state;
                const assessment = rmsService.assessDailyLoss();
                expect(assessment.complete).toBe(false);
                expect(assessment.cause).toBe("journal-unreadable");
                expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe(
                    "orderGate.dailyLossUnmeasurableJournalUnreadable",
                );
            }
        } finally {
            journal.hydrationState = undefined;
        }
    });
});

describe("FEAT-0013 — limit input validation", () => {
    it("rejects a value that is not a non-negative number", () => {
        expect(riskState.setLimit("maxLeverage", "abc")).toBe(false);
        expect(riskState.setLimit("maxLeverage", "-3")).toBe(false);
        expect(riskState.limits.maxLeverage).toBeNull();
    });

    it("treats an empty value as 'not configured', which is not zero", () => {
        riskState.setLimit("maxPositionSizeUsdt", "0");
        expect(riskState.limit("maxPositionSizeUsdt")?.toString()).toBe("0");
        // Zero refuses everything; unconfigured refuses nothing.
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxPositionSize");

        riskState.setLimit("maxPositionSizeUsdt", null);
        expect(riskState.limit("maxPositionSizeUsdt")).toBeNull();
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("clears every limit but leaves the kill switch alone", () => {
        riskState.setLimit("maxLeverage", "5");
        riskState.engageKillSwitch();
        riskState.resetLimits();
        expect(riskState.limit("maxLeverage")).toBeNull();
        expect(riskState.isKillSwitchEngaged).toBe(true);
    });
});

// AC: "Limit and switch state never leave the device."
describe("FEAT-0013 — Class A", () => {
    it("writes only to localStorage, under its own key, and sends nothing", () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
        try {
            riskState.engageKillSwitch();
            riskState.setLimit("maxDailyLossUsdt", "250");

            expect(fetchSpy).not.toHaveBeenCalled();
            expect(Object.keys(localStorage)).toEqual([
                CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            ]);
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it("keeps no reference to a remote endpoint in what it persists", () => {
        riskState.engageKillSwitch();
        riskState.setLimit("maxLeverage", "5");
        const blob = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY) ?? "";
        expect(blob).not.toMatch(/https?:\/\//);
        expect(JSON.parse(blob)).toEqual({
            limits: expect.objectContaining({ maxLeverage: "5" }),
            killSwitchEngagedAt: expect.any(Number),
            historySyncAtByAccount: {},
            dailyLossScope: "all",
            killSwitch: {
                blockAdds: true,
                blockNonTpSlModifies: true,
                confirmEngage: true,
                autoEngageDailyLossUsdt: null,
            },
            killSwitchAutoEngageSuppressedFor: null,
            // FEAT-0879: the live-grid opt-in, local like the rest.
            liveGrids: { enabled: false },
        });
    });
});

describe("FEAT-0013 — the hooks are actually wired up", () => {
    it("does nothing until installGateHooks has run", () => {
        riskState.setLimit("maxPositionSizeUsdt", "1");
        riskState.engageKillSwitch();

        // Unregistered hooks mean the gate approves on those two checks —
        // which is why installation is not optional wiring.
        rmsService.uninstallGateHooks();
        expect(orderGate.verify(openIntent()).approved).toBe(true);

        rmsService.installGateHooks();
        expect(orderGate.verify(openIntent()).approved).toBe(false);
    });

    it("is installed during app startup", async () => {
        // A unit test cannot run app.init() without a browser, so this reads
        // the startup path instead. Without this line the whole feature is
        // inert in the shipped app while every test above still passes.
        const { readFileSync } = await import("node:fs");
        const source = readFileSync("src/services/app.ts", "utf8");
        expect(source).toMatch(/rmsService\.installGateHooks\(\)/);
    });
});

describe("FEAT-0013 — corrupt persisted state", () => {
    it("falls back to defaults rather than throwing", () => {
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY, "{not json");
        expect(() => riskState.reloadFromStorage()).not.toThrow();
        expect(riskState.isKillSwitchEngaged).toBe(false);
        expect(riskState.limit("maxLeverage")).toBeNull();
    });

    it("drops a limit it cannot validate instead of trusting it", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({
                limits: { maxLeverage: "-5", maxDailyLossUsdt: "300" },
                killSwitchEngagedAt: null,
            }),
        );
        riskState.reloadFromStorage();
        expect(riskState.limit("maxLeverage")).toBeNull();
        expect(riskState.limit("maxDailyLossUsdt")?.toString()).toBe("300");
    });
});

// BUG-0548 — an amendment that enlarges a resting order decides a larger
// exposure than the trader approved when it was placed, so it faces the
// same limits an open does: measured at the gate, refused before any
// signed request. Price-only and TP/SL-only amendments stay usable with
// every limit configured; a shrinking amendment faces the loss-per-trade
// ceiling (BUG-0567) and the size caps (BUG-0568).
describe("BUG-0548 — quantity-increasing amendments face the open's limits", () => {
    /** 1 BTC at 50 000 = 50 000 USDT notional, enlarged from 0.2; a 500 stop. */
    function enlargingModifyIntent(): OrderIntent {
        return {
            kind: "modify",
            endpoint: "/api/orders",
            payload: {
                type: "modify-order",
                orderId: "o-9",
                symbol: "BTCUSDT",
                qty: "1",
                price: "50000",
                slPrice: "49500",
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "o-9",
                entryPrice: new Decimal(50000),
                // What the real constructor always sends post-BUG-0550; the
                // stop below the entry is long-correct, so the direction
                // rule passes and the limit under test decides.
                positionSide: "LONG",
                stopLossPrice: new Decimal(49500),
                modifyQuantity: new Decimal(1),
                previousQuantity: new Decimal("0.2"),
                accountSize: new Decimal(1000),
                stepSize: new Decimal("0.0001"),
            },
        };
    }

    /** Every limit the amendment could hide behind, all configured tightly. */
    function everyLimitTight() {
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        riskState.setLimit("maxPositionSizePercent", "1");
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        riskState.setLimit("maxDailyLossUsdt", "100");
    }

    /**
     * Every limit except the size caps. Used by the tests whose subject *is*
     * a size cap, where `everyLimitTight`'s 1% of a 1000 account (10 USDT)
     * would refuse any real amendment and hide what is under test.
     */
    function everyNonSizeLimitTight() {
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        riskState.setLimit("maxDailyLossUsdt", "100");
    }

    it("refuses an amendment that takes the order past the absolute cap", () => {
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        const refusal = orderGate.verify(enlargingModifyIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.values.limit).toBe("10000");
        expect(refusal?.values.actual).toBe("50000");
    });

    it("enforces the percentage cap on the amended size", () => {
        // 1 % of 1 000 = 10 < 50 000.
        riskState.setLimit("maxPositionSizePercent", "1");
        const refusal = orderGate.verify(enlargingModifyIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSizePercent");
        expect(refusal?.values.limit).toBe("10");
        expect(refusal?.values.actual).toBe("50000");
    });

    it("refuses the amendment the percentage cap cannot measure", () => {
        riskState.setLimit("maxPositionSizePercent", "1");
        const intent = enlargingModifyIntent();
        delete intent.displayed.accountSize;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxPositionSizePercent");
        expect(refusal?.reason).toBe("missing");
    });

    it("measures the amended order against the loss-per-trade limit", () => {
        // Stop 500 away on 1 BTC: 500 move plus round-trip fees on 50 000
        // notional, comfortably past 400 and comfortably under 600.
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        expect(orderGate.verify(enlargingModifyIntent()).refusal?.field).toBe(
            "maxLossPerTrade",
        );

        riskState.setLimit("maxLossPerTradeUsdt", "600");
        expect(orderGate.verify(enlargingModifyIntent()).approved).toBe(true);
    });

    it("blocks on the day's loss limit", () => {
        riskState.setLimit("maxDailyLossUsdt", "100");
        // Frozen clock, same UTC-midnight reason as "max loss per day".
        const noon = Date.UTC(2026, 7, 16, 12, 0, 0);
        const nowSpy = vi.spyOn(Date, "now").mockReturnValue(noon);
        try {
            journal.entries = [closedTrade("-150", noon - 1000)];
            expect(orderGate.verify(enlargingModifyIntent()).refusal?.field).toBe(
                "maxDailyLoss",
            );
        } finally {
            nowSpy.mockRestore();
        }
    });

    it("refuses an amendment with no stop to measure when the limit is set", () => {
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const intent = enlargingModifyIntent();
        delete intent.displayed.stopLossPrice;
        delete intent.payload.slPrice;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("missing");
    });

    it("measures an amendment without previousQuantity as an increase", () => {
        // Fail closed: absent evidence that the amendment is harmless, the
        // limits decide rather than the absence of evidence.
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        const intent = pendingOrderModifyIntent();
        intent.displayed.modifyQuantity = new Decimal(1);
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
    });

    it("leaves an equal-quantity price change alone inside the ceiling", () => {
        // Named "price-only" before BUG-0567: the amendment states its
        // quantity (0.2, equal to resting), so it runs through measurement
        // rather than the price-only exemption.
        //
        // The cap is 20 000, not the 10 000 of `everyLimitTight`, because
        // 0.2 × 50 100 is 10 020. This test used to sit under a 10 000 cap
        // and pass — but nothing measured this path's notional until BUG-0568,
        // so the ceiling it claimed to be inside was never checked against the
        // notional it carried.
        everyNonSizeLimitTight();
        riskState.setLimit("maxPositionSizeUsdt", "20000");
        const intent = enlargingModifyIntent();
        intent.payload.qty = "0.2";
        intent.displayed.modifyQuantity = new Decimal("0.2");
        intent.payload.price = "50100";
        intent.displayed.entryPrice = new Decimal(50100);
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("leaves a shrinking amendment alone when the cap contains it", () => {
        // 0.1 × 50 000 = 5 000 notional, inside a 20 000 cap. No percentage
        // cap is configured: 1% of the fixture's 1000 account is 10, which no
        // real account sets, and while this path measured nothing no test
        // found out that the exemption was the only reason it passed.
        everyNonSizeLimitTight();
        riskState.setLimit("maxPositionSizeUsdt", "20000");
        const intent = enlargingModifyIntent();
        intent.payload.qty = "0.1";
        intent.displayed.modifyQuantity = new Decimal("0.1");
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("leaves a TP/SL-only amendment alone", () => {
        everyLimitTight();
        expect(orderGate.verify(tpSlModifyIntent()).approved).toBe(true);
    });

    it("refuses before the transport runs", async () => {
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        const transport = vi.fn();

        await expect(orderGate.submit(enlargingModifyIntent(), transport)).rejects.toBeInstanceOf(
            OrderRefusedError,
        );
        expect(transport).not.toHaveBeenCalled();
    });

    it("measures a previousQuantity it cannot trust as an increase", () => {
        // Only a finite, positive resting size proves the amendment
        // harmless — absent is covered above; null, NaN, infinite, zero
        // and negative take the same fail-closed path.
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        for (const previous of [
            null,
            new Decimal(NaN),
            new Decimal(Infinity),
            new Decimal(0),
            new Decimal("-1"),
        ]) {
            const intent = enlargingModifyIntent();
            intent.displayed.previousQuantity = previous as unknown as Decimal;
            expect(orderGate.verify(intent).refusal?.field).toBe("maxPositionSize");
        }
    });

    it("measures a stated but unparseable quantity as an increase", () => {
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        const intent = enlargingModifyIntent();
        intent.payload.qty = "bogus";
        delete intent.displayed.modifyQuantity;

        // Gate refuses early at checkModifyQuantities (qty.inputs missing)
        expect(orderGate.verify(intent).refusal).toMatchObject({
            field: "qty.inputs",
            reason: "missing",
        });

        // Defense-in-depth: rmsService.checkLimits still measures it as unmeasurable maxPositionSize
        const rmsRefusal = rmsService.checkLimits(intent);
        expect(rmsRefusal?.field).toBe("maxPositionSize");
        expect(rmsRefusal?.reason).toBe("missing");
    });

    it("refuses a displayed/payload stop divergence before measuring it", () => {
        // Two walls, in order: checkPrices refuses the disagreement itself
        // — a crafted tight-displayed/wide-payload intent never reaches the
        // loss math — and the loss branch measures the payload the wire
        // executes, so the measurement stays on the executed values even
        // where no displayed value exists to agree with.
        riskState.setLimit("maxLossPerTradeUsdt", "600");
        const intent = enlargingModifyIntent();
        intent.payload.slPrice = "40000";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("stopLoss");
        expect(refusal?.reason).toBe("mismatch");
    });

    it("treats a non-finite measured loss as unmeasurable", () => {
        riskState.setLimit("maxPositionSizeUsdt", "100000");
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const intent = enlargingModifyIntent();
        delete intent.payload.slPrice;
        intent.displayed.stopLossPrice = new Decimal(NaN);
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("missing");
    });

    it("leaves an equal-quantity amendment alone inside the ceiling (gt is strict)", () => {
        // Documents the boundary: exactly holding size is not an increase.
        // 0.2 × 50 000 is exactly 10 000 against a 10 000 cap, and the cap
        // compares strictly — so this boundary is genuinely exercised now,
        // which it was not while the path measured nothing at all. The
        // unchanged stop keeps the loss (0.2 × 500 = 100 plus fees) inside
        // the ceiling.
        everyNonSizeLimitTight();
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        const intent = enlargingModifyIntent();
        intent.payload.qty = "0.2";
        intent.displayed.modifyQuantity = new Decimal("0.2");
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses an equal-quantity amendment that widens the stop past the ceiling", () => {
        // Same size as resting, and only the loss ceiling is configured here,
        // so the widened stop is what decides: 0.2 × 5000 = 1000 plus fees
        // clears 400 (BUG-0567).
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const intent = enlargingModifyIntent();
        intent.payload.qty = "0.2";
        intent.displayed.modifyQuantity = new Decimal("0.2");
        intent.payload.slPrice = "45000";
        intent.displayed.stopLossPrice = new Decimal(45000);
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("riskLimit");
    });

    it("refuses a zero quantity at the structural layer", () => {
        const intent = enlargingModifyIntent();
        intent.payload.qty = "0";
        intent.displayed.modifyQuantity = new Decimal(0);
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("qty");
    });

    it("measures a bitget amendment with bitget rates", () => {
        // Venue-parametrised: the loss math must not be bitunix-only. The
        // 500 move alone already clears the 400 limit whatever the venue
        // rate resolves to.
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const intent = enlargingModifyIntent();
        intent.displayed.provider = "bitget";
        expect(orderGate.verify(intent).refusal?.field).toBe("maxLossPerTrade");
    });
});

// BUG-0567 — a shrinking amendment must still face the loss-per-trade
// ceiling: widening the stop on the way down can push the resulting loss
// past maxLossPerTradeUsdt. Shrinks also face the size caps (BUG-0568);
// price-only and TP/SL-only amendments keep their full exemption.
describe("BUG-0567 — shrinking amendments face the loss-per-trade ceiling", () => {
    /** 1 → 0.9 with the stop widened 500 → 5000: a 4500 loss plus fees. */
    function shrinkingModifyIntent(): OrderIntent {
        return {
            kind: "modify",
            endpoint: "/api/orders",
            payload: {
                type: "modify-order",
                orderId: "o-9",
                symbol: "BTCUSDT",
                qty: "0.9",
                price: "50000",
                slPrice: "45000",
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "o-9",
                entryPrice: new Decimal(50000),
                // Long-correct like the BUG-0548 fixture, so the direction
                // rule passes and the limit under test decides.
                positionSide: "LONG",
                stopLossPrice: new Decimal(45000),
                modifyQuantity: new Decimal("0.9"),
                previousQuantity: new Decimal(1),
                accountSize: new Decimal(1000),
                stepSize: new Decimal("0.0001"),
            },
        };
    }

    it("refuses a shrink that widens the stop past the loss ceiling", () => {
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const refusal = orderGate.verify(shrinkingModifyIntent()).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("riskLimit");
    });

    it("approves a shrink that keeps the stop inside the ceiling", () => {
        // 0.9 × 500 = 450 plus fees: over 400, under 600 — both sides of
        // the boundary, same intent.
        const intent = shrinkingModifyIntent();
        intent.payload.slPrice = "49500";
        intent.displayed.stopLossPrice = new Decimal(49500);
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        expect(orderGate.verify(intent).refusal?.field).toBe("maxLossPerTrade");
        riskState.setLimit("maxLossPerTradeUsdt", "600");
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("measures a shrinking amendment against the size caps", () => {
        // 0.9 × 50 000 = 45 000 notional is past a 10 000 cap. This asserted
        // the opposite until BUG-0568: the cap was quantity-shaped, so a shrink
        // measured nothing even when the price made the amended order nine
        // times the exposure the trader approved. Price is the other half of
        // notional, and it was unbounded here. No percentage cap is set: the
        // absolute one answers first, so configuring it would only be dead
        // weight.
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        const refusal = orderGate.verify(shrinkingModifyIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.reason).toBe("riskLimit");
    });

    it("approves a shrink that stays inside the size caps", () => {
        // The ordinary case, unchanged by BUG-0568: a shrink at a sane price
        // makes the notional smaller, so the cap is not what refuses it. Only
        // the size cap is configured, to keep the loss ceiling out of the
        // question this test asks.
        riskState.setLimit("maxPositionSizeUsdt", "100000");
        expect(orderGate.verify(shrinkingModifyIntent()).approved).toBe(true);
    });

    it("leaves a quantity-less price-only amendment fully exempt", () => {
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        riskState.setLimit("maxLossPerTradeUsdt", "1");
        riskState.setLimit("maxDailyLossUsdt", "1");
        const intent = shrinkingModifyIntent();
        delete intent.payload.qty;
        delete intent.displayed.modifyQuantity;
        delete intent.displayed.previousQuantity;
        intent.payload.price = "50100";
        intent.displayed.entryPrice = new Decimal(50100);
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses a shrink with no stop to measure when the limit is set", () => {
        // Fail closed like an increasing amendment: with a configured
        // limit, unprotected exposure is unmeasurable, not approved.
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const intent = shrinkingModifyIntent();
        delete intent.displayed.stopLossPrice;
        delete intent.payload.slPrice;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("missing");
    });

    it("refuses a short shrink that widens the stop past the ceiling", () => {
        // The loss math is side-agnostic (abs distance): a short stop above
        // the entry widens the same way a long stop below it does.
        riskState.setLimit("maxLossPerTradeUsdt", "400");
        const intent = shrinkingModifyIntent();
        intent.displayed.side = "SELL";
        intent.displayed.positionSide = "SHORT";
        intent.payload.side = "SELL";
        intent.payload.slPrice = "55000";
        intent.displayed.stopLossPrice = new Decimal(55000);
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLossPerTrade");
        expect(refusal?.reason).toBe("riskLimit");
    });
});

// BUG-0568 — a quantity shrink is not a small amendment. 1.0 BTC at 50 000
// amended down to 0.9 at 500 000 is a shrink by quantity and carries 9x the
// notional. The shrink path measured only `checkLossPerTrade`, which returns
// null before it looks at anything when no loss limit is configured — so with
// no loss limit the amendment passed with neither a size nor a loss
// measurement. Price is the other half of notional and was unbounded here.
describe("BUG-0568 — a shrinking amendment is measured against the size caps", () => {
    /**
     * 1 → 0.9 with the price pumped 50 000 → 500 000. Carries the same wide
     * stop as the BUG-0567 fixture; no test in this block configures a loss
     * ceiling, so the stop is inert here and the size caps decide alone.
     */
    function pumpedShrinkIntent(): OrderIntent {
        return {
            kind: "modify",
            endpoint: "/api/orders",
            payload: {
                type: "modify-order",
                orderId: "o-8",
                symbol: "BTCUSDT",
                qty: "0.9",
                price: "500000",
                slPrice: "45000",
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "o-8",
                entryPrice: new Decimal(500000),
                positionSide: "LONG",
                stopLossPrice: new Decimal(45000),
                modifyQuantity: new Decimal("0.9"),
                previousQuantity: new Decimal(1),
                accountSize: new Decimal(1000),
                stepSize: new Decimal("0.0001"),
            },
        };
    }

    it("refuses a quantity shrink whose pumped price carries a 9x notional", () => {
        // 0.9 × 500 000 = 450 000 against a 50 000 cap. No loss limit is
        // configured on purpose: that is the configuration in which the
        // shrink path measured nothing at all.
        riskState.setLimit("maxPositionSizeUsdt", "50000");
        const refusal = orderGate.verify(pumpedShrinkIntent()).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.reason).toBe("riskLimit");
    });

    it("refuses the same shrink through the percentage cap", () => {
        // 10% of a 1000 account is 100, and 450 000 is past it. The absolute
        // cap is unset, so the percentage is the only thing that can refuse.
        riskState.setLimit("maxPositionSizePercent", "10");
        expect(orderGate.verify(pumpedShrinkIntent()).refusal?.field).toBe(
            "maxPositionSizePercent",
        );
    });

    it("approves the same shrink once the price is sane", () => {
        // The cap only measures the amendment; it does not refuse shrinks as
        // such. At 50 000 the same 1 → 0.9 amendment is 45 000 notional, under
        // a 50 000 cap, and stays approved.
        riskState.setLimit("maxPositionSizeUsdt", "50000");
        const intent = pumpedShrinkIntent();
        intent.payload.price = "50000";
        intent.displayed.entryPrice = new Decimal(50000);
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses a same-size amendment whose price alone carries the notional", () => {
        // The purest form of the attack, and the one a quantity-only reading
        // of "shrink" misses: the quantity does not change at all, only the
        // price, so `isQuantityIncreasingModify` answers no and the amendment
        // is measured exactly as a shrink is. 0.9 × 500 000 = 450 000 against
        // a 50 000 cap. Before BUG-0568 this passed with nothing measured.
        riskState.setLimit("maxPositionSizeUsdt", "50000");
        const intent = pumpedShrinkIntent();
        intent.displayed.previousQuantity = new Decimal("0.9");
        expect(orderGate.verify(intent).refusal?.field).toBe("maxPositionSize");
    });

    it("reports the size cap first when a shrink breaches both ceilings", () => {
        // The order is the gate's: a concrete breach outranks an unmeasurable
        // one, as on every other measured path. Pinned so a future reorder is
        // a decision rather than a drift — and it is a real change: this
        // amendment used to report maxLossPerTrade. 0.9 × 50 000 = 45 000 past
        // a 1 000 cap, and the wide stop's 0.9 × 5 000 = 4 500 past a ceiling
        // of 1, so both refuse and only the order of the two is under test.
        riskState.setLimit("maxPositionSizeUsdt", "1000");
        riskState.setLimit("maxLossPerTradeUsdt", "1");
        const intent = pumpedShrinkIntent();
        intent.payload.price = "50000";
        intent.displayed.entryPrice = new Decimal(50000);
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
    });

    it("measures a short shrink against the size caps, side-neutrally", () => {
        // `notionalOf` is quantity × price with no sign, which is right for
        // both sides; the existing short case only exercises the loss ceiling,
        // so the size measurement is pinned here.
        riskState.setLimit("maxPositionSizeUsdt", "1000");
        const intent = pumpedShrinkIntent();
        intent.displayed.side = "SELL";
        intent.displayed.positionSide = "SHORT";
        intent.payload.side = "SELL";
        // Short-correct, like the BUG-0567 short case: the stop sits above
        // the entry. No loss ceiling is configured, so its distance is inert.
        intent.payload.slPrice = "550000";
        intent.displayed.stopLossPrice = new Decimal(550000);
        expect(orderGate.verify(intent).refusal?.field).toBe("maxPositionSize");
    });

    it("leaves a price-only amendment fully exempt at a pumped price", () => {
        // No quantity anywhere means no new exposure, whatever the price says.
        // Note the reachability: `tradeService.modifyOrder` falls back to the
        // resting size when no quantity is given, so an amendment from the app
        // arrives here as an *equal-quantity* intent and is measured. The full
        // exemption only covers a hand-built intent with no quantity at all.
        riskState.setLimit("maxPositionSizeUsdt", "1");
        riskState.setLimit("maxLossPerTradeUsdt", "1");
        riskState.setLimit("maxDailyLossUsdt", "1");
        const intent = pumpedShrinkIntent();
        delete intent.payload.qty;
        delete intent.displayed.modifyQuantity;
        delete intent.displayed.previousQuantity;
        expect(orderGate.verify(intent).approved).toBe(true);
    });
});

// BUG-0557: clearing max-open-positions must remove the ceiling, not store
// zero. Empty means absent (gate unconfigured); an explicit zero keeps its
// documented block-everything semantics and must survive a reload distinctly
// from absent.
describe("BUG-0557 — cleared max-open-positions is no limit, not zero", () => {
    it("clearing a configured ceiling re-approves new entries at the gate", () => {
        riskState.setLimit("maxOpenPositions", 1);
        positions.list = [{ symbol: "ETHUSDT" }, { symbol: "SOLUSDT" }];
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxOpenPositions");

        expect(riskState.setLimit("maxOpenPositions", null)).toBe(true);
        expect(riskState.maxOpenPositions).toBe(null);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("round-trips positive integers unchanged across a reload", () => {
        expect(riskState.setLimit("maxOpenPositions", 3)).toBe(true);
        riskState.reloadFromStorage();
        expect(riskState.maxOpenPositions).toBe(3);
    });

    it("rejects fractions inline without changing the prior limit", () => {
        riskState.setLimit("maxOpenPositions", 2);
        expect(riskState.setLimit("maxOpenPositions", 2.5)).toBe(false);
        expect(riskState.maxOpenPositions).toBe(2);
    });

    it("rejects negatives and non-numeric input without changing the prior limit", () => {
        riskState.setLimit("maxOpenPositions", 2);
        expect(riskState.setLimit("maxOpenPositions", -1)).toBe(false);
        expect(riskState.setLimit("maxOpenPositions", Number.NaN)).toBe(false);
        expect(riskState.maxOpenPositions).toBe(2);
    });

    it("keeps explicit zero as a block-everything limit, distinct from absent", () => {
        expect(riskState.setLimit("maxOpenPositions", 0)).toBe(true);
        expect(riskState.maxOpenPositions).toBe(0);
        positions.list = [{ symbol: "ETHUSDT" }];
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxOpenPositions");

        riskState.reloadFromStorage();
        expect(riskState.maxOpenPositions).toBe(0);
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxOpenPositions");

        riskState.setLimit("maxOpenPositions", null);
        riskState.reloadFromStorage();
        expect(riskState.maxOpenPositions).toBe(null);
    });

    it("rejects every string that is not plain digits after trim", () => {
        riskState.setLimit("maxOpenPositions", 2);
        expect(riskState.setLimit("maxOpenPositions", "1e3")).toBe(false);
        expect(riskState.setLimit("maxOpenPositions", "+3")).toBe(false);
        expect(riskState.setLimit("maxOpenPositions", "2.5")).toBe(false);
        expect(riskState.setLimit("maxOpenPositions", "abc")).toBe(false);
        expect(riskState.setLimit("maxOpenPositions", "0x10")).toBe(false);
        expect(riskState.maxOpenPositions).toBe(2);
    });

    it("rejects non-safe integers without changing the prior limit", () => {
        riskState.setLimit("maxOpenPositions", 2);
        expect(riskState.setLimit("maxOpenPositions", Number.POSITIVE_INFINITY)).toBe(
            false,
        );
        expect(riskState.setLimit("maxOpenPositions", 1e21)).toBe(false);
        expect(riskState.setLimit("maxOpenPositions", "9007199254740993")).toBe(
            false,
        );
        expect(riskState.maxOpenPositions).toBe(2);
    });

    it("normalizes negative zero to plain zero", () => {
        expect(riskState.setLimit("maxOpenPositions", -0)).toBe(true);
        // toBe is Object.is, so this fails if -0 leaks into the store.
        expect(riskState.maxOpenPositions).toBe(0);
    });

    it("treats an absent max-open-positions field as intentionally unconfigured", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({ limits: {} }),
        );
        riskState.reloadFromStorage();

        expect(riskState.hasInvalidMaxOpenPositions).toBe(false);
        expect(riskState.maxOpenPositions).toBe(null);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("treats a whitespace-only blob as unconfigured, never as zero", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({ limits: { maxOpenPositions: "   " } }),
        );
        riskState.reloadFromStorage();
        expect(riskState.maxOpenPositions).toBe(null);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("refuses new entries on a corrupt ceiling but still allows closes and cancels", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({ limits: { maxOpenPositions: "2.5" } }),
        );
        riskState.reloadFromStorage();

        expect(riskState.maxOpenPositions).toBe(null);
        expect(riskState.hasInvalidMaxOpenPositions).toBe(true);
        const refusal = orderGate.verify(openIntent()).refusal;
        expect(refusal?.field).toBe("maxOpenPositions");
        expect(refusal?.reason).toBe("riskLimit");
        expect(refusal?.messageKey).toBe("orderGate.riskLimitInvalidState");
        expect(orderGate.verify(closeIntent()).approved).toBe(true);
        expect(orderGate.verify(cancelIntent()).approved).toBe(true);
    });

    it("keeps a corrupt ceiling repairable until an explicit valid or clear action", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({ limits: { maxOpenPositions: "2.5" } }),
        );
        riskState.reloadFromStorage();

        expect(riskState.setLimit("maxLeverage", "20")).toBe(true);
        riskState.reloadFromStorage();
        expect(riskState.hasInvalidMaxOpenPositions).toBe(true);
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxOpenPositions");

        expect(riskState.setLimit("maxOpenPositions", 3)).toBe(true);
        expect(riskState.hasInvalidMaxOpenPositions).toBe(false);
        riskState.reloadFromStorage();
        expect(riskState.maxOpenPositions).toBe(3);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("keeps non-finite numeric corruption invalid across an unrelated persist", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            '{"limits":{"maxOpenPositions":1e400}}',
        );
        riskState.reloadFromStorage();
        expect(riskState.hasInvalidMaxOpenPositions).toBe(true);

        expect(riskState.setLimit("maxLeverage", "20")).toBe(true);
        riskState.reloadFromStorage();
        expect(riskState.hasInvalidMaxOpenPositions).toBe(true);
        expect(orderGate.verify(openIntent()).refusal?.field).toBe("maxOpenPositions");
    });

    it("clearing a corrupt ceiling repairs it as intentionally unconfigured", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({ limits: { maxOpenPositions: "2.5" } }),
        );
        riskState.reloadFromStorage();

        expect(riskState.setLimit("maxOpenPositions", null)).toBe(true);
        riskState.reloadFromStorage();
        expect(riskState.hasInvalidMaxOpenPositions).toBe(false);
        expect(riskState.maxOpenPositions).toBe(null);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("loads a legacy empty-string blob as unconfigured, never as zero", () => {
        localStorage.setItem(
            CONSTANTS.LOCAL_STORAGE_RISK_KEY,
            JSON.stringify({ limits: { maxOpenPositions: "" } }),
        );
        riskState.reloadFromStorage();
        expect(riskState.maxOpenPositions).toBe(null);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });

    it("enforces cumulative maxPositionSizeUsdt and maxDailyLossUsdt on kind: grid intents (FEAT-0819)", () => {
        riskState.setLimit("maxPositionSizeUsdt", "1500");
        const gridOrder: OrderIntent = {
            kind: "grid",
            endpoint: "/api/orders",
            origin: "bot",
            attribution: {
                botId: "grid-1",
                ruleId: "grid-1",
                strategyHash: "ab".repeat(32),
            },
            payload: {
                type: "place-order",
                symbol: "BTCUSDT",
                side: "BUY",
                orderType: "LIMIT",
                qty: "0.02",
                price: "40000",
                reduceOnly: false,
                tradeSide: "OPEN",
                clientId: "grid:grid-1:s1:open",
            },
            displayed: {
                ...ACCOUNT,
                paperMode: true,
                symbol: "BTCUSDT",
                side: "BUY",
                entryPrice: new Decimal(40000),
                gridQuantity: new Decimal("0.02"),
                pendingGridNotional: new Decimal("800"), // 800 + (0.02 * 40000) = 1600 > 1500
                leverage: new Decimal("5"),
                availableMargin: new Decimal(5000),
                stepSize: new Decimal("0.01"),
                minTradeVolume: new Decimal("0.01"),
            },
        };

        const refusal = orderGate.verify(gridOrder).refusal;
        expect(refusal?.field).toBe("maxPositionSize");
        expect(refusal?.values.actual).toBe("1600");

        // Fail closed when pendingGridNotional is omitted, negative, or non-finite.
        for (const badPrior of [undefined, new Decimal("-1"), new Decimal(Number.NaN)]) {
            const missingNotional = {
                ...gridOrder,
                displayed: { ...gridOrder.displayed, pendingGridNotional: badPrior },
            };
            expect(orderGate.verify(missingNotional).refusal?.field).toBe("maxPositionSize");
        }

        // Leverage & open positions limits apply to grid intents (ADR-0012 decision 5).
        riskState.setLimit("maxPositionSizeUsdt", null);
        riskState.setLimit("maxLeverage", "3");
        expect(orderGate.verify(gridOrder).refusal?.field).toBe("maxLeverage");

        riskState.setLimit("maxLeverage", null);
        riskState.setLimit("maxOpenPositions", 1);
        positions.list = [{ symbol: "ETHUSDT", side: "long" }];
        expect(orderGate.verify(gridOrder).refusal?.field).toBe("maxOpenPositions");
        positions.list = [];
        riskState.setLimit("maxOpenPositions", null);

        // Within position cap once prior notional is smaller, still blocked by daily loss.
        riskState.setLimit("maxDailyLossUsdt", "100");
        const noon = Date.UTC(2026, 7, 16, 12, 0, 0);
        const nowSpy = vi.spyOn(Date, "now").mockReturnValue(noon);
        try {
            journal.entries = [closedTrade("-120", noon - 1000)];
            expect(orderGate.verify(gridOrder).refusal?.field).toBe("maxDailyLoss");
        } finally {
            nowSpy.mockRestore();
        }
    });
});

describe("BUG-1050 — a sync measures the account it read, no other", () => {
    const synced = (accountId: string | undefined, pnl = "-10") => ({
        ...closedTrade(pnl, Date.now()),
        id: `t-${accountId}-${pnl}`,
        accountId,
        isManual: false,
        isPaper: false,
    });
    const assess = () => rmsService.assessDailyLoss();

    beforeEach(() => {
        useAccounts("acc-1", "acc-2");
        riskState.setLimit("maxDailyLossUsdt", "100");
    });

    it("leaves the day unmeasured until both accounts are synced, and names the missing one", () => {
        journal.entries = [synced("acc-1"), synced("acc-2")];
        riskState.recordHistorySync("acc-1");

        expect(assess()).toMatchObject({ complete: false, cause: "stale-sync", account: "Account acc-2" });
        expect(orderGate.verify(openIntent()).refusal?.values?.account).toBe("Account acc-2");

        riskState.recordHistorySync("acc-2");
        expect(assess().complete).toBe(true);
    });

    it("counts no account for the stamp written before", () => {
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY, JSON.stringify({ lastHistorySyncAt: Date.now() }));
        riskState.reloadFromStorage();
        journal.entries = [synced("acc-1")];

        expect(assess().cause).toBe("stale-sync");
    });

    it("ignores a sync that names no account", () => {
        journal.entries = [synced("acc-1")];
        riskState.recordHistorySync(undefined);

        expect(assess().cause).toBe("stale-sync");
    });

    it("asks the executing account's sync for a trade without an account", () => {
        journal.entries = [synced(undefined)];
        riskState.recordHistorySync("acc-2");
        expect(assess()).toMatchObject({ cause: "stale-sync", account: "Account acc-1" });

        riskState.recordHistorySync("acc-1");
        expect(assess().complete).toBe(true);
    });

    it("counts a removed account's loss, demands no sync for it, and says so", () => {
        journal.entries = [synced("gone", "-30")];

        expect(assess()).toMatchObject({ complete: true, removedAccount: true });
        expect(assess().loss.toString()).toBe("-30");
    });

    it("demands the sync while no account is listed at all", () => {
        useAccounts();
        journal.entries = [synced("acc-1")];

        expect(assess().cause).toBe("stale-sync");
    });

    it("per account, neither B's loss nor B's missing sync blocks A", () => {
        journal.entries = [synced("acc-1", "-10"), synced("acc-2", "-500")];
        riskState.recordHistorySync("acc-1");
        expect(orderGate.verify(openIntent()).approved).toBe(false);

        riskState.setDailyLossScope("perAccount");

        expect(assess().loss.toString()).toBe("-10");
        expect(assess().complete).toBe(true);
        expect(orderGate.verify(openIntent()).approved).toBe(true);

        settingsState.activeAccountId = "acc-2";
        expect(assess().cause).toBe("stale-sync");
        expect(assess().loss.toString()).toBe("-500");
    });

    it("per account, counts a trade without an account for every account", () => {
        riskState.setDailyLossScope("perAccount");
        journal.entries = [synced(undefined, "-200")];

        for (const id of ["acc-1", "acc-2"]) {
            settingsState.activeAccountId = id;
            expect(assess().loss.toString()).toBe("-200");
        }
    });

    it.each([undefined, "", "each", 1])("reads a stored scope of %j as all accounts together", (dailyLossScope) => {
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY, JSON.stringify({ dailyLossScope }));
        riskState.reloadFromStorage();

        expect(riskState.dailyLossScope).toBe("all");
    });

    it("keeps the scope and the sync marks across a reload", () => {
        riskState.setDailyLossScope("perAccount");
        riskState.recordHistorySync("acc-2", 1234);
        riskState.reloadFromStorage();

        expect(riskState.dailyLossScope).toBe("perAccount");
        expect(riskState.historySyncAt("acc-2")).toBe(1234);
        expect(riskState.historySyncAt("acc-1")).toBeNull();
    });
});
