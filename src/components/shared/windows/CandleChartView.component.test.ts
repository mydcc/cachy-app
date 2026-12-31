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
 * BUG-0248 regression tests — CandleChartView live-tick reactivity.
 *
 * The chart freeze had two documented root causes, both fixed but never
 * covered by the acceptance-criterion regression test:
 *
 * 1. Svelte 5 reactivity gap (PR #2096): the data `$effect` only read
 *    `marketState.data[symbol]?.klines?.[timeframe]`. `klineBuffers.ts`
 *    updates the forming candle in place (`existingHistory[lastIdx] = …`),
 *    so the array reference never changed and the effect never re-ran — the
 *    fast path (`candleSeries.update()`) never fired on live WebSocket
 *    flushes. The fix references `marketData?.lastUpdated` in the effect.
 * 2. Polling skip (PR #2100): per-timeframe `klinesLastUpdated` staleness.
 *
 * These tests mount the real component against a real Svelte 5 `$state` store
 * proxy (marketState.helper.svelte.ts) and prove the acceptance criteria:
 * in-place updates to `marketState.data[symbol].klines` trigger the fast-path
 * `candleSeries.update()` on every flush, without rebuilding the full series.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import { createChart } from "lightweight-charts";
import type { MarketData } from "../../../stores/market/types";
import { makeReactiveProps } from "./reactiveProps.helper.svelte.ts";

// Reactive store proxy (rune-compiled in .svelte.ts) standing in for the real
// marketState — it exposes the read-only surface the component uses.
vi.mock("../../../stores/market.svelte", async () => {
    const { marketState } = await import("./marketState.helper.svelte.ts");
    return { marketState };
});
import { marketState } from "./marketState.helper.svelte.ts";

// lightweight-charts needs a canvas the happy-dom test env lacks; the series
// mocks double as the spy surface the regression asserts on.
const chart = vi.hoisted(() => {
    // Price === Y for createPriceLine/priceToCoordinate/coordinateToPrice —
    // same trivial 1:1 scale as priceLineManager.test.ts's fake series, so
    // FEAT-0247 drag tests can pick coordinates without a real chart.
    const priceLines = new Map<object, { price: number; title: string }>();
    const rangeSubscribers = new Set<(range: { from: number; to: number } | null) => void>();
    const timeScale = {
        subscribeVisibleLogicalRangeChange: vi.fn(
            (cb: (range: { from: number; to: number } | null) => void) => {
                rangeSubscribers.add(cb);
            },
        ),
        unsubscribeVisibleLogicalRangeChange: vi.fn(
            (cb: (range: { from: number; to: number } | null) => void) => {
                rangeSubscribers.delete(cb);
            },
        ),
        // Non-null range satisfying the scroll-left double check (from < 10).
        getVisibleLogicalRange: vi.fn(() => ({ from: 5, to: 30 })),
        // FEAT-0480: the drawing bridge asks the time scale to convert between
        // timestamps and pixels. Identity keeps the arithmetic readable — no
        // test here asserts on a drawing's position.
        timeToCoordinate: vi.fn((time: number) => Number(time)),
        coordinateToTime: vi.fn((coordinate: number) => coordinate),
    };
    const candleSeries = {
        update: vi.fn(),
        setData: vi.fn(),
        applyOptions: vi.fn(),
        createPriceLine: vi.fn((options: { price: number; title: string; color?: string }) => {
            const state = { price: options.price, title: options.title, color: options.color };
            const handle = {
                applyOptions: (next: { price?: number; title?: string; color?: string }) => {
                    if (next.price !== undefined) state.price = next.price;
                    if (next.title !== undefined) state.title = next.title;
                    if (next.color !== undefined) state.color = next.color;
                },
                options: () => ({ ...state }),
            };
            priceLines.set(handle, state);
            return handle;
        }),
        removePriceLine: vi.fn((line: object) => {
            priceLines.delete(line);
        }),
        priceToCoordinate: vi.fn((price: number) => price),
        coordinateToPrice: vi.fn((coordinate: number) => coordinate),
        // FEAT-0480: drawings paint through a series primitive.
        attachPrimitive: vi.fn(),
        detachPrimitive: vi.fn(),
    };
    return {
        candleSeries,
        priceLines,
        // BUG-0296: capture visible-range subscribers so tests can drive the
        // scroll-left handler without a real chart canvas.
        rangeSubscribers: rangeSubscribers,
        chart: {
            addSeries: vi.fn(() => candleSeries),
            applyOptions: vi.fn(),
            remove: vi.fn(),
            timeScale: vi.fn(() => timeScale),
        },
    };
});
vi.mock("lightweight-charts", () => ({
    createChart: vi.fn(() => chart.chart),
    ColorType: { Solid: 0 },
    CandlestickSeries: Symbol("candlestick"),
    LineSeries: Symbol("line"),
}));

const loadMoreHistoryMock = vi.hoisted(() => vi.fn());
vi.mock("../../../services/marketWatcher", () => ({
    marketWatcher: {
        register: vi.fn(),
        unregister: vi.fn(),
        loadMoreHistory: loadMoreHistoryMock,
    },
}));

// Mutable stand-in for `IndicatorManager._cachedJson` (a string in
// production). Tests change it to prove the settings leg of the fast-path
// guard can actually fail.
const indicatorSettingsMock = vi.hoisted(() => ({ json: "{}" }));

vi.mock("../../../stores/indicator.svelte", () => ({
    indicatorState: {
        ema: {
            enabled: true,
            ema1: { length: 9 },
            ema2: { length: 21 },
            ema3: { length: 50 },
        },
        get _cachedJson() {
            return indicatorSettingsMock.json;
        },
        // The layer itself is mocked below so this regression suite stays
        // focused on live-tick reactivity, not indicator rendering.
        toJSON: () => ({}),
    },
}));

// The IndicatorLayer owns the indicator overlays/sub-panes; in this component
// regression suite it is mocked to a no-op so heavyweight chart-series
// construction (panes, addSeries) never runs under happy-dom.
// `throwOnRender` lets one test exercise the slow path's indicator failure
// branch without breaking the other tests.
const indicatorLayerMock = vi.hoisted(() => ({ throwOnRender: false }));

vi.mock("../../../lib/chart/indicatorLayer", () => ({
    IndicatorLayer: class {
        constructor(_chart: unknown, _getColor: unknown) {}
        render(): void {
            if (indicatorLayerMock.throwOnRender) {
                throw new Error("simulated indicator failure");
            }
        }
        applyTheme(): void {}
        setAvailableHeight(): void {}
        updateHeaderValues(): void {}
        destroy(): void {}
    },
}));

vi.mock("../../../utils/indicators", () => ({
    JSIndicators: { ema: vi.fn((closes: number[]) => closes.map((c) => c)) },
}));

// FEAT-0247 position hydration: PositionsSidebar.svelte is the only other
// place that populates accountState.positions via REST — a chart window
// opened standalone (sidebar not mounted) needs its own fetch or the price
// lines never appear even for a real open position. appFetch is spied on
// directly so the hydration test can assert against it without a real
// network call.
const appFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/appAuth", () => ({
    appFetch: appFetchMock,
}));

// BUG-0565: the chart asks the paper seam first. Null by default (paper off),
// so every existing test below keeps exercising the live path it was written
// for; the paper describe at the end points this at a feed instead.
const paperFeedMock = vi.hoisted(() => ({ current: null as null | {
    positions: () => unknown[];
    pendingOrders: () => unknown[];
    gridChartOverlay: () => {
        levels: Array<{ id: string; price: Decimal; filled: boolean; title: string }>;
        gridOrderIds: Set<string>;
    };
} }));
const gridStoreMock = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock("../../../services/paperAccountFeed", () => ({
    paperAccountFeed: () => paperFeedMock.current,
    // FEAT-0820: tests drive the same store notification that redraws the ladder.
    subscribeGridStore: (listener: () => void) => {
        gridStoreMock.listeners.add(listener);
        return () => gridStoreMock.listeners.delete(listener);
    },
}));

// FEAT-0247 drag-to-modify: the exchange adapter and toast surface are
// spied on directly so the drop tests can assert against them without a
// real network call.
const modifyTpSlOrder = vi.hoisted(() => vi.fn().mockResolvedValue({}));
// BUG-0660: the tpsl store hydrates through the same adapter, so the paper
// regression below seeds the store the way production does — through
// `fetchTpSlOrders`, not by reaching into private state.
const fetchTpSlOrders = vi.hoisted(() => vi.fn());
const activeExchangeMock = vi.hoisted(() =>
    vi.fn(() => ({
        supports: { tpSl: true },
        trading: { modifyTpSlOrder, fetchTpSlOrders },
    })),
);

/*
 * BUG-0663: `ConfirmActionModal` renders through `ModalFrame`, which registers
 * a window with the shared `WindowManager` and renders nothing under a bare
 * component mount. The house stand-in (`PassthroughModalFrame`) renders the
 * dialog's own content inline instead, so this suite drives the real modal —
 * real facts, real buttons, real timestamp — without the window layer. Same
 * seam as the modal's own suite.
 */
vi.mock("../../../components/shared/ModalFrame.svelte", async () => ({
    default: (await import("../../../tests/helpers/PassthroughModalFrame.svelte")).default,
}));
vi.mock("../../../services/exchange", () => ({
    activeExchange: activeExchangeMock,
}));
vi.mock("../../../services/toastService.svelte", () => ({
    toastService: { success: vi.fn(), error: vi.fn(), add: vi.fn() },
}));

import CandleChartView from "./CandleChartView.svelte";
import { toastService } from "../../../services/toastService.svelte";
import { accountState } from "../../../stores/account.svelte";
import { tpSlState } from "../../../stores/tpsl.svelte";
import { TpSlPartialReadError } from "../../../services/tpslNormalize";
import { settingsState } from "../../../stores/settings.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { logger } from "../../../services/logger";
import { confirmationPolicyStore } from "../../../stores/confirmationPolicy.svelte";
import { get } from "svelte/store";
import { _ } from "../../../locales/i18n";
import { BitunixApiError } from "../../../services/trade/tradeErrors";
import { OrderRefusedError } from "../../../services/orderGate";

let host: HTMLElement;
let component: Record<string, unknown> | null = null;
const fakeWindow = { showRightScale: true, currentPrice: undefined as string | undefined };

function makeKlines(times: number[], base = 60000) {
    return times.map((t) => ({
        time: t,
        open: new Decimal(base),
        high: new Decimal(base + 100),
        low: new Decimal(base - 100),
        close: new Decimal(base + 50),
        volume: new Decimal("1000"),
    }));
}

const CANDLE_TIMES = [1700000000000, 1700000060000, 1700000120000];

/** Seed one market's kline series under the shared reactive store proxy. */
function seedMarket(
    symbol: string,
    klines: Record<string, ReturnType<typeof makeKlines>>,
) {
    const data: MarketData = {
        symbol,
        lastPrice: null,
        indexPrice: null,
        // The live price a TP/SL drop is judged against (BUG-0881).
        markPrice: new Decimal(100),
        markPriceUpdatedAt: Date.now(),
        fundingRate: null,
        nextFundingTime: null,
        klines,
        klinesBuffers: new Map(),
        lastUpdated: Date.now(),
    };
    marketState.data[symbol] = data;
}

function seedHistory(symbol = "BTCUSDT") {
    seedMarket(symbol, { "1m": makeKlines(CANDLE_TIMES) });
}

async function settle(rounds = 4) {
    for (let i = 0; i < rounds; i++) {
        flushSync();
        await Promise.resolve();
    }
    flushSync();
}

/**
 * Yield macrotasks until `condition` holds, for reads whose *result* the test
 * asserts on.
 *
 * `settle` above drains the microtask queue, but a signed request resolves
 * off the macrotask one — `crypto.subtle.digest` comes back through libuv, and
 * `signCachyRequest` awaits it before anything reaches `appFetch`. So `settle`
 * returns while the read is still in flight and the assertion sees an empty
 * store. Waiting on the observable removes any guess about how many turns it
 * needs — same shape as the sibling
 * `PositionsSidebar.live-position.component.test.ts`.
 */
async function settleUntil(condition: () => boolean, budgetMs = 3000): Promise<void> {
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline) {
        flushSync();
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("settleUntil: condition never held");
}

beforeEach(() => {
    vi.clearAllMocks();
    marketState.data = {};
    chart.priceLines.clear();
    accountState.positions = [];
    accountState.openOrders = [];
    tpSlState.reset();
    settingsState.accountFor("bitunix").keys = { key: "", secret: "" };
    appFetchMock.mockReset();
    paperFeedMock.current = null;
    gridStoreMock.listeners.clear();
    indicatorSettingsMock.json = "{}";
    indicatorLayerMock.throwOnRender = false;
    // `clearAllMocks` drops call history, not implementations — restated per
    // test so an unstubbed store hydration resolves to "no plans" instead of
    // handing the store an `undefined` list.
    fetchTpSlOrders.mockResolvedValue([]);
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
    accountState.positions = [];
    accountState.openOrders = [];
    tpSlState.reset();
});

