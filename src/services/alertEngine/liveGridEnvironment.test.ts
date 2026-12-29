/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU Affero General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option) any
 * later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * FEAT-0879 stage 3 — the environment a live grid runs on (ADR-0031
 * decisions 4, 5, 8, 9, 10 and 12).
 *
 * It wraps the paper environment and, while an exchange account executes,
 * swaps the book for the venue's: positions and orders come from the venue,
 * fills are read off the order channel by `clientId`, a cancel names this
 * grid's own orders, a close is reduce-only, the position stop goes out after
 * the first fill of a direction, and every fill is journalled at once.
 */

import { createLiveFillBook, liveFillId } from "./liveGridVenue";
import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";
import { BitunixApiError } from "../trade/tradeErrors";

import type { GridDocument } from "../../lib/rules/types";
import type { JournalEntry } from "../../stores/types";
import type { GridRuntimeEnvironment } from "./gridRuntime";
import type { GridRuntimeRecord } from "./gridStore";
import {
    createLiveGridEnvironment,
    FUNDING_CHECK_TIMEOUT_MS,
    FUNDING_READ_TIMEOUT_MS,
    VENUE_EXIT_UNEXPLAINED,
    VENUE_POSITION_REDUCED,
    VENUE_STOP_MISSING,
    type LiveEnvironmentDeps,
} from "./liveGridEnvironment";
import type { VenueTrade } from "./liveGridVenueReads";
import { OrderRefusedError } from "../orderGate";
import type { LiveBookOrder, LiveBookPosition } from "./liveGridBook";
import type { LiveSlotFill } from "./liveGridVenue";
import type { LivePositionStop } from "./liveGridOps";
import type { PositionStopPlan } from "../trade/positionStopPlan";
import type { HeldPositionStop } from "../trade/tpSlService";
import { TPSL_MODIFY_REFUSALS, TpSlModifyRefusedError } from "../trade/tpSlRestingPlan";

/** What the venue holds for the whole position: a stop on the mark price, if any. */
const planAt = (price?: Decimal.Value): PositionStopPlan => ({
    ...(price !== undefined ? { stop: { price: new Decimal(price), stopType: "MARK_PRICE" as const } } : {}),
    partialStops: [],
});

function live(over: Partial<GridDocument> = {}): GridDocument {
    return {
        kind: "grid",
        schema_version: 1,
        id: "g-1",
        name: "BTC range",
        symbol: "BTCUSDT",
        side: "long",
        evaluation_timeframe: "1h",
        lower_price: "40000",
        upper_price: "44000",
        level_count: 4,
        spacing: "arithmetic",
        sizing: { basis: "quote_budget", amount: "4000" },
        leverage: "5",
        stop_out: [
            {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "lt",
                right: { kind: "constant", value: "38000" },
                timeframe: "1h",
            },
        ],
        consequence_level: "send",
        enabled: true,
        provenance: { source: "human", created_at_ms: 0 },
        ...over,
    } as GridDocument;
}

function baseEnv(): GridRuntimeEnvironment {
    return {
        paperEnabled: () => false,
        bookUnreadable: () => false,
        availableBalance: () => new Decimal(10000),
        feeRate: () => new Decimal("0.0006"),
        symbolSteps: () => ({ priceStep: new Decimal("0.1"), quantityStep: new Decimal("0.001") }),
        positions: () => [],
        orders: () => [],
        fills: () => [],
        referencePrice: () => new Decimal(42000),
        markPrice: () => new Decimal(42000),
        positionTiers: () => undefined,
        placeGridOrder: vi.fn(async () => ({ clientId: "c", result: { orderId: "o-new" } })),
        cancelOrdersOwnedBy: () => 0,
        cancelOpeningOrdersOwnedBy: () => 0,
        closePosition: vi.fn(async () => undefined),
        recordBotExit: vi.fn(),
        readCandles: () => [],
        readMarkCandles: () => [],
        now: () => 1000,
        live: {
            limits: () => ({}) as never,
            executingAccount: () => ({ id: "acc-1", venue: "bitunix" }),
            confirmations: () => ({ "place-order": false, "cancel-order": false }),
            venueSettings: async () => null,
        },
    } as unknown as GridRuntimeEnvironment;
}

function deps(over: Partial<LiveEnvironmentDeps> = {}) {
    const orders: LiveBookOrder[] = [];
    const positions: LiveBookPosition[] = [];
    const fills: LiveSlotFill[] = [];
    const cancelOrders = vi.fn(async () => ({ failed: [] as string[] }));
    const placePositionStop = vi.fn(async (_stop: LivePositionStop): Promise<HeldPositionStop> => ({ kind: "sent" }));
    const addEntry = vi.fn((_e: JournalEntry) => true);
    const complete = vi.fn((_id: string) => undefined);
    const journalEntries: JournalEntry[] = [];
    addEntry.mockImplementation((entry: JournalEntry) => {
        journalEntries.push(entry);
        return true;
    });

    const value: LiveEnvironmentDeps = {
        isLiveActive: () => true,
        venue: {
            orders: () => orders,
            positions: () => positions,
            bookUnreadable: () => false,
            needsReconcile: () => false,
            fillsUnreadable: () => false,
            notePlaced: () => undefined,
            markGap: () => undefined,
            takeReboundFills: () => [],
            settleFill: () => undefined,
            markFillDelivered: () => undefined,
            unsettledFills: (gridId) => fills.filter((f) => f.gridId === gridId),
            drainFills: (gridId) => {
                const mine = fills.filter((f) => f.gridId === gridId);
                for (const fill of mine) fills.splice(fills.indexOf(fill), 1);
                return mine;
            },
        },
        grids: () => [live()],
        records: () => ({ "g-1": { status: "active", liveAccountId: "acc-1" } }),
        cancelOrders,
        placePositionStop,
        journal: {
            addEntry,
            has: (id: string) => journalEntries.some((entry) => String(entry.id) === id),
            complete,
            persist: () => true,
        },
        accountSize: () => new Decimal(10000),
        liveBalance: () => new Decimal(2500),
        liveFeeRate: () => new Decimal("0.0005"),
        accountId: () => "acc-1",
        strategyHash: () => "ab".repeat(32),
        nextJournalId: () => `j-${journalEntries.length + 1}`,
        ...over,
    };
    return { value, orders, positions, fills, cancelOrders, placePositionStop, addEntry, journalEntries, complete };
}

const anOpening = {
    symbol: "BTCUSDT",
    gridSide: "long" as const,
    leg: "open" as const,
    price: new Decimal(40000),
    qty: new Decimal("0.01"),
    clientId: "grid:g-1:s4:open",
    attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
};

describe("ADR-0031 decision 8 — the book a live grid reads", () => {
    it("maps a venue position to the running live grid that owns the slot", () => {
        const d = deps();
        d.positions.push({
            symbol: "BTCUSDT",
            side: "long",
            qty: "0.05",
            positionId: "pos-1",
            entryPrice: "41000",
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        expect(env.positions()[0].positionId).toBe("pos-1");

        expect(env.positions()).toEqual([
            expect.objectContaining({
                symbol: "BTCUSDT",
                side: "long",
                amount: "0.05",
                origin: "bot",
                botId: "g-1",
            }),
        ]);
    });

    it("keeps out a position the venue cannot name: a close would address a guess", () => {
        const d = deps();
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.05" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.positions()).toEqual([]);
    });

    it("keeps a position no live grid owns out of the book", () => {
        const d = deps();
        d.positions.push({ symbol: "ETHUSDT", side: "long", qty: "1" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.positions()).toEqual([]);
    });

    it("maps only the grid's own orders, by clientId", () => {
        const d = deps();
        d.orders.push(
            {
                orderId: "o-1",
                clientId: "grid:g-1:s0:open",
                symbol: "BTCUSDT",
                side: "BUY",
                tradeSide: "OPEN",
                qty: "0.01",
                price: "41000",
                status: "NEW",
            },
            {
                orderId: "o-2",
                symbol: "BTCUSDT",
                side: "BUY",
                tradeSide: "OPEN",
                qty: "0.02",
                price: "40000",
                status: "NEW",
            },
        );
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.orders().map((o) => o.orderId)).toEqual(["o-1"]);
        expect(env.orders()[0]).toMatchObject({
            origin: "bot",
            botId: "g-1",
            clientOrderId: "grid:g-1:s0:open",
        });
    });

    it("lists only the grid's resting orders: a filled one would hold its slot forever (H5)", () => {
        const d = deps();
        const order = {
            symbol: "BTCUSDT",
            side: "BUY" as const,
            tradeSide: "OPEN" as const,
            qty: "0.01",
            price: "41000",
        };
        d.orders.push(
            { ...order, orderId: "o-1", clientId: "grid:g-1:s0:open", status: "NEW" },
            { ...order, orderId: "o-2", clientId: "grid:g-1:s1:open", status: "PARTIALLY_FILLED" },
            { ...order, orderId: "o-3", clientId: "grid:g-1:s2:open", status: "FILLED" },
            { ...order, orderId: "o-4", clientId: "grid:g-1:s3:open", status: "CANCELED" },
        );
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.orders().map((o) => o.orderId)).toEqual(["o-1", "o-2"]);
    });

    it("sizes a live start against the venue's balance and fee, not the paper account's (H8)", () => {
        const d = deps();
        const base = baseEnv();
        const env = createLiveGridEnvironment(base, d.value);

        expect(env.availableBalance().toString()).toBe("2500");
        expect(env.feeRate().toString()).toBe("0.0005");
    });

    it("reads no balance while the venue's is unmeasured, so a start is refused (H8)", () => {
        const d = deps({ liveBalance: () => null });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.availableBalance().toString()).toBe("0");
    });

    it("keeps the paper balance and fee while paper executes (H8)", () => {
        const d = deps({ isLiveActive: () => false });
        const base = baseEnv();
        const env = createLiveGridEnvironment(base, d.value);

        expect(env.availableBalance()).toEqual(base.availableBalance());
        expect(env.feeRate()).toEqual(base.feeRate());
    });

    it("reads the paper book while paper executes", () => {
        const d = deps({ isLiveActive: () => false });
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.05", positionId: "pos-1" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.positions()).toEqual([]);
    });

    it("keeps an unreadable paper book unreadable while paper executes (review #11)", () => {
        const d = deps({ isLiveActive: () => false });
        const env = createLiveGridEnvironment({ ...baseEnv(), bookUnreadable: () => true }, d.value);

        // A paper grid must not place against a paper book it cannot read.
        expect(env.bookUnreadable()).toBe(true);
    });

    it("switches to the venue's book when an account starts executing after it was built (C1)", () => {
        let live = false;
        const d = deps({ isLiveActive: () => live });
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.05", positionId: "pos-1" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.positions()).toEqual([]);
        live = true;

        expect(env.positions().map((p) => p.positionId)).toEqual(["pos-1"]);
    });

    it("attributes no position to a live grid bound to another account", () => {
        const d = deps({ records: () => ({ "g-1": { status: "active", liveAccountId: "acc-2" } }) });
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.05", positionId: "pos-1" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.positions()).toEqual([]);
    });
});

describe("ADR-0031 decisions 9 and 12 — cancels name the grid's own orders", () => {
    const resting = (orderId: string, clientId: string) => ({
        orderId,
        clientId,
        symbol: "BTCUSDT",
        side: "BUY" as const,
        tradeSide: "OPEN" as const,
        qty: "0.01",
        status: "NEW",
    });

    it("withdraws a stop-out's closing legs too, not only the openings (C3)", async () => {
        const d = deps();
        d.orders.push(resting("o-1", "grid:g-1:s0:open"), resting("o-2", "grid:g-1:s1:close"));
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.cancelOrdersOwnedBy("g-1")).toBe(2);
        expect(await env.settleCancels?.("g-1")).toEqual({ failed: 0 });
        expect(d.cancelOrders).toHaveBeenCalledWith([
            { orderId: "o-1", clientId: "grid:g-1:s0:open", symbol: "BTCUSDT", botId: "g-1" },
            { orderId: "o-2", clientId: "grid:g-1:s1:close", symbol: "BTCUSDT", botId: "g-1" },
        ]);
    });

    it("reports a refused cancel instead of swallowing it (C3)", async () => {
        const d = deps();
        d.value.cancelOrders = async () => ({ failed: ["o-2"] });
        d.orders.push(resting("o-1", "grid:g-1:s0:open"), resting("o-2", "grid:g-1:s1:close"));
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.cancelOrdersOwnedBy("g-1");

        expect(await env.settleCancels?.("g-1")).toEqual({ failed: 1 });
    });

    it("counts every target as failed when the venue call itself throws (C3)", async () => {
        const d = deps();
        d.value.cancelOrders = async () => {
            throw new Error("network");
        };
        d.orders.push(resting("o-1", "grid:g-1:s0:open"));
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.cancelOpeningOrdersOwnedBy("g-1");

        expect(await env.settleCancels?.("g-1")).toEqual({ failed: 1 });
    });

    it("talks to the venue and returns how many it withdrew", async () => {
        const d = deps();
        d.orders.push(
            {
                orderId: "o-1",
                clientId: "grid:g-1:s0:open",
                symbol: "BTCUSDT",
                side: "BUY",
                tradeSide: "OPEN",
                qty: "0.01",
                status: "NEW",
            },
            {
                orderId: "o-9",
                symbol: "BTCUSDT",
                side: "BUY",
                tradeSide: "OPEN",
                qty: "0.01",
                status: "NEW",
            },
        );
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.cancelOpeningOrdersOwnedBy("g-1")).toBe(1);
        // BUG-0901: the call queues behind the throttle, so it is sent a tick later.
        await env.settleCancels?.("g-1");
        expect(d.cancelOrders).toHaveBeenCalledWith([
            { orderId: "o-1", clientId: "grid:g-1:s0:open", symbol: "BTCUSDT", botId: "g-1" },
        ]);
    });
});

