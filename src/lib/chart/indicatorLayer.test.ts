import { describe, it, expect, vi, beforeEach } from "vitest";
import type { IChartApi, ISeriesApi, IPaneApi, Time } from "lightweight-charts";
import { IndicatorLayer } from "./indicatorLayer";
import { getSourceData, zipToLine, type ChartRow } from "./seriesMap";
import { JSIndicators } from "../../utils/indicators";
import { computeIndicatorSeries } from "../rules/indicatorSeries";

function makeSeries() {
    return {
        setData: vi.fn(),
        update: vi.fn(),
        applyOptions: vi.fn(),
        priceToCoordinate: vi.fn(() => 100),
        priceScale: () => ({ width: () => 60 }),
        createPriceLine: vi.fn(),
        removePriceLine: vi.fn(),
    } as unknown as ISeriesApi<"Line"> & ISeriesApi<"Histogram"> & ISeriesApi<"Candlestick">;
}

type MockPane = IPaneApi<Time> & {
    series: unknown[];
    preserveEmptyPane: boolean;
    stretchFactor: number;
};

function makePane(index: number): MockPane {
    return {
        paneIndex: () => index,
        setHeight: vi.fn(),
        setStretchFactor: vi.fn(function (this: { stretchFactor: number }, f: number) {
            this.stretchFactor = f;
        }),
        getStretchFactor: vi.fn(function (this: { stretchFactor: number }) {
            return this.stretchFactor;
        }),
        // The layer reads pane heights to compute the stretch-factor pass.
        getHeight: vi.fn(() => 80),
        getSeries: () => [],
        attachPrimitive: vi.fn(),
        detachPrimitive: vi.fn(),
        priceScale: () => ({ width: () => 60 }),
        series: [],
        preserveEmptyPane: false,
        stretchFactor: 1,
    } as unknown as MockPane;
}

function makeChart() {
    const panes = [makePane(0)];
    const chart = {
        // Mirror lightweight-charts: addSeries clamps paneIndex to
        // Math.min(panes.length, index) and only then creates a pane one
        // past the current count — an index that was never materialized
        // drifts onto the last existing pane, exactly like in production.
        addSeries: vi.fn((_type: unknown, _opts: unknown, paneIndex?: number) => {
            const series = makeSeries();
            if (typeof paneIndex === "number") {
                const idx = Math.min(panes.length, paneIndex);
                while (panes.length <= idx) panes.push(makePane(panes.length));
                (panes[idx] as MockPane).series.push(series);
            }
            return series;
        }),
        addPane: vi.fn((preserveEmptyPane?: boolean) => {
            const pane = makePane(panes.length);
            pane.preserveEmptyPane = preserveEmptyPane === true;
            panes.push(pane);
            return pane;
        }),
        removeSeries: vi.fn((series: unknown) => {
            // Mirror lightweight-charts: removing a series cleans up panes
            // that became empty, unless they were created with
            // preserveEmptyPane. Without this the strip-survival test
            // cannot fail.
            for (let i = panes.length - 1; i >= 1; i--) {
                const p = panes[i] as MockPane;
                const idx = p.series.indexOf(series);
                if (idx === -1) continue;
                p.series.splice(idx, 1);
            }
            for (let i = panes.length - 1; i >= 1; i--) {
                const p = panes[i] as MockPane;
                if (!p.preserveEmptyPane && p.series.length === 0) panes.splice(i, 1);
            }
        }),
        removePane: vi.fn((idx: number) => {
            if (idx >= 0 && idx < panes.length) panes.splice(idx, 1);
        }),
        panes: () => panes,
        applyOptions: vi.fn(),
        timeScale: () => ({ applyOptions: vi.fn(), fitContent: vi.fn(), height: () => 30 }),
        priceScale: () => ({ width: () => 60 }),
    } as unknown as IChartApi<Time>;
    return { chart, panes };
}

/** Stretch factor currently assigned to pane `idx` (factor == target px). */
function factorOf(panes: IPaneApi<Time>[], idx: number): number | undefined {
    const pane = panes[idx];
    if (!pane) return undefined;
    return (pane as unknown as { stretchFactor: number }).stretchFactor;
}

function on(extra: Record<string, unknown> = {}) {
    return { enabled: true, showInChart: true, ...extra };
}