describe("BUG-0248 — CandleChartView live tick reactivity (fast path)", () => {
    it("renders the initial history via the slow path (full series)", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        seedHistory();
        await settle();

        expect(chart.candleSeries.setData).toHaveBeenCalled();
    });

    it("takes the candle colours, borders included, from the theme (BUG-1066)", async () => {
        const root = document.documentElement.style;
        root.setProperty("--success-color", "#010203");
        root.setProperty("--danger-color", "#040506");
        try {
            component = mount(CandleChartView, {
                target: host,
                props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
            }) as never;
            await settle();

            expect(vi.mocked(createChart).mock.calls[0]?.[1]).toMatchObject({
                layout: { panes: { separatorColor: expect.any(String) } },
            });
            const [, options] = chart.chart.addSeries.mock.calls[0] as unknown as [unknown, object];
            expect(options).toMatchObject({
                upColor: "#010203",
                borderUpColor: "#010203",
                wickUpColor: "#010203",
                downColor: "#040506",
                borderDownColor: "#040506",
                wickDownColor: "#040506",
            });
        } finally {
            root.removeProperty("--success-color");
            root.removeProperty("--danger-color");
        }
    });

    // No theme is loaded here, so every token is unreadable.
    it("draws with the earlier colours when no theme colour can be read (BUG-1066)", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const crosshair = { color: "rgba(255, 255, 255, 0.2)" };
        const grid = { color: "rgba(255, 255, 255, 0.05)" };
        expect(vi.mocked(createChart).mock.calls[0]?.[1]).toMatchObject({
            layout: { textColor: "#d1d4dc" },
            grid: { vertLines: grid, horzLines: grid },
            rightPriceScale: { borderColor: "rgba(255, 255, 255, 0.1)" },
            crosshair: { vertLine: crosshair, horzLine: crosshair },
        });

        const root = document.documentElement;
        chart.chart.applyOptions.mockClear();
        try {
            root.classList.add("theme-test");
            await settleUntil(() => chart.chart.applyOptions.mock.calls.length > 0);
            expect(chart.chart.applyOptions).toHaveBeenCalledWith(
                expect.objectContaining({
                    layout: expect.objectContaining({ textColor: "#d1d4dc" }),
                    crosshair: {
                        vertLine: expect.objectContaining(crosshair),
                        horzLine: expect.objectContaining(crosshair),
                    },
                }),
            );
        } finally {
            root.classList.remove("theme-test");
        }
    });

    it("recolours only when a chart colour changed, not on any style change (BUG-1066)", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const root = document.documentElement;
        // The observer reports in a microtask and recolours in the next frame.
        const frame = async () => {
            // Let the observer request its frame first, so ours runs after it.
            await new Promise((resolve) => setTimeout(resolve, 0));
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await settle();
        };
        try {
            root.classList.add("theme-test");
            await frame();
            chart.chart.applyOptions.mockClear();
            chart.candleSeries.applyOptions.mockClear();

            root.style.setProperty("--bg-blur", "4px");
            await frame();

            expect(chart.chart.applyOptions).not.toHaveBeenCalled();
            expect(chart.candleSeries.applyOptions).not.toHaveBeenCalled();

            root.style.setProperty("--info-color", "#010203");
            await frame();

            expect(chart.candleSeries.applyOptions).toHaveBeenCalled();
        } finally {
            root.style.removeProperty("--bg-blur");
            root.style.removeProperty("--info-color");
            root.classList.remove("theme-test");
        }
    });

    it("triggers candleSeries.update() on in-place updates to the forming candle", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        seedHistory();
        await settle();
        vi.clearAllMocks();

        // klineBuffers.applySymbolKlines() in-place path: the last element is
        // replaced, the array reference is unchanged, and lastUpdated bumps.
        const arr = marketState.data["BTCUSDT"].klines["1m"];
        arr[arr.length - 1] = {
            ...arr[arr.length - 1],
            close: new Decimal("66000"),
            high: new Decimal("66200"),
        };
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.update).toHaveBeenCalledTimes(1);
        expect(chart.candleSeries.update).toHaveBeenCalledWith(
            expect.objectContaining({ close: 66000, high: 66200 }),
        );
        // Fast path must not rebuild the whole series
        expect(chart.candleSeries.setData).not.toHaveBeenCalled();
    });

    it("re-triggers the effect when only lastUpdated changes (array reference stays the same)", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        seedHistory();
        await settle();
        vi.clearAllMocks();

        // `seedHistory` also used Date.now(); on fast runners both land in the
        // same millisecond, so the value would not change and the effect could
        // not re-run. Bump by one instead of re-reading the clock.
        const stored = marketState.data["BTCUSDT"];
        stored.lastUpdated = (stored.lastUpdated ?? 0) + 1;
        await settle();

        expect(chart.candleSeries.update).toHaveBeenCalledTimes(1);
        expect(chart.candleSeries.setData).not.toHaveBeenCalled();
    });

    it("still full-renders when a new candle extends the history", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        seedHistory();
        await settle();
        vi.clearAllMocks();

        // New candle -> array grows through the store proxy, lastUpdated bumps.
        const data = marketState.data["BTCUSDT"];
        const arr = data.klines["1m"];
        const last = arr[arr.length - 1];
        arr.push({
            time: last.time + 60000,
            open: last.close,
            high: last.close.plus(100),
            low: last.close.minus(100),
            close: last.close.plus(50),
            volume: new Decimal("1000"),
        });
        data.lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
    });

    it("keeps the fast path armed when the indicator step throws during a full render", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        seedHistory();
        await settle();
        expect(chart.candleSeries.setData).toHaveBeenCalled();
        vi.clearAllMocks();

        // Force a slow path (the batch grows) while the indicator layer
        // throws. setData succeeded, so the series is correct and the fast
        // path must stay armed: a broken indicator may not cost a full
        // candle re-render on every tick.
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        indicatorLayerMock.throwOnRender = true;
        const arr = marketState.data["BTCUSDT"].klines["1m"];
        const last = arr[arr.length - 1];
        arr.push({
            time: last.time + 60000,
            open: last.close,
            high: last.close.plus(100),
            low: last.close.minus(100),
            close: last.close.plus(50),
            volume: new Decimal("1000"),
        });
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining("Indicator render failed"),
            expect.any(Error),
        );

        // The failed indicator does not disarm the series: the next tick is
        // a live update, not another full render.
        indicatorLayerMock.throwOnRender = false;
        arr[arr.length - 1] = {
            ...arr[arr.length - 1],
            close: new Decimal("70000"),
        };
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.update).toHaveBeenCalledWith(
            expect.objectContaining({ close: 70000 }),
        );
        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        errorSpy.mockRestore();
    });
});

/*
 * BUG-0709 — a timeframe (or market) switch must rebuild the series.
 *
 * The live-tick fast path used to be armed on "same last candle open time,
 * same array length, same indicator settings" alone. A switch to an interval
 * whose current candle opens at the same instant (5m/15m/1h/4h all do at the
 * top of a 4h bucket) and whose history had already reached the same length
 * therefore looked like a tick: only the last candle was updated and the
 * chart kept the previous interval's candles under the new header.
 */
describe("BUG-0709 — interval and market switches rebuild the series", () => {
    // Aligned to 5m, so a 1m and a 5m candle can open at the same instant.
    const LAST_OPEN_MS = 1700000100000;
    const TIMES_1M = [LAST_OPEN_MS - 120000, LAST_OPEN_MS - 60000, LAST_OPEN_MS];
    const TIMES_5M = [LAST_OPEN_MS - 600000, LAST_OPEN_MS - 300000, LAST_OPEN_MS];

    function lastRenderedSeries(): Array<{ time: number; close: number }> {
        const calls = chart.candleSeries.setData.mock.calls;
        const lastCall = calls[calls.length - 1];
        if (!lastCall) throw new Error("setData was never called");
        return lastCall[0] as Array<{ time: number; close: number }>;
    }

    it("re-renders when the new interval has the same last open time and length", async () => {
        const props = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, { target: host, props }) as never;
        await settle();

        seedMarket("BTCUSDT", {
            "1m": makeKlines(TIMES_1M, 60000),
            "5m": makeKlines(TIMES_5M, 61000),
        });
        await settle();
        expect(chart.candleSeries.setData).toHaveBeenCalled();
        vi.clearAllMocks();

        props.timeframe = "5m";
        await settle();

        // The 5m candles must replace the 1m series, not just the last point.
        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        const series = lastRenderedSeries();
        expect(series.map((c) => c.time)).toEqual(
            TIMES_5M.map((t) => t / 1000),
        );
        expect(series[0].close).toBe(61050);
    });

    it("re-renders when the new market has the same last open time and length", async () => {
        const props = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, { target: host, props }) as never;
        await settle();

        seedMarket("BTCUSDT", { "1m": makeKlines(TIMES_1M, 60000) });
        seedMarket("ETHUSDT", { "1m": makeKlines(TIMES_1M, 62000) });
        await settle();
        expect(chart.candleSeries.setData).toHaveBeenCalled();
        vi.clearAllMocks();

        props.symbol = "ETHUSDT";
        await settle();

        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        const series = lastRenderedSeries();
        expect(series.map((c) => c.time)).toEqual(
            TIMES_1M.map((t) => t / 1000),
        );
        expect(series[0].close).toBe(62050);
    });

    it("keeps the fast path armed for the interval it just rendered", async () => {
        const props = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, { target: host, props }) as never;
        await settle();

        seedMarket("BTCUSDT", {
            "1m": makeKlines(TIMES_1M, 60000),
            "5m": makeKlines(TIMES_5M, 61000),
        });
        await settle();

        props.timeframe = "5m";
        await settle();
        vi.clearAllMocks();

        // A real tick on the newly rendered series still takes the fast path.
        const arr = marketState.data["BTCUSDT"].klines["5m"];
        arr[arr.length - 1] = {
            ...arr[arr.length - 1],
            close: new Decimal("62000"),
        };
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.update).toHaveBeenCalledWith(
            expect.objectContaining({ close: 62000 }),
        );
        expect(chart.candleSeries.setData).not.toHaveBeenCalled();
    });

    it("re-renders when the indicator settings change between ticks", async () => {
        const props = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, { target: host, props }) as never;
        await settle();

        seedMarket("BTCUSDT", { "1m": makeKlines(TIMES_1M, 60000) });
        await settle();
        expect(chart.candleSeries.setData).toHaveBeenCalled();
        vi.clearAllMocks();

        // A settings change must invalidate the rendered-series identity:
        // IndicatorLayer needs the full render even when the candle batch
        // looks unchanged.
        indicatorSettingsMock.json = '{"ema":{"enabled":true}}';
        const arr = marketState.data["BTCUSDT"].klines["1m"];
        arr[arr.length - 1] = {
            ...arr[arr.length - 1],
            close: new Decimal("60500"),
        };
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        expect(chart.candleSeries.update).not.toHaveBeenCalled();
    });

    it("disarms and re-renders when a live update throws", async () => {
        const props = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, { target: host, props }) as never;
        await settle();

        seedMarket("BTCUSDT", { "1m": makeKlines(TIMES_1M, 60000) });
        await settle();
        vi.clearAllMocks();

        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        chart.candleSeries.update.mockImplementationOnce(() => {
            throw new Error("simulated tick failure");
        });

        const arr = marketState.data["BTCUSDT"].klines["1m"];
        arr[arr.length - 1] = {
            ...arr[arr.length - 1],
            close: new Decimal("60500"),
        };
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        // The failed tick cleared the record; the next flush must resync the
        // whole series instead of retrying the same broken update.
        expect(chart.candleSeries.setData).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalled();

        arr[arr.length - 1] = {
            ...arr[arr.length - 1],
            close: new Decimal("60600"),
        };
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        errorSpy.mockRestore();
    });

    it("does not loop when a filtered batch tail can never match the guard", async () => {
        const props = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, { target: host, props }) as never;
        await settle();

        seedMarket("BTCUSDT", { "1m": makeKlines(TIMES_1M, 60000) });
        await settle();
        vi.clearAllMocks();

        // A malformed tail (reachable through unvalidated WS klines) is
        // filtered out of the rendered series, while its time still feeds
        // the guard. A reactive record would re-arm forever here; a plain
        // bookkeeping variable renders once and waits for the next batch.
        const arr = marketState.data["BTCUSDT"].klines["1m"];
        const last = arr[arr.length - 1];
        arr.push({
            time: last.time + 60000,
            open: last.close,
            high: last.close,
            low: last.close,
            close: new Decimal(NaN),
            volume: new Decimal("1000"),
        });
        marketState.data["BTCUSDT"].lastUpdated = Date.now();
        await settle();

        // Only the three valid candles reach the series, and the effect
        // settled instead of hitting Svelte's effect_update_depth_exceeded.
        expect(chart.candleSeries.setData).toHaveBeenCalledTimes(1);
        expect(lastRenderedSeries()).toHaveLength(TIMES_1M.length);
    });
});

/*
 * FEAT-0247 — dragging a TP/SL price line submits a modification.
 *
 * Exercises the actual wiring in CandleChartView (not just PriceLineManager
 * in isolation, see priceLineManager.test.ts): the component creates a
 * PriceLineManager against the real candleSeries, feeds it the position/TP/SL
 * plans from accountState/tpSlState, and on drop calls
 * `activeExchange().trading.modifyTpSlOrder` — the gated (FEAT-0011) path
 * reached through the exchange adapter (FEAT-0016), not tradeService
 * directly.
 */
