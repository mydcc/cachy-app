<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as
  published by the Free Software Foundation, either version 3 of the
  License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script lang="ts">
    import { onMount, untrack, mount, unmount } from "svelte";
    import { _ } from "../../../locales/i18n";
    import type { TranslationKey } from "../../../locales/schema";
    import {
        createChart,
        ColorType,
        CandlestickSeries,
        type IChartApi,
        type ISeriesApi,
        type CandlestickData,
        type Time,
        type LogicalRange,
    } from "lightweight-charts";
    import { Decimal } from "decimal.js";
    import { get } from "svelte/store";
    import { IndicatorLayer, type IndicatorPaneInfo } from "../../../lib/chart/indicatorLayer";
    import type { DrawingChartBridge } from "../../../lib/chart/drawings/geometry";
    import type { DrawingKind } from "../../../lib/chart/drawings/types";
    import { drawingStore } from "../../../stores/drawings.svelte";
    import { DrawingManager } from "../../../services/chart/drawingManager";
    import { DrawingPrimitive } from "../../../services/chart/drawingPrimitive";
    import { buildDrawingAlert } from "../../../services/alertEngine/createDrawingAlert";
    import type { ChartRow } from "../../../lib/chart/seriesMap";
    import IndicatorPaneHeader from "../IndicatorPaneHeader.svelte";
    import { marketState } from "../../../stores/market.svelte";
    import { indicatorState } from "../../../stores/indicator.svelte";
    import { settingsState } from "../../../stores/settings.svelte";
    import { activeAccountLabel } from "../../../stores/settings/activeAccount";
    import { keysForActiveAccount } from "../../../stores/settings/accounts";
    import { accountState } from "../../../stores/account.svelte";
    import { paperAccountFeed, subscribeGridStore } from "../../../services/paperAccountFeed";