function makeRows(n: number): ChartRow[] {
    const rows: ChartRow[] = [];
    for (let i = 0; i < n; i++) {
        const close = 100 + (i % 5);
        rows.push({
            time: (1700000000 + i * 60) as unknown as Time,
            open: close - 1,
            high: close + 2,
            low: close - 3,
            close,
            volume: 1000 + i,
        });
    }
    return rows;
}

function off() {
    return { enabled: false };
}

function makeState(overrides: Record<string, unknown> = {}) {
    return {
        ema: { ...off(), source: "close", ema1: { length: 9 }, ema2: { length: 21 }, ema3: { length: 50 } },
        sma: { ...off(), sma1: { length: 20 }, sma2: { length: 50 }, sma3: { length: 100 } },
        wma: { ...off(), length: 20 },
        hma: { ...off(), length: 20 },
        vwma: { ...off(), length: 20 },
        bollingerBands: { ...off(), length: 20, stdDev: 2, source: "close" },
        vwap: { ...off(), anchor: "session" },
        ichimoku: { ...off(), conversionPeriod: 9, basePeriod: 26, spanBPeriod: 52 },
        superTrend: { ...off(), period: 10, factor: 3 },
        parabolicSar: { ...off(), start: 0.02, increment: 0.02, max: 0.2 },
        atrTrailingStop: { ...off(), period: 14, multiplier: 3 },
        rsi: { ...off(), length: 14, source: "close" },
        macd: { ...off(), fastLength: 12, slowLength: 26, signalLength: 9, source: "close" },
        stochRsi: { ...off(), length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source: "close" },
        cci: { ...off(), length: 20, source: "close" },
        momentum: { ...off(), length: 10, source: "close" },
        williamsR: { ...off(), length: 14 },
        obv: { ...off(), smoothingLength: 0 },
        adx: { ...off(), adxSmoothing: 14, diLength: 14 },
        ao: { ...off(), fastLength: 5, slowLength: 34 },
        choppiness: { ...off(), length: 14 },
        stochastic: { ...off(), kPeriod: 14, dPeriod: 3 },
        mfi: { ...off(), length: 14 },
        volume: { enabled: true, showInChart: true },
        ...overrides,
    };
}

const getColor = vi.fn(() => null);

vi.mock("../../stores/indicator.svelte", () => ({
    indicatorState: makeState(),
}));

import { indicatorState } from "../../stores/indicator.svelte";

function subPaneIndices(chart: IChartApi<Time>): number[] {
    const calls = (chart.addSeries as ReturnType<typeof vi.fn>).mock.calls;
    return calls.map((c) => c[2] as number).filter((i) => i > 0);
}