/*
 * Price-line titles are user-visible, so they must be observed under a locale
 * where they differ from their English source text. Resolving against the real
 * German dictionary keeps the expectation tied to the actual translation
 * instead of a literal copied into the test — and makes an implementation that
 * hardcodes "Entry" fail here rather than pass by coincidence. Every other key
 * falls through to itself: no test in this file asserts on translated chrome,
 * only on prices and mode indices.
 */
vi.mock("../../../locales/i18n", async () => {
    const de = (await import("../../../locales/locales/de.json")).default;
    const translate = (key: string, vars?: Record<string, unknown>) => {
        const hit = key
            .split(".")
            .reduce<unknown>((acc, part) => (acc as Record<string, unknown> | undefined)?.[part], de);
        // Fallback is the key itself, so interpolate `{…}` the way svelte-i18n
        // would — the context-menu tests assert on resolved placeholder values.
        // svelte-i18n nests them under `values`; accept both shapes.
        const values = (vars?.values ?? vars) as Record<string, unknown> | undefined;
        return (typeof hit === "string" ? hit : key).replace(/\{(\w+)\}/g, (whole, name: string) =>
            values && name in values ? String(values[name]) : whole,
        );
    };
    return {
        _: {
            subscribe: (fn: (val: typeof translate) => void) => {
                fn(translate);
                return () => {};
            },
        },
        locale: {
            subscribe: (fn: (val: string) => void) => {
                fn("de");
                return () => {};
            },
        },
        setLocale: vi.fn(),
        i18nReady: Promise.resolve(),
    };
});

describe("FEAT-0247 — dragging a chart TP/SL line", () => {
    function seedPositionAndPlans(unrealizedPnl: Decimal = new Decimal(0)) {
        // The quote the drop is judged against, unless history seeded one.
        if (!marketState.data["BTCUSDT"]) seedMarket("BTCUSDT", {});
        accountState.positions = [
            {
                positionId: "p-1",
                symbol: "BTCUSDT",
                side: "long",
                size: new Decimal(1),
                entryPrice: new Decimal(100),
                leverage: new Decimal(10),
                unrealizedPnl,
                margin: new Decimal(10),
                marginMode: "ISOLATED",
                liquidationPrice: new Decimal(80),
                markPrice: new Decimal(100),
                breakEvenPrice: new Decimal(100),
                marginRate: new Decimal(0),
                realizedPnl: new Decimal(0),
            },
        ] as never;

        vi.spyOn(tpSlState, "ordersFor").mockReturnValue([
            { orderId: "tp-1", symbol: "BTCUSDT", planType: "PROFIT", triggerPrice: "120", status: "NEW" } as never,
            { orderId: "sl-1", symbol: "BTCUSDT", planType: "LOSS", triggerPrice: "90", status: "NEW" } as never,
        ]);
        vi.spyOn(tpSlState, "ensureFresh").mockResolvedValue(undefined);
        vi.spyOn(tpSlState, "invalidate").mockImplementation(() => {});
    }

    function dragSlLineTo(container: HTMLElement, fromY: number, toY: number) {
        container.dispatchEvent(new MouseEvent("mousedown", { clientY: fromY, bubbles: true }));
        container.dispatchEvent(new MouseEvent("mousemove", { clientY: toY, bubbles: true }));
        window.dispatchEvent(new MouseEvent("mouseup"));
    }

    it("renders Entry/Liquidation/TP/SL lines for the position", async () => {
        seedPositionAndPlans();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const prices = [...chart.priceLines.values()].map((l) => l.price).sort((a, b) => a - b);
        expect(prices).toEqual([80, 90, 100, 100, 120]); // Liq, SL, Entry, B/E, TP
    });

    it("measures each level on its own position, on both sides of a hedge account (BUG-1058/1059)", async () => {
        seedPositionAndPlans();
        const long = accountState.positions[0];
        accountState.positions = [
            long,
            { ...long, positionId: "p-2", side: "short", size: new Decimal(4), entryPrice: new Decimal(130) },
        ] as never;
        const plan = (orderId: string, positionId: string, triggerPrice: string, qty?: string) =>
            ({ orderId, symbol: "BTCUSDT", planType: "PROFIT", positionId, triggerPrice, qty, status: "NEW" }) as never;
        vi.mocked(tpSlState.ordersFor).mockReturnValue([
            plan("long-part", "p-1", "120", "0.5"),
            plan("short-all", "p-2", "110"),
            plan("orphan", "gone", "140"),
        ]);
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const titles = [...chart.priceLines.values()].map((l) => l.title).filter((t) => t.startsWith("TP"));
        expect(titles.sort()).toEqual([
            "TP Long: 120 (+20.00% / +10.00)",
            "TP Short: 110 (-15.38% / +80.00)",
            "TP: 140",
        ]);
    });

    it("titles the position lines with the translated labels, not English literals", async () => {
        seedPositionAndPlans();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const titles = vi.mocked(chart.candleSeries.createPriceLine).mock.calls.map(([opts]) => opts.title);
        // German differs from English for `entry`; `liq`/`breakEven` stay the
        // domain abbreviations German trading UIs use, so they cannot carry
        // this assertion — `entry` is what proves the title is translated
        // rather than hardcoded, and a hardcoded "Entry" fails here.
        expect(titles).toContain("Einstieg");
        expect(titles).toContain("Liq.");
        expect(titles).toContain("B/E");
        expect(titles).not.toContain("Entry");
    });

    it("colors the Entry line red when the position is underwater, green when in profit", async () => {
        seedPositionAndPlans(new Decimal(-5));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const entryCallLoss = vi.mocked(chart.candleSeries.createPriceLine).mock.calls.find(
            ([opts]) => opts.title === "Einstieg",
        );
        expect(entryCallLoss?.[0].color).toBe("#ef5350");

        unmount(component as never);
        component = null;
        chart.priceLines.clear();
        vi.clearAllMocks();

        seedPositionAndPlans(new Decimal(5));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const entryCallProfit = vi.mocked(chart.candleSeries.createPriceLine).mock.calls.find(
            ([opts]) => opts.title === "Einstieg",
        );
        expect(entryCallProfit?.[0].color).toBe("#26a69a");
    });

    const entryLine = () =>
        [...chart.priceLines.values()].find((line) => line.title === "Einstieg");

    it("recolours the existing Entry line when the position turns profitable (BUG-1066)", async () => {
        seedPositionAndPlans(new Decimal(-5));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        expect(entryLine()?.color).toBe("#ef5350");

        seedPositionAndPlans(new Decimal(5));
        await settle();

        expect(entryLine()?.color).toBe("#26a69a");
    });

    it("recolours the existing Entry line on a theme switch (BUG-1066)", async () => {
        seedPositionAndPlans(new Decimal(5));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const root = document.documentElement;
        try {
            root.style.setProperty("--success-color", "#010203");
            // A theme switch changes the class on <html>.
            root.classList.add("theme-test");
            await settleUntil(() => entryLine()?.color === "#010203");
        } finally {
            root.style.removeProperty("--success-color");
            root.classList.remove("theme-test");
        }
    });

    it("recolours every line, the candle borders and the separator on a theme switch (BUG-1066)", async () => {
        seedPositionAndPlans(new Decimal(5));
        accountState.openOrders = [
            { orderId: "o-1", symbol: "BTCUSDT", type: "limit", side: "buy", price: new Decimal(70) } as never,
        ];
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        const lines = () =>
            [...chart.priceLines.values()]
                .map((line) => [line.price, (line as { color?: string }).color] as const)
                .sort(([a, x], [b, y]) => a - b || String(x).localeCompare(String(y)));
        expect(lines().map(([price]) => price)).toEqual([70, 80, 90, 100, 100, 120]);

        const root = document.documentElement;
        const tokens = {
            "--success-color": "#010101",
            "--danger-color": "#020202",
            "--warning-color": "#030303",
            "--text-secondary": "#040404",
            "--border-color": "#050505",
        };
        try {
            for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
            root.classList.add("theme-test");
            await settleUntil(() => lines().some(([, color]) => color === "#010101"));

            expect(lines()).toEqual([
                [70, "#040404"], // pending order
                [80, "#020202"], // liquidation
                [90, "#020202"], // stop loss
                [100, "#010101"], // entry, in profit
                [100, "#030303"], // break-even
                [120, "#010101"], // take profit
            ]);
            expect(chart.chart.applyOptions).toHaveBeenCalledWith(
                expect.objectContaining({
                    layout: expect.objectContaining({ panes: { separatorColor: "#050505" } }),
                }),
            );
            expect(chart.candleSeries.applyOptions).toHaveBeenCalledWith(
                expect.objectContaining({ borderUpColor: "#010101", borderDownColor: "#020202" }),
            );
        } finally {
            for (const name of Object.keys(tokens)) root.style.removeProperty(name);
            root.classList.remove("theme-test");
        }
    });

    it("submits modifyTpSlOrder through the exchange adapter on drop", async () => {
        seedPositionAndPlans();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        // SL line sits at price/coordinate 90 (tick size defaults to 0.01
        // here — no symbolMeta in this test's marketState mock).
        dragSlLineTo(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "sl-1",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
            }),
        );
        expect(toastService.success).toHaveBeenCalled();
        expect(tpSlState.invalidate).toHaveBeenCalled();
    });

    it("falls back to the base row id when no plan row is available at drop (BUG-0384)", async () => {
        seedPositionAndPlans();
        // The line is built from a real leg id (`<baseId>-sl`), not the
        // placeholder `sl-1` seedPositionAndPlans uses.
        vi.mocked(tpSlState.ordersFor).mockReturnValue([
            { orderId: "9001-sl", symbol: "BTCUSDT", planType: "LOSS", triggerPrice: "90", status: "NEW" } as never,
        ]);
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        // The row is gone by drop time — pruned, not yet hydrated, or removed
        // mid-drag — so ordersFor() can no longer supply `sourceOrderId`.
        vi.mocked(tpSlState.ordersFor).mockReturnValue([]);

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 90, 95);
        await settle();

        // The venue row id, not the synthetic `<id>-sl` leg id.
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
            }),
        );
    });

    it("keeps the dragged leg's own owner when a position plan and a pending bracket coexist (BUG-0385)", async () => {
        seedPositionAndPlans();
        // Render time: the draggable SL line belongs to the pending bracket
        // (`9001`), so its leg id is `9001-sl`.
        vi.mocked(tpSlState.ordersFor).mockReturnValue([
            { orderId: "9001-sl", symbol: "BTCUSDT", planType: "LOSS", triggerPrice: "90", status: "NEW", sourceOrderId: "9001" } as never,
        ]);
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        // Drop time: the store now answers with the coexisting position plan
        // (`9002`). The symbol-level lookup (the store is keyed by symbol
        // alone) must not hijack the bracket's line.
        vi.mocked(tpSlState.ordersFor).mockReturnValue([
            { orderId: "9002-sl", symbol: "BTCUSDT", planType: "LOSS", triggerPrice: "90", status: "NEW", sourceOrderId: "9002" } as never,
        ]);

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 90, 95);
        await settle();

        // The dragged line's base (`9001`), not the position plan's (`9002`).
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
            }),
        );
    });

    it("shows an error toast and still invalidates the cache when the modification is refused", async () => {
        modifyTpSlOrder.mockRejectedValueOnce(new Error("refused"));
        // BUG-0386 added the log beside the toast because the toast alone gave
        // no reproducible trace; BUG-0660 keeps that contract, so it is
        // asserted rather than assumed to survive.
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        seedPositionAndPlans();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 90, 95);
        await settle();

        expect(warnSpy).toHaveBeenCalledWith(
            "api",
            "TP/SL drag update failed",
            expect.objectContaining({ error: "refused" }),
        );
        expect(toastService.error).toHaveBeenCalled();
        expect(tpSlState.invalidate).toHaveBeenCalled();
    });

    it("does not offer a drag when the exchange doesn't support TP/SL edits", async () => {
        modifyTpSlOrder.mockClear();
        seedPositionAndPlans();
        activeExchangeMock.mockReturnValueOnce({
            supports: { tpSl: false },
            trading: { modifyTpSlOrder },
        } as never);

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
    });

    it("refuses a wrong-side drop before it reaches the exchange (BUG-0550)", async () => {
        seedPositionAndPlans();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        // Long position with entry at 100: a stop above entry is the wrong
        // protection direction and must be rejected locally.
        dragSlLineTo(container, 90, 105);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        // The refusal names the executed values, not just the key: the drop
        // price it rejected and the live price it compared against.
        expect(toastService.error).toHaveBeenCalledWith(expect.stringContaining("105"));
        expect(toastService.error).toHaveBeenCalledWith(expect.stringContaining("100"));
        // The line moved on drop; it goes back to the resting level (BUG-0881).
        expect(tpSlState.invalidate).toHaveBeenCalled();
    });

    it("refuses a drop when no position backs the dragged line (IDEA-0564)", async () => {
        seedPositionAndPlans();
        accountState.positions = [] as never;
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(toastService.error).toHaveBeenCalledTimes(1);
        expect(toastService.error).toHaveBeenCalledWith(expect.stringContaining("SL"));
        expect(toastService.error).toHaveBeenCalledWith(expect.stringContaining("95"));
        expect(toastService.error).toHaveBeenCalledWith(expect.not.stringContaining("{"));
        expect(tpSlState.invalidate).toHaveBeenCalled();
    });

    it.each([
        ["accepts a break-even stop above entry below the market (BUG-0881)", new Decimal(110), 105, 1],
        // 95 is fine by the entry rule: only the stale quote can refuse it.
        ["refuses when the mark is stale, sending nothing (BUG-0881)", null, 95, 0],
    ])("%s", async (_name, mark, level, sends) => {
        seedPositionAndPlans();
        marketState.data["BTCUSDT"].markPrice = mark ?? new Decimal(110);
        if (mark === null) marketState.data["BTCUSDT"].markPriceUpdatedAt = Date.now() - 60_000;
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 90, level);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledTimes(sends);
    });

    it("validates a drop against the dragged leg's own position in hedge mode", async () => {
        // Two legs, one symbol: long entered at 100, short at 200. A stop at
        // 210 is wrong for the long leg and right for the short one, so the
        // drop only proceeds when resolved against the short position.
        const leg = (positionId: string, side: "long" | "short", entry: number) => ({
            positionId,
            symbol: "BTCUSDT",
            side,
            size: new Decimal(1),
            entryPrice: new Decimal(entry),
            leverage: new Decimal(10),
            unrealizedPnl: new Decimal(0),
            margin: new Decimal(10),
            marginMode: "ISOLATED",
            liquidationPrice: new Decimal(80),
            markPrice: new Decimal(entry),
            breakEvenPrice: new Decimal(entry),
            marginRate: new Decimal(0),
            realizedPnl: new Decimal(0),
        });
        // Render time: the draggable SL line belongs to the short leg's plan.
        // seedPositionAndPlans spies ordersFor; the lines below re-point it.
        seedPositionAndPlans();
        accountState.positions = [leg("p-long", "long", 100), leg("p-short", "short", 200)] as never;
        // At a market of 200 a stop at 210 suits only the short leg.
        marketState.data["BTCUSDT"].markPrice = new Decimal(200);
        vi.mocked(tpSlState.ordersFor).mockReturnValue([
            { orderId: "8801-sl", symbol: "BTCUSDT", planType: "LOSS", triggerPrice: "190", status: "NEW", sourceOrderId: "8801", positionId: "p-short" } as never,
        ]);
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector(".chart-container") as HTMLElement;
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        dragSlLineTo(container, 190, 210);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "8801",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "210",
                context: expect.objectContaining({ side: "short" }),
            }),
        );
    });
});