describe("ADR-0031 decisions 5 and 10 — the first fill", () => {
    const openFill = (over: Partial<LiveSlotFill> = {}): LiveSlotFill => ({
        gridId: "g-1",
        slotIndex: 0,
        leg: "open",
        orderId: "o-1",
        qty: new Decimal("0.01"),
        price: new Decimal("41000"),
        at: 1000,
        ...over,
    });

    it("journals each fill exactly once and hands it to the runtime", () => {
        const d = deps();
        d.fills.push(openFill());
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        const first = env.fills();
        const second = env.fills();

        expect(first).toHaveLength(1);
        // The second read still shows it: the runtime reads its history.
        expect(second).toEqual(first);
        expect(d.addEntry).toHaveBeenCalledTimes(1);
        expect(d.journalEntries[0]).toMatchObject({
            isPaper: false,
            origin: "bot",
            botId: "g-1",
            symbol: "BTCUSDT",
            status: "Open",
            entryPrice: new Decimal(41000),
        });
    });

    it("hands the runtime each fill as its slot's own: the grid's clientId, side and symbol", () => {
        const d = deps();
        d.value.grids = () => [live({ side: "short", stop_out: [] })];
        d.fills.push(openFill({ side: "SELL", cumulative: new Decimal("0.01") }));
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        const [fill] = env.fills();

        // The runtime reads a slot's last leg off this id; without it every
        // filled opening would be laid again.
        expect(fill).toMatchObject({
            clientOrderId: "grid:g-1:s0:open",
            side: "SELL",
            symbol: "BTCUSDT",
            fillId: "live:o-1:0.01",
        });
    });

    it("returns the run's fills on every read, as the paper book does", () => {
        const d = deps();
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(openFill({ cumulative: new Decimal("0.01") }));

        // The runtime reads fills several times in one pass; a read that
        // consumed them would leave every later one blind to the slot's fill.
        const first = env.fills();
        const second = env.fills();

        expect(first.map((f) => f.fillId)).toEqual(["live:o-1:0.01"]);
        expect(second.map((f) => f.fillId)).toEqual(["live:o-1:0.01"]);
        expect(d.journalEntries).toHaveLength(1);
    });

    it("books a fill the journal already holds neither again nor to the runtime (M11)", () => {
        const d = deps();
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(openFill({ cumulative: new Decimal("0.01") }));
        env.fills();

        // After a reload the venue read hands the same partial fill back.
        d.fills.push(openFill({ cumulative: new Decimal("0.01"), at: 9000 }));

        expect(env.fills().map((f) => f.createdAt)).toEqual([1000]);
        expect(d.journalEntries).toHaveLength(1);
    });

    it("journals a close after a reload against the opening it filled before (M2)", () => {
        let stored: Record<string, unknown> = {};
        const openings = {
            read: () => stored,
            write: (next: Record<string, unknown>) => {
                stored = next;
            },
        };
        const before = deps({ openings } as never);
        const first = createLiveGridEnvironment(baseEnv(), before.value);
        before.fills.push(
            openFill({ price: new Decimal("41000"), cumulative: new Decimal("0.01"), fee: new Decimal(0) }),
        );
        first.fills();

        // A new page: a new environment, the same device.
        const after = deps({ openings } as never);
        const second = createLiveGridEnvironment(baseEnv(), after.value);
        after.fills.push(
            openFill({
                leg: "close",
                orderId: "o-2",
                price: new Decimal("42000"),
                cumulative: new Decimal("0.01"),
                fee: new Decimal(0),
            }),
        );
        second.fills();

        expect(after.journalEntries[0]).toMatchObject({ status: "Won", entryPrice: new Decimal("41000") });
        expect(after.journalEntries[0].totalNetProfit.toString()).toBe("10");
    });

    it("books a close against the average of its opening's partial fills", () => {
        const d = deps();
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(
            openFill({ qty: new Decimal("0.004"), price: new Decimal("41000"), cumulative: new Decimal("0.004"), fee: new Decimal(0) }),
            openFill({ qty: new Decimal("0.006"), price: new Decimal("40000"), cumulative: new Decimal("0.01"), fee: new Decimal(0) }),
        );
        env.fills();
        d.fills.push(
            openFill({
                leg: "close",
                orderId: "o-2",
                qty: new Decimal("0.01"),
                price: new Decimal("42000"),
                cumulative: new Decimal("0.01"),
                fee: new Decimal(0),
            }),
        );
        env.fills();

        // (0.004 × 41000 + 0.006 × 40000) / 0.01 = 40400; 0.01 × 1600 = 16.
        const close = d.journalEntries.at(-1)!;
        expect(close.entryPrice.toString()).toBe("40400");
        expect(close.totalNetProfit.toString()).toBe("16");
    });

    it("starts a slot's next opening fresh after its close", () => {
        const d = deps();
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(openFill({ price: new Decimal("41000"), cumulative: new Decimal("0.01") }));
        env.fills();
        d.fills.push(openFill({ leg: "close", orderId: "o-2", price: new Decimal("42000"), cumulative: new Decimal("0.01"), fee: new Decimal(0) }));
        env.fills();
        d.fills.push(openFill({ orderId: "o-3", price: new Decimal("40000"), cumulative: new Decimal("0.01") }));
        env.fills();
        d.fills.push(openFill({ leg: "close", orderId: "o-4", price: new Decimal("40500"), cumulative: new Decimal("0.01"), fee: new Decimal(0) }));
        env.fills();

        expect(d.journalEntries.at(-1)!.entryPrice.toString()).toBe("40000");
    });

    it("journals the venue's fee of the fill (M3)", () => {
        const d = deps();
        d.fills.push(openFill({ fee: new Decimal("0.123") }));
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();

        expect(d.journalEntries[0].fees.toString()).toBe("0.123");
    });

    it("estimates a fee the venue did not name at the account's taker rate, never as zero (M3)", () => {
        const d = deps();
        d.fills.push(openFill({ qty: new Decimal("0.01"), price: new Decimal("41000") }));
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();

        // 0.01 × 41000 × 0.0005 — a cost left out would shrink the day's loss.
        expect(d.journalEntries[0].fees.toString()).toBe("0.205");
    });

    it("journals a neutral grid's short slot as a short, loss included", () => {
        const d = deps();
        d.value.grids = () => [live({ side: "neutral" })];
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        d.fills.push(openFill({ side: "SELL", price: new Decimal("42000") }));
        env.fills();
        d.fills.push(
            openFill({ leg: "close", side: "BUY", price: new Decimal("43000"), at: 2000 }),
        );
        env.fills();

        expect(d.journalEntries[0].tradeType).toBe("short");
        // A short that rose is a loss, not the win a long reading would show.
        expect(d.journalEntries[1].status).toBe("Lost");
    });

    it("journals a stop-out's close against the position's entry, loss included (C5)", async () => {
        const d = deps();
        d.positions.push({
            symbol: "BTCUSDT",
            side: "long",
            qty: "0.01",
            positionId: "pos-1",
            entryPrice: "41000",
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        await env.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            amount: new Decimal("0.01"),
            origin: "bot",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
            clientId: "grid:g-1:s-1:close",
        });
        d.fills.push(
            openFill({ leg: "close", slotIndex: -1, side: "SELL", price: new Decimal("40000"), at: 3000 }),
        );
        env.fills();

        const booked = d.journalEntries.at(-1)!;
        expect(booked.tradeType).toBe("long");
        expect(booked.entryPrice.toString()).toBe("41000");
        // The loss reaches the journal, and with it the daily-loss count.
        expect(booked.status).toBe("Lost");
    });

    it("charges a slot's close the opening's own fee, and keeps that fee across a reload (review #9)", () => {
        const stored: Record<string, unknown>[] = [];
        const d = deps();
        d.value.openings = { read: () => ({}), write: (all) => void stored.push({ ...all }) };
        d.fills.push(openFill({ fee: new Decimal("0.2") }));
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();

        expect(stored.at(-1)?.["g-1:0"]).toEqual(expect.objectContaining({ fee: "0.2" }));

        const reloaded = createLiveGridEnvironment(baseEnv(), {
            ...d.value,
            openings: { read: () => stored.at(-1) ?? {}, write: () => undefined },
        });
        d.fills.push(
            openFill({ leg: "close", orderId: "o-9", side: "SELL", price: new Decimal("42000"), fee: new Decimal("0.1"), at: 2000 }),
        );
        reloaded.fills();

        const close = d.journalEntries.at(-1)!;
        expect(close.totalFees.toString()).toBe("0.3");
        // 0.01 × 1000 less both legs' fees.
        expect(close.totalNetProfit.toString()).toBe("9.7");
    });

    it("books a stop-out at the venue's entry once, and leaves no stale opening behind (review #15)", async () => {
        const d = deps();
        d.fills.push(openFill({ fee: new Decimal("0.2") }));
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        const stopOut = {
            symbol: "BTCUSDT",
            positionSide: "long" as const,
            amount: new Decimal("0.01"),
            origin: "bot" as const,
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
            clientId: "grid:g-1:s-1:close",
        };

        // A retried stop asks twice; the entry must not be averaged with itself.
        await env.closePosition(stopOut);
        await env.closePosition(stopOut);
        d.fills.push(openFill({ leg: "close", slotIndex: -1, orderId: "o-x", side: "SELL", price: new Decimal("40000"), fee: new Decimal("0.1"), at: 3000 }));
        env.fills();

        const exit = d.journalEntries.at(-1)!;
        expect(exit.positionSize?.toString()).toBe("0.01");
        // 0.01 × −1000, less the exit fee and the slot's opening fee it closed.
        expect(exit.totalNetProfit.toString()).toBe("-10.3");

        // The grid starts again: slot 0's next opening stands alone.
        d.fills.push(openFill({ orderId: "o-n", price: new Decimal("39000"), fee: new Decimal("0.2"), at: 4000 }));
        d.fills.push(openFill({ leg: "close", orderId: "o-m", side: "SELL", price: new Decimal("39500"), fee: new Decimal("0.1"), at: 5000 }));
        env.fills();
        const next = d.journalEntries.at(-1)!;
        expect(next.entryPrice.toString()).toBe("39000");
        expect(next.positionSize?.toString()).toBe("0.01");
    });

    const longPosition = { symbol: "BTCUSDT", side: "long" as const, qty: "0.01", positionId: "pos-1", entryPrice: "41000" };

    it("names the venue position on each entry, also once the position is gone (review #8)", () => {
        const d = deps();
        d.positions.push({ ...longPosition });
        d.fills.push(openFill());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();

        d.positions.splice(0, 1);
        d.fills.push(openFill({ leg: "close", orderId: "o-2", side: "SELL", price: new Decimal("42000"), at: 2000 }));
        env.fills();

        // The history sync skips a position its entries name.
        expect(d.journalEntries.map((e) => e.venuePositionId)).toEqual(["pos-1", "pos-1"]);
    });

    it("puts the venue stop on the position the venue names, once", async () => {
        const d = deps();
        d.fills.push(openFill());
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
        // The venue's endpoint takes the symbol and the position id
        // (docs/bitunix-api/06_tp_sl.md, Place Position TP/SL Order).
        // The gate checks a stop against the position's side and entry, so
        // both go with it (review 2, N1).
        expect(d.placePositionStop).toHaveBeenCalledWith(
            expect.objectContaining({
                symbol: "BTCUSDT",
                positionId: "pos-1",
                side: "long",
                price: new Decimal(38000),
                entryPrice: new Decimal(41000),
                botId: "g-1",
            }),
        );

        d.fills.push(openFill({ slotIndex: 1, orderId: "o-2" }));
        env.fills();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(d.placePositionStop).toHaveBeenCalledTimes(1);
    });

    it("refuses to send a stop for a position whose entry the venue does not name (N1)", async () => {
        const d = deps();
        d.positions.push({ ...longPosition, entryPrice: undefined });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();
        await new Promise((resolve) => setTimeout(resolve, 0));

        // Unsendable through the gate, so not sent: the grid opens nothing instead.
        expect(d.placePositionStop).not.toHaveBeenCalled();
        await expect(
            env.placeGridOrder(anOpening),
        ).rejects.toThrow(VENUE_STOP_MISSING);
    });

    describe("BUG-1037 — what only the venue can name is asked for", () => {
        function asking() {
            let clock = 10_000;
            const readPositionsSoon = vi.fn();
            const d = deps({ readPositionsSoon });
            const env = createLiveGridEnvironment({ ...baseEnv(), now: () => clock }, d.value);
            const pass = async (at: number) => {
                clock = at;
                env.fills();
                await new Promise((resolve) => setTimeout(resolve, 0));
            };
            return { d, env, readPositionsSoon, pass };
        }

        it("reads again for a missing entry price, every few seconds, and then places the stop", async () => {
            const { d, readPositionsSoon, pass } = asking();
            d.positions.push({ ...longPosition, entryPrice: undefined });

            for (let at = 10_000; at < 20_000; at += 1_000) await pass(at);
            expect(readPositionsSoon).toHaveBeenCalledTimes(2);
            expect(d.placePositionStop).not.toHaveBeenCalled();

            d.positions.splice(0, 1, longPosition);
            await pass(20_000);
            expect(d.placePositionStop).toHaveBeenCalledTimes(1);
            await pass(30_000);
            expect(readPositionsSoon).toHaveBeenCalledTimes(2);
        });

        it("reads when a fill's position stays unnamed, not for the channel's usual lag", async () => {
            const { d, readPositionsSoon, pass } = asking();
            d.fills.push(openFill());

            await pass(10_000);
            await pass(11_000);
            expect(readPositionsSoon).not.toHaveBeenCalled();
            await pass(12_000);
            expect(readPositionsSoon).toHaveBeenCalledTimes(1);
        });

        it("awaits no stop for a position the grid closed again before one went on", async () => {
            const { d, env, readPositionsSoon, pass } = asking();
            d.fills.push(openFill());
            await pass(10_000);
            await expect(env.placeGridOrder(anOpening)).rejects.toThrow(VENUE_STOP_MISSING);

            d.fills.push(openFill({ leg: "close", orderId: "o-2", side: "SELL", price: new Decimal("42000"), at: 2000 }));
            await pass(11_000);
            await pass(20_000);
            await pass(30_000);

            expect(readPositionsSoon).not.toHaveBeenCalled();
            await expect(env.placeGridOrder(anOpening)).resolves.toBeDefined();
        });

        it("keeps awaiting the stop when the grid closed only part of it", async () => {
            const { d, env, readPositionsSoon, pass } = asking();
            d.fills.push(openFill());
            await pass(10_000);
            d.fills.push(
                openFill({
                    leg: "close",
                    orderId: "o-2",
                    side: "SELL",
                    qty: openFill().qty.div(2),
                    price: new Decimal("42000"),
                    at: 2000,
                }),
            );
            await pass(11_000);
            await pass(20_000);

            expect(readPositionsSoon).toHaveBeenCalled();
            await expect(env.placeGridOrder(anOpening)).rejects.toThrow(VENUE_STOP_MISSING);
        });

        it("counts fills handed over again after a restart towards what is still open", async () => {
            const { d, env, pass } = asking();
            d.fills.push(openFill({ delivered: true }));
            d.fills.push(
                openFill({
                    delivered: true,
                    leg: "close",
                    orderId: "o-2",
                    side: "SELL",
                    qty: openFill().qty.div(2),
                    price: new Decimal("42000"),
                    at: 2000,
                }),
            );
            await pass(10_000);
            await pass(20_000);

            await expect(env.placeGridOrder(anOpening)).rejects.toThrow(VENUE_STOP_MISSING);
        });

        const partlyClosed = (delivered: true): LiveSlotFill[] => [
            openFill({ delivered, cumulative: openFill().qty }),
            openFill({
                delivered,
                leg: "close",
                orderId: "o-2",
                side: "SELL",
                qty: openFill().qty.div(2),
                cumulative: openFill().qty.div(2),
                price: new Decimal("42000"),
                at: 2000,
            }),
        ];
        const booked = (d: ReturnType<typeof deps>, fills: LiveSlotFill[]) =>
            fills.forEach((f) => d.journalEntries.push({ id: liveFillId(f) } as never));

        it("counts fills the journal already holds after a restart, too", async () => {
            const { d, env, pass } = asking();
            booked(d, partlyClosed(true));
            d.fills.push(...partlyClosed(true));
            await pass(10_000);
            await pass(20_000);

            await expect(env.placeGridOrder(anOpening)).rejects.toThrow(VENUE_STOP_MISSING);
        });

        it("does not hold a side for an old fill handed over again: the venue lists what is left of it", async () => {
            const { d, env, pass } = asking();
            const old = openFill({ delivered: true, cumulative: openFill().qty });
            booked(d, [old]);
            d.fills.push(old);
            await pass(3_600_000);
            await pass(3_610_000);

            await expect(env.placeGridOrder(anOpening)).resolves.toBeDefined();
        });

        it("tells the trader of a missing stop only after placing one had its time (FEAT-1052)", async () => {
            const { d, env, pass } = asking();
            d.fills.push(openFill());
            await pass(10_000);
            await pass(19_000);
            expect(env.stopless!.list("g-1")).toEqual([]);

            await pass(20_000);
            expect(env.stopless!.list("g-1")).toEqual([{ side: "long", positionId: null }]);

            d.positions.push(longPosition);
            await pass(21_000);
            expect(env.stopless!.list("g-1")).toEqual([]);
        });

        it("starts over for a position that replaced the one without a stop (FEAT-1052)", async () => {
            const { d, env, pass } = asking();
            d.placePositionStop.mockRejectedValue(new Error("refused"));
            d.positions.push(longPosition);
            await pass(10_000);
            await pass(11_000);
            expect(env.stopless!.list("g-1")).toHaveLength(1);

            d.placePositionStop.mockImplementation(() => new Promise(() => undefined));
            d.positions.splice(0, 1, { ...longPosition, positionId: "p-2" });
            await pass(20_000);

            expect(env.stopless!.list("g-1")).toEqual([]);
        });

        it("keeps warning while the venue leaves the position out for a moment (FEAT-1052)", async () => {
            const { d, env, pass } = asking();
            d.placePositionStop.mockRejectedValue(new Error("refused"));
            d.fills.push(openFill());
            d.positions.push(longPosition);
            await pass(10_000);
            await pass(11_000);
            expect(env.stopless!.list("g-1")).toHaveLength(1);

            d.positions.splice(0, 1);
            await pass(12_000);

            expect(env.stopless!.list("g-1")).toEqual([{ side: "long", positionId: null }]);
        });

        const checking = (over: Partial<LiveEnvironmentDeps>) => {
            const d = deps({ reconcile: vi.fn(async () => true), ...over });
            const env = createLiveGridEnvironment(baseEnv(), d.value);
            d.positions.push(longPosition);
            return { d, check: () => env.stopless!.checkClose(live(), "long", longPosition.positionId!) };
        };

        it("sends no close for a position that went while its stops were read (FEAT-1052)", async () => {
            const { d, check } = checking({
                readPositionStops: async () => {
                    d.positions.splice(0, 1, { ...longPosition, positionId: "p-2" });
                    return planAt();
                },
            });

            await expect(check()).resolves.toBe("gone");
        });

        it("gives up on a venue that does not answer the check before a close (FEAT-1052)", async () => {
            vi.useFakeTimers();
            try {
                const silent = () => new Promise<never>(() => undefined);
                const said: Record<string, string> = {};
                void checking({ reconcile: silent }).check().then((verdict) => (said.book = verdict));
                void checking({ readPositionStops: silent }).check().then((verdict) => (said.stops = verdict));
                await vi.advanceTimersByTimeAsync(30_000);

                expect(said).toEqual({ book: "unread", stops: "ok" });
            } finally {
                vi.useRealTimers();
            }
        });

        it("lets the trader close a position with a stop for only part of it (BUG-1039)", async () => {
            const partial = { partialStops: [new Decimal(39000)] };

            await expect(checking({ readPositionStops: async () => partial }).check()).resolves.toBe("ok");
            await expect(checking({ readPositionStops: async () => planAt(39000) }).check()).resolves.toBe("stop-rests");
        });

        it("sends no close on a book it could not read (FEAT-1052)", async () => {
            const d = deps({ reconcile: vi.fn(async () => false) });
            const env = createLiveGridEnvironment(baseEnv(), d.value);
            d.positions.push(longPosition);

            await expect(env.stopless!.checkClose({ id: "g-1", symbol: "BTCUSDT" } as never, "long", "p-1")).resolves.toBe(
                "unread",
            );
        });

        it("has the position read again when the venue refuses its stop: the one held may be gone", async () => {
            const { d, readPositionsSoon, pass } = asking();
            d.placePositionStop.mockRejectedValue(new Error("position does not exist"));
            d.positions.push(longPosition);

            for (let at = 10_000; at < 20_000; at += 1_000) await pass(at);

            expect(readPositionsSoon).toHaveBeenCalledTimes(2);
        });

        it("tries a refused first stop again on the next pass, and opens nothing meanwhile", async () => {
            const { d, env, pass } = asking();
            d.placePositionStop.mockRejectedValueOnce(new Error("venue refused"));
            d.fills.push(openFill());
            d.positions.push(longPosition);

            await pass(10_000);
            await expect(env.placeGridOrder(anOpening)).rejects.toThrow(VENUE_STOP_MISSING);
            await pass(11_000);
            expect(d.placePositionStop).toHaveBeenCalledTimes(2);
            await expect(env.placeGridOrder(anOpening)).resolves.toBeDefined();
        });
    });

    it("puts the run's resolved range stop at the venue, not only the grid's own (C2)", async () => {
        const d = deps();
        d.value.grids = () => [live({ stop_out: [] })];
        d.value.rangeStops = () => ({ stop: new Decimal(39000) });
        d.fills.push(openFill());
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();

        await vi.waitFor(() =>
            expect(d.placePositionStop).toHaveBeenCalledWith(
                expect.objectContaining({ side: "long", price: new Decimal(39000) }),
            ),
        );
    });

    it("puts the stop on a position found after a reload, without waiting for a fill", async () => {
        const d = deps();
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();

        await vi.waitFor(() =>
            expect(d.placePositionStop).toHaveBeenCalledWith(
                expect.objectContaining({ positionId: "pos-1", side: "long" }),
            ),
        );
    });

    it("holds new openings until the venue names a fill's position, withdrawing nothing", async () => {
        const d = deps();
        d.fills.push(openFill());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        const opening = {
            symbol: "BTCUSDT",
            gridSide: "long" as const,
            leg: "open" as const,
            price: new Decimal(40000),
            qty: new Decimal("0.01"),
            clientId: "grid:g-1:s4:open",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
        };

        env.fills();
        await new Promise((resolve) => setTimeout(resolve, 0));

        // The fill came in before the position channel named the position:
        // nothing can be stopped yet, so nothing new opens — but the orders
        // already resting stay, a lag of the channel is not a refusal.
        expect(d.placePositionStop).not.toHaveBeenCalled();
        await expect(env.placeGridOrder(opening)).rejects.toThrow("venue-stop-missing");
        expect(d.cancelOrders).not.toHaveBeenCalled();

        d.positions.push(longPosition);
        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await expect(env.placeGridOrder(opening)).resolves.toEqual({ clientId: "c", result: { orderId: "o-new" } });
    });

    it("opens nothing more while a held position has no stop price to put at the venue", async () => {
        const d = deps();
        // No stop_out and no resolved range stop: nothing to protect it with.
        d.value.grids = () => [live({ stop_out: [] })];
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();
        await new Promise((resolve) => setTimeout(resolve, 0));

        await expect(
            env.placeGridOrder({
                symbol: "BTCUSDT",
                gridSide: "long",
                leg: "open",
                price: new Decimal(40000),
                qty: new Decimal("0.01"),
                clientId: "grid:g-1:s4:open",
                attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
            }),
        ).rejects.toThrow("venue-stop-missing");
    });

    it("gives a position its stop again after the last one closed", async () => {
        const d = deps();
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));

        d.positions.splice(0, 1);
        env.fills();
        d.positions.push({ ...longPosition, positionId: "pos-2" });
        env.fills();

        await vi.waitFor(() =>
            expect(d.placePositionStop).toHaveBeenLastCalledWith(
                expect.objectContaining({ positionId: "pos-2" }),
            ),
        );
    });

    it("gives a new position on the same side its own stop, even between two reads (review #4)", async () => {
        const d = deps();
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));

        // Closed and reopened between two reads: the side never looked empty.
        d.positions.splice(0, 1, { ...longPosition, positionId: "pos-2" });
        env.fills();

        await vi.waitFor(() =>
            expect(d.placePositionStop).toHaveBeenLastCalledWith(
                expect.objectContaining({ positionId: "pos-2" }),
            ),
        );
    });

    it("moves the venue stop when the run's stop moved, e.g. a trailing range (review #13)", async () => {
        const d = deps();
        let stop = new Decimal(39000);
        d.value.grids = () => [live({ stop_out: [] })];
        d.value.rangeStops = () => ({ stop });
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));

        stop = new Decimal(39500);
        env.fills();

        await vi.waitFor(() =>
            expect(d.placePositionStop).toHaveBeenLastCalledWith(
                expect.objectContaining({ price: new Decimal(39500) }),
            ),
        );
        env.fills();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(d.placePositionStop).toHaveBeenCalledTimes(2);
    });

    describe("BUG-1039 — a stop the trader moved", () => {
        const shortPosition = { ...longPosition, side: "short" as const, positionId: "pos-s", entryPrice: "43000" };
        const [below] = live().stop_out;
        const above = { ...below, op: "gt", right: { kind: "constant", value: "46000" } } as typeof below;
        const sides = {
            long: { grid: live(), position: longPosition, tighter: 39500, wider: 37000, own: 38000 },
            short: {
                grid: live({ side: "short", stop_out: [above] }),
                position: shortPosition,
                tighter: 44500,
                wider: 47000,
                own: 46000,
            },
        };

        /** A grid whose own stop rests, checked again half a minute later on every `check`. */
        async function resting(over: {
            grid?: GridDocument;
            positions?: LiveBookPosition[];
            rangeStops?: LiveEnvironmentDeps["rangeStops"];
        } = {}) {
            let clock = 1_000;
            let mark: Decimal | null = new Decimal(42000);
            const plans: Record<string, PositionStopPlan | Error> = {};
            const readPositionsSoon = vi.fn();
            const d = deps({
                grids: () => [over.grid ?? live()],
                readPositionsSoon,
                ...(over.rangeStops ? { rangeStops: over.rangeStops } : {}),
                readPositionStops: async (_symbol, id) => {
                    const plan = plans[id] ?? planAt();
                    if (plan instanceof Error) throw plan;
                    return plan;
                },
            });
            d.positions.push(...(over.positions ?? [longPosition]));
            d.positions.forEach(({ side }, slotIndex) =>
                d.fills.push(openFill({ slotIndex, orderId: `o-${side}`, side: side === "long" ? "BUY" : "SELL" })),
            );
            const env = createLiveGridEnvironment({ ...baseEnv(), now: () => clock, markPrice: () => mark }, d.value);
            const pass = async (ms = 0) => {
                clock += ms;
                env.fills();
                await new Promise((resolve) => setTimeout(resolve, 0));
            };
            await pass();
            d.placePositionStop.mockClear();
            return {
                d,
                env,
                plans,
                pass,
                readPositionsSoon,
                setMark: (price: number | null) => (mark = price === null ? null : new Decimal(price)),
                check: () => pass(31_000),
                opens: () => env.placeGridOrder(anOpening).then(
                    () => true,
                    (e: Error) => {
                        expect(e.message).toBe(VENUE_STOP_MISSING);
                        return false;
                    },
                ),
            };
        }

        it.each(["long", "short"] as const)("keeps a closer one on a %s and goes on trading", async (side) => {
            const { grid, position, tighter } = sides[side];
            const g = await resting({ grid, positions: [position] });
            g.plans[position.positionId] = planAt(tighter);

            await g.check();
            await g.check();

            expect(g.d.placePositionStop).not.toHaveBeenCalled();
            expect(g.d.cancelOrders).not.toHaveBeenCalled();
            expect(await g.opens()).toBe(true);
            expect(g.env.stopNotices!("g-1")).toEqual([]);
        });

        it("keeps a closer one on one side of a neutral grid and restores the other's", async () => {
            const g = await resting({
                grid: live({ side: "neutral", stop_out: [below, above] }),
                positions: [longPosition, shortPosition],
            });
            g.plans["pos-1"] = planAt(39500);
            g.plans["pos-s"] = planAt(47000);

            await g.check();
            await g.pass();

            expect(g.d.placePositionStop.mock.calls.map(([stop]) => [stop.side, stop.price.toString()])).toEqual([
                ["short", "46000"],
            ]);
        });

        it.each(["long", "short"] as const)("restores one moved further away on a %s, and says so", async (side) => {
            const { grid, position, wider, own } = sides[side];
            const g = await resting({ grid, positions: [position] });
            g.plans[position.positionId] = planAt(wider);
            g.d.placePositionStop.mockResolvedValue({ kind: "sent", previous: new Decimal(wider) });

            await g.check();
            expect(await g.opens()).toBe(false);
            await g.pass();

            expect(g.d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(g.d.placePositionStop.mock.calls[0][0]).toMatchObject({ side, own: new Decimal(own), first: false });
            expect(await g.opens()).toBe(true);
            expect(g.env.stopNotices!("g-1")).toEqual([
                { kind: "changed", side, from: new Decimal(wider), to: new Decimal(own) },
            ]);
        });

        it("restores a deleted one, and says it was missing", async () => {
            const g = await resting();

            await g.check();
            await g.pass();

            expect(g.d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(g.env.stopNotices!("g-1")).toContainEqual({
                kind: "changed",
                side: "long",
                from: null,
                to: new Decimal(38000),
            });
        });

        it("keeps a closer one on the last price, says so, and opens nothing beside it", async () => {
            const g = await resting();
            g.d.orders.push({
                orderId: "o-1",
                clientId: "grid:g-1:s0:open",
                symbol: "BTCUSDT",
                side: "BUY",
                tradeSide: "OPEN",
                qty: "0.01",
                price: "41000",
                status: "NEW",
            });
            g.plans["pos-1"] = { stop: { price: new Decimal(39500), stopType: "LAST_PRICE" }, partialStops: [] };

            await g.check();
            await g.check();

            expect(g.d.placePositionStop).not.toHaveBeenCalled();
            expect(g.d.cancelOrders).toHaveBeenCalledTimes(1);
            expect(await g.opens()).toBe(false);
            expect(g.env.stopNotices!("g-1")).toEqual([{ kind: "kept-last", side: "long" }]);

            g.plans["pos-1"] = planAt(39500);
            await g.check();
            await g.pass();
            expect(await g.opens()).toBe(true);
            expect(g.env.stopNotices!("g-1")).toEqual([]);
        });

        it("takes no stop for part of the position for its protection", async () => {
            const g = await resting();
            g.plans["pos-1"] = { partialStops: [new Decimal(39500)] };

            await g.check();
            expect(await g.opens()).toBe(false);
            await g.pass();

            expect(g.d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(await g.opens()).toBe(true);
        });

        it("reads the position again when the mark has passed the stop, and only then restores its own", async () => {
            const g = await resting();
            g.plans["pos-1"] = planAt(42500);
            g.d.placePositionStop.mockResolvedValue({ kind: "passed" });

            await g.check();
            await g.pass();
            expect(g.d.placePositionStop.mock.calls[0][0].restorePassed).toBe(false);
            expect(g.readPositionsSoon).toHaveBeenCalledTimes(1);
            expect(await g.opens()).toBe(false);
            expect(g.env.stopNotices!("g-1")).toEqual([{ kind: "passed", side: "long" }]);
            // A stop rests: "no stop on the exchange" would be wrong.
            await g.pass(1_000);
            expect(g.d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(g.env.stopless!.list("g-1")).toEqual([]);

            g.d.placePositionStop.mockResolvedValue({ kind: "sent", previous: new Decimal(42500) });
            await g.pass(4_000);
            expect(g.d.placePositionStop.mock.calls[1][0].restorePassed).toBe(true);
            expect(await g.opens()).toBe(true);
        });

        it("opens nothing beside a closer one it has no mark price for, and leaves the resting orders", async () => {
            const g = await resting();
            g.plans["pos-1"] = planAt(39500);
            g.setMark(null);

            await g.check();
            expect(await g.opens()).toBe(false);
            expect(g.d.cancelOrders).not.toHaveBeenCalled();

            g.setMark(42000);
            await g.pass(5_000);
            await g.pass();
            expect(await g.opens()).toBe(true);
            expect(g.d.placePositionStop).not.toHaveBeenCalled();
        });

        it.each([
            ["long", 38000, 39500, 39000, 40000],
            ["short", 46000, 44500, 45000, 44000],
        ] as const)("lets the closer of the two hold when the grid's own moves on a %s", async (side, start, theirs, short, past) => {
            let own = new Decimal(start);
            const g = await resting({
                grid: live({ side, stop_out: [] }),
                positions: [sides[side].position],
                rangeStops: () => ({ stop: own }),
            });
            g.plans[sides[side].position.positionId] = planAt(theirs);
            await g.check();

            own = new Decimal(short);
            await g.pass();
            expect(g.d.placePositionStop).not.toHaveBeenCalled();

            own = new Decimal(past);
            await g.pass();
            expect(g.d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(g.d.placePositionStop.mock.calls[0][0].price).toEqual(new Decimal(past));
        });

        it("says why it opens nothing when the plan cannot be read, and tries again within seconds", async () => {
            const g = await resting();
            g.d.placePositionStop.mockResolvedValue({ kind: "unread" });
            await g.check();
            await g.pass();
            await g.pass(1_000);

            expect(g.d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(await g.opens()).toBe(false);
            expect(g.env.stopNotices!("g-1")).toEqual([{ kind: "unread", side: "long" }]);
            // Longer than the wait for a missing stop: one may rest, so none is reported missing.
            await g.pass(11_000);
            await g.pass(11_000);
            expect(g.env.stopless!.list("g-1")).toEqual([]);

            g.d.placePositionStop.mockResolvedValue({ kind: "sent" });
            await g.pass(5_000);
            expect(await g.opens()).toBe(true);
        });

        it("holds back beside a plan the check could not tell apart; a failed read proves nothing", async () => {
            const g = await resting();
            g.plans["pos-1"] = new Error("down");
            await g.check();
            expect(await g.opens()).toBe(true);

            g.plans["pos-1"] = new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.PLAN_AMBIGUOUS);
            await g.check();
            expect(await g.opens()).toBe(false);
            expect(g.d.placePositionStop).not.toHaveBeenCalled();
            expect(g.env.stopNotices!("g-1")).toEqual([{ kind: "unread", side: "long" }]);
        });

        it("asks for an unread stop only on a position this session's own fills opened", async () => {
            const firstOf = async (fills: LiveSlotFill[], qty = "0.01") => {
                const d = deps();
                d.fills.push(...fills);
                d.positions.push({ ...longPosition, qty });
                createLiveGridEnvironment(baseEnv(), d.value).fills();
                await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalled());
                return d.placePositionStop.mock.calls[0][0].first;
            };

            expect(await firstOf([openFill()])).toBe(true);
            // Found after a reload, larger than what was filled, or filled before the restart.
            expect(await firstOf([])).toBe(false);
            expect(await firstOf([openFill()], "0.05")).toBe(false);
            expect(await firstOf([openFill({ delivered: true })])).toBe(false);
        });

        it("treats a position opened after the replayed one closed as new", async () => {
            const d = deps();
            const env = createLiveGridEnvironment(baseEnv(), d.value);
            const pass = async () => {
                env.fills();
                await new Promise((resolve) => setTimeout(resolve, 0));
            };
            d.fills.push(openFill({ delivered: true }));
            d.positions.push(longPosition);
            await pass();
            d.positions.length = 0;
            d.fills.push(openFill({ leg: "close", orderId: "o-2", side: "SELL", price: new Decimal(42000), at: 2000 }));
            await pass();
            d.fills.push(openFill({ slotIndex: 1, orderId: "o-3", at: 3000 }));
            d.positions.push({ ...longPosition, positionId: "pos-2" });
            await pass();

            expect(d.placePositionStop.mock.calls.map(([stop]) => [stop.positionId, stop.first])).toEqual([
                ["pos-1", false],
                ["pos-2", true],
            ]);
        });

        it("says so when a position from before the restart was found without its stop", async () => {
            const d = deps();
            d.fills.push(openFill({ delivered: true }));
            d.positions.push(longPosition);
            const env = createLiveGridEnvironment(baseEnv(), d.value);
            env.fills();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(env.stopNotices!("g-1")).toEqual([
                { kind: "changed", side: "long", from: null, to: new Decimal(38000) },
            ]);
        });

        it("asks to check the take-profit after an unread first stop until one is seen resting", async () => {
            const g = await resting();
            g.d.placePositionStop.mockResolvedValue({ kind: "sent", takeProfitMayBeLost: true });
            g.d.positions.splice(0, 1, { ...longPosition, positionId: "pos-2" });
            g.plans["pos-2"] = planAt(38000);
            const lost = { kind: "take-profit-lost", side: "long" };
            await g.pass();
            expect(g.env.stopNotices!("g-1")).toContainEqual(lost);
            await g.pass(5_000);
            expect(g.env.stopNotices!("g-1")).toContainEqual(lost);

            g.plans["pos-2"] = {
                ...planAt(38000),
                takeProfit: { price: new Decimal(46000), stopType: "MARK_PRICE" },
            };
            await g.check();
            expect(g.env.stopNotices!("g-1")).not.toContainEqual(lost);
        });

        it("looks for the take-profit within seconds of an unread first stop", async () => {
            const g = await resting();
            g.d.placePositionStop.mockResolvedValue({ kind: "sent", takeProfitMayBeLost: true });
            g.d.positions.splice(0, 1, { ...longPosition, positionId: "pos-2" });
            g.plans["pos-2"] = {
                ...planAt(38000),
                takeProfit: { price: new Decimal(46000), stopType: "MARK_PRICE" },
            };
            await g.pass();
            await g.pass(5_000);

            expect(g.env.stopNotices!("g-1").map((n) => n.kind)).not.toContain("take-profit-lost");
        });

        it("retries a refused stop on every pass at first, then every few seconds", async () => {
            const g = await resting();
            g.d.placePositionStop.mockRejectedValue(new Error("refused"));
            await g.check();
            const triedAt: number[] = [];
            for (let second = 1; second <= 16; second++) {
                const before = g.d.placePositionStop.mock.calls.length;
                await g.pass(1_000);
                if (g.d.placePositionStop.mock.calls.length > before) triedAt.push(second);
            }

            expect(triedAt).toEqual([1, 2, 3, 4, 5, 6, 11, 16]);
        });

        it("still awaits the first stop of a position that took the side while the last one's was on its way", async () => {
            const g = await resting();
            g.d.positions.splice(0, 1, { ...longPosition, positionId: "pos-2" });
            g.d.fills.push(openFill({ slotIndex: 2, orderId: "o-5" }));
            g.d.placePositionStop.mockImplementationOnce(async () => {
                g.d.positions.splice(0, 1, { ...longPosition, positionId: "pos-3" });
                return { kind: "sent" };
            });
            await g.pass();
            expect(await g.opens()).toBe(false);
            await g.pass();

            expect(g.d.placePositionStop.mock.calls.map(([stop]) => [stop.positionId, stop.first])).toEqual([
                ["pos-2", true],
                ["pos-3", true],
            ]);
        });

        it("starts a later run without what it knew of the last one's stop", async () => {
            let status = "active";
            const d = deps({ records: () => ({ "g-1": { status, liveAccountId: "acc-1" } }) as never });
            d.positions.push(longPosition);
            d.placePositionStop.mockResolvedValue({ kind: "unread" });
            const env = createLiveGridEnvironment(baseEnv(), d.value);
            env.fills();
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(env.stopNotices!("g-1")).toEqual([{ kind: "unread", side: "long" }]);

            status = "stopped";
            env.fills();
            expect(env.stopNotices!("g-1")).toEqual([]);
        });
    });

    describe("review #6 — a venue stop that vanished is noticed", () => {
        async function protectedGrid(readPositionStops: LiveEnvironmentDeps["readPositionStops"]) {
            let clock = 1000;
            const d = deps({ readPositionStops });
            d.positions.push(longPosition);
            const env = createLiveGridEnvironment({ ...baseEnv(), now: () => clock }, d.value);
            env.fills();
            await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
            await new Promise((resolve) => setTimeout(resolve, 0));
            return { d, env, advance: (ms: number) => (clock += ms) };
        }
        const opening = {
            symbol: "BTCUSDT",
            gridSide: "long" as const,
            leg: "open" as const,
            price: new Decimal(40000),
            qty: new Decimal("0.01"),
            clientId: "grid:g-1:s4:open",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
        };

        it("checks again after a check the venue never answered", async () => {
            const read = vi.fn(() => new Promise<PositionStopPlan>(() => undefined));
            const { env, advance } = await protectedGrid(read);
            vi.useFakeTimers();
            try {
                advance(31_000);
                env.fills();
                await vi.advanceTimersByTimeAsync(11_000);
                advance(31_000);
                env.fills();

                expect(read).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });

        it("halts openings and puts the stop back when the venue no longer holds it", async () => {
            const read = vi.fn(async () => planAt());
            const { d, env, advance } = await protectedGrid(read);

            advance(60_000);
            env.fills();
            await vi.waitFor(() => expect(read).toHaveBeenCalledWith("BTCUSDT", "pos-1"));
            await new Promise((resolve) => setTimeout(resolve, 0));

            await expect(env.placeGridOrder(opening as never)).rejects.toThrow(VENUE_STOP_MISSING);
            env.fills();
            await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(2));
        });

        it("puts a stop back that was moved further away than the grid's", async () => {
            const read = vi.fn(async () => planAt(37000));
            const { d, env, advance } = await protectedGrid(read);

            advance(60_000);
            env.fills();
            await vi.waitFor(() => expect(read).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 0));

            await expect(env.placeGridOrder(opening as never)).rejects.toThrow(VENUE_STOP_MISSING);
            env.fills();
            await vi.waitFor(() =>
                expect(d.placePositionStop).toHaveBeenLastCalledWith(
                    expect.objectContaining({ price: new Decimal(38000) }),
                ),
            );
            expect(d.placePositionStop).toHaveBeenCalledTimes(2);
        });

        it("puts the stop at the symbol's tick, toward the position, and reads its echo as held (review 2 N13)", async () => {
            // A relative range resolves to a price finer than the venue's tick;
            // the venue keeps it at its tick, and an exact comparison with the
            // unrounded price read every check as a vanished stop.
            let clock = 1000;
            const read = vi.fn(async () => planAt("38000.1"));
            const d = deps({
                grids: () => [live({ stop_out: [] })],
                rangeStops: () => ({ stop: new Decimal("38000.04") }),
                readPositionStops: read,
            });
            d.positions.push(longPosition);
            const env = createLiveGridEnvironment({ ...baseEnv(), now: () => clock }, d.value);
            env.fills();
            await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
            await new Promise((resolve) => setTimeout(resolve, 0));

            // Long: up to the next tick, so the stop never sits further from the entry.
            expect(d.placePositionStop.mock.calls[0][0].price.toString()).toBe("38000.1");
            clock += 60_000;
            env.fills();
            await vi.waitFor(() => expect(read).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 0));
            env.fills();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(d.placePositionStop).toHaveBeenCalledTimes(1);
            expect(d.cancelOrders).not.toHaveBeenCalled();
        });

        it("leaves a grid alone whose stop the venue still holds at its price", async () => {
            const read = vi.fn(async () => planAt(38000));
            const { d, env, advance } = await protectedGrid(read);

            advance(60_000);
            env.fills();
            await vi.waitFor(() => expect(read).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 0));

            await expect(env.placeGridOrder(opening as never)).resolves.toBeDefined();
            expect(d.placePositionStop).toHaveBeenCalledTimes(1);
        });

        it("does not read the venue's stops on every pass", async () => {
            const read = vi.fn(async () => [new Decimal(38000)]);
            const { env, advance } = await protectedGrid(read);

            env.fills();
            env.fills();
            advance(1_000);
            env.fills();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(read).not.toHaveBeenCalled();
        });

        it("halts nothing when the stops cannot be read: unread is not gone", async () => {
            const read = vi.fn(async () => {
                throw new Error("venue down");
            });
            const { env, advance } = await protectedGrid(read);

            advance(60_000);
            env.fills();
            await vi.waitFor(() => expect(read).toHaveBeenCalled());
            await new Promise((resolve) => setTimeout(resolve, 0));

            await expect(env.placeGridOrder(opening as never)).resolves.toBeDefined();
        });
    });

    it("places nothing while a venue read is owed, and starts that read (H4)", async () => {
        const reconcile = vi.fn(async () => false);
        const d = deps({ reconcile });
        d.value.venue.needsReconcile = () => true;
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        const order = {
            symbol: "BTCUSDT",
            gridSide: "long" as const,
            leg: "open" as const,
            price: new Decimal(40000),
            qty: new Decimal("0.01"),
            clientId: "grid:g-1:s4:open",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
        };

        env.fills();

        expect(reconcile).toHaveBeenCalledTimes(1);
        // A stale book may already hold this slot's order, or its close.
        await expect(env.placeGridOrder(order)).rejects.toThrow("reconcile-pending");
        await expect(
            env.placeGridOrder({ ...order, leg: "close", clientId: "grid:g-1:s0:close" }),
        ).rejects.toThrow("reconcile-pending");
    });

    it("sends every grid placement through the venue throttle (H4)", async () => {
        const place = vi.fn(<T,>(run: () => Promise<T>) => run());
        const d = deps({ throttle: { place } });
        const base = baseEnv();
        const env = createLiveGridEnvironment(base, d.value);

        await env.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "long",
            leg: "open",
            price: new Decimal(40000),
            qty: new Decimal("0.01"),
            clientId: "grid:g-1:s4:open",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
        });

        expect(place).toHaveBeenCalledTimes(1);
        expect(base.placeGridOrder).toHaveBeenCalledTimes(1);
    });

    it("sends no opening to an account switched to while it waited in the throttle (BUG-1057)", async () => {
        let account = "acc-1";
        const place = vi.fn(<T,>(run: () => Promise<T>) => {
            account = "acc-2";
            return run();
        });
        const d = deps({ throttle: { place }, accountId: () => account });
        const base = baseEnv();
        const env = createLiveGridEnvironment(base, d.value);

        await expect(
            env.placeGridOrder({
                symbol: "BTCUSDT",
                gridSide: "long",
                leg: "open",
                price: new Decimal(40000),
                qty: new Decimal("0.01"),
                clientId: "grid:g-1:s4:open",
                attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
            }),
        ).rejects.toThrow();

        expect(place).toHaveBeenCalledTimes(1);
        expect(base.placeGridOrder).not.toHaveBeenCalled();
    });

    it("sends a grid's cancels and closes through the same throttle as its placements (BUG-0901)", async () => {
        const place = vi.fn(<T,>(run: () => Promise<T>) => run());
        const d = deps({ throttle: { place } });
        d.orders.push({
            orderId: "o-1",
            clientId: "grid:g-1:s0:open",
            symbol: "BTCUSDT",
            side: "BUY",
            tradeSide: "OPEN",
            qty: "0.01",
            status: "NEW",
        });
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" });
        const base = baseEnv();
        const env = createLiveGridEnvironment(base, d.value);

        env.cancelOrdersOwnedBy("g-1");
        await env.settleCancels?.("g-1");
        expect(place).toHaveBeenCalledTimes(1);
        expect(d.cancelOrders).toHaveBeenCalledTimes(1);

        await env.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            amount: new Decimal("0.01"),
            origin: "bot",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
            clientId: "grid:g-1:s-1:close",
        });
        expect(place).toHaveBeenCalledTimes(2);
        expect(base.closePosition).toHaveBeenCalledTimes(1);
    });

    it("halts the grid's openings while the venue refuses its stop, and retries it (H6)", async () => {
        const d = deps();
        d.placePositionStop.mockRejectedValueOnce(new Error("refused"));
        d.orders.push({
            orderId: "o-7",
            clientId: "grid:g-1:s3:open",
            symbol: "BTCUSDT",
            side: "BUY",
            tradeSide: "OPEN",
            qty: "0.01",
            status: "NEW",
        });
        d.fills.push(openFill());
        d.positions.push(longPosition);
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        const opening = {
            symbol: "BTCUSDT",
            gridSide: "long" as const,
            leg: "open" as const,
            price: new Decimal(40000),
            qty: new Decimal("0.01"),
            clientId: "grid:g-1:s4:open",
            attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
        };

        env.fills();
        await vi.waitFor(() =>
            expect(d.cancelOrders).toHaveBeenCalledWith([
                { orderId: "o-7", clientId: "grid:g-1:s3:open", symbol: "BTCUSDT", botId: "g-1" },
            ]),
        );
        await expect(env.placeGridOrder(opening)).rejects.toThrow("venue-stop-missing");
        // A closing leg still goes out: it only shrinks the unprotected position.
        await env.placeGridOrder({ ...opening, leg: "close", clientId: "grid:g-1:s0:close" });

        // The next read retries the stop; once it holds, openings go out again.
        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await expect(env.placeGridOrder(opening)).resolves.toEqual({ clientId: "c", result: { orderId: "o-new" } });
    });

    it("journals a close as a closed entry with its opening price", () => {
        const d = deps();
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        d.fills.push(openFill());
        env.fills();
        d.fills.push(
            openFill({
                leg: "close",
                orderId: "o-2",
                price: new Decimal("42000"),
                at: 2000,
            }),
        );
        env.fills();

        const close = d.journalEntries[1];
        expect(close.status).toBe("Won");
        expect(close.entryPrice.toString()).toBe("41000");
        expect(close.exitPrice?.toString()).toBe("42000");
        expect(close.exitOrigin).toBe("bot");
        expect(close.isPaper).toBe(false);
    });
});