describe("IndicatorLayer", () => {
    let env: ReturnType<typeof makeChart>;

    beforeEach(() => {
        env = makeChart();
        vi.clearAllMocks();
        Object.assign(indicatorState, makeState());
        (getColor as ReturnType<typeof vi.fn>).mockClear();
    });

    it("does not open sub-panes when the chart is too short (height gating)", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(200); // below MIN_CHART_HEIGHT (360)
        Object.assign(indicatorState, makeState({ rsi: on({ length: 14, source: "close" }) }));
        layer.render(makeRows(60));

        expect(subPaneIndices(env.chart).length).toBe(0);
    });

    it("opens exactly the chart-enabled sub-panes when tall enough (showInChart gating)", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({ rsi: on({ length: 14, source: "close" }) }));
        layer.render(makeRows(60));

        const indices = subPaneIndices(env.chart);
        // Volume (always on) + RSI = 2 sub-panes.
        expect(indices.length).toBe(2);
        expect(indices).toContain(1);
        expect(indices).toContain(2);
    });

    it("tears down previously managed series before re-rendering", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({ rsi: on({ length: 14, source: "close" }) }));
        layer.render(makeRows(60));
        const beforeSecond = (env.chart.removeSeries as ReturnType<typeof vi.fn>).mock.calls.length;

        layer.render(makeRows(60));

        expect((env.chart.removeSeries as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(beforeSecond);
    });

    it("skips hidden indicators so they do not consume a slot", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState()); // everything off
        layer.render(makeRows(60));

        // Volume is enabled by default, and no oscillator sub-panes should be
        // allocated.
        expect(subPaneIndices(env.chart).length).toBe(1);
    });

    it("reports the visible sub-panes, with their settings, via onPanesChanged", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({ rsi: on({ length: 14, source: "close" }) }));
        layer.render(makeRows(60));

        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall).toEqual([
            { paneIndex: 1, key: "volume", titleKey: "settings.technicals.volume", params: "", value: "", collapsed: false },
            { paneIndex: 2, key: "rsi", titleKey: "settings.technicals.rsi.title", params: "14", value: "54.88", collapsed: false },
        ]);
    });

    it("reports multi-value settings so the label can read like 'MACD 12 26 9'", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            volume: { enabled: false, showInChart: false },
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
        }));
        layer.render(makeRows(60));

        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall).toEqual([
            { paneIndex: 1, key: "macd", titleKey: "settings.technicals.macd.title", params: "12 26 9", value: "0.18", collapsed: false },
        ]);
    });

    it("omits the volume pane from onPanesChanged when volume is hidden from the chart", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({ volume: { enabled: true, showInChart: false } }));
        layer.render(makeRows(60));

        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall).toEqual([]);
    });

    it("shrinks the panes so every enabled indicator still gets one", () => {
        // The reported regression: at this height the old fixed-80px budget
        // fitted 3 panes and silently dropped StochRSI and CCI even though
        // they were switched on in Settings.
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(451);
        Object.assign(indicatorState, makeState({
            rsi: on({ length: 14, source: "close" }),
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
            stochRsi: on({ length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source: "close" }),
            cci: on({ length: 20, source: "close" }),
        }));
        layer.render(makeRows(60));

        const panes = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(panes.map((p: { key: string }) => p.key)).toEqual([
            "volume", "rsi", "macd", "stochRsi", "cci",
        ]);
        // (451 - 140 price floor) / 5 panes = 62px each, above the 56px floor.
        // Height is expressed as stretch factor (factor == target px height).
        expect(factorOf(env.panes, 1)).toBe(62);
    });

    it("caps at what fits once the panes would fall below the readable floor", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(400); // budget 260 -> floor(260/56) = 4 panes
        Object.assign(indicatorState, makeState({
            rsi: on({ length: 14, source: "close" }),
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
            stochRsi: on({ length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source: "close" }),
            cci: on({ length: 20, source: "close" }),
            mfi: on({ length: 14 }),
        }));
        layer.render(makeRows(60));

        const panes = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(panes).toHaveLength(4);
        expect(factorOf(env.panes, 1)).toBe(65);
    });

    it("re-renders with more panes when the chart window grows", () => {
        // Regression: setAvailableHeight only re-rendered when the 360px
        // threshold was crossed, so enlarging a already-tall chart never
        // gained panes until the next full data render.
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(400);
        Object.assign(indicatorState, makeState({
            rsi: on({ length: 14, source: "close" }),
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
            stochRsi: on({ length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source: "close" }),
            cci: on({ length: 20, source: "close" }),
            mfi: on({ length: 14 }),
        }));
        layer.render(makeRows(60));
        const before = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(before).toHaveLength(4);

        layer.setAvailableHeight(900);

        const after = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(after).toHaveLength(6); // volume + all five, no new candle needed
    });

    it("resizes existing panes without rebuilding them when only the height changes", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(451);
        Object.assign(indicatorState, makeState({
            rsi: on({ length: 14, source: "close" }),
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
            stochRsi: on({ length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source: "close" }),
            cci: on({ length: 20, source: "close" }),
        }));
        layer.render(makeRows(60));
        const seriesCallsAfterRender = (env.chart.addSeries as ReturnType<typeof vi.fn>).mock.calls.length;

        layer.setAvailableHeight(471); // same 5 panes, 66px each

        expect(factorOf(env.panes, 1)).toBe(66);
        // No teardown/rebuild: ResizeObserver fires on every drag frame.
        expect((env.chart.addSeries as ReturnType<typeof vi.fn>).mock.calls.length).toBe(seriesCallsAfterRender);
    });

    it("renders collapsed indicator as materialized strip without series", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            rsi: { ...on({ length: 14, source: "close" }), visible: false },
        }));
        layer.render(makeRows(60));

        // Pane 2 must exist even though no series is created on it —
        // otherwise a collapsed pane between open ones shifts indices.
        expect(env.panes[2]).toBeTruthy();
        // Strip height = 20px, expressed as stretch factor.
        expect(factorOf(env.panes, 2)).toBe(20);
        // Only volume got a series; rsi stays series-free while collapsed.
        expect(subPaneIndices(env.chart)).toEqual([1]);
        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall[1]).toMatchObject({ paneIndex: 2, key: "rsi", collapsed: true });
    });

    it("keeps the strip pane alive when its neighbors' series are removed", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            rsi: { ...on({ length: 14, source: "close" }), visible: false },
        }));
        layer.render(makeRows(60));
        expect(env.panes[2]).toBeTruthy();

        // Teardown removes every managed series; the empty strip pane must
        // survive that cleanup (preserveEmptyPane), not be spliced out.
        for (const m of layer["managed"] as { series: unknown }[]) {
            env.chart.removeSeries(m.series as never);
        }
        expect(env.panes[2]).toBeTruthy();
    });

    it("keeps indices stable when a collapsed pane sits between open ones", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            rsi: { ...on({ length: 14, source: "close" }), visible: false },
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
        }));
        layer.render(makeRows(60));

        // volume=1, rsi strip=2, macd=3 — the strip must not shift macd.
        // (macd reports twice: histogram + line share the same pane index.)
        expect(subPaneIndices(env.chart)).toEqual([1, 3, 3]);
        expect(factorOf(env.panes, 2)).toBe(20); // strip factor == 20px
        expect(factorOf(env.panes, 3)).not.toBeUndefined();
        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall.map((p: { paneIndex: number }) => p.paneIndex)).toEqual([1, 2, 3]);
        expect(lastCall[2]).toMatchObject({ paneIndex: 3, key: "macd", collapsed: false });
    });

    it("draws no pane at all for indicators hidden via showInChart", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            rsi: { ...on({ length: 14, source: "close" }), showInChart: false },
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
        }));
        layer.render(makeRows(60));

        // volume=1, macd=2 — the hidden rsi claims no pane index, draws no
        // series and shifts nothing (macd's two series share pane 2).
        expect(subPaneIndices(env.chart)).toEqual([1, 2, 2]);
        expect(env.panes).toHaveLength(3); // candle + volume + macd only
        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall.map((p: { key: string }) => p.key)).toEqual(["volume", "macd"]);
        expect(lastCall.map((p: { paneIndex: number }) => p.paneIndex)).toEqual([1, 2]);
    });

    it("assigns heights in one stretch-factor pass after all panes materialize", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            rsi: { ...on({ length: 14, source: "close" }), visible: false },
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source: "close" }),
        }));
        layer.render(makeRows(60));

        // Height must be set via setStretchFactor (setHeight rewrites the
        // factors of ALL panes from their current pixel heights, so
        // sequential calls perturb each other). Strips = 20, open panes =
        // layout height, and the candle pane absorbs the remainder.
        const stripFactor = (env.panes[2] as unknown as { stretchFactor: number }).stretchFactor;
        expect(stripFactor).toBe(20);
        const openFactor = factorOf(env.panes, 3);
        expect(openFactor).not.toBeUndefined();
        expect(factorOf(env.panes, 1)).toBe(openFactor);
        // 1 height call across the whole render: the single factor pass.
        expect((env.panes[1] as MockPane).setHeight).not.toHaveBeenCalled();
        expect((env.panes[3] as MockPane).setHeight).not.toHaveBeenCalled();
    });

    it("keeps collapsed strips at 20px when the window grows past the capped pane height", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            rsi: { ...on({ length: 14, source: "close" }), visible: false },
        }));
        layer.render(makeRows(60));
        expect(factorOf(env.panes, 2)).toBe(20);

        // Grow the window while open panes already sit at the capped 80px:
        // layout count and height do not change, so without a re-apply the
        // stale stretch factors (encoding the old pixel area) would scale
        // every pane up proportionally — including the strip.
        const strip = env.panes[2] as MockPane;
        const setStretch = strip.setStretchFactor as ReturnType<typeof vi.fn>;
        const callsBefore = setStretch.mock.calls.length;
        layer.setAvailableHeight(1400);

        expect(setStretch.mock.calls.length).toBeGreaterThan(callsBefore);
        expect(setStretch.mock.calls[setStretch.mock.calls.length - 1][0]).toBe(20);
    });

    it("draws no bollinger lines when hidden via showInChart, all three when shown", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        const addSeries = env.chart.addSeries as ReturnType<typeof vi.fn>;
        Object.assign(indicatorState, makeState({
            bollingerBands: { ...on({ length: 20, stdDev: 2, source: "close" }), showInChart: false },
        }));
        layer.render(makeRows(60));

        // Only the volume histogram — no upper/middle/lower band lines.
        expect(addSeries.mock.calls.length).toBe(1);

        Object.assign(indicatorState, makeState({
            bollingerBands: on({ length: 20, stdDev: 2, source: "close" }),
        }));
        addSeries.mockClear();
        layer.render(makeRows(60));

        // Volume + upper/middle/lower bands.
        expect(addSeries.mock.calls.length).toBe(4);
    });

    it("draws the bollinger bands over the card's configured source", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        const addSeries = env.chart.addSeries as ReturnType<typeof vi.fn>;
        const rows = makeRows(60);

        const bandValues = () => {
            addSeries.mockClear();
            layer.render(rows);
            const bandSeries = addSeries.mock.results
                .map((r, i) => ({
                    series: r.value as { setData: ReturnType<typeof vi.fn> },
                    opts: addSeries.mock.calls[i][1] as Record<string, unknown> | undefined,
                }))
                .filter(({ opts }) => opts !== undefined && "lineWidth" in opts);
            return bandSeries.map(({ series }) =>
                (series.setData.mock.calls[0][0] as Array<{ value: number }>).map((p) => p.value),
            );
        };

        Object.assign(indicatorState, makeState({
            bollingerBands: on({ length: 20, stdDev: 2, source: "close" }),
        }));
        const overClose = bandValues();

        Object.assign(indicatorState, makeState({
            bollingerBands: on({ length: 20, stdDev: 2, source: "hl2" }),
        }));
        const overHl2 = bandValues();

        expect(overHl2).not.toEqual(overClose);
        const expected = JSIndicators.bb(getSourceData(rows, "hl2"), 20, 2);
        expect(overHl2[0]).toEqual(zipToLine(expected.upper, rows).map((p) => p.value));
        expect(overHl2[1]).toEqual(zipToLine(expected.middle, rows).map((p) => p.value));
        expect(overHl2[2]).toEqual(zipToLine(expected.lower, rows).map((p) => p.value));
    });

    it("draws no pivot price lines when hidden via showInChart", () => {
        const candle = makeSeries();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, candle);
        layer.setAvailableHeight(1000);
        const createPriceLine = candle.createPriceLine as ReturnType<typeof vi.fn>;
        Object.assign(indicatorState, makeState({
            pivots: { ...on({ type: "classic" }), showInChart: false },
        }));
        layer.render(makeRows(60));

        expect(createPriceLine).not.toHaveBeenCalled();

        Object.assign(indicatorState, makeState({
            pivots: on({ type: "classic" }),
        }));
        (env.chart.addSeries as ReturnType<typeof vi.fn>).mockClear();
        layer.render(makeRows(60));

        // R3..S3 levels land on the price pane; volume still draws.
        expect(createPriceLine).toHaveBeenCalled();
        const priceLineCalls = createPriceLine.mock.calls;
        // All pivot levels share the configured width (default 1px).
        expect(priceLineCalls[priceLineCalls.length - 1][0]).toMatchObject({ lineWidth: 1 });
        expect(subPaneIndices(env.chart)).toEqual([1]);
    });

    it("draws indicator lines with the configured width (default 1px)", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        const addSeries = env.chart.addSeries as ReturnType<typeof vi.fn>;
        Object.assign(indicatorState, makeState({ rsi: on({ length: 14, source: "close" }) }));
        layer.render(makeRows(60));

        // Volume histogram + RSI line, all with the default width.
        // (The volume histogram carries no lineWidth — only line series do.)
        const lineOpts = (calls: unknown[][]) =>
            calls.map((c) => c[1]).filter((o) => o && typeof o === "object" && "color" in (o as object));
        const defaultOpts = lineOpts(addSeries.mock.calls);
        expect(defaultOpts.length).toBeGreaterThan(0);
        for (const opts of defaultOpts) expect(opts).toMatchObject({ lineWidth: 1 });

        Object.assign(indicatorState, makeState({ rsi: on({ length: 14, source: "close" }) }), { lineWidth: 2 });
        addSeries.mockClear();
        layer.render(makeRows(60));

        const wideOpts = lineOpts(addSeries.mock.calls);
        expect(wideOpts.length).toBeGreaterThan(0);
        for (const opts of wideOpts) expect(opts).toMatchObject({ lineWidth: 2 });
    });

    it("draws the VWMA line in the chart text colour when the theme has none (BUG-1066)", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({ vwma: on({ length: 20 }) }));
        layer.render(makeRows(60));

        const addSeries = env.chart.addSeries as ReturnType<typeof vi.fn>;
        expect(addSeries.mock.calls.map((c) => c[1])).toContainEqual(
            expect.objectContaining({ color: "#d1d4dc" }),
        );
    });

    it("draws a sub-pane when disabled for Technicals but enabled for the chart", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        Object.assign(indicatorState, makeState({
            volume: { enabled: true, showInChart: false },
            rsi: { enabled: false, showInChart: true, length: 14, source: "close" },
        }));
        layer.render(makeRows(60));

        // Only the RSI pane at index 1: a Technicals-disabled indicator
        // must not suppress chart display.
        expect(subPaneIndices(env.chart)).toEqual([1]);
        const lastCall = onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
        expect(lastCall.map((p: { key: string }) => p.key)).toEqual(["rsi"]);
    });

    it("draws overlays when disabled for Technicals but enabled for the chart", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        const addSeries = env.chart.addSeries as ReturnType<typeof vi.fn>;
        Object.assign(indicatorState, makeState({
            volume: { enabled: true, showInChart: false },
            ema: { enabled: false, showInChart: true, source: "close", ema1: { length: 9 }, ema2: { length: 21 }, ema3: { length: 50 } },
        }));
        layer.render(makeRows(60));

        // All three EMA lines land on the price pane despite enabled: false.
        expect(addSeries.mock.calls.length).toBe(3);
        expect(subPaneIndices(env.chart)).toEqual([]);
    });

    it("hides an overlay when showInChart is false despite enabled", () => {
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState);
        layer.setAvailableHeight(1000);
        const addSeries = env.chart.addSeries as ReturnType<typeof vi.fn>;
        Object.assign(indicatorState, makeState({
            volume: { enabled: true, showInChart: false },
            superTrend: { ...on({ period: 10, factor: 3 }), showInChart: false },
        }));
        layer.render(makeRows(60));

        expect(addSeries.mock.calls.length).toBe(0);
    });

    it("clears reported panes when the indicator layer is destroyed", () => {
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1000);
        layer.render(makeRows(60));
        onPanesChanged.mockClear();

        layer.destroy();

        expect(onPanesChanged).toHaveBeenCalledWith([]);
    });
});