/*
 * FEAT-0247 — a chart window opened without PositionsSidebar mounted must
 * still see an already-open position.
 *
 * accountState.positions is otherwise only REST-hydrated from
 * PositionsSidebar.svelte's onMount (fetchPositions() ->
 * accountState.hydratePositions()) — see BUG-0249's root cause #2. A trader
 * who opens just the chart window, with an already-open real position and
 * no sidebar mounted, would see accountState.positions stay empty forever
 * and no price lines would ever render, even though nothing was wrong with
 * PriceLineManager or the symbol match.
 */
describe("FEAT-0247 — chart-only position hydration", () => {
    it("hydrates accountState.positions on mount when it is empty and API keys are configured", async () => {
        // Key *shapes*, not "k"/"s": this read signs in the browser now, and
        // `signCachyRequest` refuses a key or secret the venue would already
        // have rejected — so stub values that short mean the request is never
        // sent, and the assertion below would fail for the wrong reason.
        settingsState.accountFor("bitunix").keys = {
            key: "test-key-0123456789",
            secret: "test-secret-0123456789",
        };
        appFetchMock.mockResolvedValue({
            json: () =>
                Promise.resolve({
                    success: true,
                    data: {
                        positions: [
                            {
                                symbol: "BTCUSDT",
                                side: "long",
                                size: "1",
                                entryPrice: "100",
                                leverage: "10",
                                unrealizedPnl: "0",
                                margin: "10",
                                marginMode: "isolated",
                                liquidationPrice: "80",
                                markPrice: "100",
                                breakEvenPrice: "100",
                                marginRate: "0",
                                realizedPnl: "0",
                            },
                        ],
                    },
                }),
        });

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settleUntil(() => accountState.positions.length > 0);

        expect(appFetchMock).toHaveBeenCalledWith(
            "/api/positions",
            expect.objectContaining({ method: "POST" }),
        );
        expect(accountState.positions.some((p) => p.symbol === "BTCUSDT")).toBe(true);
    });

    it("does not re-fetch positions when accountState.positions is already populated", async () => {
        settingsState.accountFor("bitunix").keys = { key: "k", secret: "s" };
        accountState.positions = [
            {
                positionId: "p-1",
                symbol: "BTCUSDT",
                side: "long",
                size: new Decimal(1),
                entryPrice: new Decimal(100),
                leverage: new Decimal(10),
                unrealizedPnl: new Decimal(0),
                margin: new Decimal(10),
                marginMode: "ISOLATED",
                liquidationPrice: new Decimal(80),
                markPrice: new Decimal(100),
                breakEvenPrice: new Decimal(100),
                marginRate: new Decimal(0),
                realizedPnl: new Decimal(0),
            },
        ] as never;
        // Orders would still be fetched (independent guard) — seed it too so
        // this test isolates the positions-skip behavior specifically.
        accountState.openOrders = [{ orderId: "o-1", symbol: "BTCUSDT" } as never];

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        expect(appFetchMock).not.toHaveBeenCalled();
    });

    it("does not fetch when no API keys are configured", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        expect(appFetchMock).not.toHaveBeenCalled();
    });
});

/*
 * FEAT-0247 — a resting (unfilled) limit order must show a chart line even
 * before it fills into a position. Raised directly by the person testing
 * this against real Bitunix orders: they want to see it work for a pending
 * limit order first, before trusting it with money on a filled position.
 * accountState.openOrders has the same PositionsSidebar-only REST hydration
 * gap as accountState.positions (BUG-0249's root cause #2) — see the
 * "chart-only position hydration" describe block above.
 */
describe("FEAT-0247 — chart-only pending order hydration", () => {
    it("hydrates accountState.openOrders on mount when empty and API keys are configured", async () => {
        // Keys long enough to pass the client-side shape check: since
        // FEAT-0405 A5 the browser validates before signing, and a short key
        // is refused before any fetch happens.
        settingsState.accountFor("bitunix").keys = { key: "test-key-1234", secret: "test-secret-1234" };
        appFetchMock.mockImplementation((url: string) => {
            if (url === "/api/orders?action=pending") {
                return Promise.resolve({
                    json: () =>
                        Promise.resolve({
                            orders: [
                                {
                                    orderId: "o-1",
                                    symbol: "BTCUSDT",
                                    side: "buy",
                                    type: "limit",
                                    price: "65000",
                                    amount: "1",
                                    filled: "0",
                                    status: "NEW",
                                    ctime: Date.now(),
                                },
                            ],
                        }),
                });
            }
            return Promise.resolve({ json: () => Promise.resolve({ success: true, data: { positions: [] } }) });
        });

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        // Signing settles on a macrotask (crypto.subtle), so a fixed number
        // of microtask rounds is not enough — wait for the hydration itself,
        // the way the positions test above does.
        await settleUntil(() => accountState.openOrders.length > 0);

        expect(appFetchMock).toHaveBeenCalledWith(
            // FEAT-0405 A5b signs reads through exchangeSignedFetch, which
            // carries the action in `?action=` for the route's shape lookup.
            "/api/orders?action=pending",
            expect.objectContaining({ method: "POST" }),
        );
        expect(accountState.openOrders.some((o) => o.orderId === "o-1")).toBe(true);
    });

    it("renders a price line for the resting limit order", async () => {
        settingsState.accountFor("bitunix").keys = { key: "k", secret: "s" };
        accountState.openOrders = [
            {
                orderId: "o-1",
                symbol: "BTCUSDT",
                side: "buy",
                type: "limit",
                price: new Decimal(65000),
                amount: new Decimal(1),
                filled: new Decimal(0),
                status: "NEW",
                timestamp: Date.now(),
            },
        ];

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const prices = [...chart.priceLines.values()].map((l) => l.price);
        expect(prices).toContain(65000);
    });
});

/*
 * BUG-0664 — the FEAT-0247 bracket diagnostic leaked order data to the console.
 *
 * The price-lines effect dumped `orderId`, `tpPrice` and `slPrice` of every
 * resting limit order through raw `console.debug` on every effect pass. That
 * path honours neither the DEV gate nor the `api` log category (off by
 * default), so it fired for users who never enabled API logging — and
 * console output is routinely pasted into public bug reports, carrying order
 * identifiers and bracket levels along with it.
 *
 * The pair below is the whole contract: with the category off nothing reaches
 * the console, and with it on the diagnostic still works. The second test is
 * what keeps the first honest — a fix that simply deleted the diagnostic
 * would pass the first assertion while destroying the FEAT-0247 triage the
 * comment above the call still describes.
 *
 * Scope of the pair: it pins the **`api` category gate**, which is the one
 * that addresses the privacy complaint. The `import.meta.env.DEV` gate in
 * front of it cannot be exercised here — Vitest always runs with DEV truthy,
 * so `logger.debug` takes its branch in both tests. Production reachability
 * is a property of the build, not of this suite.
 */
describe("BUG-0664 — resting-order bracket diagnostic honours the API logging gate", () => {
    const ORDER_ID = "o-4242";

    /** Every level a raw dump could escape through; `logger.log` uses console.log. */
    function captureConsole() {
        const captured: string[] = [];
        const spies = (["debug", "log", "warn", "error"] as const).map((level) =>
            vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
                captured.push(
                    args
                        .map((a) => {
                            if (typeof a === "string") return a;
                            try {
                                return JSON.stringify(a) ?? String(a);
                            } catch {
                                return String(a);
                            }
                        })
                        .join(" "),
                );
            }),
        );
        return { captured, restore: () => spies.forEach((s) => s.mockRestore()) };
    }

    function seedBracketOrder() {
        accountState.openOrders = [
            {
                orderId: ORDER_ID,
                symbol: "BTCUSDT",
                side: "buy",
                type: "limit",
                price: new Decimal(65000),
                amount: new Decimal(1),
                filled: new Decimal(0),
                status: "NEW",
                // The bracket the diagnostic exists to inspect (FEAT-0247).
                tpPrice: "66000",
                slPrice: "64000",
                timestamp: Date.now(),
            },
        ] as never;
    }

    async function mountWithSeededBracket() {
        seedBracketOrder();
        const spy = captureConsole();
        try {
            component = mount(CandleChartView, {
                target: host,
                props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
            }) as never;
            await settle();
            /*
             * The price-lines effect is the one that holds the diagnostic, and
             * the "off" test below asserts on a *negative*. If the effect had
             * not run inside the capture window, that negative would hold for
             * the wrong reason — the classic shape of a test that can never
             * fail. The resting order's entry line proves it did run here,
             * before the spies come back off.
             */
            expect(chart.priceLines.size).toBeGreaterThan(0);
        } finally {
            spy.restore();
        }
        return spy.captured.join("\n");
    }

    it("emits no order id or bracket level while the api category is off (the default)", async () => {
        // The precondition, asserted rather than assumed: `api` is absent from
        // the typed logSettings surface, so `!!logSettings["api"]` is false.
        // Without this line the test could pass for the wrong reason — e.g.
        // after someone turns the category on globally.
        expect(settingsState.debugMode).toBe(false);
        expect((settingsState.logSettings as Record<string, boolean>).api).toBeFalsy();

        const output = await mountWithSeededBracket();

        expect(output).not.toContain(ORDER_ID);
        expect(output).not.toContain("66000");
        expect(output).not.toContain("64000");
    });

    it("still reports the bracket when the api category is enabled", async () => {
        /*
         * No UI writes `logSettings` today — `api` is not even a declared key
         * of the type — so this drives the gate the way a future toggle would,
         * not the way a user can today.
         */
        const previousSettings = settingsState.logSettings;
        const previousDebugMode = settingsState.debugMode;
        settingsState.logSettings = { ...previousSettings, api: true } as typeof previousSettings;
        try {
            const output = await mountWithSeededBracket();

            expect(output).toContain(ORDER_ID);
            // The bracket levels are the diagnostic's actual subject — it
            // exists to answer "did tpPrice/slPrice ever arrive?". Asserting
            // only the id would let a change drop them unnoticed.
            expect(output).toContain("66000");
            expect(output).toContain("64000");
        } finally {
            settingsState.logSettings = previousSettings;
            settingsState.debugMode = previousDebugMode;
        }
    });
});

/*
 * BUG-0296 — history loading stays retryable.
 *
 * A transient kline fetch error used to be reported as `false` ("no more
 * history") by loadMoreHistory, and the chart turned that into
 * `allHistoryLoaded = true` — permanently disabling back-fill for every
 * timeframe of the window until reload. These tests drive the real
 * scroll-left handler through the captured visible-range subscribers:
 *
 * - "error" must NOT end history loading; the next scroll retries.
 * - "exhausted" (successful fetch, nothing older on the exchange) is the
 *   only result that ends it.
 * - switching symbol/timeframe re-arms loading for the new combination.
 */