import { pendingOrdersReadOrder, positionsReadOrder } from "../../../services/accountReadOrder";
    import { tpSlState } from "../../../stores/tpsl.svelte";
    import { normalizeSymbol } from "../../../utils/symbolUtils";
    import { surfaceTriggerPrice } from "../../../services/priceResolution";
    import { paperState } from "../../../stores/paperTrading.svelte";
    import { checkPositionTpSlPrice, normalizePositionSide } from "../../../lib/calculators/tpsl";
    import { marketWatcher } from "../../../services/marketWatcher";
    import { activeExchange } from "../../../services/exchange";
    import { toastService } from "../../../services/toastService.svelte";
    import { logger } from "../../../services/logger";
    // BUG-0663: the drag obeys the modify-order confirmation policy.
    import { confirmationPolicyStore } from "../../../stores/confirmationPolicy.svelte";
    import ConfirmActionModal from "../ConfirmActionModal.svelte";

    /** One confirmed-or-immediate TP/SL modify, as the drag built it. */
    interface TpSlModifyRequest {
        orderId: string;
        orderIdSource: TpSlOrderIdResolutionSource;
        symbol: string;
        planType: "PROFIT" | "LOSS";
        triggerPrice: string;
        side: "long" | "short";
        entryPrice: Decimal;
        tickSize?: Decimal;
    }

    /** The awaiting-confirmation drag, or null when none is. BUG-0663. */
    let pendingTpSlModify = $state<TpSlModifyRequest | null>(null);
    import { appFetch } from "../../../lib/appAuth";
    import { exchangeSignedFetch } from "../../../utils/exchange/browserSigning";
    import {
        buildPendingOrdersQueryParams,
        buildPositionsQueryParams,
    } from "../../../utils/exchange/venueQueries";
    import { unwrapApiEnvelope, formatDynamicDecimal, deriveTickSizeFromPrice } from "../../../utils/utils";
    import {
        buildAxisFormatters,
        formatCountdown,
        mapPriceScaleMode,
        nextCandleCloseTime,
        resolveChartPriceDecimals,
    } from "../../../utils/chartDisplay";
    import type { NormalizedPosition, NormalizedOrder } from "../../../types/exchange";
    import {
        PriceLineManager,
        type GridLevelLineInput,
        type TpSlKind,
    } from "../../../services/chart/priceLineManager";
    import { parseGridOrderClientId } from "../../../lib/calculators/gridEditorPreview";
    import {
        resolveTpSlDragOrderId,
        type TpSlOrderIdResolutionSource,
    } from "../../../services/tpslNormalize";
    import {
        getDisplayMessage,
        extractEntryErrorDetail,
        type Translate,
    } from "../../../utils/errorUtils";
    import type { WindowBase } from "../../../lib/windows/WindowBase.svelte";
    // FEAT-0395 -- creating an alert from the chart.
    import { conditionFromChartClick, ruleTimeframeFor } from "../../../lib/alerts/chartAlertSeed";
    import { startNewInComposer } from "../../../stores/alerts/openAlertPanel";
    import { DEFAULT_RULE_TIMEFRAME } from "../../../stores/alertPanel.svelte";

    interface Props {
        symbol: string;
        window: WindowBase;
        timeframe: string;
        showTimeframeDropdown?: boolean;
        toggleTimeframeDropdown?: () => void;
        closeTimeframeDropdown?: () => void;
        setTimeframe?: (tf: string) => void;
        updateHeaderControls?: () => void;
    }

    let {
        symbol,
        window: win,
        timeframe,
        showTimeframeDropdown = false,
        toggleTimeframeDropdown: _toggleTimeframeDropdown,
        closeTimeframeDropdown,
        setTimeframe,
        updateHeaderControls,
    }: Props = $props();

    const ALL_TIMEFRAMES = [
        "1m", "2m", "3m", "5m", "6m", "9m", "10m", "12m", "15m", "24m", "27m", "30m", "45m",
        "1h", "2h", "4h", "6h", "8h", "12h",
        "1d", "3d", "1w", "1M"
    ];

    function toggleFavorite(tf: string, e: Event) {
        e.stopPropagation();
        const current = [...(settingsState.favoriteTimeframes || [])];
        const index = current.indexOf(tf);
        if (index >= 0) {
            current.splice(index, 1);
        } else {
            if (current.length >= 10) return;
            current.push(tf);
        }
        settingsState.favoriteTimeframes = current;
        updateHeaderControls?.();
    }

    let chartContainer: HTMLElement | null = $state(null);
    let chart: IChartApi | null = $state(null);
    let candleSeries: ISeriesApi<"Candlestick"> | null = $state(null);

    /*
     * FEAT-0395 -- "Alert here".
     *
     * The information an alarm needs is already under the cursor: the symbol is
     * the chart's, and the level is the price the trader just pointed at. The
     * menu only carries it into the panel -- it arms nothing, which is why
     * there is no confirm step here and a full one there.
     *
     * Coordinates are container-local, so the menu follows the chart when the
     * window moves rather than being pinned to the viewport.
     */
    let alertMenu = $state<{ x: number; y: number; price: number } | null>(null);
    let alertMenuItem: HTMLButtonElement | null = $state(null);

    /** Decimals the price axis is currently showing. */
    function priceDecimals(): number {
        return resolveChartPriceDecimals(
            settingsState.chartDecimalsMode,
            settingsState.chartFixedDecimals,
            marketState?.symbolMeta?.[normalizeSymbol(symbol, "bitunix")]?.quotePrecision,
        );
    }

    /** The last close the chart has, or null before any candle arrived. */
    /**
     * The market a drawing belongs to.
     *
     * Normalized the same way `lastChartPrice` normalizes its market-store
     * lookup, so the same market reached through a different spelling — or a
     * different exchange's naming — finds the drawings the trader made on it
     * rather than an empty chart.
     */
    function drawingSymbol(): string {
        return normalizeSymbol(symbol, "bitunix");
    }

    /**
     * At most `MAX_DRAWING_SAMPLES` timestamps, evenly spread, always keeping
     * the last one. A drawing only needs enough vertices to look straight; the
     * level it reports comes from `levelAt`, not from how finely it was drawn.
     */
    const MAX_DRAWING_SAMPLES = 160;
    function strideSampled(times: number[]): number[] {
        if (times.length <= MAX_DRAWING_SAMPLES) return times;
        const stride = Math.ceil(times.length / MAX_DRAWING_SAMPLES);
        const sampled: number[] = [];
        for (let i = 0; i < times.length; i += stride) sampled.push(times[i]);
        const last = times[times.length - 1];
        if (sampled[sampled.length - 1] !== last) sampled.push(last);
        return sampled;
    }

    /**
     * BUG-0572 decision (Option 1: keep the float, document the boundary).
     * The chart works in f64 by design — the series API is number-based, and
     * so is this seed. Both alert consumers need no more: `conditionFromChartClick`
     * re-wraps the seed in Decimal and rounds to axis precision (that rounding
     * is the precision boundary), and `buildDrawingAlert` compares it only to
     * pick a side — the stored level comes from the drawing itself. No document
     * ever carries this float unrounded.
     */
    function lastChartPrice(
        chartSymbol = symbol,
        chartTimeframe = timeframe,
    ): number | null {
        const klines =
            marketState.data[normalizeSymbol(chartSymbol, "bitunix")]?.klines?.[
                chartTimeframe
            ];
        const last = klines?.[klines.length - 1];
        if (!last) return null;
        const close = Number(last.close); // audit: safe — f64 chart seed; alert consumers re-round (chartAlertSeed.ts) or compare direction only (createDrawingAlert.ts)
        return Number.isFinite(close) ? close : null;
    }

    function closeAlertMenu(refocus = false) {
        alertMenu = null;
        if (refocus) chartContainer?.focus();
    }

    /**
     * Opens the menu for a price, at a point inside the chart.
     *
     * Refuses rather than opening on a price the series could not resolve --
     * before the first candle, or on a click outside the plot area. A menu
     * offering an alarm on `NaN` is worse than no menu.
     */
    function openAlertMenu(localX: number, localY: number, price: number | null) {
        if (price === null || !Number.isFinite(price) || price <= 0) return;
        alertMenu = { x: localX, y: localY, price };
    }

    /** Right-click anywhere on the chart, price scale included. */
    function handleChartContextMenu(event: MouseEvent) {
        if (!candleSeries || !chartContainer) return;
        event.preventDefault();
        const rect = chartContainer.getBoundingClientRect();
        const localY = event.clientY - rect.top;
        // coordinateToPrice() returns null outside the price scale's range;
        // on the price scale itself it still answers, which is what makes
        // right-clicking the axis work without a second code path.
        const price = candleSeries.coordinateToPrice(localY);
        openAlertMenu(
            event.clientX - rect.left,
            localY,
            typeof price === "number" ? price : null,
        );
    }

    /**
     * The keyboard route to the same menu.
     *
     * `ContextMenu` and `Shift+F10` are what a keyboard user presses for a
     * context menu everywhere else, so the chart answers them too rather than
     * inventing a shortcut nobody would guess. With no cursor to read a price
     * from, the menu opens on the last price -- the level a trader means when
     * they have not pointed at another one -- anchored at that price line.
     */
    function handleChartKeydown(event: KeyboardEvent) {
        if (event.key === "Escape" && alertMenu) {
            event.stopPropagation();
            closeAlertMenu(true);
            return;
        }
        const wantsMenu =
            event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
        if (!wantsMenu || !candleSeries) return;
        event.preventDefault();
        const price = lastChartPrice();
        if (price === null) return;
        const y = candleSeries.priceToCoordinate(price);
        openAlertMenu(12, typeof y === "number" ? y : 12, price);
    }

    /**
     * Hands the clicked level to the panel and closes the menu.
     *
     * The condition is built the way the Price tab builds it, so a
     * right-clicked alarm and a typed one are the same document. The chart's
     * own timeframe travels with it where the rule schema accepts that
     * spelling -- a monthly chart does not, and falls back to the panel's
     * default rather than seeding a rule the core would refuse.
     */
    function armAlertFromMenu() {
        const menu = alertMenu;
        if (!menu) return;
        // What the trader clicked on stays fixed; only the last price, which
        // sets the cross direction, is read after the discard question.
        const chartSymbol = symbol;
        const chartTimeframe = timeframe;
        const decimals = priceDecimals();
        const tf = ruleTimeframeFor(chartTimeframe) ?? DEFAULT_RULE_TIMEFRAME;
        closeAlertMenu();
        void startNewInComposer(() => ({
            symbol: normalizeSymbol(chartSymbol, "bitunix"),
            condition: conditionFromChartClick({
                clickedPrice: menu.price,
                lastPrice: lastChartPrice(chartSymbol, chartTimeframe),
                decimals,
                timeframe: tf,
                // The candle close of the last-price series: what a level on
                // the chart reads. The trader changes either in the price
                // condition the composer opens on (FEAT-0843).
                field: "close",
                source: "last",
            }),
            timeframe: tf,
        }));
    }

    /** The level as the price axis spells it, for the menu label. */
    let alertMenuPriceLabel = $derived(
        alertMenu === null
            ? ""
            : new Decimal(alertMenu.price).toFixed(priceDecimals()),
    );

    $effect(() => {
        if (alertMenu) alertMenuItem?.focus();
    });

    // Indicator Layer (overlays + sub-panes; replaces the old EMA series trio)
    let indicatorLayer: IndicatorLayer | null = null;
    // Svelte components mounted directly into each visible sub-pane's own
    // DOM element (see syncPaneHeaders) to show its name + enable/disable
    // toggle without lightweight-charts having any pane-header concept.
    let paneHeaderInstances: object[] = [];

    let isInitialLoad = $state(true);
    let isLoadingHistory = $state(false);
    let allHistoryLoaded = $state(false);
    /**
     * Which series is actually in the chart right now.
     *
     * The live-tick fast path may only fire for the market and timeframe the
     * series was rendered from. Without that identity, a timeframe switch
     * whose new series starts on the same candle open time and has the same
     * length is mistaken for a tick: only the last candle is updated and the
     * rest of the series keeps the old interval (BUG-0709).
     *
     * Deliberately a plain variable, not `$state`: it is read and written by
     * the same `$effect`, and a reactive record would make that effect a
     * subscriber of its own output — every arm is a fresh object reference, so
     * a state that can never match the guard would re-run the effect forever.
     *
     * The chart and its candle series are created once per component mount;
     * if that ever becomes a per-switch recreation, add the series instance to
     * this identity as well.
     */
    type RenderedSeries = {
        symbol: string;
        timeframe: string;
        /** Open time (Unix seconds) of the last candle actually in the series. */
        lastTime: Time | null;
        /** Length of the input batch this series was rendered from. */
        inputCount: number;
        /** The store array this series was rendered from. */
        source: readonly unknown[];
        settingsJson: string;
    };
    let renderedSeries: RenderedSeries | null = null;
    let lastRenderTimestamp = 0;
    let renderThrottleTimer: ReturnType<typeof setTimeout> | null = null;

    // FEAT-0247: position and TP/SL price lines
    let priceLineManager: PriceLineManager | null = null;
    /** FEAT-0820 — reactive tick bumped whenever the local grid store updates. */
    let gridOverlayTick = $state(0);
    $effect(() => {
        return subscribeGridStore(() => {
            gridOverlayTick += 1;
        });
    });
    /** FEAT-0480: persistent drawings — the primitive paints, the manager drives. */
    let drawingPrimitive: DrawingPrimitive | null = null;
    let drawingManager: DrawingManager | null = null;
    /**
     * Candle open times in milliseconds, refreshed whenever the series is
     * re-seeded. These are the sample points a sloped drawing is drawn
     * through, and they are the same timestamps a drawing-anchored alert
     * evaluates — so the line on screen passes exactly through the points
     * that can trigger.
     */
    let drawingSampleTimes: number[] = [];
    let armedDrawingKind = $state<DrawingKind | null>(null);

    // FEAT-0247: accountState.positions is otherwise only REST-hydrated from
    // PositionsSidebar.svelte's onMount (see BUG-0249's root cause #2) — a
    // chart window opened on its own, without the sidebar mounted, would
    // never see an already-open position and the lines would silently never
    // appear. Mirrors PositionsSidebar's fetchPositions(); harmless if the
    // sidebar already hydrated the same data (accountState.hydratePositions
    // just replaces the array).
    async function hydratePositionsIfEmpty() {
        if (accountState.positions.length > 0) return;
        // BUG-0587: taken before the first await. This window is a second,
        // independent reader of the account store, so a read issued from here
        // has to carry its own ticket — the panel's covers the panel's reads.
        const ticket = positionsReadOrder.begin();
        // BUG-0565: the paper seam answers first. After a mode switch the
        // store is empty and this runs before the simulator's next tick — a
        // live REST read here would stamp the snapshot "live" and the paper
        // book would measure against it (the PositionsSidebar siblings at
        // fetchPositions/fetchPendingOrders already branch this way).
        const paper = paperAccountFeed();
        if (paper) {
            if (positionsReadOrder.mayApply(ticket)) {
                accountState.hydratePositions(paper.positions(), "paper");
            }
            return;
        }
        const provider = settingsState.apiProvider || "bitunix";
        const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
        if (!keys.key || !keys.secret) return;
        try {
            // FEAT-0405 A4 — the secret stays on this side: the browser signs,
            // the route rebuilds its comparison from `buildPositionsQueryParams`
            // and forwards the envelope. Same shape as PositionsSidebar's read.
            const response = await exchangeSignedFetch({
                cachyPath: "/api/positions",
                keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
                venue: provider,
                payload: { exchange: provider },
                queryParams: buildPositionsQueryParams(provider),
                headers: { "X-Provider": provider },
                fetchFn: appFetch,
            });
            const json = await response.json();
            const { data } = unwrapApiEnvelope<{ positions: NormalizedPosition[] }>(json);
            // BUG-0587: this window is a second, independent reader of the same
            // store, so it needs its own ticket — the panel's is scoped to that
            // lane and cannot cover a read issued from here.
            if (data?.positions && positionsReadOrder.mayApply(ticket)) {
                accountState.hydratePositions(data.positions, "live");
            }
        } catch (e) {
            console.error("[CandleChartView] FEAT-0247: position hydration failed:", e);
        }
    }

    // FEAT-0247: same standalone-window gap as hydratePositionsIfEmpty, but
    // for resting (unfilled) limit orders — needed so a pending entry order
    // shows a line on the chart even before it fills into a position, which
    // is the case a trader most wants to visually confirm before risking
    // real size on it.
    async function hydrateOpenOrdersIfEmpty() {
        if (accountState.openOrders.length > 0) return;
        // BUG-0587: own lane, own ticket — see hydratePositionsIfEmpty above.
        const ticket = pendingOrdersReadOrder.begin();
        // BUG-0565: same paper-first rule as hydratePositionsIfEmpty above.
        const paper = paperAccountFeed();
        if (paper) {
            if (pendingOrdersReadOrder.mayApply(ticket)) {
                accountState.hydrateOpenOrders(paper.pendingOrders(), "paper");
            }
            return;
        }
        const provider = settingsState.apiProvider || "bitunix";
        const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
        if (!keys.key || !keys.secret) return;
        try {
            // FEAT-0405 A5 — signed in the browser; `action` is the `?action=`
            // the route resolves the signature shape from, and without it this
            // read would be signed as a body-signed write.
            const response = await exchangeSignedFetch({
                cachyPath: "/api/orders",
                keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
                venue: provider,
                action: "pending",
                payload: { exchange: provider, type: "pending" },
                queryParams: buildPendingOrdersQueryParams(provider),
                headers: { "X-Provider": provider },
                fetchFn: appFetch,
            });
            const json = await response.json();
            if (json?.orders && pendingOrdersReadOrder.mayApply(ticket)) {
                accountState.hydrateOpenOrders(json.orders as NormalizedOrder[], "live");
            }
        } catch (e) {
            console.error("[CandleChartView] FEAT-0247: open order hydration failed:", e);
        }
    }

    // Dynamic Theme Update using MutationObserver
    onMount(() => {
        if (typeof window === "undefined") return;

        let frameId: number;
        const observer = new MutationObserver(() => {
            cancelAnimationFrame(frameId);
            frameId = requestAnimationFrame(() => {
                updateColors();
            });
        });

        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["style", "class", "data-theme"],
        });

        return () => {
            observer.disconnect();
            cancelAnimationFrame(frameId);
        };
    });

    onMount(() => {
        if (!chartContainer) return;

        // Initial Colors (Fallback)
        const textColor = getVar("--text-secondary") || "#d1d4dc";
        chart = createChart(chartContainer, {
            layout: {
                background: { type: ColorType.Solid, color: "transparent" },
                textColor: textColor,
                fontFamily: "Inter, sans-serif",
            },
            grid: {
                vertLines: {
                    color:
                        getVar("--border-color") || "rgba(255, 255, 255, 0.05)",
                },
                horzLines: {
                    color:
                        getVar("--border-color") || "rgba(255, 255, 255, 0.05)",
                },
            },
            rightPriceScale: {
                visible: win.showRightScale ?? true,
                borderColor:
                    getVar("--border-color") || "rgba(255, 255, 255, 0.1)",
                scaleMargins: {
                    top: 0.1,
                    bottom: 0.2,
                },
                mode: 0, // Linear default; the settings effect applies the stored choice
                autoScale: true, // Always enable Y-axis auto-scaling for trading view consistency
            },
            timeScale: {
                borderColor:
                    getVar("--border-color") || "rgba(255, 255, 255, 0.1)",
                timeVisible: true,
                secondsVisible: false,
            },
            crosshair: {
                mode: 0,
                vertLine: {
                    color:
                        getVar("--text-tertiary") || "rgba(255, 255, 255, 0.2)",
                    labelBackgroundColor: getVar("--accent-color"),
                },
                horzLine: {
                    color:
                        getVar("--text-tertiary") || "rgba(255, 255, 255, 0.2)",
                    labelBackgroundColor: getVar("--accent-color"),
                },
            },
            handleScroll: true,
            handleScale: true,
        });

        candleSeries = chart.addSeries(CandlestickSeries, {
            upColor: getVar("--success-color") || "#26a69a",
            downColor: getVar("--danger-color") || "#ef5350",
            borderVisible: false,
            wickUpColor: getVar("--success-color") || "#26a69a",
            wickDownColor: getVar("--danger-color") || "#ef5350",
            // FEAT-0247's priceLineManager draws its own explicit Entry/Liq/
            // B/E/TP/SL lines — the series' own default last-value line would
            // just duplicate/clutter those.
            priceLineVisible: false,
        });

        // Indicator overlay/sub-pane layer (EMA, SMA, oscillators, volume…).
        // Replaces the old EMA-only trio. Height-gated sub-panes keep a small
        // chart window from being cluttered with unusable mini-panes.
        indicatorLayer = new IndicatorLayer(chart, getVar, indicatorState, candleSeries, syncPaneHeaders);
        // Seed the real height straight away: the layer defaults to the
        // minimum, and waiting for the ResizeObserver's first callback means
        // the initial render can lay out sub-panes for a chart far shorter
        // than the one actually on screen.
        indicatorLayer.setAvailableHeight(chartContainer.clientHeight);
        untrack(() => updateColors());

        priceLineManager = new PriceLineManager(candleSeries, {
            onDragStart: () => {
                chart?.applyOptions({ handleScroll: false, handleScale: false });
            },
            onDragCancel: () => {
                chart?.applyOptions({ handleScroll: true, handleScale: true });
            },
            onDrop: (kind, orderId, price) => {
                chart?.applyOptions({ handleScroll: true, handleScale: true });
                untrack(() => handleTpSlDrop(kind, orderId, price));
            },
        });
        if (chartContainer) priceLineManager.attach(chartContainer);

        // FEAT-0480 — drawings.
        //
        // The bridge is the only place that knows how a price or a timestamp
        // becomes a pixel, and it answers by asking the chart. Nothing
        // downstream re-derives a scale, so drawings follow pan, zoom and the
        // logarithmic/linear toggle for free.
        drawingStore.load();
        const drawingBridge: DrawingChartBridge = {
            timeToX: (ms) => chart?.timeScale().timeToCoordinate((ms / 1000) as Time) ?? null,
            xToTime: (x) => {
                const time = chart?.timeScale().coordinateToTime(x);
                return time === null || time === undefined ? null : Number(time) * 1000;  // audit: safe — chart series data is plain numbers (the chart library's own API)
            },
            priceToY: (price) => candleSeries?.priceToCoordinate(price.toNumber()) ?? null,
            yToPrice: (y) => {
                const price = candleSeries?.coordinateToPrice(y);
                return price === null || price === undefined ? null : new Decimal(price);
            },
            sampleTimesMs: () => drawingSampleTimes,
            size: () => ({
                width: chartContainer?.clientWidth ?? 0,
                height: chartContainer?.clientHeight ?? 0,
            }),
        };

        drawingPrimitive = new DrawingPrimitive({
            drawings: () => drawingStore.forSymbol(drawingSymbol()),
            selectedId: () => drawingStore.selectedId,
            bridge: () => drawingBridge,
            preview: () => drawingManager?.previewDrawing() ?? null,
            colors: () => ({
                line: getVar("--text-secondary") || "#787b86",
                selected: getVar("--accent-color") || "#2962ff",
            }),
        });
        candleSeries.attachPrimitive(drawingPrimitive);

        drawingManager = new DrawingManager(
            {
                drawingsFor: (sym) => drawingStore.forSymbol(sym),
                selectedId: () => drawingStore.selectedId,
                select: (id) => drawingStore.select(id),
                addHorizontal: (sym, price) => void drawingStore.addHorizontal(sym, price),
                addTrend: (sym, from, to) => void drawingStore.addTrend(sym, from, to),
                moveHorizontal: (id, price) => drawingStore.moveHorizontal(id, price),
                moveTrend: (id, anchors) => drawingStore.moveTrend(id, anchors),
                remove: (id) => drawingStore.remove(id),
                requestRedraw: () => {
                    // The manager disarms itself once a drawing is committed;
                    // the toolbar's highlight has to follow, or the button
                    // stays lit over a chart that is no longer in draw mode.
                    if (!drawingManager?.isArmed()) armedDrawingKind = null;
                    drawingPrimitive?.update();
                },
                // lightweight-charts listens on this same container, and
                // stopPropagation does not reach a sibling listener — so a
                // drag has to turn the chart's own pan/zoom off outright.
                setChartInteractive: (enabled) =>
                    chart?.applyOptions({ handleScroll: enabled, handleScale: enabled }),
            },
            drawingSymbol(),
        );
        if (chartContainer) drawingManager.attach(chartContainer, drawingBridge);

        void hydratePositionsIfEmpty();
        void hydrateOpenOrdersIfEmpty();

        const handleResize = () => {
            if (chart && chartContainer) {
                chart.applyOptions({
                    width: chartContainer.clientWidth,
                    height: chartContainer.clientHeight,
                });
                indicatorLayer?.setAvailableHeight(chartContainer.clientHeight);
            }
        };

        const resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(chartContainer);

        // Scroll listener for dynamic history loading
        let debounceTimer: ReturnType<typeof setTimeout>;
        const timeScale = chart.timeScale();

        const handleVisibleLogicalRangeChange = (
            newVisibleLogicalRange: LogicalRange | null,
        ) => {
            if (!newVisibleLogicalRange) return;

            // Detect if we are close to the start (left side)
            // Logical range: 0 is the last bar, negative values go back in history if not fully loaded,
            // but here Lightweight Charts usually indexes 0 as the first point in the dataset.
            // If we scroll to 'from' < 10, we are at the start of known history.
            if (
                newVisibleLogicalRange.from < 10 &&
                !isLoadingHistory &&
                !allHistoryLoaded
            ) {
                clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => {
                    // Double check inside debounce
                    const currentRange = timeScale.getVisibleLogicalRange();
                    if (
                        currentRange &&
                        currentRange.from < 10 &&
                        !isLoadingHistory &&
                        !allHistoryLoaded
                    ) {
                        loadMore();
                    }
                }, 200);
            }
        };

        timeScale.subscribeVisibleLogicalRangeChange(
            handleVisibleLogicalRangeChange,
        );

        return () => {
            if (renderThrottleTimer) {
                clearTimeout(renderThrottleTimer);
                renderThrottleTimer = null;
            }
            timeScale.unsubscribeVisibleLogicalRangeChange(
                handleVisibleLogicalRangeChange,
            );
            if (chartContainer) resizeObserver.unobserve(chartContainer);
            priceLineManager?.destroy();
            priceLineManager = null;
            drawingManager?.detach();
            drawingManager = null;
            // Detaching the primitive before `chart.remove()` keeps the
            // series from painting through a bridge whose chart is gone.
            if (drawingPrimitive && candleSeries) {
                candleSeries.detachPrimitive(drawingPrimitive);
            }
            drawingPrimitive = null;
            indicatorLayer?.destroy();
            indicatorLayer = null;
            if (chart) chart.remove();
        };
    });

    /**
     * FEAT-0480: the chart changed market.
     *
     * Drawings are per-symbol, so the manager has to forget any selection and
     * any half-drawn line — otherwise a click meant for BTCUSDT's trend line
     * would land on whatever ETHUSDT has at those pixels.
     */
    $effect(() => {
        const next = normalizeSymbol(symbol, "bitunix");
        untrack(() => {
            drawingManager?.setSymbol(next);
            armedDrawingKind = null;
            drawingPrimitive?.update();
        });
    });

    /** Toolbar: arm, re-arm or disarm a drawing tool. */
    function toggleDrawingTool(kind: DrawingKind): void {
        const next = armedDrawingKind === kind ? null : kind;
        armedDrawingKind = next;
        drawingManager?.arm(next);
        drawingPrimitive?.update();
    }

    /**
     * FEAT-0029: arm an alert on the selected drawing.
     *
     * The current price decides which way the rule watches, so it is read here
     * rather than inside the service — the chart is what knows where this
     * market is right now.
     */
    function alertOnSelectedDrawing(): void {
        const selected = drawingStore.selectedId;
        const drawing = selected ? drawingStore.byId(selected) : null;
        if (!drawing) return;

        const price = lastChartPrice();
        if (price === null) {
            toastService.error($_("chartView.drawings.alertNoPrice"));
            return;
        }

        const tf = ruleTimeframeFor(timeframe) ?? DEFAULT_RULE_TIMEFRAME;

        /*
         * FEAT-0752: seed the builder instead of arming here. The draft gets a
         * complete document the panel can render; `armDrawingAlert` rebuilds
         * the rule at arm time with the price of that moment, so a panel left
         * open while the market moved cannot arm a stale direction.
         */
        const built = buildDrawingAlert({
            drawing,
            timeframe: tf,
            currentPrice: new Decimal(price),
            nowMs: Date.now(),
        });

        if (!built.ok) {
            // The same refusals as a direct arm. An anchor failure cannot
            // happen here: nothing is written until the panel's arm press.
            toastService.error(
                $_(built.reason === "drawing-has-no-level"
                    ? "chartView.drawings.alertNoLevel"
                    : "chartView.drawings.alertOnTheLine"),
            );
            return;
        }

        void startNewInComposer({
            symbol: drawing.symbol,
            condition: built.rule.conditions,
            timeframe: tf,
            drawing: { id: drawing.id, symbol: drawing.symbol },
        });
    }

    function deleteSelectedDrawing(): void {
        const selected = drawingStore.selectedId;
        if (!selected) return;
        drawingStore.remove(selected);
        drawingPrimitive?.update();
    }

    /**
     * FEAT-0247: a TP/SL line was dragged and dropped at `price`. Goes
     * through `activeExchange().trading.modifyTpSlOrder` — the same gated
     * (FEAT-0011) path the TP/SL edit modal uses (core code talks to
     * exchanges only through the adapter, see FEAT-0016) — so a drag on the
     * chart carries the same audit trail and risk checks as any other order
     * mutation.
     */
    /*
     * Pre-checks a dropped TP/SL line against the live trigger price before the
     * gated mutation below (BUG-0881). Returns true when the drop may proceed;
     * otherwise shows the refusal the gate would produce, puts the line back,
     * and returns false. An unreadable position side refuses, like a wrong one.
     */
    function dropPassesPrecheck(
        kind: TpSlKind,
        price: Decimal,
        position: { side: string } | undefined,
        referencePrice: Decimal | null,
        tickSize: Decimal | undefined,
    ): boolean {
        const side = position ? normalizePositionSide(position.side) : null;
        const field = kind === "takeProfit" ? "TP" : "SL";
        const refusal =
            side === null
                ? null
                : checkPositionTpSlPrice(field, price, side, referencePrice, tickSize);
        if (side !== null && refusal === null) return true;
        toastService.error(
            refusal
                ? get(_)(refusal.messageKey, { values: refusal.values })
                : get(_)("orderGate.invalidTpSlLevel", {
                      values: { field, actual: price.toString() },
                  }),
        );
        priceLineManager?.restoreLine(kind);
        refreshTpSlLines();
        return false;
    }

    async function handleTpSlDrop(kind: TpSlKind, orderId: string, price: Decimal) {
        const planType = kind === "takeProfit" ? "PROFIT" : "LOSS";
        const normalizedSymbol = normalizeSymbol(symbol, "bitunix");
        const leg = kind === "takeProfit" ? "tp" : "sl";
        // BUG-0386 / BUG-0384: `orderId` is the synthetic per-leg id
        // (`<baseId>-tp` / `<baseId>-sl`, BUG-0292) that only exists locally.
        // The venue knows the row it was split from — send that id.
        //
        // BUG-0660: recover it from the store by exact match on the dragged
        // line's own id, where `normalizeTpSlRow` already recorded it as
        // `sourceOrderId` for every venue. `stripLegSuffix` stays the fallback
        // for rows no longer in the store — pruned, not hydrated, or pushed
        // over the WebSocket, which carries no `sourceOrderId` — but it strips
        // only a **numeric** base, so a paper row id (`paper-tpsl-3`) passed
        // straight through and the leg id reached the venue verbatim. Widening
        // that regex is not an option: a genuine venue id ending in `-tp`/`-sl`
        // would then be truncated and sent to an endpoint that resolves orders
        // by id alone, addressing the wrong row.
        //
        // Scoped by symbol like the rest of this handler: the store holds every
        // symbol of the active account, and the trust placed in `sourceOrderId`
        // should not be wider than the data this line was rendered from.
        //
        // `||`, not `??` — the same operator the other two consumers of this
        // field use (`tpSlService.ts:237`, `TpSlEditModal.svelte:180`). The
        // row passthrough in `normalizeTpSlRow` hands back whatever the venue
        // sent when it already carries a `planType`, so an empty
        // `sourceOrderId` is reachable in principle and must fall through
        // rather than go to the venue as `orderId: ""`.
        const storedRow = tpSlState.ordersFor(normalizedSymbol).find((o) => o.orderId === orderId);
        // BUG-0969: resolve the venue id explicitly and refuse locally if the
        // stored row is missing and a synthetic leg id cannot be stripped back
        // to a numeric base — never forward a synthetic `<id>-tp` / `<id>-sl`
        // id (or a stale non-numeric paper id on live Bitunix) to a venue that
        // resolves orders by id alone.
        const requireNumeric = !paperState.enabled && activeExchange().id === "bitunix";
        const resolvedId = resolveTpSlDragOrderId(orderId, leg, storedRow?.sourceOrderId, {
            requireNumeric,
        });
        if (!resolvedId.ok) {
            const field = kind === "takeProfit" ? "TP" : "SL";
            logger.warn("api", "TP/SL drag update refused locally", {
                orderId,
                symbol: normalizedSymbol,
                planType,
                reason: resolvedId.reason,
            });
            toastService.error(
                get(_)("trade.tpSlDragUnresolvableId", {
                    values: { field },
                }),
            );
            priceLineManager?.restoreLine(kind);
            refreshTpSlLines();
            return;
        }
        const baseId = resolvedId.orderId;
        // BUG-0385: `plansFor()` is keyed by symbol alone, so when a position
        // plan and a pending bracket coexist it can return the *other* plan —
        // and the store can even shift between mousedown and mouseup. Only
        // trust a plan that actually owns the dragged line; otherwise the base
        // id recovered from the dragged line is authoritative.
        const plans = tpSlState.plansFor(normalizedSymbol);
        const plan = kind === "takeProfit" ? plans.profit : plans.loss;
        /*
         * BUG-0662: the validation context is resolved from the **plan**, never
         * from "the symbol's only position". The previous order — try the
         * single candidate first, consult the plan only when the symbol was
         * ambiguous — short-circuited the ownership proof: with one open
         * position and a stale plan belonging to a closed one, the drop was
         * checked against the open position's entry and side while
         * `venueOrderId` addressed the stale plan's row. That lands a stop on
         * the wrong side of its own entry, where it fires at once or never.
         *
         * The gate cannot see it: `tpSlService` builds the displayed
         * `positionSide`/`entryPrice` from caller-supplied context and the
         * order gate validates the payload against that same value, so the
         * wrong context checks itself.
         */
        const candidates = accountState.positions.filter((p) => p.symbol === normalizedSymbol);
        const owningPlan = plan?.sourceOrderId === baseId ? plan : undefined;
        let position: (typeof candidates)[number] | undefined;
        if (owningPlan?.positionId !== undefined && owningPlan.positionId !== null) {
            // Proof: the plan names its position. If that position is gone the
            // plan is stale and there is nothing to validate against — the
            // pre-check below refuses with the invalidTpSl toast rather than
            // measuring the drop against some other position.
            const wanted = String(owningPlan.positionId);
            position = candidates.find((p) => String(p.positionId) === wanted);
        } else if (candidates.length === 1) {
            // No positionId to go on — the venue does not always return one —
            // so this is the only evidence available. One candidate means no
            // ambiguity to get wrong; refusing here instead would break every
            // such plan for a protection the data cannot provide.
            position = candidates[0];
        }
        const meta = marketState?.symbolMeta?.[normalizedSymbol];
        const tickSize =
            meta?.quotePrecision !== undefined ? new Decimal(10).pow(-meta.quotePrecision) : undefined;
        // The pre-check already refused a missing position with the invalidTpSl
        // toast; the explicit `undefined` test below is for the type-checker,
        // which cannot see through the helper.
        const referencePrice = surfaceTriggerPrice(marketState.data[normalizedSymbol], paperState.enabled);
        if (!dropPassesPrecheck(kind, price, position, referencePrice, tickSize) || position === undefined) return;
        const venueOrderId =
            // Redundant with `baseId` since the store-first resolution: when
            // the plan owns the dragged line its `sourceOrderId` IS `baseId`,
            // and otherwise the fallback already is. Kept as the statement of
            // intent — the id sent to a venue must be the one the owning plan
            // names, not whatever the dragged line happened to carry.
            plan?.sourceOrderId === baseId ? plan.sourceOrderId : baseId;
        submitTpSlModify({
            orderId: venueOrderId,
            orderIdSource: resolvedId.source,
            symbol: normalizedSymbol,
            planType,
            triggerPrice: price.toString(),
            side: position.side,
            entryPrice: position.entryPrice,
            tickSize,
        });
    }

    /**
     * BUG-0942 / BUG-0941: warn when this symbol's levels may be wrong, and
     * only where there is a position or a held plan they could be wrong about.
     */
    const showTpSlStale = $derived.by(() => {
        const normalized = normalizeSymbol(symbol, "bitunix");
        return (
            tpSlState.isStale(normalized) &&
            (accountState.positions.some((p) => p.symbol === normalized) ||
                tpSlState.hasPlansFor(normalized))
        );
    });

    /**
     * Sends the modify, or asks first — BUG-0663.
     *
     * A chart drag is one gesture with no second look, on a mutation that is
     * unrecoverable once the venue has it, so it obeys the `modify-order`
     * policy like any other modification. It did not before: `/api/tpsl`
     * carries the wire action `modify`, which is not a catalogue member, so
     * the gate read the policy off the wire and found nothing to ask about.
     * A settings toggle that covers an action but changes nothing on it is
     * worse than no toggle.
     */
    function submitTpSlModify(request: TpSlModifyRequest) {
        if (confirmationPolicyStore.requires("modify-order")) {
            // A second drop while the dialog is open replaces the first —
            // whose line already moved optimistically — so the superseded
            // level is refetched back to truth before it is forgotten.
            // Otherwise the chart would keep showing a price the venue never
            // held, with no later correction scheduled for it.
            if (pendingTpSlModify !== null) refreshTpSlLines();
            pendingTpSlModify = request;
            return;
        }
        void dispatchTpSlModify(request);
    }

    function confirmPendingTpSlModify(confirmedAt: number) {
        const request = pendingTpSlModify;
        pendingTpSlModify = null;
        if (request) void dispatchTpSlModify(request, confirmedAt);
    }

    /**
     * Nothing was sent — but the price line moved optimistically on drop, so
     * the chart is showing a level the venue does not hold. Same correction as
     * a failed modify: refetch rather than trust the dragged position.
     */
    function cancelPendingTpSlModify() {
        pendingTpSlModify = null;
        refreshTpSlLines();
    }

    /**
     * Puts the chart's TP/SL lines back on the venue's resting levels. The
     * lines move optimistically on drop, so every path that does not end in
     * a fresh fetch — cancel, supersede, success, refusal — converges here.
     */
    function refreshTpSlLines() {
        tpSlState.invalidate();
        void tpSlState.ensureFresh(Date.now(), true);
    }

    const MAX_TPSL_DRAG_ERROR_LENGTH = 200;

    function isGenericTpSlErrorText(value: string): boolean {
        return (
            value.length === 0 ||
            value === "apiErrors.generic" ||
            value === "apiErrors.invalidResponse" ||
            value === "Unknown API Error"
        );
    }

    function containsSensitiveTpSlErrorToken(value: string): boolean {
        return (
            /\bSIGNING_[A-Z_]+\b/.test(value) ||
            /\bBearer\s+\S+/i.test(value) ||
            /\b[A-Fa-f0-9]{32,}\b/.test(value)
        );
    }

    function sanitizeTpSlErrorText(value: string): string {
        const singleLine = value.replace(/\s+/g, " ").trim();
        return singleLine.length > MAX_TPSL_DRAG_ERROR_LENGTH
            ? `${singleLine.slice(0, MAX_TPSL_DRAG_ERROR_LENGTH - 1)}…`
            : singleLine;
    }

    /**
     * Resolves a trader-facing error string for a failed TP/SL chart drag
     * (BUG-0969). Mirrors `TpSlEditModal` (`getDisplayMessage`) so
     * `BitunixApiError` surfaces `rawMessage` (or a code-carrying detail when
     * `rawMessage` is generic) and `DisplayableError` renders localized text,
     * never leaking literal i18n keys like `apiErrors.generic` or raw signing/
     * auth tokens.
     */
    function resolveTpSlDragErrorMessage(e: unknown, t: Translate): string {
        const display = getDisplayMessage(e, t).trim();
        if (containsSensitiveTpSlErrorToken(display)) {
            return t("apiErrors.generic");
        }
        if (!isGenericTpSlErrorText(display)) {
            return sanitizeTpSlErrorText(display);
        }

        const detail = extractEntryErrorDetail(e);
        if (containsSensitiveTpSlErrorToken(detail)) {
            return t("apiErrors.generic");
        }
        if (!isGenericTpSlErrorText(detail)) {
            return sanitizeTpSlErrorText(detail);
        }
        if (display === "apiErrors.generic" || display === "apiErrors.invalidResponse") {
            return t(display);
        }
        return t("errors.modifyFailed");
    }

    async function dispatchTpSlModify(request: TpSlModifyRequest, confirmedAt?: number) {
        try {
            await activeExchange().trading.modifyTpSlOrder({
                orderId: request.orderId,
                symbol: request.symbol,
                planType: request.planType,
                triggerPrice: request.triggerPrice,
                context: {
                    side: request.side,
                    entryPrice: request.entryPrice,
                    // Read at dispatch, not at drop: a confirmation dialog
                    // can sit between the two while the market moves.
                    referencePrice: surfaceTriggerPrice(marketState.data[request.symbol], paperState.enabled),
                },
                tickSize: request.tickSize,
                // Absent when unconfirmed, not undefined: a present key
                // travels through the adapters into the service, and the
                // gate reads key presence when it picks the policy question.
                ...(confirmedAt !== undefined ? { confirmedAt } : {}),
            });
            toastService.success(get(_)("trade.tpSlUpdated"));
        } catch (e: unknown) {
            const t = get(_);
            const msg = resolveTpSlDragErrorMessage(e, t);
            const candidateRawMessage =
                e &&
                typeof e === "object" &&
                "rawMessage" in e &&
                typeof (e as { rawMessage?: unknown }).rawMessage === "string"
                    ? (e as { rawMessage: string }).rawMessage.trim()
                    : "";
            const rawMessage =
                !isGenericTpSlErrorText(candidateRawMessage) &&
                !containsSensitiveTpSlErrorToken(candidateRawMessage)
                    ? sanitizeTpSlErrorText(candidateRawMessage)
                    : undefined;
            const rawCode =
                e && typeof e === "object" && "code" in e
                    ? (e as { code?: unknown }).code
                    : undefined;
            const code =
                typeof rawCode === "string" && rawCode.trim().length > 0
                    ? rawCode.trim()
                    : typeof rawCode === "number" && Number.isFinite(rawCode)
                      ? rawCode
                      : undefined;
            // BUG-0386 / BUG-0969: the toast alone gave no reproducible trace —
            // log the failed mutation (resolved id + source branch + venue
            // rawMessage/code) before surfacing it.
            logger.warn("api", "TP/SL drag update failed", {
                orderId: request.orderId,
                orderIdSource: request.orderIdSource,
                symbol: request.symbol,
                planType: request.planType,
                error: msg,
                ...(rawMessage !== undefined ? { rawMessage } : {}),
                ...(code !== undefined ? { code } : {}),
            });
            toastService.error(
                t("trade.tpSlUpdateFailed", {
                    values: { msg },
                }),
            );
        } finally {
            // Whether it succeeded or was refused, the on-chart line must
            // reflect the resting order's real price, not the dropped one —
            // refetch rather than trust the optimistic drag position.
            //
            // BUG-0661: `force` because this read follows a mutation. The
            // chart effect asks on every run, so a request is usually already
            // in flight — and that one was issued *before* this drop, so
            // joining it would hand the chart back the old level. `invalidate()`
            // bumps the store's generation, which stops the older response
            // from writing over whatever this one fetches.
            refreshTpSlLines();
        }
    }

    const pendingTpSlFacts = $derived.by(() => {
        const request = pendingTpSlModify;
        if (!request) return [];
        // The gate's own field labels, so the dialog reads in the same
        // vocabulary as the refusal it is guarding against.
        return [
            // FEAT-0378: which account the pending TP/SL change will use.
            { label: get(_)("orderGate.fields.account"), value: activeAccountLabel() },
            { label: get(_)("orderGate.fields.symbol"), value: request.symbol },
            {
                label:
                    request.planType === "PROFIT"
                        ? get(_)("orderGate.fields.takeProfit")
                        : get(_)("orderGate.fields.stopLoss"),
                value: request.triggerPrice,
            },
        ];
    });

    async function loadMore() {
        if (isLoadingHistory || allHistoryLoaded) return;
        isLoadingHistory = true;

        try {
            const result = await marketWatcher.loadMoreHistory(
                normalizeSymbol(symbol, "bitunix"),
                timeframe,
            );
            // BUG-0296: only a *successful* fetch with nothing older on the
            // exchange ends history loading here. An "error" (or "busy")
            // must keep the flag open so the next scroll-left retries — one
            // transient network blip used to permanently disable history
            // loading for every timeframe of this window.
            if (result === "exhausted") {
                allHistoryLoaded = true;
            }
        } finally {
            // Small delay to prevent rapid refiring
            setTimeout(() => {
                isLoadingHistory = false;
            }, 500);
        }
    }

    // BUG-0296: history-loading state belongs to one symbol+timeframe
    // combination. Switching either in the same chart window must re-arm
    // loading, otherwise an `allHistoryLoaded` from a previous timeframe
    // (e.g. set by exhaustion or a past failure) silently blocks back-fill
    // for the newly selected one.
    $effect(() => {
        // Track both props; reset without depending on other reactive reads.
        void symbol;
        void timeframe;
        untrack(() => {
            allHistoryLoaded = false;
            isLoadingHistory = false;
        });
    });

    // Helper to resolve CSS variables
    function getVar(name: string): string {
        if (typeof window === "undefined") return "";
        return getComputedStyle(document.documentElement)
            .getPropertyValue(name)
            .trim();
    }

    // IndicatorLayer reports the currently-visible sub-panes after every
    // render (it tears down and rebuilds all panes each time, so pane
    // indices are not stable across renders — headers must be fully
    // unmounted and remounted in lock-step rather than diffed/reused).
    function syncPaneHeaders(panes: IndicatorPaneInfo[]): void {
        for (const instance of paneHeaderInstances) {
            unmount(instance);
        }
        paneHeaderInstances = [];
        if (!chart) return;

        for (const p of panes) {
            const pane = chart.panes()[p.paneIndex];
            const row = pane?.getHTMLElement();
            if (!row) continue;
            // getHTMLElement() is the pane's table ROW: left axis cell,
            // chart cell, right axis cell. The header must live in the
            // middle chart cell (lightweight-charts keeps it position:
            // relative with explicit px size) so its right edge — where
            // the collapse chevron sits — aligns with the chart area,
            // immediately left of the price scale. Mounting into the row
            // would push the chevron right of the scale instead.
            const el =
                row.children.length === 3
                    ? (row.children[1] as HTMLElement)
                    : row;
            // The header is absolutely positioned to sit inside just this
            // pane; without an explicit positioning context here it would
            // escape to the nearest ancestor that has one (chart-container),
            // landing at the top of the whole chart instead of this pane.
            if (getComputedStyle(el).position === "static") {
                el.style.position = "relative";
            }
            const instance = mount(IndicatorPaneHeader, {
                target: el,
                props: {
                    title: get(_)(p.titleKey as TranslationKey) || p.key,
                    params: p.params,
                    value: p.value,
                    collapsed: p.collapsed,
                    onToggle: () => {
                        indicatorState.update((s) => {
                            const entry = s[p.key as keyof typeof s] as
                                | Record<string, unknown>
                                | undefined;
                            if (!entry) return s;
                            return {
                                ...s,
                                [p.key]: { ...entry, visible: !entry.visible },
                            };
                        });
                    },
                },
            });
            paneHeaderInstances.push(instance);
        }
    }

    function updateColors() {
        if (!chart || !candleSeries) return;

        const success = getVar("--success-color") || "#26a69a";
        const danger = getVar("--danger-color") || "#ef5350";
        const text = getVar("--text-secondary") || "#d1d4dc";
        const accent = getVar("--accent-color") || "#2962ff";
        const border = getVar("--border-color") || "rgba(255, 255, 255, 0.1)";

        chart.applyOptions({
            layout: {
                textColor: text,
            },
            grid: {
                vertLines: { color: border },
                horzLines: { color: border },
            },
            rightPriceScale: { borderColor: border },
            timeScale: { borderColor: border },
            crosshair: {
                vertLine: {
                    color:
                        getVar("--text-tertiary") || "rgba(255, 255, 255, 0.2)",
                    labelBackgroundColor: accent,
                },
                horzLine: {
                    color:
                        getVar("--text-tertiary") || "rgba(255, 255, 255, 0.2)",
                    labelBackgroundColor: accent,
                },
            },
        });

        candleSeries.applyOptions({
            upColor: success,
            downColor: danger,
            wickUpColor: success,
            wickDownColor: danger,
        });

        // Indicator series are re-colored by re-rendering from the last data.
        indicatorLayer?.applyTheme();
    }

    // Reactive chart options driven by the Chart settings tab. Mirrors the
    // initial createChart options; updateColors() above only owns colors,
    // this effect owns structure (scale mode, grid, crosshair, time scale,
    // price format). The effect applies the shipped defaults; a fresh install
    // starts on the linear scale.
    $effect(() => {
        if (!chart || !candleSeries) return;

        const crosshairModeMap = { normal: 0, magnet: 1, hidden: 2 } as const;
        // lightweight-charts LineStyle: Solid=0, Dotted=1, Dashed=2
        const crosshairStyleMap = { solid: 0, dotted: 1, dashed: 2 } as const;

        const normalized = normalizeSymbol(symbol, "bitunix");
        const quotePrecision =
            marketState?.symbolMeta?.[normalized]?.quotePrecision;
        const decimals = resolveChartPriceDecimals(
            settingsState.chartDecimalsMode,
            settingsState.chartFixedDecimals,
            quotePrecision,
        );
        const minMove = new Decimal(10).pow(-decimals).toNumber();
        const axisFormatters = buildAxisFormatters();

        chart.applyOptions({
            grid: {
                vertLines: { visible: settingsState.chartShowGrid },
                horzLines: { visible: settingsState.chartShowGrid },
            },
            rightPriceScale: {
                visible: win.showRightScale ?? true,
                mode: mapPriceScaleMode(settingsState.chartPriceScaleMode),
                autoScale: settingsState.chartAutoScale,
                invertScale: settingsState.chartInvertScale,
            },
            crosshair: {
                mode: crosshairModeMap[settingsState.chartCrosshairMode],
                vertLine: { style: crosshairStyleMap[settingsState.chartCrosshairStyle] },
                horzLine: { style: crosshairStyleMap[settingsState.chartCrosshairStyle] },
            },
            timeScale: {
                fixLeftEdge: settingsState.chartFixEdges,
                fixRightEdge: settingsState.chartFixEdges,
                tickMarkFormatter: axisFormatters.tickMarkFormatter,
            },
            localization: {
                timeFormatter: axisFormatters.timeFormatter,
            },
        });

        candleSeries.applyOptions({
            borderVisible: settingsState.chartCandleBorders,
            lastValueVisible: settingsState.chartLastValueVisible,
            priceFormat: { type: "price", precision: decimals, minMove },
        });
    });

    // Candle-close countdown: a cheap interval only runs while the feature
    // is enabled; the derived text recomputes from the latest kline open
    // time so it survives timeframe/symbol switches without extra state.
    let countdownNow = $state(Date.now());

    $effect(() => {
        if (!settingsState.chartCountdownEnabled) return;
        const id = setInterval(() => {
            countdownNow = Date.now();
        }, 500);
        return () => clearInterval(id);
    });

    const countdownText = $derived.by(() => {
        if (!settingsState.chartCountdownEnabled) return null;
        void countdownNow; // interval tick driver
        const klines =
            marketState.data[normalizeSymbol(symbol, "bitunix")]?.klines?.[
                timeframe
            ];
        const last = klines?.[klines.length - 1];
        if (!last?.time) return null;
        const closeTime = nextCandleCloseTime(last.time, timeframe);
        if (closeTime === null) return null;
        return formatCountdown(closeTime - countdownNow);
    });

    // Registration for real-time data
    $effect(() => {
        if (!symbol || !timeframe) return;
        const channel = `kline_${timeframe}`;
        // "price" carries the mark a TP/SL drop is checked against (BUG-0881).
        untrack(() => {
            marketWatcher.register(symbol, channel, "chart");
            marketWatcher.register(symbol, "price", "chart");
        });
        return () => {
            marketWatcher.unregister(symbol, channel, "chart");
            marketWatcher.unregister(symbol, "price", "chart");
        };
    });

    // Reactive data update
    $effect(() => {
        if (!candleSeries || !symbol || !chart) return;

        // Dependencies for reactivity
        const normalized = normalizeSymbol(symbol, "bitunix");
        // Explicitly track the kline array reference and lastUpdated to ensure live tick reactivity
        const marketData = marketState.data[normalized];
        const _lastUpdated = marketData?.lastUpdated;
        const klines = marketData?.klines?.[timeframe];

        // Track the full indicator toggle/param state so toggling any
        // indicator (from the Settings tab or an on-chart pane header) forces
        // the slow path below instead of being swallowed by the live-tick
        // fast path, which only updates the candle series, not IndicatorLayer.
        const currentIndicatorSettingsJson = indicatorState._cachedJson;

        if (klines) {
            if (klines.length > 0) {
                // Optimization: Check if this is just a live update to the last candle
                const lastKline = klines[klines.length - 1];
                const lastTime = (lastKline.time / 1000) as Time;
                const isLiveUpdate =
                    renderedSeries !== null &&
                    renderedSeries.source === klines &&
                    renderedSeries.symbol === normalized &&
                    renderedSeries.timeframe === timeframe &&
                    renderedSeries.settingsJson === currentIndicatorSettingsJson &&
                    renderedSeries.lastTime === lastTime &&
                    renderedSeries.inputCount === klines.length;

                if (isLiveUpdate && !isInitialLoad) {
                    const renderTick = () => {
                        if (!candleSeries) return;
                        try {
                            const currentLastKline = klines[klines.length - 1];
                            const currentLastTime = (currentLastKline.time / 1000) as Time;
                            const update = {
                                time: currentLastTime,
                                open: Number(currentLastKline.open),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                high: Number(currentLastKline.high),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                low: Number(currentLastKline.low),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                close: Number(currentLastKline.close),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            };
                            candleSeries.update(update);

                            // Header values must track live ticks — a stale
                            // readout on a trading chart is dangerous. The
                            // layer merges this tick into its stored last row
                            // and recomputes pane-header values (headers
                            // remount with the fresh number); series data in
                            // the sub-panes refreshes on the next full render.
                            // Optional call: the component-test mock provides
                            // a no-op layer without this method.
                            indicatorLayer?.updateHeaderValues?.({
                                open: Number(currentLastKline.open),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                high: Number(currentLastKline.high),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                low: Number(currentLastKline.low),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                close: Number(currentLastKline.close),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                volume: Number(currentLastKline.volume),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            });

                            if (win.currentPrice !== undefined) {
                                // Format from the raw kline string via
                                // Decimal: a hard-coded toFixed(2) truncated
                                // low-priced symbols (PEPE etc.) to 0.00.
                                // Same precision source as the price axis.
                                const decimals = resolveChartPriceDecimals(
                                    settingsState.chartDecimalsMode,
                                    settingsState.chartFixedDecimals,
                                    marketState?.symbolMeta?.[
                                        normalizeSymbol(symbol, "bitunix")
                                    ]?.quotePrecision,
                                );
                                win.currentPrice = formatDynamicDecimal(
                                    currentLastKline.close,
                                    decimals,
                                );
                            }
                            lastRenderTimestamp = Date.now();
                        } catch (e) {
                            console.error("[CandleChartView] Live update failed, will full-render next cycle:", e);
                            renderedSeries = null;
                        }
                    };

                    const now = Date.now();
                    const throttleMs = settingsState.chartRenderIntervalMs ?? 0;

                    if (throttleMs <= 0 || lastRenderTimestamp === 0 || now - lastRenderTimestamp >= throttleMs) {
                        if (renderThrottleTimer) {
                            clearTimeout(renderThrottleTimer);
                            renderThrottleTimer = null;
                        }
                        renderTick();
                    } else if (!renderThrottleTimer) {
                        const remaining = throttleMs - (now - lastRenderTimestamp);
                        renderThrottleTimer = setTimeout(() => {
                            renderThrottleTimer = null;
                            renderTick();
                        }, Math.max(0, remaining));
                    }
                } else {
                    // Slow Path: Full Render (History load or New Candle)
                    // A queued fast-path tick belongs to the batch that was on
                    // screen before this render; firing it afterwards would
                    // update the new series with the old interval's klines.
                    if (renderThrottleTimer) {
                        clearTimeout(renderThrottleTimer);
                        renderThrottleTimer = null;
                    }

                    const formatted: CandlestickData[] = klines
                        .map((k) => ({
                            time: (k.time / 1000) as Time,
                            open: Number(k.open),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            high: Number(k.high),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            low: Number(k.low),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            close: Number(k.close),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                        }))
                        .filter(
                            (k) =>
                                !isNaN(Number(k.time)) &&  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                Number(k.time) > 0 &&  // audit: safe — chart series data is plain numbers (the chart library's own API)
                                !isNaN(k.open) &&
                                !isNaN(k.high) &&
                                !isNaN(k.low) &&
                                !isNaN(k.close),
                        );

                    // Sorting check (Lightweight charts requires strictly ascending time)
                    formatted.sort((a, b) => Number(a.time) - Number(b.time));  // audit: safe — chart series data is plain numbers (the chart library's own API)

                    // Deduping check
                    const unique: CandlestickData[] = [];
                    const seen = new Set();
                    for (const k of formatted) {
                        if (!seen.has(Number(k.time))) {  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            seen.add(Number(k.time));  // audit: safe — chart series data is plain numbers (the chart library's own API)
                            unique.push(k);
                        }
                    }

                    // Align volume to each candle by time so the indicator
                    // layer (volume pane, VWAP, OBV, MFI…) gets correct input.
                    const volByTime = new Map<number, number>();
                    for (const k of klines) {
                        const t = Number(k.time / 1000);  // audit: safe — chart series data is plain numbers (the chart library's own API)
                        if (!volByTime.has(t)) {
                            volByTime.set(t, Number(k.volume));  // audit: safe — chart series data is plain numbers (the chart library's own API)
                        }
                    }
                    const rows: ChartRow[] = unique.map((c) => {
                        const t = Number(c.time);  // audit: safe — chart series data is plain numbers (the chart library's own API)
                        return {
                            time: c.time,
                            open: c.open,
                            high: c.high,
                            low: c.low,
                            close: c.close,
                            volume: volByTime.get(t) ?? 0,
                        };
                    });

                    // FEAT-0480: the sample points a sloped drawing is drawn
                    // through. Capped by stride rather than by truncation, so
                    // the line still spans the full series on a 5 000-candle
                    // history instead of stopping partway across.
                    drawingSampleTimes = strideSampled(
                        unique.map((c) => Number(c.time) * 1000),  // audit: safe — chart series data is plain numbers (the chart library's own API)
                    );
                    drawingPrimitive?.update();

                    let seriesRendered = false;
                    try {
                        candleSeries.setData(unique);
                        seriesRendered = true;
                    } catch (e) {
                        console.error("[CandleChartView] Render error:", e);
                        // Disarm so the next cycle retries the slow path
                        // instead of silently skipping renders forever.
                        renderedSeries = null;
                    }

                    if (seriesRendered) {
                        // Arm the fast path immediately after the series is
                        // rendered. If the indicator step below throws, live
                        // ticks must keep flowing via candleSeries.update()
                        // instead of paying a full re-render on every tick,
                        // and without permanently disarming the fast path.
                        // The record names the series this data belongs to, so
                        // a timeframe or market switch can never be mistaken
                        // for a tick (BUG-0709). An empty series has nothing
                        // identity-checkable to arm, so the next flush retries.
                        renderedSeries =
                            unique.length > 0
                                ? {
                                      symbol: normalized,
                                      timeframe,
                                      lastTime: unique[unique.length - 1].time,
                                      inputCount: klines.length,
                                      source: klines,
                                      settingsJson: currentIndicatorSettingsJson,
                                  }
                                : null;
                        lastRenderTimestamp = 0;
                        isInitialLoad = false;

                        try {
                            // Render the full indicator layer (overlays + sub-panes).
                            // The layer was handed indicatorState at
                            // construction, so passing the aligned candle rows
                            // is all the wiring a render needs.
                            indicatorLayer?.render(rows);
                        } catch (e) {
                            console.error("[CandleChartView] Indicator render failed; candles stay live:", e);
                            // The series itself is correct, so keep the fast
                            // path armed: a broken indicator must not force a
                            // full candle re-render on every tick (BUG-0248).
                        }
                    }
                }
            }
        } else {
            // console.warn(`[CandleChart] No data found for ${normalized} in marketState`);
        }
    });

    // Reactive Options update (Scale, Visibility, etc.)

    // FEAT-0247: keep the Entry/Liquidation/TP/SL price lines in sync with
    // the live position, the resting TP/SL plans, and the active exchange's
    // tick size — and with whether it supports editing them at all.
    $effect(() => {
        // `candleSeries` (reactive $state) is read purely so this effect
        // re-runs once the chart mounts and `priceLineManager` stops being
        // null — the manager itself is a plain field, not a rune.
        if (!candleSeries || !priceLineManager) return;

        const normalized = normalizeSymbol(symbol, "bitunix");
        const position = accountState.positions.find((p) => p.symbol === normalized);
        const plans = tpSlState.plansFor(normalized);
        // FEAT-0820 — track grid store updates and read paper grid levels via the
        // paperAccountFeed seam so no extra uphill module edges are introduced.
        void gridOverlayTick;
        const meta = marketState?.symbolMeta?.[normalized];
        const overlayPriceStep =
            meta?.quotePrecision !== undefined
                ? new Decimal(10).pow(-meta.quotePrecision)
                : undefined;
        const paperFeed = paperAccountFeed();
        const gridOverlay = paperFeed
            ? paperFeed.gridChartOverlay(normalized, overlayPriceStep)
            : { levels: [], gridOrderIds: new Set<string>() };
        // Exclude resting limit orders belonging to a grid ladder from generic
        // pending-order lines so the chart renders the grid overlay cleanly once.
        const matchingOrders = accountState.openOrders.filter(
            (o) =>
                o.symbol === normalized &&
                o.type === "limit" &&
                !gridOverlay.gridOrderIds.has(o.orderId) &&
                parseGridOrderClientId(o.clientId) === null,
        );
        // FEAT-0247 diagnostic: bracket TP/SL on a resting order was
        // reported as invisible even though the exchange has it set. Log
        // the raw tpPrice/slPrice this component actually sees on each
        // matching order, to tell apart "the fields never arrived from the
        // exchange/hydration" from "they arrived but something here drops
        // them" (falsy 0/empty-string, wrong symbol match, etc).
        //
        // BUG-0664: this ran on every effect pass through raw `console`,
        // so order ids and bracket levels landed in the console even with
        // API logging off — and console output is routinely pasted into
        // public bug reports. `logger.debug` inherits the DEV gate and the
        // `api` category, so the diagnostic now needs both to be on.
        //
        // In practice that means dev builds only: `logger.debug` returns
        // before it ever consults the category, so a released build never
        // emits it and `debugMode` cannot bring it back. That is the intended
        // outcome — a triage signal is not worth reprinting order ids and
        // bracket levels into every user's console — but do not expect this
        // line in a bug report pasted from a production build.
        if (matchingOrders.length > 0) {
            logger.debug(
                "api",
                "[CandleChartView] FEAT-0247: pending orders for symbol",
                matchingOrders.map((o) => ({
                    orderId: o.orderId,
                    symbol: o.symbol,
                    type: o.type,
                    status: o.status,
                    tpPrice: o.tpPrice,
                    slPrice: o.slPrice,
                })),
            );
        }
        const pendingOrders = matchingOrders.flatMap((o) => {
            const lines: { orderId: string; price: Decimal; side: "buy" | "sell"; kind: "entry" | "takeProfit" | "stopLoss" }[] = [
                { orderId: o.orderId, price: o.price, side: o.side, kind: "entry" },
            ];
            if (o.tpPrice) {
                lines.push({ orderId: `${o.orderId}-tp`, price: new Decimal(o.tpPrice), side: o.side, kind: "takeProfit" as const });
            }
            if (o.slPrice) {
                lines.push({ orderId: `${o.orderId}-sl`, price: new Decimal(o.slPrice), side: o.side, kind: "stopLoss" as const });
            }
            return lines;
        });
        // Read outside the reactive graph: tracking the kline array would
        // re-run this whole price-lines effect on every live tick. The
        // fallback only needs a reasonably fresh close to estimate the tick.
        const lastClose = untrack(() => {
            const klines = marketState.data[normalized]?.klines?.[timeframe];
            return klines?.[klines.length - 1]?.close;
        });
        const tickSize =
            meta?.quotePrecision !== undefined
                ? new Decimal(10).pow(-meta.quotePrecision)
                : deriveTickSizeFromPrice(lastClose) ?? new Decimal("0.01");
        const readOnly = activeExchange().supports.tpSl === false;

        // Resolved OUTSIDE the untrack below: the price lines are chart
        // primitives, so this effect is what re-runs on a locale change and
        // relabels them. Reading the store inside untrack would drop that
        // dependency and leave the old title on screen after a switch.
        const labels = {
            entry: $_("chart.lines.entry"),
            liquidation: $_("chart.lines.liq"),
            breakEven: $_("chart.lines.breakEven"),
            takeProfit: $_("chart.lines.takeProfit"),
            stopLoss: $_("chart.lines.stopLoss"),
            buyLimit: $_("chart.lines.buyLimit"),
            sellLimit: $_("chart.lines.sellLimit"),
        };

        // The price scale's own label already carries the price; the title names the line.
        const gridLevels: GridLevelLineInput[] = gridOverlay.levels.map((desc) => ({
            id: desc.id,
            price: desc.price,
            filled: desc.filled,
            title: desc.filled ? $_("chart.lines.gridLevelFilled") : $_("chart.lines.gridLevel"),
        }));

        untrack(() => {
            void tpSlState.ensureFresh();
            priceLineManager?.update({
                position: position
                    ? {
                          side: position.side,
                          entryPrice: position.entryPrice,
                          liquidationPrice: position.liquidationPrice,
                          breakEvenPrice: position.breakEvenPrice,
                          size: position.size,
                      }
                    : null,
                takeProfit: plans.profit
                    ? { orderId: plans.profit.orderId, triggerPrice: new Decimal(plans.profit.triggerPrice) }
                    : null,
                stopLoss: plans.loss
                    ? { orderId: plans.loss.orderId, triggerPrice: new Decimal(plans.loss.triggerPrice) }
                    : null,
                pendingOrders,
                gridLevels,
                tickSize,
                readOnly,
                labels,
                colors: {
                    // Entry line tracks unrealizedPnl (live via WS), not a
                    // fixed neutral color: red means the position is
                    // currently underwater, green means it's in profit —
                    // the same signal a trader reads off the PnL number.
                    entry: position?.unrealizedPnl.isNegative()
                        ? getVar("--danger-color") || "#ef5350"
                        : getVar("--success-color") || "#26a69a",
                    liquidation: getVar("--danger-color") || "#ef5350",
                    breakEven: getVar("--warning-color") || "#ffb300",
                    takeProfit: getVar("--success-color") || "#26a69a",
                    stopLoss: getVar("--danger-color") || "#ef5350",
                    pendingOrder: getVar("--text-secondary") || "#787b86",
                    gridResting: getVar("--text-secondary"),
                    gridFilled: getVar("--accent-color"),
                },
            });
        });
    });