describe("BUG-0900 — a position the venue reduced without a fill of the grid's own", () => {
    const pos = (qty: string): LiveBookPosition => ({
        symbol: "BTCUSDT",
        side: "long",
        qty,
        positionId: "pos-1",
        entryPrice: "41000",
    });

    function setup() {
        let now = 1000;
        const base = { ...baseEnv(), now: () => now } as GridRuntimeEnvironment;
        const onPositionReduced = vi.fn();
        const d = deps({ onPositionReduced });
        d.positions.push(pos("0.05"));
        const env = createLiveGridEnvironment(base, d.value);
        env.fills();
        return { d, env, onPositionReduced, advance: (ms: number) => (now += ms) };
    }

    it("halts the grid once the shortfall has stood for the debounce, and opens nothing meanwhile", async () => {
        const { d, env, onPositionReduced, advance } = setup();

        // ADL or a tiered reduction: 0.02 gone, no close of the grid's own booked.
        d.positions.splice(0, 1, pos("0.03"));
        env.fills();
        expect(onPositionReduced).not.toHaveBeenCalled();

        advance(20_000);
        env.fills();
        expect(onPositionReduced).toHaveBeenCalledWith("g-1");
        await expect(env.placeGridOrder(anOpening)).rejects.toThrow(VENUE_POSITION_REDUCED);
    });

    it("does not read the grid's own close as a reduction, even when the venue shows it first", () => {
        const { d, env, onPositionReduced, advance } = setup();

        d.positions.splice(0, 1, pos("0.03"));
        env.fills();
        d.fills.push({
            gridId: "g-1",
            slotIndex: 0,
            leg: "close",
            side: "SELL",
            orderId: "o-2",
            qty: new Decimal("0.02"),
            price: new Decimal("42000"),
            at: 3000,
        });
        env.fills();
        advance(20_000);
        env.fills();

        expect(onPositionReduced).not.toHaveBeenCalled();
    });

    it("counts a replayed close of its own once (BUG-1083)", async () => {
        const { d, env, onPositionReduced, advance } = setup();
        const close = {
            gridId: "g-1",
            slotIndex: 0,
            leg: "close" as const,
            side: "SELL" as const,
            orderId: "o-2",
            qty: new Decimal("0.01"),
            price: new Decimal("42000"),
            at: 3000,
        };
        // The journal takes neither try, so the venue hands the fill out again.
        d.value.journal.addEntry = () => false;
        d.value.journal.persist = () => false;
        d.fills.push(close);
        env.fills();
        d.fills.push(close);
        env.fills();

        // 0.01 is the grid's own close, the other 0.01 the venue took.
        d.positions.splice(0, 1, pos("0.03"));
        env.fills();
        advance(20_000);
        env.fills();

        expect(onPositionReduced).toHaveBeenCalledWith("g-1");
    });

    it("lets a lagging read recover: the position shown whole again clears the suspicion", () => {
        const { d, env, onPositionReduced, advance } = setup();

        d.positions.splice(0, 1, pos("0.03"));
        env.fills();
        d.positions.splice(0, 1, pos("0.05"));
        env.fills();
        advance(20_000);
        env.fills();

        expect(onPositionReduced).not.toHaveBeenCalled();
    });
});