describe("BUG-0296 — history loading stays retryable", () => {
    function fireScrollLeft(from = 5) {
        for (const cb of [...chart.rangeSubscribers]) {
            cb({ from, to: from + 25 });
        }
    }

    afterEach(() => {
        vi.useRealTimers();
    });

    it("keeps retrying after a failed load attempt (error is not exhaustion)", async () => {
        vi.useFakeTimers();
        seedHistory();
        loadMoreHistoryMock.mockResolvedValue("error");
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        fireScrollLeft();
        // 200ms debounce before loadMore() actually fires
        await vi.advanceTimersByTimeAsync(200);
        expect(loadMoreHistoryMock).toHaveBeenCalledTimes(1);

        // The 500ms refire cooldown passes, then another scroll-left must
        // retry instead of being blocked by allHistoryLoaded.
        await vi.advanceTimersByTimeAsync(600);
        fireScrollLeft();
        await vi.advanceTimersByTimeAsync(200);
        expect(loadMoreHistoryMock).toHaveBeenCalledTimes(2);
    });

    it("stops loading only after an exhausted result", async () => {
        vi.useFakeTimers();
        seedHistory();
        loadMoreHistoryMock.mockResolvedValue("exhausted");
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        fireScrollLeft();
        await vi.advanceTimersByTimeAsync(200);
        expect(loadMoreHistoryMock).toHaveBeenCalledTimes(1);

        // Exhausted -> further scroll-left events must not fetch again.
        await vi.advanceTimersByTimeAsync(600);
        fireScrollLeft();
        await vi.advanceTimersByTimeAsync(200);
        expect(loadMoreHistoryMock).toHaveBeenCalledTimes(1);
    });

    it("re-arms history loading when the timeframe changes", async () => {
        vi.useFakeTimers();
        seedHistory();
        loadMoreHistoryMock.mockResolvedValue("exhausted");
        // A reactive props proxy is the supported way to update a mounted
        // component's inputs — same as the parent window swapping the
        // timeframe without recreating CandleChartView.
        const reactiveProps = makeReactiveProps({
            symbol: "BTCUSDT",
            timeframe: "1m",
            window: fakeWindow,
        });
        component = mount(CandleChartView, {
            target: host,
            props: reactiveProps,
        }) as never;
        await settle();

        fireScrollLeft();
        await vi.advanceTimersByTimeAsync(200);
        expect(loadMoreHistoryMock).toHaveBeenCalledTimes(1);

        // Switch timeframe in the same chart window: the exhausted marker
        // from "1m" must not block "5m".
        reactiveProps.timeframe = "5m";
        await settle();

        fireScrollLeft();
        await vi.advanceTimersByTimeAsync(200);
        expect(loadMoreHistoryMock).toHaveBeenCalledTimes(2);
        expect(loadMoreHistoryMock).toHaveBeenLastCalledWith("BTCUSDT", "5m");
    });
});

/*
 * Chart settings tab wiring: the settings $effect must translate the stored
 * scale mode into lightweight-charts' PriceScaleMode without ever landing on
 * the rebasing modes (Percentage = 2 / IndexedTo100 = 3) — they made absolute
 * price lines unreadable and were removed from settings (#"% scale
 * confusion"). Also pins the local-time formatters reaching the chart.
 */
describe("Chart settings — scale mode & time scale propagation", () => {
    function appliedChartOptions() {
        return vi.mocked(chart.chart.applyOptions).mock.calls.map(
            (call) => call[0] as Record<string, never>,
        );
    }

    it("applies the stored logarithmic scale", async () => {
        settingsState.chartPriceScaleMode = "log";
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const modeCalls = appliedChartOptions()
            .filter((o) => o.rightPriceScale && "mode" in o.rightPriceScale)
            .map((o) => (o.rightPriceScale as { mode: number }).mode);
        expect(modeCalls.length).toBeGreaterThan(0);
        for (const mode of modeCalls) {
            expect([0, 1]).toContain(mode);
        }
        expect(modeCalls.at(-1)).toBe(1);
    });

    it("maps linear to Normal (0)", async () => {
        settingsState.chartPriceScaleMode = "linear";
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const modeCalls = appliedChartOptions()
            .filter((o) => o.rightPriceScale && "mode" in o.rightPriceScale)
            .map((o) => (o.rightPriceScale as { mode: number }).mode);
        expect(modeCalls.at(-1)).toBe(0);

        settingsState.chartPriceScaleMode = "log";
    });

    it("attaches the local-time axis formatters to the chart", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const withFormatters = appliedChartOptions().find(
            (o) => o.timeScale && (o.timeScale as Record<string, unknown>).tickMarkFormatter,
        );
        expect(withFormatters).toBeDefined();
        expect(
            typeof (withFormatters!.timeScale as Record<string, unknown>).tickMarkFormatter,
        ).toBe("function");

        const locCalls = appliedChartOptions()
            .filter((o) => o.localization)
            .map((o) => o.localization as { timeFormatter?: unknown });
        expect(locCalls.length).toBeGreaterThan(0);
        expect(typeof locCalls.at(-1)?.timeFormatter).toBe("function");
    });
});

/**
 * FEAT-0395 — "Alert here".
 *
 * The chart is the entry point; the panel is where a rule is armed. These
 * assert the handover and, just as importantly, that the handover is all it is:
 * a menu that armed something by itself would put an alarm on a trader's
 * account from a single right-click.
 */
describe("FEAT-0395 — creating an alert from the chart", () => {
    function chartContainer(): HTMLElement {
        const el = host.querySelector<HTMLElement>(".chart-container");
        if (!el) throw new Error("no chart container rendered");
        return el;
    }

    function menuItem(): HTMLButtonElement | null {
        return host.querySelector<HTMLButtonElement>('[role="menuitem"]');
    }

    async function mountChart() {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        seedHistory();
        await settle();
    }

    beforeEach(() => {
        alertPanelState.reset("BTCUSDT");
        uiState.toggleAlertsModal(false);
    });

    // coordinateToPrice is 1:1 in the fake series, so a clientY of 60500 is a
    // click at price 60500 — above the seeded last close of 60050.
    async function rightClickAt(price: number) {
        chartContainer().dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: price }),
        );
        await settle();
    }

    it("offers an alert at the price under the cursor", async () => {
        await mountChart();
        await rightClickAt(60500);

        expect(menuItem()?.textContent).toContain("60,500");
    });

    it("hands the clicked level to the panel as a crossing", async () => {
        await mountChart();
        await rightClickAt(60500);
        menuItem()?.click();
        await settle();

        expect(uiState.showAlertsModal).toBe(true);
        expect(alertPanelState.mode).toBe("build");
        expect(alertPanelState.draft.symbol).toBe("BTCUSDT");
        expect(alertPanelState.draft.conditions).toMatchObject({
            of: [
                {
                    kind: "cross",
                    direction: "above",
                    right: { kind: "constant", value: "60500" },
                    timeframe: "1m",
                },
            ],
        });
    });

    it("reads the direction off which side of the price was clicked", async () => {
        await mountChart();
        await rightClickAt(59000);
        menuItem()?.click();
        await settle();

        expect(alertPanelState.draft.conditions).toMatchObject({
            of: [{ direction: "below" }],
        });
    });

    it("arms nothing — the panel still has to be confirmed", async () => {
        await mountChart();
        await rightClickAt(60500);
        menuItem()?.click();
        await settle();

        // notify-only and never validated: the trader has not pressed arm, so
        // nothing has been handed to the core, let alone stored.
        expect(alertPanelState.draft.action.consequence_level).toBe("notify");
        expect(alertPanelState.hasValidated).toBe(false);
    });

    it("is reachable from the keyboard, on the last price", async () => {
        await mountChart();
        chartContainer().dispatchEvent(
            new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true }),
        );
        await settle();

        expect(menuItem()?.textContent).toContain("60,050");
    });

    it("also opens on Shift+F10, the other context-menu shortcut", async () => {
        await mountChart();
        chartContainer().dispatchEvent(
            new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
        );
        await settle();

        expect(menuItem()).not.toBeNull();
    });

    it("closes on Escape without opening the panel", async () => {
        await mountChart();
        await rightClickAt(60500);
        chartContainer().dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        await settle();

        expect(menuItem()).toBeNull();
        expect(uiState.showAlertsModal).toBe(false);
    });

    it("offers nothing before the first candle, rather than an alarm on NaN", async () => {
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        chartContainer().dispatchEvent(
            new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true }),
        );
        await settle();

        expect(menuItem()).toBeNull();
    });
});

/*
 * BUG-0565 — after a mode switch the store is empty and this hydration runs
 * before the simulator's next tick. A live REST read here would stamp the
 * snapshot "live" and the paper book would measure against it, so the paper
 * seam answers first — same branch the PositionsSidebar siblings take.
 */
describe("FEAT-0820 — grid ladder overlay wiring", () => {
    it("draws the feed's grid levels and removes them when the store clears", async () => {
        let levels = [
            { id: "grid-1:0", price: new Decimal(40000), filled: false, title: "Grid level 0" },
            { id: "grid-1:1", price: new Decimal(42000), filled: true, title: "Grid level 1" },
        ];
        const overlay = vi.fn(() => ({ levels, gridOrderIds: new Set<string>() }));
        paperFeedMock.current = {
            positions: () => [],
            pendingOrders: () => [],
            gridChartOverlay: overlay,
        };
        seedHistory();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        expect(overlay).toHaveBeenCalled();
        expect([...chart.priceLines.values()].map((line) => line.price)).toEqual(
            expect.arrayContaining([40000, 42000]),
        );

        levels = [];
        for (const listener of gridStoreMock.listeners) listener();
        await settle();

        expect(
            [...chart.priceLines.values()].some((line) => line.price === 40000 || line.price === 42000),
        ).toBe(false);
    });
});

/*
 * BUG-1035 — in live mode the grid overlay is empty, yet the chart left a
 * grid's orders to it as soon as their client id was known. The Orders tab
 * brought it with its REST read, and the lines vanished.
 */
describe("BUG-1035 — a live grid's resting orders stay on the chart", () => {
    const push = (orderId: string, clientId: string, orderStatus = "NEW", side = "SELL") =>
        accountState.updateOrderFromWs({
            orderId, clientId, orderStatus, symbol: "BTCUSDT", side, type: "LIMIT", price: "42000", qty: "1",
        });
    const rest = (orderId: string, clientId: string, side = "sell") => ({
        orderId, clientId, symbol: "BTCUSDT", side, type: "limit",
        price: "42000", amount: "1", filled: "0", status: "NEW", time: Date.now(),
    });
    const titles = () => [...chart.priceLines.values()].filter((line) => line.price === 42000).map((line) => line.title);

    async function mountChart() {
        seedHistory();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
    }

    // An earlier test may have left the paper book, which takes no pushes.
    beforeEach(() => accountState.reset());
    afterEach(() => accountState.reset());

    it("from the push through the REST read of the Orders tab until they are cancelled", async () => {
        await mountChart();
        expect(titles()).toEqual([]);

        push("1", "grid:g1:s2:open");
        push("2", "manual");
        push("3", "grid:g1:s1:open", "NEW", "BUY");
        await settle();
        const drawn = ["Grid-Verkauf", "Verkauf: 42000", "Grid-Kauf"];
        expect(titles()).toEqual(drawn);

        accountState.hydrateOpenOrders(
            [rest("1", "grid:g1:s2:open"), rest("2", "manual"), rest("3", "grid:g1:s1:open", "buy")] as never,
            "live",
        );
        await settle();
        expect(titles()).toEqual(drawn);

        push("1", "grid:g1:s2:open", "CANCELED");
        push("3", "grid:g1:s1:open", "CANCELED", "BUY");
        await settle();
        expect(titles()).toEqual(["Verkauf: 42000"]);
    });

    it("does not bring back an order that ended while the chart read the orders", async () => {
        settingsState.accountFor("bitunix").keys = { key: "test-key-1234", secret: "test-secret-1234" };
        let answer: (() => void) | undefined;
        appFetchMock.mockImplementation((async (url: string) => {
            if (!String(url).includes("/api/orders")) return { json: async () => ({ data: { positions: [] } }) };
            await new Promise<void>((resolve) => (answer = resolve));
            return { json: async () => ({ orders: [rest("1", "grid:g1:s2:open"), rest("2", "manual")] }) };
        }) as never);
        const begin = vi.spyOn(accountState, "beginOrdersRead");
        await mountChart();
        await settleUntil(() => answer !== undefined);
        const read = begin.mock.results[0].value as { pushes: unknown[] };
        begin.mockRestore();

        push("1", "grid:g1:s2:open");
        push("1", "grid:g1:s2:open", "FILLED");
        answer!();
        await settleUntil(() => accountState.openOrders.length > 0);
        await settle();
        expect(accountState.openOrders.map((order) => order.orderId)).toEqual(["2"]);
        expect(titles()).toHaveLength(1);

        // The read is over and collects nothing more.
        push("3", "manual");
        expect(read.pushes).toHaveLength(2);
    });

    it("leaves a simulated grid's orders to its overlay", async () => {
        paperFeedMock.current = {
            positions: () => [],
            pendingOrders: () => [rest("1", "grid:g1:s2:open"), rest("2", "manual")],
            gridChartOverlay: () => ({ levels: [], gridOrderIds: new Set<string>() }),
        };
        accountState.hydrateOpenOrders([rest("1", "grid:g1:s2:open"), rest("2", "manual")] as never, "paper");
        await mountChart();
        expect(titles()).toHaveLength(1);
        expect(titles()[0]).not.toContain("Grid");
    });
});