describe("IndicatorLayer — pane headers on a live tick", () => {
    type PaneInfo = { key: string; paneIndex: number; value: string };
    const TICK = { open: 104, high: 131, low: 97, close: 99, volume: 5400 };

    /**
     * Candles whose range varies from bar to bar. With a constant range the
     * typical price is the close shifted by a constant, and every oscillator
     * here is shift-invariant, so a header over the wrong price could not be
     * told apart from one over the right price.
     */
    function unevenRows(n: number): ChartRow[] {
        return makeRows(n).map((r, i) => ({ ...r, high: r.close + (i % 3) * 1.5, low: r.close - (i % 7) * 0.8 }));
    }

    function withTick(rows: ChartRow[]): ChartRow[] {
        const copy = rows.map((r) => ({ ...r }));
        Object.assign(copy[copy.length - 1], TICK);
        return copy;
    }

    function everyPaneState(source: string) {
        return makeState({
            volume: { enabled: true, showInChart: true },
            rsi: on({ length: 14, source }),
            macd: on({ fastLength: 12, slowLength: 26, signalLength: 9, source }),
            stochRsi: on({ length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source }),
            cci: on({ length: 20, source }),
            momentum: on({ length: 10, source }),
            williamsR: on({ length: 14 }),
            obv: on({ smoothingLength: 0 }),
            mfi: on({ length: 14 }),
            adx: on({ adxSmoothing: 14, diLength: 14 }),
            ao: on({ fastLength: 5, slowLength: 34 }),
            choppiness: on({ length: 14 }),
            stochastic: on({ kPeriod: 14, dPeriod: 3 }),
        });
    }

    function reportedPanes(onPanesChanged: ReturnType<typeof vi.fn>): PaneInfo[] {
        return onPanesChanged.mock.calls[onPanesChanged.mock.calls.length - 1][0];
    }

    function headersAfterTick(rows: ChartRow[]): PaneInfo[] {
        const env = makeChart();
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1400);
        layer.render(rows.map((r) => ({ ...r })));
        layer.updateHeaderValues(TICK);
        return reportedPanes(onPanesChanged);
    }

    function fullRender(rows: ChartRow[]) {
        const env = makeChart();
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1400);
        layer.render(rows);
        return { panes: reportedPanes(onPanesChanged), chartPanes: env.panes };
    }

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("shows CCI of the typical price after a tick when the card is on its default hlc3", () => {
        Object.assign(indicatorState, makeState({ volume: { enabled: false, showInChart: false }, cci: on({ length: 20, source: "hlc3" }) }));
        const rows = unevenRows(80);

        const [cci] = headersAfterTick(rows);

        const ticked = withTick(rows);
        const overTypical = JSIndicators.cci(getSourceData(ticked, "hlc3"), 20).at(-1)!.toFixed(2);
        const overClose = JSIndicators.cci(getSourceData(ticked, "close"), 20).at(-1)!.toFixed(2);
        expect(overTypical).not.toBe(overClose);
        expect(cci.value).toBe(overTypical);
    });

    it.each(["hlc3", "hl2", "close"])(
        "reads every pane header after a tick exactly as a full render of the same candles does (source %s)",
        (source) => {
            Object.assign(indicatorState, everyPaneState(source));
            const rows = unevenRows(80);

            const afterTick = headersAfterTick(rows);
            const rendered = fullRender(withTick(rows)).panes;

            expect(afterTick.map((p) => p.key)).toHaveLength(13);
            expect(afterTick.map((p) => [p.key, p.value])).toEqual(rendered.map((p) => [p.key, p.value]));
        },
    );

    it("gives every indicator pane a header value, whether rendered or ticked", () => {
        Object.assign(indicatorState, everyPaneState("hlc3"));
        const rows = unevenRows(80);

        const blank = (panes: PaneInfo[]) => panes.filter((p) => p.key !== "volume" && p.value === "").map((p) => p.key);

        expect(blank(fullRender(rows).panes)).toEqual([]);
        expect(blank(headersAfterTick(rows))).toEqual([]);
    });

    it("reports as a pane's header the last value of the first line that pane draws", () => {
        Object.assign(indicatorState, everyPaneState("hlc3"));
        const { panes, chartPanes } = fullRender(unevenRows(80));

        for (const pane of panes.filter((p) => p.key !== "volume")) {
            const [line] = (chartPanes[pane.paneIndex] as unknown as MockPane).series as ISeriesApi<"Line">[];
            const data = (line.setData as ReturnType<typeof vi.fn>).mock.calls[0][0] as { value: number }[];
            expect([pane.key, pane.value]).toEqual([pane.key, data.at(-1)!.value.toFixed(2)]);
        }
    });
});

