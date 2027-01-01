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

/**
 * FEAT-0879 review 3 — one live cycle through the production path.
 *
 * Runtime, mounted live grid, order gate with the trader's limits, trade
 * service, OMS and journal are the real ones; only the signed transport is
 * replaced by a venue in memory. Fills arrive as the private order channel
 * delivers them, into the OMS.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../services/toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), add: vi.fn() },
}));
vi.mock("../lib/appAuth", () => ({ appFetch: vi.fn(), appAuthHeaders: () => ({}) }));

const venue = vi.hoisted(() => ({
    orders: [] as Array<Record<string, unknown>>,
    positions: [] as Array<Record<string, unknown>>,
    stops: [] as Array<Record<string, unknown>>,
    trades: [] as Array<Record<string, unknown>>,
    unknown: [] as string[],
    /** How many of the next stops the venue refuses. */
    refuseStops: 0,
    /** Every TP/SL write the venue took. */
    tpslSent: [] as Array<Record<string, unknown>>,
    /** While set, no TP/SL request gets through, reads included. */
    tpslDown: false,
    /** While set, the positions read still answers from before the fill. */
    lagPositions: false,
    /** While set, the pending-orders read does not answer. */
    holdPending: null as Promise<void> | null,
    pendingReads: 0,
    nextId: 1,
}));
vi.mock("../utils/exchange/browserSigning", async (importOriginal) => {
    const original = await importOriginal<typeof import("../utils/exchange/browserSigning")>();
    const answer = (data: unknown) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(data),
        json: async () => data,
    });
    return {
        ...original,
        exchangeSignedFetch: vi.fn(async (request: { cachyPath: string; action?: string; payload?: unknown }) => {
            const path = request.cachyPath.split("?")[0];
            const payload = (request.payload ?? {}) as Record<string, unknown>;
            const action = request.action ?? String(payload.type ?? "");
            if (path === "/api/orders" && payload.type === "place-order") {
                const orderId = `v-${venue.nextId++}`;
                // A market close takes the position with it and rests nowhere.
                const closes = payload.tradeSide === "CLOSE" && payload.orderType === "MARKET";
                if (closes) venue.positions = venue.positions.filter((p) => p.positionId !== payload.positionId);
                venue.orders.push({ ...payload, orderId, ...(closes ? { done: true } : {}) });
                return answer({ orderId, clientId: payload.clientId });
            }
            if (path === "/api/orders" && payload.type === "cancel-order") {
                // In place: the tests hold on to the orders they fill.
                const order = venue.orders.find((o) => o.orderId === payload.orderId);
                if (order && order.done !== true) Object.assign(order, { done: true, cancelled: true });
                return answer({ orderId: payload.orderId });
            }
            if (path === "/api/orders" && payload.type === "order-detail") {
                const o = venue.orders.find((order) => order.orderId === payload.orderId);
                if (!o) throw new Error("Order not found");
                return answer({
                    orderId: o.orderId,
                    clientId: o.clientId,
                    symbol: o.symbol,
                    side: o.side,
                    amount: o.qty,
                    price: o.price,
                    filled: o.done === true && o.cancelled !== true ? o.qty : "0",
                    fee: "0",
                    status: o.cancelled === true ? "CANCELED" : o.done === true ? "FILLED" : "NEW",
                    reduceOnly: o.reduceOnly === true,
                });
            }
            if (path === "/api/orders" && payload.type === "pending") {
                venue.pendingReads += 1;
                if (venue.holdPending) await venue.holdPending;
                const orders = venue.orders
                    .filter((o) => o.done !== true)
                    .map((o) => ({
                        orderId: o.orderId,
                        clientId: o.clientId,
                        symbol: o.symbol,
                        side: o.side,
                        amount: o.qty,
                        price: o.price,
                        filled: "0",
                        fee: "0",
                        status: "NEW",
                        reduceOnly: o.reduceOnly === true,
                    }));
                return answer({ orders: payload.skip ? [] : orders });
            }
            if (path === "/api/positions") return answer({ data: { positions: venue.lagPositions ? [] : venue.positions } });
            if (path === "/api/leverage-margin-mode") {
                return answer({ data: { symbol: "BTCUSDT", marginCoin: "USDT", leverage: "10", marginMode: "ISOLATION" } });
            }
            if (path === "/api/tpsl") {
                if (venue.tpslDown) throw new TypeError("Failed to fetch");
                if (action === "pending") {
                    return answer(venue.stops.map((s) => ({ id: "s-1", symbol: "BTCUSDT", ...s })));
                }
                if (venue.refuseStops > 0) {
                    venue.refuseStops -= 1;
                    throw new Error("venue refused the stop");
                }
                // The signed transport carries a TP/SL request's body as text.
                const sent = typeof request.payload === "string" ? JSON.parse(request.payload) : payload;
                venue.tpslSent.push({ action, ...sent });
                // One plan per position; a new one takes the place of the old.
                venue.stops = [...venue.stops.filter((s) => s.positionId !== sent.positionId), sent];
                return answer({ orderId: "s-1" });
            }
            if (path === "/api/sync") return answer({ data: venue.trades });
            // FEAT-0904: a closed position's final funding.
            if (path === "/api/sync/positions-history") {
                const row = { positionId: payload.positionId, funding: "-0.01", side: "LONG", ctime: Date.now(), mtime: Date.now() };
                return answer({ data: [row] });
            }
            venue.unknown.push(`${path} ${action}`);
            return answer({ data: {} });
        }),
    };
});