describe("FEAT-0879 review #5 — a position the venue closed on its own", () => {
    const pos = (over: Partial<LiveBookPosition> = {}): LiveBookPosition => ({
        symbol: "BTCUSDT",
        side: "long",
        qty: "0.01",
        positionId: "pos-1",
        entryPrice: "41000",
        ...over,
    });
    const trade = (over: Partial<VenueTrade> & { q?: string; p?: string; f?: string } = {}): VenueTrade => {
        const { q, p, f, ...rest } = over;
        return {
            tradeId: "t-1",
            orderId: "o-1",
            side: "BUY",
            qty: new Decimal(q ?? "0.01"),
            price: new Decimal(p ?? "41000"),
            fee: new Decimal(f ?? "0.2"),
            at: 5000,
            ...rest,
        };
    };
    const opened = trade({ tradeId: "t-1", clientId: "grid:g-1:s0:open" });
    // The venue's own stop names no order of Cachy's.
    const venueStop = trade({ tradeId: "t-2", orderId: "o-stop", side: "SELL", p: "38000", f: "0.19", at: 9000 });

    function setup(trades: () => Promise<readonly VenueTrade[]>, over: Partial<LiveEnvironmentDeps> = {}) {
        const readPositionTrades = vi.fn(trades);
        const onExternalExit = vi.fn();
        const d = deps({ readPositionTrades, onExternalExit, ...over });
        return { d, readPositionTrades, onExternalExit };
    }

    it("journals the venue stop's exit at its own price and stops the run", async () => {
        const { d, readPositionTrades, onExternalExit } = setup(async () => [opened, venueStop]);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();

        d.positions.splice(0);
        env.fills();

        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
        expect(readPositionTrades).toHaveBeenCalledWith("pos-1", "long");
        const exit = d.journalEntries.find((entry) => entry.id === "live:exit:pos-1");
        expect(exit?.tradeType).toBe("long");
        expect(exit?.status).toBe("Lost");
        expect(exit?.exitPrice?.toString()).toBe("38000");
        // 0.01 × (38000 − 41000) less the stop's fee and the opening's.
        expect(exit?.totalNetProfit.toString()).toBe("-30.39");
    });

    it("does not settle the venue's exit before the journal holds it (BUG-1083)", async () => {
        let now = 1000;
        let stores = false;
        const base = { ...baseEnv(), now: () => now } as GridRuntimeEnvironment;
        const { d, onExternalExit, readPositionTrades } = setup(async () => [opened, venueStop]);
        const add = d.value.journal.addEntry;
        let takes = false;
        d.value.journal.addEntry = (entry) => takes && add(entry);
        d.value.journal.persist = () => stores;
        d.positions.push(pos());
        const env = createLiveGridEnvironment(base, d.value);
        env.fills();
        d.positions.splice(0);
        env.fills();
        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(onExternalExit).not.toHaveBeenCalled();

        // Taken into memory, not yet on the device: still not settled.
        takes = true;
        now += 60_000;
        env.fills();
        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledTimes(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(onExternalExit).not.toHaveBeenCalled();

        stores = true;
        now += 60_000;
        env.fills();
        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
        expect(d.journalEntries.some((entry) => entry.id === "live:exit:pos-1")).toBe(true);
    });

    it("opens nothing after the venue's exit until the run has stopped, and asks again", async () => {
        let now = 1000;
        let status = "active";
        const base = { ...baseEnv(), now: () => now } as GridRuntimeEnvironment;
        const { d, onExternalExit } = setup(async () => [opened, venueStop], {
            records: () => ({ "g-1": { status, liveAccountId: "acc-1" } }) as never,
        });
        d.positions.push(pos());
        const env = createLiveGridEnvironment(base, d.value);
        env.fills();
        d.positions.splice(0);
        env.fills();
        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledTimes(1));

        // The stop did not land: the grid still runs and must not lay its ladder again.
        await expect(
            env.placeGridOrder(anOpening),
        ).rejects.toThrow(VENUE_EXIT_UNEXPLAINED);
        now += 10_000;
        env.fills();
        expect(onExternalExit).toHaveBeenCalledTimes(2);

        status = "stopped";
        env.fills();
        await expect(
            env.placeGridOrder(anOpening),
        ).resolves.toBeDefined();
    });

    it("keeps laying the ladder when the grid's own close emptied the position, and still checks", async () => {
        const ownClose = trade({ tradeId: "t-2", side: "SELL", clientId: "grid:g-1:s0:close", p: "42000" });
        const { d, readPositionTrades } = setup(async () => [opened, ownClose]);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();

        d.positions.splice(0);
        d.fills.push({
            gridId: "g-1",
            slotIndex: 0,
            leg: "close",
            side: "SELL",
            orderId: "o-2",
            qty: new Decimal("0.01"),
            price: new Decimal("42000"),
            at: 3000,
        });
        env.fills();

        await expect(
            env.placeGridOrder(anOpening),
        ).resolves.toBeDefined();
        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledWith("pos-1", "long"));
    });

    it("reads the old position's exit when a new one took its side in the same read (N4)", async () => {
        const { d, readPositionTrades, onExternalExit } = setup(async () => [opened, venueStop]);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();

        // The stop closed pos-1 and a resting opening filled right after: one read shows pos-2.
        d.positions.splice(0, 1, pos({ positionId: "pos-2" }));
        env.fills();

        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
        expect(readPositionTrades).toHaveBeenCalledWith("pos-1", "long");
    });

    it("counts no earlier position's closes towards a new one of the same size (N5)", async () => {
        const pending = new Promise<readonly VenueTrade[]>(() => undefined);
        const { d } = setup(() => pending);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        // pos-1 closed by the grid itself, pos-2 of the same size already open.
        d.positions.splice(0, 1, pos({ positionId: "pos-2" }));
        d.fills.push({
            gridId: "g-1",
            slotIndex: 0,
            leg: "close",
            side: "SELL",
            orderId: "o-2",
            qty: new Decimal("0.01"),
            price: new Decimal("42000"),
            at: 3000,
        });
        env.fills();
        await expect(
            env.placeGridOrder(anOpening),
        ).resolves.toBeDefined();

        // pos-2 goes with no close of the grid's: nothing explains it.
        d.positions.splice(0);
        env.fills();

        await expect(
            env.placeGridOrder(anOpening),
        ).rejects.toThrow(VENUE_EXIT_UNEXPLAINED);
    });

    it("adopts no position from a book the venue still owes a read (N6)", () => {
        let owed = true;
        const { d, readPositionTrades } = setup(async () => [opened, venueStop]);
        d.value.venue = { ...d.value.venue, needsReconcile: () => owed };
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();

        owed = false;
        d.positions.splice(0);
        env.fills();

        expect(readPositionTrades).not.toHaveBeenCalled();
    });

    it("places no venue stop on a position from a book still owed a read (N6)", async () => {
        let owed = true;
        const { d } = setup(async () => []);
        d.value.venue = { ...d.value.venue, needsReconcile: () => owed };
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(d.placePositionStop).not.toHaveBeenCalled();

        owed = false;
        env.fills();
        await vi.waitFor(() => expect(d.placePositionStop).toHaveBeenCalledTimes(1));
    });

    it("lets a new run open once the old one stopped with a side still awaiting its stop (N14)", async () => {
        let status = "active";
        const { d } = setup(async () => [], {
            records: () => ({ "g-1": { status, liveAccountId: "acc-1" } }) as never,
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        // An opening filled; its position never showed before the run stopped.
        d.fills.push({
            gridId: "g-1",
            slotIndex: 0,
            leg: "open",
            side: "BUY",
            orderId: "o-1",
            qty: new Decimal("0.01"),
            price: new Decimal("41000"),
            at: 2000,
        });
        env.fills();
        await expect(
            env.placeGridOrder(anOpening),
        ).rejects.toThrow(VENUE_STOP_MISSING);

        status = "stopped";
        env.fills();
        status = "active";
        env.fills();

        await expect(
            env.placeGridOrder(anOpening),
        ).resolves.toBeDefined();
    });

    it("books nothing when the grid's own close emptied the position", async () => {
        const ownClose = trade({ tradeId: "t-2", side: "SELL", clientId: "grid:g-1:s0:close", p: "42000" });
        const { d, readPositionTrades, onExternalExit } = setup(async () => [opened, ownClose]);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        d.positions.splice(0);

        env.fills();
        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledTimes(1));
        await Promise.resolve();
        env.fills();

        expect(readPositionTrades).toHaveBeenCalledTimes(1);
        expect(onExternalExit).not.toHaveBeenCalled();
        expect(d.journalEntries).toEqual([]);
    });

    it("opens nothing while the trades do not yet explain the empty position, and asks again", async () => {
        let now = 1000;
        const base = { ...baseEnv(), now: () => now } as GridRuntimeEnvironment;
        let trades: VenueTrade[] = [opened];
        const { d, readPositionTrades, onExternalExit } = setup(async () => trades);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(base, d.value);
        env.fills();
        d.positions.splice(0);
        env.fills();
        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledTimes(1));

        await expect(
            env.placeGridOrder(anOpening),
        ).rejects.toThrow(VENUE_EXIT_UNEXPLAINED);

        trades = [opened, venueStop];
        now += 10_000;
        env.fills();

        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
        expect(readPositionTrades).toHaveBeenCalledTimes(2);
    });

    it("books no exit while the listed closes cover only part of the position", async () => {
        // The trade list lags: the stop's first part is listed, its rest not yet.
        const partOfStop = trade({ tradeId: "t-2", orderId: "o-stop", side: "SELL", q: "0.004", p: "38000" });
        const { d, readPositionTrades, onExternalExit } = setup(async () => [opened, partOfStop]);
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        d.positions.splice(0);

        env.fills();
        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledTimes(1));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(onExternalExit).not.toHaveBeenCalled();
        expect(d.journalEntries).toEqual([]);
        await expect(
            env.placeGridOrder(anOpening),
        ).rejects.toThrow(VENUE_EXIT_UNEXPLAINED);
    });

    it("finds an exit that happened while the app was closed, from the stored slot", async () => {
        const { d, readPositionTrades, onExternalExit } = setup(async () => [opened, venueStop], {
            openings: {
                read: () => ({
                    "g-1:0": { direction: "long", price: "41000", qty: "0.01", at: 1, fee: "0.2", positionId: "pos-1" },
                }),
                write: vi.fn(),
            },
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();

        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
        expect(readPositionTrades).toHaveBeenCalledWith("pos-1", "long");
    });

    it("finds it from the record a journalled opening really stores: rows and position (review 3 R4)", async () => {
        const { d, onExternalExit } = setup(async () => [opened, venueStop], {
            openings: {
                read: () => ({
                    "g-1:0": { direction: "long", price: "41000", qty: "0.01", at: 1, journalIds: ["live:o-1:0.01"], positionId: "pos-1" },
                }),
                write: vi.fn(),
            },
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        env.fills();

        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalledWith("g-1"));
        expect(d.complete).toHaveBeenCalledWith("live:o-1:0.01");
    });

    it("stores the venue position beside each open slot, so a reload can find it", () => {
        const write = vi.fn();
        const { d } = setup(async () => [], { openings: { read: () => ({}), write } });
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push({ gridId: "g-1", slotIndex: 0, leg: "open", side: "BUY", orderId: "o-1", qty: new Decimal("0.01"), price: new Decimal("41000"), at: 2000 });

        env.fills();

        expect(write.mock.calls.at(-1)?.[0]["g-1:0"]).toMatchObject({ positionId: "pos-1" });
    });

    it("takes an unread book for no position, not for a closed one", () => {
        const { d, readPositionTrades } = setup(async () => [opened, venueStop]);
        let owed = false;
        d.value.venue = { ...d.value.venue, needsReconcile: () => owed };
        d.positions.push(pos());
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        env.fills();
        owed = true;
        d.positions.splice(0);

        env.fills();

        expect(readPositionTrades).not.toHaveBeenCalled();
    });
});

describe("FEAT-0879 review 2 N7 — an opening's journal row closes with its slot", () => {
    const fill = (over: Partial<LiveSlotFill> = {}): LiveSlotFill => ({
        gridId: "g-1",
        slotIndex: 0,
        leg: "open",
        side: "BUY",
        orderId: "o-1",
        qty: new Decimal("0.01"),
        price: new Decimal("41000"),
        at: 2000,
        ...over,
    });

    it("closes the opening row when the slot's close is booked", () => {
        const d = deps();
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(fill());
        env.fills();
        const openId = String(d.journalEntries[0].id);
        expect(d.complete).not.toHaveBeenCalled();

        d.fills.push(fill({ leg: "close", side: "SELL", orderId: "o-2", price: new Decimal("42000"), at: 3000 }));
        env.fills();

        expect(d.complete.mock.calls).toEqual([[openId]]);
    });

    it("closes the opening rows of a side the venue closed out", async () => {
        const opened = {
            tradeId: "t-1",
            orderId: "o-1",
            clientId: "grid:g-1:s0:open",
            side: "BUY" as const,
            qty: new Decimal("0.01"),
            price: new Decimal("41000"),
            fee: new Decimal("0.2"),
            at: 2000,
        };
        const stop = { ...opened, tradeId: "t-2", orderId: "o-stop", clientId: undefined, side: "SELL" as const, price: new Decimal("38000") };
        const onExternalExit = vi.fn();
        const d = deps({ readPositionTrades: async () => [opened, stop], onExternalExit });
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(fill());
        env.fills();
        const openId = String(d.journalEntries[0].id);

        d.positions.splice(0);
        env.fills();

        await vi.waitFor(() => expect(onExternalExit).toHaveBeenCalled());
        expect(d.complete).toHaveBeenCalledWith(openId);
    });

    it("closes the opening rows of the side a stop-out closes", async () => {
        const d = deps();
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(fill());
        env.fills();
        const openId = String(d.journalEntries[0].id);

        await env.closePosition({
            symbol: "BTCUSDT",
            positionId: "pos-1",
            clientId: "grid:g-1:s-1:close",
        } as never);

        expect(d.complete).toHaveBeenCalledWith(openId);
    });

    it("keeps the row ids of a stop-out until the journal holds the close (BUG-1083)", async () => {
        const d = deps();
        d.value.journal.persist = () => false;
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice: "41000" });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.fills.push(fill());
        env.fills();
        const openId = String(d.journalEntries[0].id);
        const stopOut = (clientId: string) =>
            env.closePosition({ symbol: "BTCUSDT", positionId: "pos-1", clientId } as never);

        await stopOut("grid:g-1:s-1:close");
        d.complete.mockClear();
        await stopOut("grid:g-1:s-1:close");

        expect(d.complete).toHaveBeenCalledWith(openId);
    });

    it("closes a row opened before a reload", () => {
        const d = deps({
            openings: {
                read: () => ({
                    "g-1:0": { direction: "long", price: "41000", qty: "0.01", at: 1, journalIds: ["live:o-1:0.01"] },
                }),
                write: vi.fn(),
            },
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        d.fills.push(fill({ leg: "close", side: "SELL", orderId: "o-2", price: new Decimal("42000"), at: 3000 }));
        env.fills();

        expect(d.complete).toHaveBeenCalledWith("live:o-1:0.01");
    });
});

describe("FEAT-0879 review 3 R1/R10 — what a placement's answer does to the book", () => {
    const opening = {
        symbol: "BTCUSDT",
        gridSide: "short" as const,
        leg: "open" as const,
        price: new Decimal(43000),
        qty: new Decimal("0.01"),
        clientId: "grid:g-1:s3:open",
        attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
    };

    it("lists the accepted order at once, so the next pass does not place it again", async () => {
        const notePlaced = vi.fn();
        const d = deps();
        d.value.venue.notePlaced = notePlaced;
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        await env.placeGridOrder(opening);

        expect(notePlaced).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "o-new",
                clientId: "grid:g-1:s3:open",
                symbol: "BTCUSDT",
                side: "SELL",
                tradeSide: "OPEN",
                status: "NEW",
                filledQty: "0",
            }),
        );
    });

    it("records a placed close leg with tradeSide=CLOSE and reduceOnly=false (BUG-0971)", async () => {
        const notePlaced = vi.fn();
        const d = deps();
        d.value.venue.notePlaced = notePlaced;
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        await env.placeGridOrder({
            ...opening,
            leg: "close",
            clientId: "grid:g-1:s3:close",
            positionId: "pos-1",
            positionAmount: new Decimal("0.01"),
        });

        expect(notePlaced).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "o-new",
                clientId: "grid:g-1:s3:close",
                symbol: "BTCUSDT",
                side: "SELL",
                tradeSide: "CLOSE",
                reduceOnly: false,
                status: "NEW",
                filledQty: "0",
            }),
        );
    });

    it("owes a venue read after a refused or unanswered placement (ADR-0031 decision 8)", async () => {
        const onPlacementFailed = vi.fn();
        const d = deps({ onPlacementFailed });
        const base = { ...baseEnv(), placeGridOrder: vi.fn(async () => { throw new Error("429"); }) };
        const env = createLiveGridEnvironment(base, d.value);

        await expect(env.placeGridOrder(opening)).rejects.toThrow("429");

        expect(onPlacementFailed).toHaveBeenCalledTimes(1);
    });

    it("owes a read when the answer names no order id: the order may rest unseen", async () => {
        const onPlacementFailed = vi.fn();
        const d = deps({ onPlacementFailed });
        const base = { ...baseEnv(), placeGridOrder: vi.fn(async () => ({ clientId: "c", result: {} })) };
        const env = createLiveGridEnvironment(base, d.value);

        await env.placeGridOrder(opening);

        expect(onPlacementFailed).toHaveBeenCalledTimes(1);
    });

    it("sends no queued close once the account switched (BUG-0910)", async () => {
        let account = "acc-1";
        const d = deps({
            accountId: () => account,
            throttle: {
                place: async (run) => {
                    account = "acc-2";
                    return run();
                },
            },
        });
        const base = baseEnv();
        const env = createLiveGridEnvironment(base, d.value);

        await expect(
            env.closePosition({
                symbol: "BTCUSDT",
                positionSide: "long",
                amount: new Decimal("0.01"),
                origin: "bot",
                attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "h" },
                clientId: "grid:g-1:s-1:close",
            }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(base.closePosition).not.toHaveBeenCalled();
    });

    it("owes nothing after the gate's own refusal: it never reached the venue", async () => {
        const onPlacementFailed = vi.fn();
        const d = deps({ onPlacementFailed });
        const refusal = new OrderRefusedError({ field: "mode", reason: "unsupported", messageKey: "x", values: {} });
        const base = { ...baseEnv(), placeGridOrder: vi.fn(async () => { throw refusal; }) };
        const env = createLiveGridEnvironment(base, d.value);

        await expect(env.placeGridOrder(opening)).rejects.toBe(refusal);

        expect(onPlacementFailed).not.toHaveBeenCalled();
    });
});