describe("BUG-0565 — chart hydrates from the paper feed in paper mode", () => {
    it("takes positions and orders from the feed and never reaches the network", async () => {
        paperFeedMock.current = {
            positions: () => [
                {
                    positionId: "paper-1",
                    symbol: "BTCUSDT",
                    side: "long",
                    size: "1",
                    entryPrice: "50000",
                    leverage: "10",
                    unrealizedPnL: "0",
                    margin: "5000",
                    marginMode: "cross",
                },
            ],
            pendingOrders: () => [
                {
                    orderId: "paper-o-1",
                    symbol: "BTCUSDT",
                    side: "buy",
                    type: "limit",
                    price: "49000",
                    amount: "1",
                    filled: "0",
                    status: "NEW",
                    time: Date.now(),
                },
            ],
            // FEAT-0820: no grid ladder in this fixture, so the overlay is empty.
            gridChartOverlay: () => ({ levels: [], gridOrderIds: new Set<string>() }),
        };
        // Keys configured: without the paper-first branch this would fetch.
        settingsState.accountFor("bitunix").keys = {
            key: "test-key-0123456789",
            secret: "test-secret-0123456789",
        };
        accountState.reset();

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settleUntil(() => accountState.positions.length > 0);

        expect(appFetchMock).not.toHaveBeenCalled();
        expect(accountState.positions.some((p) => p.positionId === "paper-1")).toBe(true);
        expect(accountState.openOrders.some((o) => o.orderId === "paper-o-1")).toBe(true);
        expect(accountState.snapshotMode).toBe("paper");
    });
});

/*
 * BUG-0660 — paper-mode TP/SL drag never worked.
 *
 * The live half of this was fixed by BUG-0386, which recovers the venue row id
 * from the synthetic leg id by string surgery — `stripLegSuffix`, guarded to a
 * **numeric** base, because Bitunix order ids are numeric. Paper plan rows are
 * grouped under a non-numeric id (`paper-tpsl-3`), so the guard declined them,
 * the leg id `paper-tpsl-3-tp` went to the venue verbatim, and
 * `paperExchange.modifyTpSlPlan` — which matches on `planGroupId` — found
 * nothing and threw `PAPER_NO_ORDER` / `tradeErrors.orderNotFound`.
 *
 * The fix is not a wider regex (see the hard constraint in the backlog item:
 * a real venue id ending in `-tp`/`-sl` would then be truncated and sent to an
 * endpoint that resolves orders by id alone). It is an exact lookup of the
 * dragged line's own row in the store, which is where the venue row id already
 * sits as `sourceOrderId` for every venue, numeric or not.
 */
describe("BUG-0660 — paper TP/SL drag addresses the plan row, not the synthetic leg", () => {
    const PAPER_GROUP = "paper-tpsl-3";

    /*
     * `vi.spyOn` implementations outlive the test that created them — the
     * config sets `clearMocks: false` and there is no `restoreMocks` — so the
     * FEAT-0247 block's `ordersFor` / `ensureFresh` spies would otherwise still
     * be in place here. This block needs the *real* store: the defect is
     * precisely what the store knows and the drop path fails to use.
     */
    beforeEach(() => {
        for (const method of [tpSlState.ordersFor, tpSlState.ensureFresh, tpSlState.invalidate]) {
            (method as unknown as { mockRestore?: () => void }).mockRestore?.();
        }
        // Re-spied so the post-drop refetch stays observable. A no-op keeps the
        // drop from kicking a real fetch off behind the assertion; the real
        // `ensureFresh` would early-return on the 30s freshness window anyway.
        vi.spyOn(tpSlState, "invalidate").mockImplementation(() => {});
    });

    /*
     * `tpSlState` is a module-level singleton shared with the whole file. This
     * block re-installs an `invalidate` spy that would otherwise stay on it
     * permanently — harmless while this is the last describe, but a block
     * appended below would then inherit a no-op `invalidate` and pass an
     * `expect(...).toHaveBeenCalled()` for the wrong reason. Plain `vi.fn()`
     * mocks (`fetchTpSlOrders`, `modifyTpSlOrder`) are untouched by this:
     * `restoreAllMocks` only restores spies created with a restore callback.
     */
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function seedPaperPosition() {
        if (!marketState.data["BTCUSDT"]) seedMarket("BTCUSDT", {});
        accountState.positions = [
            {
                positionId: "paper-1",
                symbol: "BTCUSDT",
                side: "long",
                size: new Decimal(1),
                entryPrice: new Decimal(100),
                leverage: new Decimal(10),
                unrealizedPnl: new Decimal(0),
                margin: new Decimal(10),
                marginMode: "ISOLATED",
                liquidationPrice: new Decimal(80),
                markPrice: new Decimal(100),
                breakEvenPrice: new Decimal(100),
                marginRate: new Decimal(0),
                realizedPnl: new Decimal(0),
            },
        ] as never;
    }

    /**
     * Hydrates the store the way production does — one venue row per plan,
     * split into legs by `normalizeTpSlRow`, exactly as `paperExchange`'s
     * `tpSlRows` emits them under a non-numeric group id.
     */
    async function seedPlanRow(baseId: string) {
        fetchTpSlOrders.mockResolvedValue([
            {
                orderId: `${baseId}-tp`,
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "120",
                status: "NEW",
                sourceOrderId: baseId,
                positionId: "paper-1",
            },
            {
                orderId: `${baseId}-sl`,
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "90",
                status: "NEW",
                sourceOrderId: baseId,
                positionId: "paper-1",
            },
        ]);
        await tpSlState.ensureFresh();
    }

    /**
     * Two TP legs on one symbol: the dragged line's owner is not the first one.
     * A symbol can rest several plans per leg type (BUG-0524), so this is the shape
     * where the BUG-0385 ownership comparison has to decide, not the store
     * lookup alone — and where picking the wrong row would modify a real plan
     * the trader never touched.
     */
    async function seedTwoTpRows() {
        fetchTpSlOrders.mockResolvedValue([
            {
                orderId: `${PAPER_GROUP}-tp`,
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "120",
                status: "NEW",
                sourceOrderId: PAPER_GROUP,
                positionId: "paper-1",
            },
            {
                orderId: "paper-tpsl-4-tp",
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "140",
                status: "NEW",
                sourceOrderId: "paper-tpsl-4",
                positionId: "paper-1",
            },
        ]);
        await tpSlState.ensureFresh();
    }

    async function mountWithPlanRow(baseId: string, hydrate: () => Promise<void> = () => seedPlanRow(baseId)) {
        seedPaperPosition();
        await hydrate();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector<HTMLElement>(".chart-container");
        if (!container) throw new Error("no chart container rendered");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);
        return container;
    }

    /** Price === Y in the fake series, so clientY picks the price. */
    function dragLine(container: HTMLElement, fromY: number, toY: number) {
        container.dispatchEvent(new MouseEvent("mousedown", { clientY: fromY, bubbles: true }));
        container.dispatchEvent(new MouseEvent("mousemove", { clientY: toY, bubbles: true }));
        window.dispatchEvent(new MouseEvent("mouseup"));
    }

    it("sends the plan row id when a paper leg is dragged", async () => {
        const container = await mountWithPlanRow(PAPER_GROUP);

        // TP rests at 120; drag it to 130 (above the entry at 100, so the
        // direction is valid for a long).
        dragLine(container, 120, 130);
        await settle();

        // The venue row id the paper simulator matches on `planGroupId`, not
        // the synthetic `paper-tpsl-3-tp` leg id that produced the
        // `orderNotFound` toast.
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: PAPER_GROUP,
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "130",
            }),
        );
        expect(toastService.success).toHaveBeenCalled();
        expect(toastService.error).not.toHaveBeenCalled();
        expect(tpSlState.invalidate).toHaveBeenCalled();
    });

    it("still sends the base row id for a numeric venue leg (BUG-0386)", async () => {
        const container = await mountWithPlanRow("9001");

        dragLine(container, 120, 130);
        await settle();

        // The store lookup and `stripLegSuffix` must agree here; if they ever
        // diverge the live path silently addresses the wrong row.
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "130",
            }),
        );
    });

    it("falls back to the base row id when the store holds no row for it", async () => {
        // Since BUG-0665 `updateFromWs` names the row from the frame itself,
        // so a pushed leg does carry `sourceOrderId`. The shape this seeds by
        // hand is still reachable for reasons the push is not responsible
        // for: a row the store never held, and one it no longer holds because
        // the leg was pruned. That is the shape the store lookup cannot
        // answer, and it is what `stripLegSuffix` is still here for.
        async function hydrateWithoutSourceOrderId() {
            fetchTpSlOrders.mockResolvedValue([
                {
                    orderId: "9001-tp",
                    symbol: "BTCUSDT",
                    planType: "PROFIT",
                    triggerPrice: "120",
                    status: "NEW",
                    // No sourceOrderId — the row id is not resolvable from the
                    // store, whatever put the leg there.
                },
            ]);
            await tpSlState.ensureFresh();
        }
        const container = await mountWithPlanRow("9001", hydrateWithoutSourceOrderId);

        dragLine(container, 120, 130);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "130",
            }),
        );
    });

    it("addresses the dragged line's own row when the store shifts under it (BUG-0385)", async () => {
        const container = await mountWithPlanRow(PAPER_GROUP, seedTwoTpRows);

        // Both take-profits have a line (BUG-1058); the drag must address the
        // one the trader moved, never the other plan of the symbol.
        dragLine(container, 120, 135);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: PAPER_GROUP,
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "135",
            }),
        );
        expect(toastService.error).not.toHaveBeenCalled();
    });
});

/*
 * BUG-0661 — "the venue updated, the display did not" has to be visible.
 *
 * A drag that succeeded but whose refetch failed leaves the chart showing the
 * old trigger price. `tpSlState.error` was rendered only in the TP/SL tab
 * (`TpSlList.svelte`), so a trader looking at the chart had no way to tell a
 * resting stop from a stale line — the exact situation the drag's own comment
 * says the refetch exists to prevent. The banner below is the visible half of
 * the fix: it appears only while the store holds a fetch error, and it names
 * the underlying message rather than a generic "something went wrong".
 */
describe("BUG-0661 — a failed post-drag refetch is visible on the chart", () => {
    beforeEach(() => {
        // `vi.spyOn` implementations outlive the test that created them (the
        // config sets `clearMocks: false`, no `restoreMocks`), so the
        // FEAT-0247 block's spies would still be in place. This block needs
        // the real store: the defect is that a real fetch failed.
        for (const method of [tpSlState.ordersFor, tpSlState.ensureFresh, tpSlState.invalidate]) {
            (method as unknown as { mockRestore?: () => void }).mockRestore?.();
        }
        accountState.positions = [
            {
                positionId: "p-1",
                symbol: "BTCUSDT",
                side: "long",
                size: new Decimal(1),
                entryPrice: new Decimal(100),
                leverage: new Decimal(10),
                unrealizedPnl: new Decimal(0),
                margin: new Decimal(10),
                marginMode: "ISOLATED",
                liquidationPrice: new Decimal(80),
                markPrice: new Decimal(100),
                breakEvenPrice: new Decimal(100),
                marginRate: new Decimal(0),
                realizedPnl: new Decimal(0),
            },
        ] as never;
    });

    function staleBanner(): HTMLElement | null {
        return host.querySelector<HTMLElement>("[data-testid='tp-sl-stale']");
    }

    async function mountWithFailingFetch() {
        fetchTpSlOrders.mockRejectedValue(new Error("dashboard.alerts.noApiKeys"));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settleUntil(() => tpSlState.error !== null);
    }

    // BUG-0942 — with no position and no plan there is no level that could be
    // out of date, so the failure says nothing about this chart.
    it("stays silent when the symbol has no position and no plan", async () => {
        accountState.positions = [] as never;
        await mountWithFailingFetch();
        expect(staleBanner()).toBeNull();
    });

    // The other half: with a position on screen, a failed read must still warn,
    // even though no plan line is drawn for it.
    it("warns for an open position when the plan read throws", async () => {
        await mountWithFailingFetch();
        expect(staleBanner()).not.toBeNull();
    });

    // BUG-0941 — one symbol's failed read is a per-symbol fact: the position it
    // concerns warns, an unrelated symbol's failure says nothing here.
    it("warns for a position whose own symbol could not be read", async () => {
        fetchTpSlOrders.mockRejectedValue(new TpSlPartialReadError([], ["BTCUSDT"]));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settleUntil(() => tpSlState.isStale("BTCUSDT"));
        expect(tpSlState.error).toBeNull();
        expect(staleBanner()).not.toBeNull();
    });

    it("stays silent when only another symbol could not be read", async () => {
        fetchTpSlOrders.mockRejectedValue(new TpSlPartialReadError([], ["ETHUSDT"]));
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settleUntil(() => tpSlState.isStale("ETHUSDT"));
        expect(staleBanner()).toBeNull();
    });

    it("warns on the chart once the post-mutation refetch has failed", async () => {
        // The mount-time hydration succeeds, so the banner cannot be showing
        // for an unrelated reason — only the post-drop refetch fails.
        fetchTpSlOrders.mockResolvedValueOnce([
            {
                orderId: "9001-sl",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "90",
                status: "NEW",
                sourceOrderId: "9001",
            },
        ]);

        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();
        expect(staleBanner()).toBeNull();

        fetchTpSlOrders.mockRejectedValue(new Error("tp/sl endpoint unreachable"));
        const container = host.querySelector<HTMLElement>(".chart-container");
        if (!container) throw new Error("no chart container rendered");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);

        container.dispatchEvent(new MouseEvent("mousedown", { clientY: 90, bubbles: true }));
        container.dispatchEvent(new MouseEvent("mousemove", { clientY: 95, bubbles: true }));
        window.dispatchEvent(new MouseEvent("mouseup"));

        await settleUntil(() => tpSlState.error !== null);
        expect(staleBanner()).not.toBeNull();
        // The banner must be a translated sentence, never the store's raw
        // error: that string is an i18n key in production
        // (`dashboard.alerts.noApiKeys`, `apiErrors.generic`), so asserting
        // against the English source or the raw key would pin the wrong
        // contract. German differs from English here, which also proves the
        // text goes through the dictionary rather than a hardcoded literal.
        const text = staleBanner()?.textContent ?? "";
        expect(text).toContain("TP/SL-Niveaus für BTCUSDT");
        expect(text).not.toContain("tp/sl endpoint unreachable");
        expect(text).not.toContain("apiErrors");
    });
});