import { exchangeSignedFetch } from "../utils/exchange/browserSigning";
import { migrateAccounts } from "./settings/accounts";
vi.mock("./settings.svelte", async () => {
    const actual = await vi.importActual<typeof import("./settings.svelte")>("./settings.svelte");
    return {
        settingsState: {
            ...actual.settingsState,
            apiProvider: "bitunix",
            ...migrateAccounts({ apiKeys: { bitunix: { key: "live-test-key", secret: "live-test-secret" } } }),
            // A getter on the real store, which the spread above does not carry.
            feeRates: { bitunix: { taker: "0.06", maker: "0.02" } },
        },
    };
});

import { ruleSchema } from "../lib/rules/ruleSchema";
import type { GridDocument } from "../lib/rules/types";
import { bitunixWs, onPrivateStreamGap } from "../services/bitunixWs";
import { dispatchMessage } from "../services/bitunixWs/channelDispatch";
import { gridRuntime } from "../services/alertEngine/gridRuntime";
import { patchGridState, readGridState, saveGrid } from "../services/alertEngine/gridStore";
import { externalFeedStore } from "../services/alertEngine/externalFeedStore";
import { omsService, subscribeOrderTransitions, subscribePositionPushes } from "../services/omsService";
import { orderAuditService } from "../services/orderAuditService";
import { registerLiveGridAdmission } from "../services/orderGate";
import type { OMSOrder } from "../services/omsTypes";
import { paperExchange } from "../services/paperExchange";
import { paperTradingService } from "../services/paperTradingService";
import { rmsService } from "../services/rmsService";
import { tradeService } from "../services/tradeService";
import { accountState } from "./account.svelte";
import { gridRuntimeEnvironment } from "./alerts.svelte";
import { confirmationPolicyStore } from "./confirmationPolicy.svelte";
import { journalState } from "./journal.svelte";
import { mountLiveGrid } from "./liveGridMount";
import { marketState } from "./market.svelte";
import { paperState } from "./paperTrading.svelte";
import { riskState } from "./riskLimits.svelte";
import { settingsState } from "./settings.svelte";
import { accountEpoch } from "../services/accountEpoch.svelte";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

function liveGrid(): GridDocument {
    return {
        kind: "grid",
        schema_version: 1,
        id: "grid-live",
        name: "BTC live range",
        symbol: "BTCUSDT",
        side: "long",
        evaluation_timeframe: "1h",
        lower_price: "40000",
        upper_price: "44000",
        level_count: 4,
        spacing: "arithmetic",
        sizing: { basis: "quote_budget", amount: "4000" },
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
        provenance: { source: "human", created_at_ms: 1700000000000 },
        leverage: "10",
    };
}

function fill(order: Record<string, unknown>, price = String(order.price)): void {
    order.done = true;
    venue.trades.unshift({
        tradeId: `t-${String(order.orderId)}`,
        orderId: order.orderId,
        clientId: order.clientId,
        side: order.side,
        qty: order.qty,
        price,
        fee: "0.1",
        ctime: Date.now(),
    });
    omsService.updateOrder({
        id: String(order.orderId),
        clientOrderId: String(order.clientId),
        symbol: "BTCUSDT",
        side: String(order.side).toLowerCase() as OMSOrder["side"],
        type: "limit",
        status: "filled",
        price: new Decimal(String(order.price)),
        amount: new Decimal(String(order.qty)),
        filledAmount: new Decimal(String(order.qty)),
        avgPrice: new Decimal(price),
        fee: new Decimal("0.1"),
        timestamp: Date.now(),
        updatedAt: Date.now(),
    });
}

/** Starts the grid and returns the openings it laid. */
async function startLiveGrid(over: Partial<GridDocument> = {}): Promise<Array<Record<string, unknown>>> {
    saveGrid({ ...liveGrid(), ...over });
    // The first ask may come before the venue's book has been read.
    await vi.waitFor(async () => expect(await gridRuntime.startGrid("grid-live")).toEqual({ ok: true }), {
        timeout: 5_000,
        interval: 100,
    });
    return venue.orders.filter((o) => o.tradeSide === "OPEN");
}