describe("BUG-0884 — nothing of one account is written under another", () => {
    const fill: LiveSlotFill = {
        gridId: "g-1",
        slotIndex: 0,
        leg: "open",
        side: "BUY",
        orderId: "o-1",
        qty: new Decimal("0.01"),
        cumulative: new Decimal("0.01"),
        price: new Decimal(41000),
        at: 1,
    };

    it("leaves the fill of a grid bound to another account queued and unjournalled", () => {
        let account = "acc-2";
        const d = deps({ accountId: () => account });
        d.fills.push(fill);
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.fills()).toEqual([]);
        expect(d.addEntry).not.toHaveBeenCalled();

        account = "acc-1";
        expect(env.fills()).toHaveLength(1);
        expect(d.journalEntries[0].accountId).toBe("acc-1");
    });

    it("asks only for the executing account's fills of a grid that names none", () => {
        const d = deps({ records: () => ({ "g-1": { status: "active" } }) });
        const drainFills = vi.fn((_gridId: string, _accountId?: string) => []);
        d.value.venue.drainFills = drainFills;

        createLiveGridEnvironment(baseEnv(), d.value).fills();

        expect(drainFills).toHaveBeenCalledWith("g-1", "acc-1");
    });

    it("does not list an order whose answer arrived under another account", async () => {
        let account = "acc-1";
        const d = deps({ accountId: () => account });
        const notePlaced = vi.fn();
        const markGap = vi.fn();
        d.value.venue.notePlaced = notePlaced;
        d.value.venue.markGap = markGap;
        const base = {
            ...baseEnv(),
            placeGridOrder: vi.fn(async () => {
                account = "acc-2";
                return { clientId: "c", result: { orderId: "o-new" } };
            }),
        };

        await createLiveGridEnvironment(base, d.value).placeGridOrder(anOpening);

        expect(notePlaced).not.toHaveBeenCalled();
        expect(markGap).toHaveBeenCalledTimes(1);
    });
});