</script>

<div
    class="chart-view h-full w-full flex flex-col overflow-hidden rounded-b-xl border border-[var(--border-color)] relative"
>
    {#if showTimeframeDropdown}
        <div
            class="absolute top-2 left-2 z-30 bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-xl p-3.5 shadow-2xl w-[320px] text-[var(--text-primary)] flex flex-col gap-3 font-sans animate-fade-in"
        >
            <div class="flex justify-between items-center border-b border-[var(--border-color)] pb-2">
                <span class="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">{$_("settings.trading.selectPeriod")}</span>
                <div class="flex items-center gap-2">
                    <span class="text-[10px] text-[var(--warning-ink)] font-mono">
                        {settingsState.favoriteTimeframes?.length || 0}/10 ★
                    </span>
                    <button
                        type="button"
                        class="text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-xs px-1"
                        onclick={() => closeTimeframeDropdown?.()}
                        aria-label={$_("common.close")}
                    >✕</button>
                </div>
            </div>

            <div class="grid grid-cols-4 gap-1.5 max-h-[260px] overflow-y-auto pr-1 custom-scrollbar">
                {#each ALL_TIMEFRAMES as tf}
                    {@const isFav = settingsState.favoriteTimeframes?.includes(tf)}
                    {@const isActive = tf === timeframe}
                    <div
                        class="flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-medium border transition-all {isActive
                            ? 'bg-[var(--btn-accent-bg)] text-[var(--btn-accent-text)] border-[var(--btn-accent-bg)] shadow-md'
                            : 'bg-[var(--bg-tertiary)] border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-primary)] hover:text-[var(--text-primary)]'}"
                    >
                        <button
                            type="button"
                            class="flex-1 text-left font-medium outline-none cursor-pointer"
                            onclick={() => setTimeframe?.(tf)}
                        >
                            {tf}
                        </button>
                        <button
                            type="button"
                            class="text-xs px-0.5 hover:scale-125 transition-transform outline-none cursor-pointer {isFav ? 'text-[var(--warning-ink)] font-bold hover:text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--warning-ink)]'}"
                            onclick={(e) => toggleFavorite(tf, e)}
                            title={isFav ? $_("marketOverview.tooltips.removeFavorite") : $_("marketOverview.tooltips.addFavorite")}
                        >
                            ★
                        </button>
                    </div>
                {/each}
            </div>
        </div>
    {/if}

    <!--
      role="application" + tabindex: the chart is a canvas, so a keyboard user
      has nothing to tab to and no way to reach the context menu (FEAT-0395).
      The role tells a screen reader to pass keys through instead of reading
      the region, which is what makes ContextMenu/Shift+F10 arrive here at all.
    -->
    <!--
      The two a11y rules suppressed below assume a document element a screen
      reader should read. This one wraps a canvas: without a tab stop and key
      handlers there is no keyboard route to the context menu at all, which
      fails the harder accessibility test of the two.
    -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
        bind:this={chartContainer}
        class="chart-container flex-1 min-h-0 w-full relative"
        role="application"
        tabindex="0"
        aria-label={$_("chartView.alert.regionLabel", { values: { symbol } })}
        oncontextmenu={handleChartContextMenu}
        onkeydown={handleChartKeydown}
    >
        <!--
          BUG-0661 — "the venue updated, the display did not" has to be
          visible. `tpSlState.error` was rendered only in the TP/SL tab, so a
          drag that succeeded while its refetch failed left the chart showing
          a stale trigger price with nothing saying so. `role="status"` so a
          screen reader announces it when it appears — the trader is looking at
          a chart, not at a tab.

          The store's `error` is deliberately NOT interpolated. It is not a
          sentence: `tpSlService` throws i18n keys (`dashboard.alerts.noApiKeys`,
          `apiErrors.generic`), so rendering it raw would put `…the last
          refresh failed: dashboard.alerts.noApiKeys` on screen. `TpSlList`
          already declines to interpolate for the same reason and shows a
          generic string. Presence is the signal; the reason lives in the
          TP/SL tab, where it can be translated properly.

          BUG-0942 — only where a level could be wrong. The store's error is
          one field for every symbol; without a position or a plan here, the
          warning only claims something about levels that do not exist.
        -->
        {#if showTpSlStale}
            <div
                data-testid="tp-sl-stale"
                role="status"
                class="absolute top-2 left-2 z-20 max-w-[70%] rounded-lg border border-[var(--danger-ink)] bg-[var(--bg-secondary)]/90 px-2 py-1 text-xs text-[var(--danger-ink)] shadow-lg"
            >
                {$_("chartView.tpSlStale", { values: { symbol } })}
            </div>
        {/if}

        <!--
          BUG-0663: a chart drag obeys the modify-order confirmation policy.
          Until now the settings toggle read as though it covered this action
          and changed nothing about it — `/api/tpsl` carries the wire action
          `modify`, which is not a policy action, so the gate found nothing to
          ask about. The drag now stops here and asks.
        -->
    <ConfirmActionModal
        isOpen={pendingTpSlModify !== null}
        action="modify-order"
        facts={pendingTpSlFacts}
        onconfirm={confirmPendingTpSlModify}
        oncancel={cancelPendingTpSlModify}
    />

    <!--
          FEAT-0480 drawing tools. Deliberately a small overlay rather than a
          chart-wide toolbar: it sits above the canvas the drawings live on,
          and it is the only affordance that says drawing mode is armed.
        -->
        <div
            class="absolute top-2 right-2 z-20 flex items-center gap-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)]/90 p-1 shadow-lg"
        >
            <button
                type="button"
                class="px-2 py-1 rounded text-xs font-medium transition-colors {armedDrawingKind ===
                'horizontal'
                    ? 'bg-accent-paired'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]'}"
                aria-pressed={armedDrawingKind === "horizontal"}
                title={$_("chartView.drawings.horizontal")}
                onclick={() => toggleDrawingTool("horizontal")}
            >
                —
            </button>
            <button
                type="button"
                class="px-2 py-1 rounded text-xs font-medium transition-colors {armedDrawingKind ===
                'trend'
                    ? 'bg-accent-paired'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]'}"
                aria-pressed={armedDrawingKind === "trend"}
                title={$_("chartView.drawings.trend")}
                onclick={() => toggleDrawingTool("trend")}
            >
                ╱
            </button>
            {#if drawingStore.selectedId}
                <button
                    type="button"
                    class="px-2 py-1 rounded text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-ink)] hover:bg-[var(--bg-tertiary)] transition-colors"
                    title={$_("chartView.drawings.alert")}
                    aria-label={$_("chartView.drawings.alert")}
                    onclick={alertOnSelectedDrawing}
                >
                    🔔
                </button>
                <button
                    type="button"
                    class="px-2 py-1 rounded text-xs font-medium text-[var(--danger-ink)] hover:bg-[var(--bg-tertiary)] transition-colors"
                    title={$_("chartView.drawings.delete")}
                    onclick={deleteSelectedDrawing}
                >
                    ✕
                </button>
            {/if}
        </div>

        {#if alertMenu}
            <!--
              Closes on any pointer press that is not the menu item itself, the
              way a native context menu does; Escape and focus loss close it too
              (handleChartKeydown / onfocusout), so it cannot be left hanging
              over the chart it exists to keep readable.
            -->
            <div
                class="absolute z-40 min-w-[10rem]"
                style="left: {alertMenu.x}px; top: {alertMenu.y}px;"
                role="menu"
                aria-label={$_("chartView.alert.menuLabel")}
                onfocusout={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) closeAlertMenu();
                }}
            >
                <button
                    bind:this={alertMenuItem}
                    type="button"
                    role="menuitem"
                    class="w-full text-left px-3 py-1.5 text-xs rounded-md shadow-lg cursor-pointer bg-[var(--bg-secondary)] border border-[var(--border-color)] text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]"
                    onclick={armAlertFromMenu}
                >
                    {$_("chartView.alert.here", {
                        values: { price: alertMenuPriceLabel },
                    })}
                </button>
            </div>
        {/if}
        {#if settingsState.chartWatermark}
            <!-- Painted before the chart mounts, so the canvas stacks above it
                 naturally; pointer-events-none keeps scroll/zoom untouched. -->
            <div
                class="absolute inset-0 z-0 flex items-center justify-center pointer-events-none select-none overflow-hidden"
                aria-hidden="true"
            >
                <span
                    class="text-[6rem] md:text-[8rem] font-extrabold uppercase tracking-widest text-[var(--text-primary)] opacity-[0.05] whitespace-nowrap"
                >
                    {symbol}
                </span>
            </div>
        {/if}

        {#if countdownText}
            <div
                class="absolute top-2 right-16 z-20 pointer-events-none"
                role="timer"
                aria-label={$_("chartView.countdownLabel")}
            >
                <div
                    class="bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-md px-2 py-0.5 shadow font-mono text-xs text-[var(--text-primary)]"
                >
                    {countdownText}
                </div>
            </div>
        {/if}

        {#if isLoadingHistory}
            <div
                class="absolute top-4 left-1/2 transform -translate-x-1/2 z-20 pointer-events-none"
            >
                <div
                    class="bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-full px-3 py-1 flex items-center gap-2 shadow-lg"
                >
                    <div
                        class="w-3 h-3 border-2 border-[var(--accent-ink)] border-t-transparent rounded-full animate-spin"
                    ></div>
                    <span
                        class="text-[10px] text-[var(--text-secondary)] font-mono"
                        >{$_("chartView.loadingHistory")}</span
                    >
                </div>
            </div>
        {/if}

        {#if !marketState.data[normalizeSymbol(symbol, "bitunix")]?.klines[timeframe]}
            <div
                class="absolute inset-0 flex items-center justify-center bg-[var(--bg-primary)] backdrop-blur-sm z-10"
            >
                <div class="flex flex-col items-center gap-3">
                    <div
                        class="loading-spinner w-8 h-8 border-2 border-[var(--accent-ink)] border-t-transparent rounded-full animate-spin"
                    ></div>
                    <span
                        class="text-xs font-mono tracking-widest text-[var(--text-secondary)]"
                        >{$_("chartView.fetchingMarketData")}</span
                    >
                </div>
            </div>
        {/if}
    </div>
</div>

<style>
    .chart-view {
        background: radial-gradient(
            circle at 50% 0%,
            var(--bg-secondary),
            var(--bg-primary)
        );
    }

    .chart-container :global(.tv-lightweight-charts) {
        border-radius: 0 0 12px 12px;
        /* Pin the chart above the optional watermark overlay: when the
           watermark {#if} block mounts later than the chart, Svelte inserts
           it before the template anchors - i.e. after the chart's appended
           canvas in DOM order - so without an explicit stacking context the
           watermark would tint the candles instead of sitting behind them. */
        position: relative;
        z-index: 1;
    }

    .loading-spinner {
        filter: drop-shadow(0 0 8px var(--accent-color));
    }
</style>