/*
 * BUG-0663 — a chart TP/SL drag is a modify, and the settings toggle that
 * covers modifications did nothing to it.
 *
 * `/api/tpsl` carries the wire action `modify`, which is not a member of the
 * confirmation catalogue, so the gate read the policy off the wire and found
 * nothing to ask about: one gesture, no dialog, mutation gone. The UI
 * implied a protection that structurally could not exist for this action.
 *
 * The policy store is the real one here — the toggle a user actually flips
 * has to be the thing under test, or the test only proves a mock is wired.
 */
describe("BUG-0663 — a TP/SL drag obeys the modify-order confirmation policy", () => {
    beforeEach(() => {
        for (const method of [tpSlState.ordersFor, tpSlState.ensureFresh, tpSlState.invalidate]) {
            (method as unknown as { mockRestore?: () => void }).mockRestore?.();
        }
        accountState.positions = [
            {
                positionId: "p-1",
                symbol: "BTCUSDT",
                side: "long",
                size: new Decimal(1),
                entryPrice: new Decimal(100),
                leverage: new Decimal(10),
                unrealizedPnl: new Decimal(0),
                margin: new Decimal(10),
                marginMode: "ISOLATED",
                liquidationPrice: new Decimal(80),
                markPrice: new Decimal(100),
                breakEvenPrice: new Decimal(100),
                marginRate: new Decimal(0),
                realizedPnl: new Decimal(0),
            },
        ] as never;
    });

    afterEach(() => {
        confirmationPolicyStore.reset();
        vi.restoreAllMocks();
    });

    async function mountWithPlan() {
        if (!marketState.data["BTCUSDT"]) seedMarket("BTCUSDT", {});
        fetchTpSlOrders.mockResolvedValue([
            {
                orderId: "9001-sl",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "90",
                status: "NEW",
                sourceOrderId: "9001",
                positionId: "p-1",
            },
        ]);
        await tpSlState.ensureFresh();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector<HTMLElement>(".chart-container");
        if (!container) throw new Error("no chart container rendered");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);
        return container;
    }

    function dragSl(container: HTMLElement, fromY: number, toY: number) {
        container.dispatchEvent(new MouseEvent("mousedown", { clientY: fromY, bubbles: true }));
        container.dispatchEvent(new MouseEvent("mousemove", { clientY: toY, bubbles: true }));
        window.dispatchEvent(new MouseEvent("mouseup"));
    }

    /*
     * The dialog's buttons by their German labels — which differ from the
     * English source, so a hardcoded English string cannot match. The modal
     * renders inline through the passthrough frame, so `host` is the scope.
     */
    function dialogButton(label: string): HTMLButtonElement | null {
        return (
            [...host.querySelectorAll<HTMLButtonElement>("button")].find(
                (b) => b.textContent?.trim() === label,
            ) ?? null
        );
    }

    it("asks before sending when the policy requires it", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        const container = await mountWithPlan();

        dragSl(container, 90, 95);
        await settle();

        // Nothing sent yet, and the dialog is up. Asserting only that a modal
        // rendered would pass even if the mutation went out behind it, so the
        // dispatch is checked absent first.
        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(dialogButton("Bestätigen")).not.toBeNull();
    });

    it("sends the modify with the confirmation timestamp once confirmed", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        const container = await mountWithPlan();

        dragSl(container, 90, 95);
        await settle();
        dialogButton("Bestätigen")?.click();
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
                // The gate refuses the action without this, so an absent
                // timestamp fails loudly here rather than at the venue.
                confirmedAt: expect.any(Number),
            }),
        );
    });

    it("sends nothing and refetches when the dialog is cancelled", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        const container = await mountWithPlan();

        dragSl(container, 90, 95);
        await settle();
        const cancel = dialogButton("Abbrechen");
        if (!cancel) throw new Error("no cancel button rendered");
        // This block runs against the real store (spies restored in
        // `beforeEach`), so the refetch assertion installs its own spy —
        // before the click, not after.
        const invalidate = vi.spyOn(tpSlState, "invalidate");
        cancel.click();
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(invalidate).toHaveBeenCalled();
    });

    it("sends straight through when the policy is off", async () => {
        confirmationPolicyStore.setRequired("modify-order", false);
        const container = await mountWithPlan();

        dragSl(container, 90, 95);
        await settle();

        expect(dialogButton("Bestätigen")).toBeNull();
        expect(modifyTpSlOrder).toHaveBeenCalledTimes(1);
        const [sent] = modifyTpSlOrder.mock.calls[0];
        expect(sent).toEqual(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
            }),
        );
        // `objectContaining({ confirmedAt: undefined })` cannot tell an
        // absent key from an explicit undefined — and the distinction is the
        // point, because a present-but-undefined key still routes the gate's
        // question differently from a missing one in a spread merge.
        expect("confirmedAt" in (sent as Record<string, unknown>)).toBe(false);
        expect("confirmAs" in (sent as Record<string, unknown>)).toBe(false);
    });

    it("refetches the superseded level when a second drop replaces the first", async () => {
        confirmationPolicyStore.setRequired("modify-order", true);
        const container = await mountWithPlan();

        dragSl(container, 90, 95);
        await settle();
        expect(dialogButton("Bestätigen")).not.toBeNull();

        // The first drop's line already moved optimistically. The second drop
        // replaces the pending request — without a correction the chart would
        // keep showing the first dragged price, which the venue never held.
        const invalidate = vi.spyOn(tpSlState, "invalidate");
        dragSl(container, 90, 97);
        await settle();

        expect(invalidate).toHaveBeenCalled();
        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        dialogButton("Bestätigen")?.click();
        await settle();

        // Last wins: the dialog confirms the second drop's price, not the first's.
        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({ triggerPrice: "97" }),
        );
    });
});

/*
 * BUG-0662 — a stale plan row was validated against the wrong position.
 *
 * `handleTpSlDrop` resolved the validation context by symbol and only
 * consulted the plan when the symbol alone was ambiguous:
 *
 *     let position = candidates.length === 1 ? candidates[0] : undefined;
 *     if (position === undefined && plan?.sourceOrderId === baseId && ...) { ... }
 *
 * The single-candidate shortcut therefore short-circuited the ownership
 * check. With one open position on the symbol and a stale plan belonging
 * to a *closed* one, the drop was validated against the open position's
 * entry and side while `venueOrderId` resolved to the stale plan's row —
 * landing a stop on the wrong side of its own entry, where it either fires
 * at once or never fires.
 *
 * The gate cannot catch this: `tpSlService` builds the displayed
 * `positionSide`/`entryPrice` from caller-supplied context and the gate
 * validates the payload against that same value.
 */
describe("BUG-0662 — the drag validates against the plan's own position", () => {
    beforeEach(() => {
        // The FEAT-0247 and BUG-0660 blocks leave `vi.spyOn` implementations
        // behind (`clearMocks: false`, no `restoreMocks`). This block needs the
        // real store and the real position resolution.
        for (const method of [tpSlState.ordersFor, tpSlState.ensureFresh, tpSlState.invalidate]) {
            (method as unknown as { mockRestore?: () => void }).mockRestore?.();
        }
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function openPosition(positionId: string, entry = 100) {
        return {
            positionId,
            symbol: "BTCUSDT",
            side: "long",
            size: new Decimal(1),
            entryPrice: new Decimal(entry),
            leverage: new Decimal(10),
            unrealizedPnl: new Decimal(0),
            margin: new Decimal(10),
            marginMode: "ISOLATED",
            liquidationPrice: new Decimal(80),
            markPrice: new Decimal(entry),
            breakEvenPrice: new Decimal(entry),
            marginRate: new Decimal(0),
            realizedPnl: new Decimal(0),
        };
    }

    /** One SL leg resting at 90, owned by `planPositionId` if one is named. */
    async function hydrateSlLeg(planPositionId?: string) {
        fetchTpSlOrders.mockResolvedValue([
            {
                orderId: "9001-sl",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "90",
                status: "NEW",
                sourceOrderId: "9001",
                ...(planPositionId !== undefined ? { positionId: planPositionId } : {}),
            },
        ]);
        await tpSlState.ensureFresh();
    }

    async function mountWithPositions(positions: unknown[], planPositionId?: string) {
        if (!marketState.data["BTCUSDT"]) seedMarket("BTCUSDT", {});
        accountState.positions = positions as never;
        await hydrateSlLeg(planPositionId);
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector<HTMLElement>(".chart-container");
        if (!container) throw new Error("no chart container rendered");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);
        return container;
    }

    /** Price === Y in the fake series, so clientY picks the price. */
    function dragSl(container: HTMLElement, fromY: number, toY: number) {
        container.dispatchEvent(new MouseEvent("mousedown", { clientY: fromY, bubbles: true }));
        container.dispatchEvent(new MouseEvent("mousemove", { clientY: toY, bubbles: true }));
        window.dispatchEvent(new MouseEvent("mouseup"));
    }

    it("refuses a drop whose plan belongs to a position that is no longer open", async () => {
        // The only open position is `p-new`. The dragged plan belongs to
        // `p-old`, which has since closed — so the symbol looks unambiguous
        // while the plan's owner is gone. There is nothing to validate against.
        const container = await mountWithPositions([openPosition("p-new")], "p-old");

        dragSl(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(toastService.error).toHaveBeenCalled();
    });

    it("validates against the position the plan names, not the symbol's only one", async () => {
        // Hedge mode: two open positions on one symbol, plan owns `p-short`.
        // A stop at 210 is wrong for the long (entry 100) and right for the
        // short (entry 200), so this only proceeds when the plan's own
        // position is the one consulted.
        const container = await mountWithPositions(
            [openPosition("p-long", 100), { ...openPosition("p-short", 200), side: "short" }],
            "p-short",
        );

        dragSl(container, 90, 210);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "210",
                context: expect.objectContaining({ side: "short" }),
            }),
        );
    });

    it("still drops for a single open position when the plan names none (BUG-0662 AC3)", async () => {
        // The venue does not always return a positionId on a plan row, so the
        // single-candidate shortcut has to survive where there is no evidence
        // to contradict it — otherwise this fix trades a wrong-position drop
        // for a false refusal on every such plan.
        const container = await mountWithPositions([openPosition("p-new")], undefined);

        dragSl(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
            }),
        );
    });
});

/*
 * BUG-0969 — chart TP/SL drag error surfacing and synthetic leg id refusal.
 *
 * Mirrors TpSlEditModal's `getDisplayMessage` pattern so a `BitunixApiError`
 * surfaces the venue's raw message (or code fallback) instead of the literal
 * i18n key `apiErrors.generic`, and refuses a synthetic leg id locally when
 * the stored row is missing and no numeric base id can be recovered.
 */