describe("FEAT-0879 review 3 R5 — openings rest as maker orders (ADR-0031 decision 9)", () => {
    it("sends an opening POST_ONLY and leaves a close as the transport sends it", async () => {
        const place = vi.fn(async () => ({ clientId: "c", result: { orderId: "o-new" } }));
        const d = deps();
        const env = createLiveGridEnvironment({ ...baseEnv(), placeGridOrder: place }, d.value);

        await env.placeGridOrder(anOpening);
        await env.placeGridOrder({ ...anOpening, leg: "close", clientId: "grid:g-1:s4:close" });

        expect(place.mock.calls.map(([params]) => (params as { effect?: string }).effect)).toEqual(["POST_ONLY", undefined]);
    });
});

describe("FEAT-0879 review 3 R9 — a stop-out cancels from a current book", () => {
    const resting = (orderId: string, slot: number): LiveBookOrder => ({
        orderId,
        clientId: `grid:g-1:s${slot}:open`,
        symbol: "BTCUSDT",
        side: "BUY",
        tradeSide: "OPEN",
        qty: "0.01",
        price: "40000",
        status: "NEW",
    });

    function owedBook(read: (d: ReturnType<typeof deps>) => boolean) {
        let owed = false;
        const d = deps();
        d.value.venue = { ...d.value.venue, needsReconcile: () => owed };
        d.value.reconcile = vi.fn(async () => {
            const ok = read(d);
            if (ok) owed = false;
            return ok;
        });
        d.orders.push(resting("o-1", 0));
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        return { d, env, owe: () => (owed = true) };
    }

    it("reads an owed book before closing and withdraws the order the gap hid", async () => {
        const { d, env, owe } = owedBook((d) => {
            d.orders.push(resting("o-2", 1));
            return true;
        });
        owe();
        env.cancelOrdersOwnedBy("g-1");

        expect(await env.settleCancels?.("g-1")).toEqual({ failed: 0 });

        expect(d.value.reconcile).toHaveBeenCalledWith(true);
        const cancelled = d.cancelOrders.mock.calls.flatMap(([targets]) => (targets as Array<{ orderId: string }>).map((t) => t.orderId));
        expect(cancelled).toEqual(["o-1", "o-2"]);
    });

    it("leaves a hidden close resting when only the openings are withdrawn (decision 12)", async () => {
        const { d, env, owe } = owedBook((d) => {
            d.orders.push(resting("o-2", 1), {
                ...resting("o-3", 2),
                clientId: "grid:g-1:s2:close",
                side: "SELL",
                tradeSide: "CLOSE",
            });
            return true;
        });
        owe();
        env.cancelOpeningOrdersOwnedBy("g-1");

        expect(await env.settleCancels?.("g-1")).toEqual({ failed: 0 });

        const cancelled = d.cancelOrders.mock.calls.flatMap(([targets]) => (targets as Array<{ orderId: string }>).map((t) => t.orderId));
        expect(cancelled).toEqual(["o-1", "o-2"]);
    });

    it("lets nothing close while the owed book cannot be read", async () => {
        const { env, owe } = owedBook(() => false);
        owe();
        env.cancelOrdersOwnedBy("g-1");

        expect((await env.settleCancels?.("g-1"))?.failed).toBeGreaterThan(0);
    });
});

describe("FEAT-0879 review 3 R15 — a stop-out's close that never went out changes nothing", () => {
    const stored = {
        "g-1:0": { direction: "long", price: "41000", qty: "0.01", at: 1, fee: "0.2", journalIds: ["live:o-1:0.01"] },
    };
    const exit = {
        symbol: "BTCUSDT",
        positionSide: "long" as const,
        amount: new Decimal("0.01"),
        clientId: "grid:g-1:s-1:close",
    };
    function setup(
        entryPrice: string,
        close: () => Promise<undefined>,
        over: Partial<LiveEnvironmentDeps> = {},
    ) {
        const d = deps({ openings: { read: () => stored, write: vi.fn() }, ...over });
        d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1", entryPrice });
        const closePosition = vi.fn(close);
        const env = createLiveGridEnvironment({ ...baseEnv(), closePosition } as GridRuntimeEnvironment, d.value);
        return { d, env, closePosition };
    }

    it("keeps the openings open and their rows untouched when the gate refuses the close", async () => {
        const refusal = new OrderRefusedError({ field: "mode", reason: "unsupported", messageKey: "x", values: {} });
        const onPlacementFailed = vi.fn();
        const { d, env } = setup(
            "41000",
            async () => {
                throw refusal;
            },
            { onPlacementFailed },
        );

        await expect(env.closePosition(exit as never)).rejects.toBe(refusal);

        // The gate's refusal never left the device: no book read is owed.
        expect(onPlacementFailed).not.toHaveBeenCalled();
        expect(d.complete).not.toHaveBeenCalled();
        expect(env.holdsSide("g-1", "long")).toBe(true);
        expect(d.value.openings?.write).toHaveBeenLastCalledWith(
            expect.objectContaining({ "g-1:0": expect.not.objectContaining({ closed: true }) }),
        );
    });

    it("leaves the exit slot unclaimed when the gate refuses the close", async () => {
        const write = vi.fn();
        const refusal = new OrderRefusedError({ field: "mode", reason: "unsupported", messageKey: "x", values: {} });
        const { env } = setup(
            "41000",
            async () => {
                throw refusal;
            },
            { openings: { read: () => ({ "g-1:-1": { direction: "long", price: "41000", qty: "0.01", at: 1 } }), write } },
        );

        await expect(env.closePosition(exit as never)).rejects.toBe(refusal);

        expect(write.mock.calls.at(-1)?.[0]["g-1:-1"]).toBeDefined();
        expect(write.mock.calls.at(-1)?.[0]["g-1:-1"]).not.toHaveProperty("account");
    });

    it("owes a book read when the close fails for any reason but a gate refusal", async () => {
        // The venue no longer holds the position the book still names: the
        // book is stale, and only a read can end the retry.
        const onPlacementFailed = vi.fn();
        const { env } = setup(
            "41000",
            async () => {
                throw new Error("position not found");
            },
            { onPlacementFailed },
        );

        await expect(env.closePosition(exit as never)).rejects.toThrow("position not found");

        expect(onPlacementFailed).toHaveBeenCalledTimes(1);
    });

    it("closes the ladder's rows when the close's answer was lost but its fill arrived", async () => {
        const { d, env } = setup("41000", async () => {
            throw new Error("network down");
        });

        await expect(env.closePosition(exit as never)).rejects.toThrow("network down");

        // The order reached the venue after all: its fill comes back on the
        // exit slot, which has no rows of its own.
        d.fills.push({
            gridId: "g-1",
            slotIndex: -1,
            leg: "close",
            orderId: "o-2",
            qty: new Decimal("0.01"),
            price: new Decimal("42000"),
            at: 2000,
        });
        env.fills();

        expect(d.complete).toHaveBeenCalledWith("live:o-1:0.01");
    });

    it("closes the opening rows once the close is accepted", async () => {
        const { d, env } = setup("41000", async () => undefined);

        await env.closePosition(exit as never);

        expect(d.complete).toHaveBeenCalledWith("live:o-1:0.01");
    });

    it("still closes a position whose entry price the venue does not state", async () => {
        const { env, closePosition } = setup("", async () => undefined);

        await env.closePosition(exit as never);

        expect(closePosition).toHaveBeenCalledTimes(1);
    });
});