/** The venue fills an opening: a position appears, then the fill arrives. */
function openPosition(opened: Record<string, unknown>): void {
    venue.positions.push({
        positionId: "pos-1",
        symbol: "BTCUSDT",
        side: "LONG",
        size: opened.qty,
        entryPrice: opened.price,
        leverage: "10",
        marginMode: "ISOLATION",
        unrealizedPnl: "0",
    });
    omsService.updatePosition({
        symbol: "BTCUSDT",
        side: "long",
        amount: new Decimal(String(opened.qty)),
        entryPrice: new Decimal(String(opened.price)),
        unrealizedPnl: new Decimal(0),
        leverage: new Decimal(10),
        marginMode: "isolated",
        positionId: "pos-1",
        lastUpdated: Date.now(),
    });
    fill(opened);
}

/** A push of the private position channel, with the fields the venue documents. */
function pushPosition(data: Record<string, unknown>): void {
    dispatchMessage(
        { type: "validated", message: { ch: "position", data: { symbol: "BTCUSDT", ...data } } } as never,
        {
            commitThrottle: () => undefined,
            safeString: (value: unknown) => (value === undefined ? undefined : String(value)),
            shouldThrottle: () => false,
            tradeListeners: new Map(),
            syntheticSubs: new Map(),
        } as never,
    );
}

/** The venue holds the position of an opening; nothing has said so yet. */
function openPositionUnannounced(opened: Record<string, unknown>): void {
    venue.positions.push({
        positionId: "pos-1",
        symbol: "BTCUSDT",
        side: "LONG",
        size: opened.qty,
        entryPrice: opened.price,
        leverage: "10",
        marginMode: "ISOLATION",
        unrealizedPnl: "0",
    });
}

/** The venue fills an opening and says so as it does live: no push names an entry price. */
function openPositionAsPushed(opened: Record<string, unknown>): void {
    openPositionUnannounced(opened);
    pushPosition({
        event: "OPEN",
        positionId: "pos-1",
        side: "LONG",
        qty: opened.qty,
        leverage: "10",
        marginMode: "ISOLATION",
        positionMode: "HEDGE",
        unrealizedPNL: "0",
        realizedPNL: "0",
        funding: "0",
        fee: "0.1",
    });
    fill(opened);
}

const originalNavigator = globalThis.navigator;
let teardown: () => void = () => undefined;

beforeAll(async () => {
    const mod = (await import(/* @vite-ignore */ WASM_JS)) as { default: (binary: BufferSource) => Promise<unknown> };
    await mod.default(readFileSync(WASM_BINARY));
    ruleSchema.setLoader(async () => mod as never);
    await ruleSchema.load();
});

beforeEach(() => {
    localStorage.clear();
    Object.assign(venue, {
        orders: [],
        positions: [],
        stops: [],
        trades: [],
        unknown: [],
        holdPending: null,
        refuseStops: 0,
        tpslSent: [],
        tpslDown: false,
        lagPositions: false,
        pendingReads: 0,
        nextId: 1,
    });
    vi.stubGlobal("navigator", {
        ...globalThis.navigator,
        locks: { request: async (_n: string, _o: unknown, run: (lock: { name: string }) => unknown) => run({ name: "l" }) },
    });
    paperTradingService.destroy();
    // As at app start: it points the price feed at the market data, paper or not.
    paperTradingService.install();
    paperTradingService.setEnabled(false);
    paperState.setEnabled(false);
    omsService.reset();
    accountState.reset();
    accountState.setPositionMode("HEDGE");
    accountState.updateBalanceFromWs({ coin: "USDT", available: "50000", margin: "0", frozen: "0" });
    journalState.set([]);
    riskState.reloadFromStorage();
    riskState.setLiveGridsEnabled(true);
    riskState.setLimit("maxLeverage", "20");
    riskState.setLimit("maxDailyLossUsdt", "100000");
    riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "100000");
    riskState.setLimit("maxLiveGridBudgetUsdt", "100000");
    riskState.setLimit("maxLiveGridsTotalBudgetUsdt", "100000");
    confirmationPolicyStore.setRequired("place-order", false);
    confirmationPolicyStore.setRequired("cancel-order", false);
    rmsService.installGateHooks();
    marketState.symbolMeta["BTCUSDT"] = {
        venue: "bitunix",
        symbol: "BTCUSDT",
        basePrecision: 3,
        quotePrecision: 1,
        minTradeVolume: new Decimal("0.001"),
        maxLimitOrderVolume: new Decimal("100"),
        symbolStatus: "OPEN",
        isApiSupported: true,
    } as never;
    marketState.setPositionTiers("BTCUSDT", [
        { level: 1, startValue: null, endValue: null, leverage: 125, maintenanceMarginRate: new Decimal("0.004") },
    ]);
    const entry = marketState.getOrCreateSymbol("BTCUSDT");
    entry.lastPrice = new Decimal(45000);
    entry.markPrice = new Decimal(45000);
    entry.lastPriceUpdatedAt = Date.now();
    entry.markPriceUpdatedAt = Date.now();

    const base = gridRuntimeEnvironment({
        tradeService,
        paperExchange,
        paperTradingService,
        externalFeedStore,
        readCandles: () => [],
        readMarkCandles: () => [],
    });
    const live = mountLiveGrid({
        base: { ...base, ensureSymbolMeta: async () => {}, readFeeds: () => [] },
        tradeService,
        oms: {
            positions: () => omsService.getPositions(),
            subscribe: subscribeOrderTransitions,
            subscribePositionPushes,
            updatePosition: (position) => omsService.updatePosition(position),
            removePosition: (symbol, side) => omsService.removePosition(symbol, side),
        },
        subscribeGaps: onPrivateStreamGap,
    });
    teardown = live.teardown;
    liveEnv = live.env;
    gridRuntime.configure(live.env);
});