/**
 * BUG-0460. The chart's Stochastic and Stoch RSI panes read their cards
 * differently from the Technicals panel and the alert seed: %K was drawn
 * unsmoothed, and Stoch RSI took its smoothing as its lookback.
 */
describe("IndicatorLayer — oscillator lines follow their cards", () => {
    function paneLines(key: string): number[][] {
        const env = makeChart();
        const onPanesChanged = vi.fn();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, onPanesChanged);
        layer.setAvailableHeight(1400);
        const rows = makeRows(120).map((r, i) => ({ ...r, high: r.close + (i % 3) * 1.5, low: r.close - (i % 7) * 0.8 }));
        layer.render(rows);
        const panes = onPanesChanged.mock.calls.at(-1)![0] as { key: string; paneIndex: number }[];
        const pane = panes.find((p) => p.key === key)!;
        return ((env.panes[pane.paneIndex] as unknown as MockPane).series as ISeriesApi<"Line">[]).map((s) =>
            ((s.setData as ReturnType<typeof vi.fn>).mock.calls[0][0] as { value: number }[]).map((d) => d.value),
        );
    }

    function tail(values: ArrayLike<number>, n: number): number[] {
        return Array.from(values).filter(Number.isFinite).slice(-n);
    }

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("draws the Stochastic %K smoothed by the card's K smoothing, and %D over that", () => {
        Object.assign(indicatorState, makeState({ volume: { enabled: false, showInChart: false }, stochastic: on({ kPeriod: 14, kSmoothing: 3, dPeriod: 3 }) }));
        const [k, d] = paneLines("stochastic");

        const rows = makeRows(120).map((r, i) => ({ ...r, high: r.close + (i % 3) * 1.5, low: r.close - (i % 7) * 0.8 }));
        const cols = (f: "high" | "low" | "close") => Float64Array.from(rows, (r) => r[f]);
        const smoothedK = JSIndicators.sma(JSIndicators.stoch(cols("high"), cols("low"), cols("close"), 14), 3);
        const expectedD = JSIndicators.sma(smoothedK, 3);

        expect(tail(k, 5)).toEqual(tail(smoothedK, 5));
        expect(tail(d, 5)).toEqual(tail(expectedD, 5));
    });

    it("draws Stoch RSI over the card's stochastic length, smoothing %K by its K period", () => {
        Object.assign(indicatorState, makeState({ volume: { enabled: false, showInChart: false }, stochRsi: on({ length: 14, rsiLength: 14, kPeriod: 3, dPeriod: 3, source: "close" }) }));
        const [k, d] = paneLines("stochRsi");

        const rows = makeRows(120).map((r, i) => ({ ...r, high: r.close + (i % 3) * 1.5, low: r.close - (i % 7) * 0.8 }));
        // stochRsi(data, rsiPeriod, stochLookback, dPeriod, kSmoothing)
        const expected = JSIndicators.stochRsi(getSourceData(rows, "close"), 14, 14, 3, 3);

        expect(tail(k, 5)).toEqual(tail(expected.k, 5));
        expect(tail(d, 5)).toEqual(tail(expected.d, 5));
    });
});