describe("FEAT-0879 — a venue order never needs a clientId a second time", () => {
    const opening = {
        symbol: "BTCUSDT",
        gridSide: "long" as const,
        leg: "open" as const,
        qty: new Decimal("0.01"),
        price: new Decimal(40000),
        clientId: "grid:g-1:s0:open",
        attribution: { botId: "g-1", ruleId: "g-1", strategyHash: "ab".repeat(32) },
    };

    function run(answers: Array<"ok" | "unnamed" | Error>) {
        const sent: string[] = [];
        const noted: string[] = [];
        const base = baseEnv();
        base.placeGridOrder = async (params) => {
            sent.push(params.clientId);
            const answer = answers.shift() ?? "ok";
            if (answer === "unnamed") return { result: {} };
            if (answer !== "ok") throw answer;
            return { result: { orderId: `o-${sent.length}` } };
        };
        const d = deps();
        d.value.venue.notePlaced = (message) => noted.push(message.clientId);
        let stored: Record<string, number> = {};
        d.value.clientCycles = { read: () => stored, write: (all) => void (stored = { ...all }) };
        const env = createLiveGridEnvironment(base, d.value);
        const place = () => env.placeGridOrder(opening as never).catch(() => undefined);
        return { sent, noted, place, d, base };
    }

    it("sends a new id once the venue accepted the last one, also after a reload", async () => {
        const r = run([]);

        await r.place();
        await r.place();
        await createLiveGridEnvironment(r.base, r.d.value).placeGridOrder(opening as never);

        expect(r.sent).toEqual(["grid:g-1:s0:open", "grid:g-1:s0:open:c1", "grid:g-1:s0:open:c2"]);
        expect(r.noted).toEqual(r.sent);
    });

    it("keeps the id after an answer that names no order, so the venue can refuse a double", async () => {
        const r = run(["unnamed"]);

        await r.place();
        await r.place();

        expect(r.sent).toEqual(["grid:g-1:s0:open", "grid:g-1:s0:open"]);
    });

    it("keeps the id after a request nobody answered, so the venue can still refuse a double", async () => {
        const r = run([new Error("timeout")]);

        await r.place();
        await r.place();

        expect(r.sent).toEqual(["grid:g-1:s0:open", "grid:g-1:s0:open"]);
    });

    it("moves on when the venue names the id as used", async () => {
        const r = run([new BitunixApiError(30042, "apiErrors.generic")]);

        await r.place();
        await r.place();

        expect(r.sent).toEqual(["grid:g-1:s0:open", "grid:g-1:s0:open:c1"]);
    });

    it("lists a later cycle's order under the slot's own id", () => {
        const d = deps();
        d.orders.push({
            orderId: "o-9",
            clientId: "grid:g-1:s0:open:c3",
            symbol: "BTCUSDT",
            side: "BUY",
            tradeSide: "OPEN",
            qty: "0.01",
            status: "NEW",
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);

        expect(env.orders().map((order) => order.clientOrderId)).toEqual(["grid:g-1:s0:open"]);
    });
});

describe("BUG-0885 — a recovered fill survives a reload until it is journalled", () => {
    function device() {
        let stored: Record<string, unknown> = {};
        return {
            read: () => stored,
            write: (all: Record<string, unknown>) => {
                stored = JSON.parse(JSON.stringify(all));
            },
        };
    }

    /** One page: its own fill book over the device, and the journal it has stored. */
    function page(marks: ReturnType<typeof device>, journal: JournalEntry[], stores = true) {
        const book = createLiveFillBook(marks);
        const d = deps();
        d.journalEntries.push(...journal);
        d.value.venue.drainFills = (gridId, account) => book.drain(gridId, account);
        d.value.venue.settleFill = (fill) => book.settle(fill);
        d.value.venue.markFillDelivered = (fill) => book.markDelivered(fill);
        d.value.journal.persist = () => stores;
        return { book, d, env: createLiveGridEnvironment(baseEnv(), d.value) };
    }

    const read = {
        clientId: "grid:g-1:s0:open",
        orderId: "o-1",
        side: "BUY" as const,
        status: "FILLED" as const,
        filledQty: "0.01",
        avgPrice: "40000",
        at: 1,
        account: "acc-1",
    };

    it("journals it after a reload between the venue read and the drain, once", () => {
        const marks = device();
        page(marks, []).book.apply(read);

        const second = page(marks, []);
        second.env.fills();
        expect(second.d.addEntry).toHaveBeenCalledTimes(1);

        const third = page(marks, second.d.journalEntries);
        expect(third.book.apply(read)).toEqual({ kind: "ignored" });
        third.env.fills();
        expect(third.d.addEntry).not.toHaveBeenCalled();
    });

    it("keeps it while the journal could not be stored", () => {
        const marks = device();
        const first = page(marks, [], false);
        first.book.apply(read);
        first.env.fills();

        // The entry never reached the device, so the next page journals it.
        const second = page(marks, []);
        second.env.fills();
        expect(second.d.addEntry).toHaveBeenCalledTimes(1);
    });

    function openingsPort() {
        let stored: Record<string, unknown> = {};
        const writes: Array<Record<string, unknown>> = [];
        return {
            writes,
            read: () => stored,
            write: (all: unknown) => {
                stored = JSON.parse(JSON.stringify(all));
                writes.push(stored);
            },
        };
    }

    it("never stores an opening's size without the journal id it came from", () => {
        const marks = device();
        const port = openingsPort();
        const first = page(marks, [], false);
        first.d.value.openings = port;
        first.book.apply(read);
        createLiveGridEnvironment(baseEnv(), first.d.value).fills();

        expect(port.writes.length).toBeGreaterThan(0);
        for (const written of port.writes) {
            expect(written["g-1:0"]).toMatchObject({ qty: "0.01", journalIds: ["live:o-1:0.01"] });
        }

        const second = page(marks, []);
        second.d.value.openings = port;
        createLiveGridEnvironment(baseEnv(), second.d.value).fills();
        expect(second.d.addEntry).toHaveBeenCalledTimes(1);
        expect(port.read()["g-1:0"]).toMatchObject({ qty: "0.01", journalIds: ["live:o-1:0.01"] });
    });

    it("hands a fill to the runtime once, even while the journal cannot be stored", () => {
        const marks = device();
        const first = page(marks, [], false);
        first.book.apply(read);
        expect(first.env.fills()).toHaveLength(1);

        const second = page(marks, []);
        expect(second.env.fills()).toEqual([]);
        expect(second.d.addEntry).toHaveBeenCalledTimes(1);
    });

    it("keeps a delivered fill readable when the same pass fails afterwards", () => {
        const marks = device();
        const first = page(marks, [], false);
        first.d.value.rangeStops = () => {
            throw new Error("later in the pass");
        };
        first.book.apply(read);
        expect(() => first.env.fills()).toThrow("later in the pass");

        first.d.value.rangeStops = () => ({});
        expect(first.env.fills()).toHaveLength(1);
    });

    it("forgets a closed slot's rows when the journal turns out to hold the close", () => {
        const marks = device();
        const port = openingsPort();
        const complete = vi.fn();
        const first = page(marks, []);
        first.d.value.openings = port;
        const firstEnv = createLiveGridEnvironment(baseEnv(), first.d.value);
        first.book.apply(read);
        firstEnv.fills();
        first.d.value.journal.persist = () => false;
        first.book.apply({ ...read, clientId: "grid:g-1:s0:close", orderId: "o-2", side: "SELL", at: 2 });
        firstEnv.fills();
        expect(port.read()["g-1:0"]).toHaveProperty("journalIds");

        // A later save of the whole journal got the close onto the device.
        const second = page(marks, first.d.journalEntries);
        second.d.value.openings = port;
        second.d.value.journal.complete = complete;
        createLiveGridEnvironment(baseEnv(), second.d.value).fills();

        expect(second.d.addEntry).not.toHaveBeenCalled();
        expect(complete).toHaveBeenCalledWith("live:o-1:0.01");
        expect(port.read()["g-1:0"]).not.toHaveProperty("journalIds");
    });

    it("closes the opening's row again when the close's journal write was lost", () => {
        const marks = device();
        const port = openingsPort();
        const complete = vi.fn();
        const first = page(marks, []);
        first.d.value.openings = port;
        const firstEnv = createLiveGridEnvironment(baseEnv(), first.d.value);
        first.book.apply(read);
        firstEnv.fills();
        const openingEntries = [...first.d.journalEntries];

        first.d.value.journal.persist = () => false;
        first.book.apply({ ...read, clientId: "grid:g-1:s0:close", orderId: "o-2", side: "SELL", at: 2 });
        firstEnv.fills();

        // The device still holds the opening's row as open.
        const second = page(marks, openingEntries);
        second.d.value.openings = port;
        second.d.value.journal.complete = complete;
        createLiveGridEnvironment(baseEnv(), second.d.value).fills();

        expect(second.d.addEntry).toHaveBeenCalledTimes(1);
        expect(complete).toHaveBeenCalledWith("live:o-1:0.01");
        expect(port.read()["g-1:0"]).not.toHaveProperty("journalIds");
    });

    it("journals a fill without a venue order id once", () => {
        const marks = device();
        const unnamed = { ...read, orderId: undefined };
        const first = page(marks, []);
        first.d.value.venue.settleFill = () => undefined; // the marks write was lost
        first.book.apply(unnamed);
        createLiveGridEnvironment(baseEnv(), first.d.value).fills();

        const second = page(marks, first.d.journalEntries);
        second.env.fills();

        expect(second.d.addEntry).not.toHaveBeenCalled();
        expect(createLiveFillBook(marks).drain("g-1")).toEqual([]);
    });

    it("drops a replayed fill the journal already holds, without a second entry", () => {
        const marks = device();
        const first = page(marks, [], false);
        first.book.apply(read);
        first.env.fills();

        const second = page(marks, first.d.journalEntries);
        const drain = vi.spyOn(second.book, "drain");
        second.env.fills();

        expect(drain.mock.results.flatMap((r) => r.value)).toHaveLength(1);
        expect(second.d.addEntry).not.toHaveBeenCalled();
        expect(createLiveFillBook(marks).drain("g-1")).toEqual([]);
    });
});

describe("BUG-0888 — a slot's opening belongs to the account that filled it", () => {
    const slotFill = (leg: "open" | "close", price: number, qty: string, orderId: string): LiveSlotFill => ({
        gridId: "g-1",
        slotIndex: 4,
        leg,
        side: leg === "open" ? "BUY" : "SELL",
        orderId,
        qty: new Decimal(qty),
        cumulative: new Decimal(qty),
        price: new Decimal(price),
        at: 1,
    });

    function twoAccounts() {
        let account = "acc-1";
        let stored: Record<string, unknown> = {};
        const openings = {
            read: () => stored,
            write: (all: unknown) => {
                stored = JSON.parse(JSON.stringify(all));
            },
        };
        const waiting: Array<{ fill: LiveSlotFill; account: string }> = [];
        const boot = () => {
            const d = deps({
                openings,
                accountId: () => account,
                records: () => ({ "g-1": { status: "active", liveAccountId: account } }),
            });
            d.value.venue.takeReboundFills = () => [...waiting];
            d.value.venue.settleFill = (done) => {
                const at = waiting.findIndex((entry) => entry.fill === done);
                if (at !== -1) waiting.splice(at, 1);
            };
            const env = createLiveGridEnvironment(baseEnv(), d.value);
            return {
                d,
                env,
                book(fill: LiveSlotFill) {
                    d.fills.push(fill);
                    env.fills();
                    return d.journalEntries.at(-1)!;
                },
                rebind(next: string) {
                    const released = env.releaseReboundFills?.("g-1", account, next);
                    env.bindOpenings?.("g-1", account, next);
                    account = next;
                    return released;
                },
            };
        };
        return {
            boot,
            waiting,
            store: (all: Record<string, unknown>) => {
                stored = all;
            },
        };
    }

    it.each(["still waiting at the rebinding", "journalled before it"])(
        "never prices the new account's close off an opening %s",
        (when) => {
            const t = twoAccounts();
            const s = t.boot();
            const old = slotFill("open", 40000, "0.01", "o-old");
            if (when === "journalled before it") s.book(old);
            else t.waiting.push({ fill: old, account: "acc-1" });

            expect(s.rebind("acc-2")).toBe(true);
            const oldRow = String(s.d.journalEntries[0].id);
            expect(s.env.holdsSide("g-1", "long")).toBe(false);
            s.book(slotFill("open", 42000, "0.02", "o-new"));
            const close = s.book(slotFill("close", 43000, "0.02", "o-close"));

            expect(close.entryPrice?.toString()).toBe("42000");
            expect(close.accountId).toBe("acc-2");
            expect(s.d.complete).not.toHaveBeenCalledWith(oldRow);
        },
    );

    it("gives the account its opening back when the grid is bound to it again, after a reload too", () => {
        const t = twoAccounts();
        const first = t.boot();
        first.book(slotFill("open", 40000, "0.01", "o-old"));
        first.rebind("acc-2");
        first.book(slotFill("open", 42000, "0.02", "o-new"));

        const s = t.boot();
        // `account` outlives the reload: bind back from the second account.
        s.rebind("acc-1");
        expect(s.env.holdsSide("g-1", "long")).toBe(true);
        const close = s.book(slotFill("close", 41000, "0.01", "o-close"));

        expect(close.entryPrice?.toString()).toBe("40000");
    });

    it("awaits no exit of a position the left account held without a remembered opening", async () => {
        const t = twoAccounts();
        const s = t.boot();
        const readPositionTrades = vi.fn(async () => []);
        s.d.value.readPositionTrades = readPositionTrades;
        s.d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1" });
        s.env.fills();

        s.rebind("acc-2");
        s.d.positions.splice(0);
        s.env.fills();

        await expect(s.env.placeGridOrder(anOpening)).resolves.toBeDefined();
        expect(readPositionTrades).not.toHaveBeenCalled();
    });

    it("keeps the left account's openings in use when the start is refused", () => {
        const t = twoAccounts();
        const s = t.boot();
        s.d.value.journal.persist = () => false;
        t.waiting.push({ fill: slotFill("open", 40000, "0.01", "o-old"), account: "acc-1" });

        expect(s.env.releaseReboundFills?.("g-1", "acc-1", "acc-2")).toBe(false);
        expect(s.env.holdsSide("g-1", "long")).toBe(true);
    });

    it("takes an opening stored without an account to be the left account's", () => {
        const t = twoAccounts();
        t.store({ "g-1:4": { direction: "long", price: "40000", qty: "0.01", at: 1 } });
        const s = t.boot();

        s.rebind("acc-2");
        expect(s.env.holdsSide("g-1", "long")).toBe(false);
        s.rebind("acc-1");
        expect(s.env.holdsSide("g-1", "long")).toBe(true);
    });

    const openWithPosition = {
        "g-1:4": { direction: "long", price: "40000", qty: "0.01", at: 1, positionId: "pos-A", account: "acc-1" },
    };

    it("still awaits the exit of a position that closed while the grid was bound elsewhere", async () => {
        const t = twoAccounts();
        t.store(openWithPosition);
        const s = t.boot();
        const readPositionTrades = vi.fn(async () => []);
        s.d.value.readPositionTrades = readPositionTrades;

        s.rebind("acc-2");
        s.env.fills();
        s.rebind("acc-1");
        s.env.fills();

        await vi.waitFor(() => expect(readPositionTrades).toHaveBeenCalledWith("pos-A", "long"));
    });

    it("awaits no exit of a stale position when a grid is bound for the first time", async () => {
        const t = twoAccounts();
        const s = t.boot();
        const readPositionTrades = vi.fn(async () => []);
        s.d.value.readPositionTrades = readPositionTrades;
        s.d.positions.push({ symbol: "BTCUSDT", side: "long", qty: "0.01", positionId: "pos-1" });
        s.env.fills();

        s.env.bindOpenings?.("g-1", undefined, "acc-2");
        s.d.positions.splice(0);
        s.env.fills();

        await expect(s.env.placeGridOrder(anOpening)).resolves.toBeDefined();
        expect(readPositionTrades).not.toHaveBeenCalled();
    });

    it("switches no openings before the binding is written", () => {
        const t = twoAccounts();
        t.store(openWithPosition);
        const s = t.boot();

        expect(s.env.releaseReboundFills?.("g-1", "acc-1", "acc-2")).toBe(true);

        expect(s.env.holdsSide("g-1", "long")).toBe(true);
    });
});

describe("BUG-0889 — a grid with an order that cannot be booked", () => {
    it("places nothing for that grid", async () => {
        const place = vi.fn(async () => ({ clientId: "c", result: { orderId: "o-new" } }));
        const d = deps();
        d.value.venue.fillsUnreadable = (gridId) => gridId === "g-1";
        const env = createLiveGridEnvironment({ ...baseEnv(), placeGridOrder: place }, d.value);

        await expect(env.placeGridOrder(anOpening)).rejects.toThrow("fills-unreadable");
        await expect(env.placeGridOrder({ ...anOpening, leg: "close" })).rejects.toThrow("fills-unreadable");

        expect(place).not.toHaveBeenCalled();
    });
});

describe("FEAT-0904 — a live run's funding on its record", () => {
    const pos = (funding?: string): LiveBookPosition => ({
        symbol: "BTCUSDT",
        side: "long",
        qty: "0.01",
        positionId: "pos-1",
        entryPrice: "41000",
        funding,
    });
    const opening = (clientId?: string, tradeId = "t-1"): VenueTrade => ({
        tradeId,
        orderId: "o-1",
        side: "BUY",
        qty: new Decimal("0.01"),
        price: new Decimal("41000"),
        fee: new Decimal("0.2"),
        at: 5000,
        clientId,
    });

    function setup(trades: VenueTrade[], tracked = true) {
        const record: GridRuntimeRecord = {
            status: "active",
            liveAccountId: "acc-1",
            ...(tracked ? { funding: {} } : {}),
        };
        const writeFunding = vi.fn((_id: string, funding: GridRuntimeRecord["funding"]) => {
            record.funding = funding;
        });
        const d = deps({ records: () => ({ "g-1": record }), writeFunding, readPositionTrades: async () => trades });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        return { d, env, record, writeFunding };
    }

    it("records the venue's figure and verifies it against the grid's own trades", async () => {
        const { d, env, record } = setup([opening("grid:g-1:s0:open")]);
        d.positions.push(pos("-0.5"));
        env.fills();

        await vi.waitFor(() =>
            expect(record.funding?.["pos-1"]).toEqual({ side: "long", amount: "-0.5", verified: "-0.5" }),
        );
    });

    it("marks a position shared when it holds an opening the grid did not make", async () => {
        const { d, env, record } = setup([opening("grid:g-1:s0:open"), opening(undefined, "t-2")]);
        d.positions.push(pos("-0.5"));
        env.fills();

        await vi.waitFor(() => expect(record.funding?.["pos-1"]?.shared).toBe(true));
    });

    it("keeps the last figure of a position the venue no longer lists", () => {
        const { d, env, record } = setup([opening("grid:g-1:s0:open")]);
        d.positions.push(pos("-0.5"));
        env.fills();
        d.positions.splice(0);
        env.fills();

        expect(record.funding?.["pos-1"]).toMatchObject({ amount: "-0.5", closed: true });
    });

    function closing(readClosedFunding: (id: string) => Promise<string | undefined>) {
        let now = 1000;
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
        const trades = [
            opening("grid:g-1:s0:open"),
            { ...opening("grid:g-1:s0:close", "t-2"), side: "SELL" as const },
        ];
        let open = true;
        const d = deps({
            records: () => ({ "g-1": record }),
            writeFunding: (_id, funding) => void (record.funding = funding),
            readPositionTrades: async () => (open ? [trades[0]] : trades),
            readClosedFunding,
        });
        const env = createLiveGridEnvironment({ ...baseEnv(), now: () => now }, d.value);
        d.positions.push(pos("-0.5"));
        const passAt = async (ms: number) => {
            now = ms;
            env.fills();
            await new Promise((r) => setTimeout(r, 0));
        };
        const close = () => {
            open = false;
            d.positions.splice(0);
        };
        const settleAt = async (ms: number) => {
            now = ms;
            env.settleEndedFunding();
            await new Promise((r) => setTimeout(r, 0));
        };
        return { d, env, record, passAt, settleAt, close };
    }

    function deferred<T>() {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>((r) => (resolve = r));
        return { promise, resolve };
    }

    it("takes a closed position's final figure from the history and verifies it", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        await passAt(100_000);
        await passAt(101_000);
        await passAt(102_000);

        expect(record.funding?.["pos-1"]).toEqual({
            side: "long",
            amount: "-0.7",
            verified: "-0.7",
            closed: true,
            final: true,
        });
        expect(readClosedFunding).toHaveBeenCalledTimes(2);
        expect(readClosedFunding).toHaveBeenCalledWith("pos-1", { side: "long", since: undefined });
    });

    it("counts a final figure only once a later read repeats it", async () => {
        const figures = ["-0.6", "-0.7", "-0.7"];
        const readClosedFunding = vi.fn(async () => figures.shift());
        const { record, passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        await passAt(2001);
        expect(readClosedFunding).toHaveBeenCalledTimes(1);
        await passAt(100_000);

        // The second read disagrees: still open.
        expect(record.funding?.["pos-1"]?.final).toBeUndefined();
        await passAt(200_000);
        expect(record.funding?.["pos-1"]).toMatchObject({ amount: "-0.7", final: true });
    });

    it("asks the history for one closed position at a time", async () => {
        const read = deferred<string | undefined>();
        const readClosedFunding = vi.fn(() => read.promise);
        const { record, passAt } = closing(readClosedFunding);
        record.funding = {
            "old-1": { side: "long", amount: "0", closed: true },
            "old-2": { side: "long", amount: "0", closed: true },
        };
        await passAt(1000);
        await passAt(2000);

        expect(readClosedFunding).toHaveBeenCalledTimes(1);
    });

    it("writes no final figure once a new run replaced the map while it was read", async () => {
        const reads = [Promise.resolve("-0.7")];
        const late = deferred<string>();
        const readClosedFunding = vi.fn(() => reads.shift() ?? late.promise);
        const { record, passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        await passAt(100_000);
        record.funding = {};
        late.resolve("-0.7");
        await passAt(101_000);

        expect(readClosedFunding).toHaveBeenCalledTimes(2);
        expect(record.funding).toEqual({});
    });

    it("gives up on a history read that never settles and reads again", async () => {
        vi.useFakeTimers();
        try {
            const readClosedFunding = vi.fn(() => new Promise<string>(() => {}));
            const record: GridRuntimeRecord = {
                status: "active",
                liveAccountId: "acc-1",
                funding: { "old-1": { side: "long", amount: "0", closed: true } },
            };
            let now = 1000;
            const d = deps({
                records: () => ({ "g-1": record }),
                writeFunding: (_id, funding) => void (record.funding = funding),
                readClosedFunding,
            });
            const env = createLiveGridEnvironment({ ...baseEnv(), now: () => now }, d.value);
            const passAt = async (ms: number) => {
                now = ms;
                env.fills();
                await vi.advanceTimersByTimeAsync(0);
            };
            await passAt(1000);
            await vi.advanceTimersByTimeAsync(FUNDING_READ_TIMEOUT_MS);
            await passAt(10_000_000);

            expect(readClosedFunding).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("goes on reading after a history read that throws at once", async () => {
        const readClosedFunding = vi.fn((): Promise<string> => {
            throw new Error("sync");
        });
        const { passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        await passAt(10_000_000);

        expect(readClosedFunding).toHaveBeenCalledTimes(2);
    });

    it("finalises the figure of a position whose close also ended the run", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        Object.assign(record, { status: "closed", endedAt: 1500 });
        await settleAt(2000);
        await settleAt(100_000);
        await settleAt(101_000);

        expect(record.funding?.["pos-1"]).toEqual({
            side: "long",
            amount: "-0.7",
            verified: "-0.7",
            closed: true,
            final: true,
        });
    });

    it("keeps a candidate figure across the end of the run", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { env, record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        Object.assign(record, { status: "closed", endedAt: 1500 });
        env.forgetDroppedFunding();
        await settleAt(100_000);

        expect(record.funding?.["pos-1"]?.final).toBe(true);
    });

    it("never finalises a position that stayed open after the run ended", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        Object.assign(record, { status: "closed", endedAt: 1500 });
        await settleAt(2000);
        await settleAt(3000);
        close();
        await settleAt(100_000);
        await settleAt(200_000);

        expect(readClosedFunding).not.toHaveBeenCalled();
        expect(record.funding?.["pos-1"]).toMatchObject({ amount: "-0.5", leftOpen: true });
        expect(record.funding?.["pos-1"]?.final).toBeUndefined();
    });

    it("gives up on an ended run's history read after a bounded number of attempts", async () => {
        const readClosedFunding = vi.fn(async () => undefined);
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        Object.assign(record, { status: "closed", endedAt: 1500 });
        for (let i = 1; i <= 30; i++) await settleAt(i * 10_000_000);

        expect(readClosedFunding).toHaveBeenCalledTimes(12);
        expect(record.funding?.["pos-1"]?.final).toBeUndefined();
    });

    it("asks the history only for a row of the position's side since the run started", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        record.startedAt = 500;
        await passAt(1000);
        close();
        Object.assign(record, { status: "closed", endedAt: 1500 });
        await settleAt(2000);

        expect(readClosedFunding).toHaveBeenCalledWith("pos-1", { side: "long", since: 500, until: 1500 });
    });

    it("takes the final figure after one stale listing of a closed position", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        Object.assign(record, { status: "closed", endedAt: 1500 });
        await settleAt(2000);
        close();
        await settleAt(100_000);
        await settleAt(200_000);

        expect(record.funding?.["pos-1"]?.final).toBe(true);
    });

    it("bounds an ended run's reads of a figure that keeps changing", async () => {
        let n = 0;
        const readClosedFunding = vi.fn(async () => `-0.${++n}`);
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        Object.assign(record, { status: "closed", endedAt: 1500 });
        for (let i = 1; i <= 30; i++) await settleAt(i * 10_000_000);

        expect(readClosedFunding).toHaveBeenCalledTimes(12);
    });

    it("finalises nothing for an ended run whose end is not recorded", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        record.status = "closed";
        await settleAt(2000);

        expect(readClosedFunding).not.toHaveBeenCalled();
    });

    it("reads no history for a position still listed after the run ended", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt } = closing(readClosedFunding);
        await passAt(1000);
        Object.assign(record, { status: "closed", endedAt: 1500 });
        await settleAt(2000);

        expect(readClosedFunding).not.toHaveBeenCalled();
        expect(record.funding?.["pos-1"]?.closed).toBeUndefined();
    });

    it("leaves an ended run of another account untouched", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { record, passAt, settleAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        Object.assign(record, { status: "closed", endedAt: 1500 });
        record.liveAccountId = "acc-2";
        await settleAt(2000);

        expect(readClosedFunding).not.toHaveBeenCalled();
        expect(record.funding?.["pos-1"]?.closed).toBeUndefined();
    });

    it("forgets a candidate without a pass once a new run replaced the map", async () => {
        const readClosedFunding = vi.fn(async () => "-0.7");
        const { env, record, passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        const funding = record.funding;

        record.funding = {};
        env.forgetDroppedFunding();
        record.funding = funding;
        await passAt(100_000);

        expect(readClosedFunding).toHaveBeenCalledTimes(2);
        expect(record.funding?.["pos-1"]?.final).toBeUndefined();
    });

    it("never throws out of the prune into the caller's money pass", async () => {
        const { d, env, passAt, close } = closing(async () => "-0.7");
        await passAt(1000);
        close();
        await passAt(2000);
        d.value.records = () => {
            throw new Error("unreadable");
        };

        expect(() => env.forgetDroppedFunding()).not.toThrow();
    });

    it("reads no store for a prune with nothing noted", () => {
        const records = vi.fn(() => ({}));
        createLiveGridEnvironment(baseEnv(), deps({ records }).value).forgetDroppedFunding();

        expect(records).not.toHaveBeenCalled();
    });

    it("gives up on a share check whose trade read never settles and checks again", async () => {
        vi.useFakeTimers();
        try {
            const readPositionTrades = vi.fn(() => new Promise<VenueTrade[]>(() => {}));
            const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
            let now = 1000;
            const d = deps({
                records: () => ({ "g-1": record }),
                writeFunding: (_id, funding) => void (record.funding = funding),
                readPositionTrades,
            });
            const env = createLiveGridEnvironment({ ...baseEnv(), now: () => now }, d.value);
            d.positions.push(pos("-0.5"));
            const passAt = async (ms: number) => {
                now = ms;
                env.fills();
                await vi.advanceTimersByTimeAsync(0);
            };
            await passAt(1000);
            await vi.advanceTimersByTimeAsync(FUNDING_CHECK_TIMEOUT_MS);
            await passAt(10_000_000);

            expect(readPositionTrades).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("writes no final figure into the record of a new run", async () => {
        const reads = [Promise.resolve("-0.7")];
        const late = deferred<string>();
        const readClosedFunding = vi.fn(() => reads.shift() ?? late.promise);
        const { record, passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        await passAt(100_000);
        record.funding = {};
        late.resolve("-0.7");
        await passAt(101_000);

        expect(record.funding).toEqual({});
    });

    it("keeps one trade read in flight when the final figure overtakes it, and drops its stale result", async () => {
        const slow = deferred<VenueTrade[]>();
        const closed = [
            opening("grid:g-1:s0:open"),
            { ...opening("grid:g-1:s0:close", "t-2"), side: "SELL" as const },
        ];
        const reads = [slow.promise];
        const readPositionTrades = vi.fn(() => reads.shift() ?? Promise.resolve(closed));
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
        let now = 1000;
        const d = deps({
            records: () => ({ "g-1": record }),
            writeFunding: (_id, funding) => void (record.funding = funding),
            readPositionTrades,
            readClosedFunding: async () => "-0.7",
        });
        const env = createLiveGridEnvironment({ ...baseEnv(), now: () => now }, d.value);
        const passAt = async (ms: number) => {
            now = ms;
            env.fills();
            await new Promise((r) => setTimeout(r, 0));
        };
        d.positions.push(pos("-0.5"));
        await passAt(1000);
        d.positions.splice(0);
        await passAt(2000);
        await passAt(100_000);
        await passAt(101_000);
        expect(record.funding?.["pos-1"]).toMatchObject({ amount: "-0.7", final: true });
        // The share check still running, and the stop watch's one read of the exit.
        expect(readPositionTrades).toHaveBeenCalledTimes(2);

        slow.resolve(closed);
        await new Promise((r) => setTimeout(r, 0));
        expect(record.funding?.["pos-1"]?.verified).toBeUndefined();
        await passAt(102_000);
        expect(record.funding?.["pos-1"]?.verified).toBe("-0.7");
        expect(readPositionTrades).toHaveBeenCalledTimes(3);
    });

    it("keeps a closed position incomplete while the history has no row, and backs off", async () => {
        const readClosedFunding = vi.fn(async () => undefined);
        const { record, passAt, close } = closing(readClosedFunding);
        await passAt(1000);
        close();
        await passAt(2000);
        await passAt(2001);

        expect(record.funding?.["pos-1"]).toMatchObject({ amount: "-0.5", closed: true });
        expect(record.funding?.["pos-1"]?.final).toBeUndefined();
        expect(readClosedFunding).toHaveBeenCalledTimes(1);
        await passAt(10_000_000);
        expect(readClosedFunding).toHaveBeenCalledTimes(2);
    });

    function failing(error: Error) {
        let now = 1000;
        const readPositionTrades = vi.fn(async (): Promise<VenueTrade[]> => {
            throw error;
        });
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
        const d = deps({
            records: () => ({ "g-1": record }),
            writeFunding: (_id, funding) => void (record.funding = funding),
            readPositionTrades,
        });
        const env = createLiveGridEnvironment({ ...baseEnv(), now: () => now }, d.value);
        d.positions.push(pos("-0.5"));
        const passAt = async (ms: number) => {
            now = ms;
            env.fills();
            await new Promise((r) => setTimeout(r, 0));
        };
        return { d, readPositionTrades, passAt };
    }

    it("backs off a share check that keeps failing", async () => {
        const { readPositionTrades, passAt } = failing(new Error("offline"));
        await passAt(1000);
        await passAt(6000);
        expect(readPositionTrades).toHaveBeenCalledTimes(2);
        // The second failure doubles the wait.
        await passAt(11_000);
        expect(readPositionTrades).toHaveBeenCalledTimes(2);
        await passAt(16_000);
        expect(readPositionTrades).toHaveBeenCalledTimes(3);
    });

    it("leaves an unbounded trade list alone until the venue's figure moves", async () => {
        const { d, readPositionTrades, passAt } = failing(new Error("trades-unbounded"));
        await passAt(1000);
        await passAt(10_000_000);
        expect(readPositionTrades).toHaveBeenCalledTimes(1);

        d.positions.splice(0, 1, pos("-0.6"));
        await passAt(10_001_000);
        expect(readPositionTrades).toHaveBeenCalledTimes(2);
    });

    it("keeps booking fills when the funding cannot be stored", () => {
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
        const d = deps({
            records: () => ({ "g-1": record }),
            writeFunding: () => {
                throw new Error("QuotaExceededError");
            },
        });
        const env = createLiveGridEnvironment(baseEnv(), d.value);
        d.positions.push(pos("-0.5"));
        d.fills.push({
            gridId: "g-1",
            slotIndex: 0,
            leg: "open",
            side: "BUY",
            orderId: "o-1",
            qty: new Decimal("0.01"),
            price: new Decimal("41000"),
            at: 5000,
        } as LiveSlotFill);

        expect(() => env.fills()).not.toThrow();
        expect(d.journalEntries).toHaveLength(1);
    });

    it("checks again when the verdict cannot be stored, without an unhandled rejection", async () => {
        let now = 1000;
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
        const readPositionTrades = vi.fn(async () => [opening("grid:g-1:s0:open")]);
        const d = deps({
            records: () => ({ "g-1": record }),
            writeFunding: (_id, funding) => {
                if (funding["pos-1"]?.verified !== undefined) throw new Error("QuotaExceededError");
                record.funding = funding;
            },
            readPositionTrades,
        });
        const env = createLiveGridEnvironment({ ...baseEnv(), now: () => now }, d.value);
        d.positions.push(pos("-0.5"));
        env.fills();
        await new Promise((r) => setTimeout(r, 0));
        now = 6000;
        env.fills();

        expect(readPositionTrades).toHaveBeenCalledTimes(2);
        expect(record.funding?.["pos-1"]?.verified).toBeUndefined();
    });

    // A grid cycle already closed, then 0.01 open again. A manual add of 0.01
    // that the list does not show yet must not be covered by the closed cycle.
    const cycle = (): VenueTrade[] => [
        opening("grid:g-1:s0:open", "t-1"),
        { ...opening("grid:g-1:s0:close", "t-2"), side: "SELL" },
        opening("grid:g-1:s0:open:c1", "t-3"),
    ];

    it("does not verify a list whose net is short of the position", async () => {
        const { d, env, record } = setup(cycle());
        d.positions.push({ ...pos("-0.5"), qty: "0.02" });
        env.fills();
        await new Promise((r) => setTimeout(r, 0));

        expect(record.funding?.["pos-1"]).toEqual({ side: "long", amount: "-0.5" });
    });

    it("verifies once opens less closes are exactly the position", async () => {
        const { d, env, record } = setup(cycle());
        d.positions.push(pos("-0.5"));
        env.fills();

        await vi.waitFor(() => expect(record.funding?.["pos-1"]?.verified).toBe("-0.5"));
    });

    function short(qty: string) {
        const record: GridRuntimeRecord = { status: "active", liveAccountId: "acc-1", funding: {} };
        const d = deps({
            grids: () => [live({ side: "short" })],
            records: () => ({ "g-1": record }),
            writeFunding: (_id, funding) => void (record.funding = funding),
            // A short opens by selling and closes by buying.
            readPositionTrades: async () =>
                cycle().map((t): VenueTrade => ({ ...t, side: t.side === "BUY" ? "SELL" : "BUY" })),
        });
        d.positions.push({ ...pos("0.4"), side: "short", qty });
        createLiveGridEnvironment(baseEnv(), d.value).fills();
        return record;
    }

    it("verifies a short whose sells less buys are exactly the position", async () => {
        const record = short("0.01");

        await vi.waitFor(() =>
            expect(record.funding?.["pos-1"]).toEqual({ side: "short", amount: "0.4", verified: "0.4" }),
        );
    });

    it("does not verify a short whose list is short of the position", async () => {
        const record = short("0.02");
        await new Promise((r) => setTimeout(r, 0));

        expect(record.funding?.["pos-1"]).toEqual({ side: "short", amount: "0.4" });
    });

    it("writes nothing for a run not tracked since its start", () => {
        const { d, env, writeFunding } = setup([], false);
        d.positions.push(pos("-0.5"));
        env.fills();

        expect(writeFunding).not.toHaveBeenCalled();
    });
});