let liveEnv: ReturnType<typeof mountLiveGrid>["env"];

afterEach(() => {
    teardown();
    gridRuntime.configure(null);
    rmsService.uninstallGateHooks();
    riskState.setLiveGridsEnabled(false);
    // Only this suite's stub: unstubbing all would take the setup file's storage too.
    vi.stubGlobal("navigator", originalNavigator);
});

describe("FEAT-0879 — a live cycle through the production path", () => {
    it(
        "lays maker openings, answers a fill with its close and stop, journals the cycle and re-opens",
        async () => {
            const openings = await startLiveGrid();
            expect(openings.length).toBeGreaterThan(0);
            expect(openings.every((o) => o.effect === "POST_ONLY")).toBe(true);
            expect(new Set(openings.map((o) => o.clientId)).size).toBe(openings.length);

            const opened = openings[openings.length - 1];
            openPosition(opened);

            await vi.waitFor(() => expect(venue.orders.some((o) => o.tradeSide === "CLOSE")).toBe(true), { timeout: 5_000 });
            await vi.waitFor(() => expect(venue.stops.length).toBeGreaterThan(0), { timeout: 5_000 });
            expect(journalState.entries.map((e) => e.status)).toEqual(["Open"]);

            const close = venue.orders.find((o) => o.tradeSide === "CLOSE")!;
            const placedBefore = venue.orders.length;
            venue.positions.splice(0);
            omsService.removePosition("BTCUSDT", "long");
            fill(close);

            await vi.waitFor(() => expect(journalState.entries.some((e) => e.status === "Won")).toBe(true), { timeout: 5_000 });
            // The slot is laid again under its next cycle's id: no id is sent twice.
            await vi.waitFor(
                () => expect(venue.orders.slice(placedBefore).some((o) => o.clientId === `${opened.clientId}:c1`)).toBe(true),
                { timeout: 8_000 },
            );
            expect(journalState.entries.find((e) => e.status === "Closed")?.resultInCloseRow).toBe(true);
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
            expect(readGridState("grid-live")?.status).toBe("active");
            // The closed position is asked for by id; it counts once a read a minute later agrees.
            const historyReads = () =>
                vi.mocked(exchangeSignedFetch).mock.calls.filter(([r]) => r.cachyPath === "/api/sync/positions-history");
            await vi.waitFor(() => expect(historyReads().length).toBeGreaterThan(0), { timeout: 8_000 });
            expect(historyReads()[0][0]).toMatchObject({ queryParams: { limit: "1", positionId: "pos-1" } });
            const realNow = Date.now.bind(Date);
            const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 61_000);
            try {
                await vi.waitFor(
                    () =>
                        expect(readGridState("grid-live")?.funding?.["pos-1"]).toMatchObject({ amount: "-0.01", final: true }),
                    { timeout: 8_000 },
                );
            } finally {
                clock.mockRestore();
            }
            expect(venue.unknown).toEqual([]);
        },
        30_000,
    );

    it("takes no position mode read with an earlier API key (BUG-1057)", async () => {
        const settings = () => liveEnv.live!.venueSettings("BTCUSDT", settingsState.activeAccountId);
        await vi.waitFor(async () => expect(await settings()).toMatchObject({ positionMode: "HEDGE" }), {
            timeout: 5_000,
        });
        const reread = vi.spyOn(tradeService, "fetchPositionMode").mockResolvedValue(undefined);
        try {
            accountEpoch.rotate();

            expect(await settings()).toBeNull();
            // With a deadline: a start must not wait on a hanging read.
            expect(reread).toHaveBeenCalledWith(expect.any(AbortSignal));
        } finally {
            reread.mockRestore();
        }
    });

    it(
        "places nothing after the private socket dropped mid-run until the venue was read again",
        async () => {
            const openings = await startLiveGrid();
            const placedBefore = venue.orders.length;
            const readsBefore = venue.pendingReads;
            let answer: () => void = () => undefined;
            venue.holdPending = new Promise<void>((resolve) => (answer = resolve));

            const ws = bitunixWs as unknown as {
                wsPrivate: { close: () => void } | null;
                cleanup: (type: "private") => void;
            };
            // A drop has a socket to lose; without one there is no gap to report.
            ws.wsPrivate = { close: () => undefined };
            ws.cleanup("private");
            openPosition(openings[openings.length - 1]);

            await vi.waitFor(() => expect(venue.pendingReads).toBeGreaterThan(readsBefore), { timeout: 5_000 });
            await gridRuntime.reconcileGrid("grid-live");
            expect(venue.orders).toHaveLength(placedBefore);

            venue.holdPending = null;
            answer();
            await vi.waitFor(() => expect(venue.orders.some((o) => o.tradeSide === "CLOSE")).toBe(true), {
                timeout: 8_000,
            });
        },
        30_000,
    );

    it(
        "puts the stop on a new position whose push names no entry price, within seconds (BUG-1037)",
        async () => {
            const openings = await startLiveGrid();
            const resting = () => venue.orders.filter((o) => o.tradeSide === "OPEN" && o.done !== true).length;
            const restingBefore = resting();

            openPositionAsPushed(openings[openings.length - 1]);

            await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 5_000 });
            expect(venue.stops[0]).toMatchObject({ positionId: "pos-1", slPrice: "38000" });
            // The other openings stayed: nothing was refused, so nothing was withdrawn.
            expect(resting()).toBe(restingBefore - 1);
        },
        30_000,
    );

    it(
        "puts the stop on although no push ever names the position (BUG-1037)",
        async () => {
            const openings = await startLiveGrid();
            const opened = openings[openings.length - 1];
            openPositionUnannounced(opened);
            fill(opened);

            await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 8_000 });
            expect(venue.stops[0]).toMatchObject({ positionId: "pos-1", slPrice: "38000" });
        },
        30_000,
    );

    it(
        "puts the stop on although the venue's read lags behind its own push (BUG-1037)",
        async () => {
            const openings = await startLiveGrid();
            venue.lagPositions = true;
            openPositionAsPushed(openings[openings.length - 1]);

            await new Promise((resolve) => setTimeout(resolve, 1_500));
            expect(omsService.getPositions().map((p) => p.positionId)).toEqual(["pos-1"]);
            venue.lagPositions = false;

            await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 5_000 });
        },
        30_000,
    );

    it(
        "tries a stop the venue refused again within seconds, and opens nothing meanwhile (BUG-1037)",
        async () => {
            const openings = await startLiveGrid();
            const requests = vi.mocked(exchangeSignedFetch).mock.calls;
            const before = requests.length;
            venue.refuseStops = 2;
            openPositionAsPushed(openings[openings.length - 1]);

            await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 10_000 });

            // Read from the order of the requests: under load the accepted try
            // can follow the refused ones before a poll sees the gap between.
            const sent = requests.slice(before).map(([r]) => {
                const payload = (typeof r.payload === "object" ? r.payload : {}) as Record<string, unknown>;
                if (r.cachyPath.startsWith("/api/tpsl")) return r.action === "pending" ? "read" : "stop";
                return payload.type === "place-order" && payload.tradeSide === "OPEN" ? "open" : "other";
            });
            const untilStopRests = sent.slice(0, sent.lastIndexOf("stop") + 1);
            expect(untilStopRests.filter((r) => r === "stop")).toHaveLength(3);
            expect(untilStopRests).not.toContain("open");
        },
        30_000,
    );

    describe("the trader moves TP and SL at the venue (BUG-1039)", () => {
        const resting = () => venue.orders.filter((o) => o.tradeSide === "OPEN" && o.done !== true).length;
        const reads = () =>
            vi
                .mocked(exchangeSignedFetch)
                .mock.calls.filter(([r]) => r.cachyPath.startsWith("/api/tpsl") && r.action === "pending").length;
        let ahead = 0;
        let clock: { mockRestore: () => void };
        beforeEach(() => {
            const realNow = Date.now.bind(Date);
            ahead = 0;
            clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
        });
        afterEach(() => clock.mockRestore());

        /** Lets the half-minute check come due and waits until it has read the plan. */
        async function check(): Promise<void> {
            const before = reads();
            ahead += 31_000;
            const entry = marketState.getOrCreateSymbol("BTCUSDT");
            entry.lastPriceUpdatedAt = Date.now();
            entry.markPriceUpdatedAt = Date.now();
            await vi.waitFor(() => expect(reads()).toBeGreaterThan(before), { timeout: 8_000 });
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        async function withStop(): Promise<void> {
            const openings = await startLiveGrid();
            openPositionAsPushed(openings[openings.length - 1]);
            await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 5_000 });
        }
        const TP = { tpPrice: "47000", tpStopType: "LAST_PRICE" };

        it(
            "keeps a tightened stop and the take-profit over two checks",
            async () => {
                await withStop();
                const before = resting();
                const theirs = { positionId: "pos-1", slPrice: "39000", slStopType: "MARK_PRICE", ...TP };
                venue.stops = [theirs];

                await check();
                await check();

                expect(venue.stops).toEqual([theirs]);
                expect(venue.tpslSent).toHaveLength(1);
                expect(resting()).toBe(before);
                expect(gridRuntime.stopNotices("grid-live")).toEqual([]);
            },
            30_000,
        );

        it(
            "restores a loosened stop in place with the take-profit as it rests, and does not bring a deleted one back",
            async () => {
                await withStop();
                venue.stops = [{ positionId: "pos-1", slPrice: "37000", slStopType: "MARK_PRICE", ...TP }];

                await check();
                await vi.waitFor(() => expect(venue.tpslSent).toHaveLength(2), { timeout: 8_000 });
                expect(venue.tpslSent[1]).toMatchObject({
                    action: "modify-position",
                    slPrice: "38000",
                    slStopType: "MARK_PRICE",
                    ...TP,
                });
                expect(gridRuntime.stopNotices("grid-live")).toEqual([
                    { kind: "changed", side: "long", from: new Decimal(37000), to: new Decimal(38000) },
                ]);

                venue.stops = [{ positionId: "pos-1", slPrice: "38000", slStopType: "MARK_PRICE" }];
                await check();
                await check();
                expect(venue.tpslSent).toHaveLength(2);

                venue.stops = [];
                await check();
                await vi.waitFor(() => expect(venue.tpslSent).toHaveLength(3), { timeout: 8_000 });
                expect(venue.tpslSent[2]).not.toHaveProperty("tpPrice");
            },
            40_000,
        );

        it(
            "books the close by a tightened stop at its price and ends the grid",
            async () => {
                await withStop();
                const qty = venue.positions[0].size;
                venue.stops = [{ positionId: "pos-1", slPrice: "39000", slStopType: "MARK_PRICE" }];
                await check();

                venue.positions = [];
                venue.stops = [];
                venue.trades.unshift({
                    tradeId: "t-stop",
                    orderId: "venue-stop",
                    side: "SELL",
                    qty,
                    price: "39000",
                    fee: "0.1",
                    ctime: Date.now(),
                });
                pushPosition({ event: "CLOSE", positionId: "pos-1", side: "LONG", qty: "0" });

                await vi.waitFor(() => expect(readGridState("grid-live")?.status).toBe("closed"), { timeout: 10_000 });
                const closes = journalState.entries.filter((e) => e.exitPrice !== undefined);
                expect(closes.map((e) => [String(e.exitPrice), e.status])).toEqual([["39000", "Lost"]]);
                expect(venue.tpslSent).toHaveLength(1);
            },
            40_000,
        );
    });

    describe("the venue keeps refusing the stop (FEAT-1052)", () => {
        const opensPlaced = () => venue.orders.filter((o) => o.tradeSide === "OPEN").length;
        const closesSent = () => venue.orders.filter((o) => o.tradeSide === "CLOSE" && o.orderType === "MARKET");

        async function refusedPosition(tpslDown = false): Promise<number> {
            const openings = await startLiveGrid();
            const placedBefore = opensPlaced();
            venue.refuseStops = tpslDown ? 0 : 1_000;
            venue.tpslDown = tpslDown;
            openPositionAsPushed(openings[openings.length - 1]);
            await vi.waitFor(
                () => expect(gridRuntime.stoplessPositions("grid-live")).toEqual([{ side: "long", positionId: "pos-1" }]),
                { timeout: 8_000 },
            );
            return placedBefore;
        }
        const close = () => gridRuntime.closeStopless("grid-live", "long", "pos-1");

        it(
            "says so, keeps trying, opens nothing and closes nothing by itself",
            async () => {
                const placedBefore = await refusedPosition();
                const triedSoFar = 1_000 - venue.refuseStops;

                await vi.waitFor(() => expect(1_000 - venue.refuseStops).toBeGreaterThan(triedSoFar), { timeout: 8_000 });
                expect(gridRuntime.stoplessPositions("grid-live")).toHaveLength(1);
                expect(opensPlaced()).toBe(placedBefore);
                expect(closesSent()).toHaveLength(0);
                expect(venue.positions).toHaveLength(1);
            },
            30_000,
        );

        it(
            "closes the named position once on the trader's word and ends the grid",
            async () => {
                const placedBefore = await refusedPosition();

                await Promise.all([close(), close()]);

                expect(closesSent()).toHaveLength(1);
                expect(closesSent()[0]).toMatchObject({ positionId: "pos-1", side: "BUY", tradeSide: "CLOSE" });
                await vi.waitFor(() => expect(readGridState("grid-live")?.status).toBe("closed"), { timeout: 8_000 });
                expect(opensPlaced()).toBe(placedBefore);
                expect(gridRuntime.stoplessPositions("grid-live")).toEqual([]);
            },
            30_000,
        );

        it(
            "closes both sides of a neutral grid, the unprotected one first",
            async () => {
                const entry = marketState.getOrCreateSymbol("BTCUSDT");
                entry.lastPrice = new Decimal(42000);
                entry.markPrice = new Decimal(42000);
                const [below] = liveGrid().stop_out;
                const above = { ...below, op: "gt", right: { kind: "constant", value: "46000" } } as typeof below;
                const openings = await startLiveGrid({ side: "neutral", stop_out: [below, above] });
                const take = (order: Record<string, unknown>, positionId: string, side: string) => {
                    venue.positions.push({
                        positionId,
                        symbol: "BTCUSDT",
                        side,
                        size: order.qty,
                        entryPrice: order.price,
                        leverage: "10",
                        marginMode: "ISOLATION",
                        unrealizedPnl: "0",
                    });
                    pushPosition({ event: "OPEN", positionId, side, qty: order.qty });
                    fill(order);
                };
                take(openings.find((o) => o.side === "BUY")!, "pos-long", "LONG");
                await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 5_000 });
                venue.refuseStops = 1_000;
                take(openings.find((o) => o.side === "SELL")!, "pos-short", "SHORT");
                await vi.waitFor(
                    () =>
                        expect(gridRuntime.stoplessPositions("grid-live")).toEqual([
                            { side: "short", positionId: "pos-short" },
                        ]),
                    { timeout: 8_000 },
                );

                await gridRuntime.closeStopless("grid-live", "short", "pos-short");

                expect(closesSent().map((o) => o.positionId)).toEqual(["pos-short", "pos-long"]);
            },
            30_000,
        );

        // The manual test blocks this path in the browser (FEAT-1053).
        it(
            "closes on the trader's word although no TP/SL request gets through",
            async () => {
                await refusedPosition(true);

                await close();

                expect(closesSent()).toHaveLength(1);
                await vi.waitFor(() => expect(readGridState("grid-live")?.status).toBe("closed"), { timeout: 8_000 });
            },
            30_000,
        );

        it(
            "puts the stop on and drops the warning once TP/SL requests get through again",
            async () => {
                await refusedPosition(true);
                venue.tpslDown = false;

                await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 8_000 });
                expect(gridRuntime.stoplessPositions("grid-live")).toEqual([]);
                expect(closesSent()).toHaveLength(0);
            },
            30_000,
        );

        it(
            "sends nothing when a stop rests by now",
            async () => {
                await refusedPosition();
                venue.stops.push({ positionId: "pos-1", slPrice: "38000" });

                expect(await close()).toEqual({ ok: false, reason: "stopless-close:stop-rests" });
                expect(closesSent()).toHaveLength(0);
            },
            30_000,
        );

        it(
            "sends nothing when the position is gone",
            async () => {
                await refusedPosition();
                venue.positions = [];

                expect(await close()).toEqual({ ok: false, reason: "stopless-close:gone" });
                expect(closesSent()).toHaveLength(0);
            },
            30_000,
        );

        it(
            "sends nothing for another account's grid",
            async () => {
                await refusedPosition();
                patchGridState("grid-live", { liveAccountId: "someone-else" });

                expect(await close()).toEqual({ ok: false, reason: "account_unavailable" });
                expect(closesSent()).toHaveLength(0);
            },
            30_000,
        );
    });

    it(
        "keeps the one stop while the position grows, and reads its new average entry (BUG-1037)",
        async () => {
            const openings = await startLiveGrid();
            const opened = openings[openings.length - 1];
            openPositionAsPushed(opened);
            await vi.waitFor(() => expect(venue.stops).toHaveLength(1), { timeout: 5_000 });

            const grown = new Decimal(String(opened.qty)).times(2).toString();
            Object.assign(venue.positions[0], { size: grown, entryPrice: "41500" });
            pushPosition({ event: "UPDATE", positionId: "pos-1", side: "LONG", qty: grown });

            await vi.waitFor(() => expect(omsService.getPositions()[0].entryPrice.toString()).toBe("41500"), {
                timeout: 5_000,
            });
            expect(venue.stops).toHaveLength(1);
        },
        30_000,
    );

    // BUG-1036: the panel reads the open orders on this sync; its own tests cover that half.
    it("asks for a sync once the last cancel of a stop is answered", async () => {
        await startLiveGrid();
        const resting = () => venue.orders.filter((o) => o.done !== true).length;
        expect(resting()).toBeGreaterThan(1);
        const restingAtSync: number[] = [];
        accountState.registerSyncCallback(() => restingAtSync.push(resting()));
        try {
            expect(await gridRuntime.stopGrid("grid-live")).toEqual({ ok: true });
            await vi.waitFor(() => expect(restingAtSync.at(-1)).toBe(0), { timeout: 5_000 });
        } finally {
            accountState.registerSyncCallback(null);
        }
    });

    it(
        "audits a grid's openings and its cancels under the grid's id, and the trader's cancel as manual (BUG-0882)",
        async () => {
            orderAuditService.install();
            orderAuditService.clear();
            const audited = (action: string) => orderAuditService.getEntries().filter((e) => e.action === action);
            const expectAllOfTheGrid = (action: string) => {
                const rows = audited(action);
                expect(rows.length).toBeGreaterThan(0);
                expect(rows.map((e) => [e.outcome, e.botId])).toEqual(rows.map(() => ["sent", "grid-live"]));
            };
            try {
                await startLiveGrid();
                expectAllOfTheGrid("place-order");

                expect(await gridRuntime.stopGrid("grid-live")).toEqual({ ok: true });
                await vi.waitFor(() => expectAllOfTheGrid("cancel-order"), { timeout: 5_000 });

                orderAuditService.clear();
                await tradeService.cancelOrder("BTCUSDT", "manual-1");
                const manual = audited("cancel-order");
                expect(manual).toHaveLength(1);
                expect(manual[0].botId).toBeUndefined();
            } finally {
                orderAuditService.uninstall();
            }
        },
        30_000,
    );

    it(
        "audits a grid's venue stop under the grid's id (BUG-0882)",
        async () => {
            const openings = await startLiveGrid();
            orderAuditService.install();
            orderAuditService.clear();
            const stops = () => orderAuditService.getEntries().filter((e) => e.action === "place-position");
            try {
                openPosition(openings[openings.length - 1]);
                await vi.waitFor(() => expect(stops().length).toBeGreaterThan(0), { timeout: 5_000 });
                const rows = stops();
                expect(rows.map((e) => [e.outcome, e.botId])).toEqual(rows.map(() => ["sent", "grid-live"]));
            } finally {
                orderAuditService.uninstall();
            }
        },
        30_000,
    );

    // A withdrawal must not depend on the grid still being admitted to trade.
    it(
        "sends a grid's cancel although nothing admits the grid any more (BUG-0882)",
        async () => {
            await startLiveGrid();
            registerLiveGridAdmission(() => false);
            orderAuditService.install();
            orderAuditService.clear();
            try {
                await tradeService.cancelOrder("BTCUSDT", "o-1", "grid-live");
                expect(orderAuditService.getEntries().map((e) => [e.action, e.outcome, e.botId])).toContainEqual([
                    "cancel-order",
                    "sent",
                    "grid-live",
                ]);
            } finally {
                orderAuditService.uninstall();
            }
        },
        30_000,
    );

    it(
        "leaves the position its venue stop when the runtime stops",
        async () => {
            const openings = await startLiveGrid();
            openPosition(openings[openings.length - 1]);
            await vi.waitFor(() => expect(venue.stops.length).toBeGreaterThan(0), { timeout: 5_000 });
            const stops = structuredClone(venue.stops);
            const transport = vi.mocked(exchangeSignedFetch);
            await vi.waitFor(() => expect(venue.orders.some((o) => o.tradeSide === "CLOSE")).toBe(true), {
                timeout: 5_000,
            });
            transport.mockClear();

            teardown();
            gridRuntime.configure(null);
            await new Promise((resolve) => setTimeout(resolve, 50));

            expect(venue.stops).toEqual(stops);
            expect(venue.stops[0]).toMatchObject({ positionId: "pos-1" });
            expect(transport.mock.calls.filter(([request]) => request.cachyPath.startsWith("/api/tpsl"))).toEqual([]);
        },
        30_000,
    );

    it(
        "counts a live loss and engages the kill switch without a history sync",
        async () => {
            riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "1");
            const openings = await startLiveGrid();
            const opened = openings[openings.length - 1];
            openPosition(opened);
            await vi.waitFor(() => expect(venue.orders.some((o) => o.tradeSide === "CLOSE")).toBe(true), {
                timeout: 5_000,
            });
            expect(riskState.isKillSwitchEngaged).toBe(false);

            const close = venue.orders.find((o) => o.tradeSide === "CLOSE")!;
            const placedBefore = venue.orders.length;
            venue.positions.splice(0);
            omsService.removePosition("BTCUSDT", "long");
            // The venue reports the close well below the entry: a loss.
            fill(close, "39000");

            await vi.waitFor(() => expect(journalState.entries.some((e) => e.status === "Lost")).toBe(true), {
                timeout: 5_000,
            });
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
            // The grid's own next opening is the order attempt that arms the switch.
            await vi.waitFor(() => expect(riskState.isKillSwitchEngaged).toBe(true), { timeout: 8_000 });
            expect(venue.orders.slice(placedBefore).filter((o) => o.tradeSide === "OPEN")).toEqual([]);
            expect(riskState.historySyncAt(settingsState.activeAccountId)).toBeNull();
        },
        30_000,
    );
});