describe("BUG-0969 — chart TP/SL drag error surfacing and synthetic leg id refusal", () => {
    beforeEach(() => {
        for (const method of [tpSlState.ordersFor, tpSlState.ensureFresh, tpSlState.invalidate]) {
            (method as unknown as { mockRestore?: () => void }).mockRestore?.();
        }
        confirmationPolicyStore.reset();
    });

    afterEach(() => {
        confirmationPolicyStore.reset();
        vi.restoreAllMocks();
    });

    function openLongPosition(positionId = "p-1") {
        return {
            positionId,
            symbol: "BTCUSDT",
            side: "long",
            size: new Decimal(1),
            entryPrice: new Decimal(100),
            leverage: new Decimal(10),
            unrealizedPnl: new Decimal(0),
            margin: new Decimal(10),
            marginMode: "ISOLATED",
            liquidationPrice: new Decimal(80),
            markPrice: new Decimal(100),
            breakEvenPrice: new Decimal(100),
            marginRate: new Decimal(0),
            realizedPnl: new Decimal(0),
        };
    }

    async function mountWithSlRow(row: Record<string, unknown>) {
        if (!marketState.data["BTCUSDT"]) seedMarket("BTCUSDT", {});
        accountState.positions = [openLongPosition()] as never;
        fetchTpSlOrders.mockResolvedValue([row]);
        await tpSlState.ensureFresh();
        component = mount(CandleChartView, {
            target: host,
            props: { symbol: "BTCUSDT", timeframe: "1m", window: fakeWindow },
        }) as never;
        await settle();

        const container = host.querySelector<HTMLElement>(".chart-container");
        if (!container) throw new Error("no chart container rendered");
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
            top: 0, left: 0, bottom: 300, right: 300, width: 300, height: 300, x: 0, y: 0,
            toJSON: () => ({}),
        } as DOMRect);
        return container;
    }

    function dragSl(container: HTMLElement, fromY: number, toY: number) {
        container.dispatchEvent(new MouseEvent("mousedown", { clientY: fromY, bubbles: true }));
        container.dispatchEvent(new MouseEvent("mousemove", { clientY: toY, bubbles: true }));
        window.dispatchEvent(new MouseEvent("mouseup"));
    }

    it("surfaces the venue rawMessage instead of literal apiErrors.generic and logs rawMessage, code and orderIdSource", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(10002, "apiErrors.generic", "Parameter error: slPrice invalid"),
        );

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        expect(toastService.error).toHaveBeenCalledTimes(1);
        const toastMsg = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(toastMsg).toContain("Parameter error: slPrice invalid");
        expect(toastMsg).not.toContain("apiErrors.generic");
        expect(warnSpy).toHaveBeenCalledWith(
            "api",
            "TP/SL drag update failed",
            expect.objectContaining({
                orderId: "9001",
                orderIdSource: "storedRow",
                symbol: "BTCUSDT",
                planType: "LOSS",
                error: "Parameter error: slPrice invalid",
                rawMessage: "Parameter error: slPrice invalid",
                code: 10002,
            }),
        );
    });

    it("surfaces API Error (code) when BitunixApiError lacks a distinct rawMessage and omits generic rawMessage from warn log", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError(10002, "apiErrors.generic"));

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        expect(toastService.error).toHaveBeenCalledTimes(1);
        const toastMsg = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(toastMsg).toContain("API Error (10002)");
        expect(toastMsg).not.toContain("apiErrors.generic");
        const failWarnCall = warnSpy.mock.calls.find(
            (call) => call[0] === "api" && call[1] === "TP/SL drag update failed",
        );
        expect(failWarnCall).toBeDefined();
        expect(failWarnCall?.[2]).toEqual({
            orderId: "9001",
            orderIdSource: "storedRow",
            symbol: "BTCUSDT",
            planType: "LOSS",
            error: "API Error (10002)",
            code: 10002,
        });
    });

    it("translates apiErrors.generic when BitunixApiError has neither rawMessage nor a meaningful code", async () => {
        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError(-1, "apiErrors.generic"));

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        const toastMsg = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(toastMsg).toContain(get(_)("apiErrors.generic"));
        expect(toastMsg).not.toContain("apiErrors.generic");
    });

    it("falls back to errors.modifyFailed for Unknown API Error with sentinel code", async () => {
        modifyTpSlOrder.mockRejectedValueOnce(new BitunixApiError(-1, "Unknown API Error"));

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        const toastMsg = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(toastMsg).toContain(get(_)("errors.modifyFailed"));
        expect(toastMsg).not.toContain("Unknown API Error");
    });

    it("surfaces API Error (502) and localized fallback for apiErrors.invalidResponse", async () => {
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(502, "apiErrors.invalidResponse"),
        );

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        const firstToast = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(firstToast).toContain("API Error (502)");
        expect(firstToast).not.toContain("apiErrors.invalidResponse");

        vi.mocked(toastService.error).mockClear();
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(-1, "apiErrors.invalidResponse"),
        );

        dragSl(container, 90, 95);
        await settle();

        const secondToast = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(secondToast).toContain(get(_)("apiErrors.invalidResponse"));
        expect(secondToast).not.toContain("apiErrors.invalidResponse");
    });

    it("masks sensitive signing/auth/hex tokens and truncates overly long rawMessage in toast and warn log", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        const secretToken = "deadbeef0123456789abcdef0123456789abcdef";
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(
                500,
                "apiErrors.generic",
                `SIGNING_CLOCK_SKEW Bearer super-secret-jwt ${secretToken}`,
            ),
        );

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        const toastMsg = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        const expectedGenericToast = get(_)("trade.tpSlUpdateFailed", {
            values: { msg: get(_)("apiErrors.generic") },
        });
        expect(toastMsg).toBe(expectedGenericToast);
        expect(toastMsg).not.toContain("SIGNING_CLOCK_SKEW");
        expect(toastMsg).not.toContain("super-secret-jwt");
        expect(toastMsg).not.toContain(secretToken);

        const failWarnCall = warnSpy.mock.calls.find(
            (call) => call[0] === "api" && call[1] === "TP/SL drag update failed",
        );
        expect(failWarnCall?.[2]).not.toHaveProperty("rawMessage");
        expect(JSON.stringify(failWarnCall?.[2])).not.toContain("SIGNING_CLOCK_SKEW");
        expect(JSON.stringify(failWarnCall?.[2])).not.toContain(secretToken);

        // FEAT-0985: pin individual SIGNING_* with digits, Bearer, and >=32-char hex whole-output masking
        for (const sensitiveMsg of [
            "Prefix SIGNING_ERR_401 suffix",
            "Auth failed Bearer another-jwt-token extra",
            `Digest ${secretToken} rejected`,
        ]) {
            vi.mocked(toastService.error).mockClear();
            modifyTpSlOrder.mockRejectedValueOnce(
                new BitunixApiError(500, "apiErrors.generic", sensitiveMsg),
            );
            dragSl(container, 90, 95);
            await settle();
            expect(vi.mocked(toastService.error).mock.calls[0]?.[0]).toBe(expectedGenericToast);
        }

        // FEAT-0985: sensitive string `code` values must never reach warn logs
        warnSpy.mockClear();
        vi.mocked(toastService.error).mockClear();
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError("SIGNING_ERR_401", "apiErrors.generic", "Order rejected"),
        );
        dragSl(container, 90, 95);
        await settle();
        const sensitiveCodeWarn = warnSpy.mock.calls.find(
            (call) => call[0] === "api" && call[1] === "TP/SL drag update failed",
        );
        expect(sensitiveCodeWarn?.[2]).not.toHaveProperty("code");
        expect(JSON.stringify(sensitiveCodeWarn?.[2])).not.toContain("SIGNING_ERR_401");

        vi.mocked(toastService.error).mockClear();
        const longReason = `Line one\n${"x".repeat(250)}`;
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(10002, "apiErrors.generic", longReason),
        );

        dragSl(container, 90, 95);
        await settle();

        const expectedTruncated = get(_)("trade.tpSlUpdateFailed", {
            values: { msg: `Line one ${"x".repeat(190)}…` },
        });
        const truncatedToast = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        expect(truncatedToast).toBe(expectedTruncated);
        expect(truncatedToast).not.toContain("\n");
    });

    it("renders DisplayableError (OrderRefusedError) via formatDisplayMessage in the chart drag toast", async () => {
        const refusal = {
            field: "stopLoss",
            reason: "invalid" as const,
            messageKey: "orderGate.invalidTpSlLevel",
            values: { field: "SL", actual: "95" },
        };
        modifyTpSlOrder.mockRejectedValueOnce(new OrderRefusedError(refusal));

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "9001",
            positionId: "p-1",
        });

        dragSl(container, 90, 95);
        await settle();

        const toastMsg = String(vi.mocked(toastService.error).mock.calls[0]?.[0] ?? "");
        const expectedLocalized = get(_)("orderGate.invalidTpSlLevel", {
            values: { field: "SL", actual: "95" },
        });
        expect(toastMsg).toContain(expectedLocalized);
        expect(toastMsg).not.toContain("Order refused: stopLoss");
    });

    it("resolves a numeric leg id via stripLegSuffix when the stored row is missing and records orderIdSource", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        modifyTpSlOrder.mockRejectedValueOnce(
            new BitunixApiError(10002, "apiErrors.generic", "Order not found"),
        );

        const container = await mountWithSlRow({
            orderId: "9001-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            // No sourceOrderId on the row
        });

        // Also clear the store mid-drag so storedRow is completely missing.
        tpSlState.reset();
        dragSl(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "95",
            }),
        );
        expect(warnSpy).toHaveBeenCalledWith(
            "api",
            "TP/SL drag update failed",
            expect.objectContaining({
                orderId: "9001",
                orderIdSource: "stripLegSuffix",
                rawMessage: "Order not found",
                code: 10002,
            }),
        );
    });

    it("wires TP (PROFIT) drags through numeric stripLegSuffix fallback when stored row is missing", async () => {
        modifyTpSlOrder.mockResolvedValueOnce({ ok: true });

        const numericContainer = await mountWithSlRow({
            orderId: "9001-tp",
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "120",
            status: "NEW",
        });

        tpSlState.reset();
        dragSl(numericContainer, 120, 130);
        await settle();

        expect(modifyTpSlOrder).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: "9001",
                symbol: "BTCUSDT",
                planType: "PROFIT",
                triggerPrice: "130",
            }),
        );
    });

    it("refuses unresolvable synthetic TP (PROFIT) leg ids with field TP and planType PROFIT", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});

        const syntheticContainer = await mountWithSlRow({
            orderId: "abc-tp",
            symbol: "BTCUSDT",
            planType: "PROFIT",
            triggerPrice: "120",
            status: "NEW",
        });

        dragSl(syntheticContainer, 120, 130);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(toastService.error).toHaveBeenCalledWith(
            get(_)("trade.tpSlDragUnresolvableId", {
                values: { field: "TP" },
            }),
        );
        expect(warnSpy).toHaveBeenCalledWith(
            "api",
            "TP/SL drag update refused locally",
            expect.objectContaining({
                orderId: "abc-tp",
                symbol: "BTCUSDT",
                planType: "PROFIT",
                reason: "unresolvable-synthetic-leg-id",
            }),
        );
    });

    it("refuses a non-numeric synthetic leg id locally when the stored row is missing (no venue call, no confirm modal)", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        confirmationPolicyStore.setRequired("modify-order", true);

        const container = await mountWithSlRow({
            orderId: "paper-tpsl-3-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            sourceOrderId: "paper-tpsl-3",
            positionId: "p-1",
        });

        // Row vanishes from the store mid-drag, leaving only the synthetic leg id.
        tpSlState.reset();
        const invalidateSpy = vi.spyOn(tpSlState, "invalidate");

        dragSl(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
            (b) => b.textContent?.trim() === "Bestätigen",
        );
        expect(confirmBtn).toBeUndefined();
        expect(toastService.error).toHaveBeenCalledWith(
            get(_)("trade.tpSlDragUnresolvableId", {
                values: { field: "SL" },
            }),
        );
        expect(invalidateSpy).toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
            "api",
            "TP/SL drag update refused locally",
            expect.objectContaining({
                orderId: "paper-tpsl-3-sl",
                symbol: "BTCUSDT",
                planType: "LOSS",
                reason: "unresolvable-synthetic-leg-id",
            }),
        );
    });

    it("refuses a non-numeric synthetic leg id locally and snaps the line back synchronously even if refetch fails", async () => {
        const container = await mountWithSlRow({
            orderId: "abc-sl",
            symbol: "BTCUSDT",
            planType: "LOSS",
            triggerPrice: "90",
            status: "NEW",
            // Missing sourceOrderId
        });

        // Simulate refetch failure after local refusal — line must still snap back to 90.
        fetchTpSlOrders.mockRejectedValueOnce(new Error("network down"));

        dragSl(container, 90, 95);
        await settle();

        expect(modifyTpSlOrder).not.toHaveBeenCalled();
        expect(toastService.error).toHaveBeenCalledWith(
            get(_)("trade.tpSlDragUnresolvableId", {
                values: { field: "SL" },
            }),
        );
        const slLine = [...chart.priceLines.values()].find((l) => l.title.startsWith("SL"));
        expect(slLine?.price).toBe(90);
    });

    it("refuses stale non-numeric stored sourceOrderId on live Bitunix (mode-aware guard)", async () => {
        const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
        activeExchangeMock.mockReturnValue({
            id: "bitunix",
            supports: { tpSl: true },
            trading: { modifyTpSlOrder, fetchTpSlOrders },
        } as never);

        try {
            const container = await mountWithSlRow({
                orderId: "paper-tpsl-3-sl",
                symbol: "BTCUSDT",
                planType: "LOSS",
                triggerPrice: "90",
                status: "NEW",
                sourceOrderId: "paper-tpsl-3",
                positionId: "p-1",
            });

            dragSl(container, 90, 95);
            await settle();

            expect(modifyTpSlOrder).not.toHaveBeenCalled();
            expect(toastService.error).toHaveBeenCalledWith(
                get(_)("trade.tpSlDragUnresolvableId", {
                    values: { field: "SL" },
                }),
            );
            expect(warnSpy).toHaveBeenCalledWith(
                "api",
                "TP/SL drag update refused locally",
                expect.objectContaining({
                    orderId: "paper-tpsl-3-sl",
                    symbol: "BTCUSDT",
                    planType: "LOSS",
                    reason: "non-numeric-live-order-id",
                }),
            );
        } finally {
            activeExchangeMock.mockImplementation(() => ({
                supports: { tpSl: true },
                trading: { modifyTpSlOrder, fetchTpSlOrders },
            }));
        }
    });
});