/**
 * FEAT-0446 group 4. An Ichimoku alert reads the cloud the chart draws above
 * the candle it is evaluated on, displaced forward by ICHIMOKU_DISPLACEMENT.
 * Compared line against drawn line, candle by candle, rather than against the
 * function both happen to call.
 */
describe("IndicatorLayer — the Ichimoku lines an alert reads are the lines drawn", () => {
    const rows = makeRows(160).map((r, i) => ({
        ...r,
        high: r.close + ((i * 7) % 11),
        low: r.close - ((i * 5) % 13),
    }));
    const candles = rows.map((r, i) => ({
        open_time_ms: i * 3_600_000,
        open: String(r.open),
        high: String(r.high),
        low: String(r.low),
        close: String(r.close),
        volume: String(r.volume),
    }));

    function drawnLines(card: Record<string, unknown>): Map<number, number>[] {
        Object.assign(indicatorState, makeState({ volume: { enabled: false, showInChart: false }, ichimoku: on(card) }));
        const env = makeChart();
        const layer = new IndicatorLayer(env.chart, getColor, indicatorState, null, vi.fn());
        layer.setAvailableHeight(1400);
        layer.render(rows);
        const byTime = new Map(rows.map((r, i) => [r.time as unknown as number, i]));
        return ((env.panes[0] as unknown as MockPane).series as ISeriesApi<"Line">[]).map((s) => {
            const data = (s.setData as ReturnType<typeof vi.fn>).mock.calls[0][0] as { time: number; value: number }[];
            return new Map(data.map((d) => [byTime.get(d.time)!, d.value]));
        });
    }

    function alertLine(output: string): (number | null)[] {
        const result = computeIndicatorSeries(
            {
                indicator: { id: "ichimoku", params: { conversion_period: 9, base_period: 26, span_b_period: 52 }, output },
                timeframe: "1h",
            },
            candles,
        );
        if (!result.supported) throw new Error(result.reason);
        return result.values.map((v) => (v === null ? null : Number(v)));
    }

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("reads conversion, base and both displaced spans exactly where the chart draws them", () => {
        // Drawn in this order; the fifth line is the lagging span, which is the
        // close of a later candle and no alert reads.
        const [conversion, base, spanA, spanB] = drawnLines({ conversionPeriod: 9, basePeriod: 26, spanBPeriod: 52, displacement: 26 });

        for (const [output, drawn] of [
            ["conversion", conversion],
            ["base", base],
            ["span_a", spanA],
            ["span_b", spanB],
        ] as const) {
            const read = alertLine(output);
            const wrong = read
                .map((value, i) => [i, value, drawn.get(i) ?? null] as const)
                .filter(([, value, shown]) => value !== shown);
            expect(wrong, output).toEqual([]);
            expect(read.filter((v) => v !== null).length, output).toBeGreaterThan(80);
        }
    });

    it("draws another cloud for a card displaced by another number, which is why that card refuses", () => {
        const [, , spanA30] = drawnLines({ conversionPeriod: 9, basePeriod: 26, spanBPeriod: 52, displacement: 30 });
        const read = alertLine("span_a");
        const differing = read.filter((value, i) => value !== null && spanA30.has(i) && spanA30.get(i) !== value);
        expect(differing.length).toBeGreaterThan(0);
    });
});
