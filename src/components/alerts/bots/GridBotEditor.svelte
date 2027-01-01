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

<!--
  FEAT-0819 stage 5 + FEAT-0820 — grid bot configuration and pre-start risk panel.

  Kept store-free (all market/account inputs enter via props) so this component
  adds zero edges to the control-center import cycle and mounts standalone in
  component tests.
-->

<script lang="ts">
    import { decimalText } from "../../../utils/inputUtils";
    import { fromAction } from "svelte/attachments";
    import { flushSync, untrack } from "svelte";
    import { Decimal } from "decimal.js";
    import { logger } from "../../../services/logger";
    import Button from "../../shared/Button.svelte";
    import GridBacktestPanel from "./GridBacktestPanel.svelte";
    import GridRiskPanel from "./GridRiskPanel.svelte";
    import InfoTip from "../../shared/InfoTip.svelte";
    import { formatDecimalFixed, groupThousands } from "../../../lib/i18n/formatDecimal";
    import type { GridBacktestCacheOutcome } from "../../../services/alertEngine/gridBacktestOnCache";
    import {
        GRID_BACKTEST_DEFAULT_DAYS,
        type GridLoadOptions,
    } from "../../../services/alertEngine/gridCandleLoader";
    import {
        computeGridPreview,
        DEFAULT_GRID_ATR_PERIOD,
        estimateRelativeRange,
        extractDirectionalStopPrices,
        MAX_GRID_LEVEL_COUNT,
        MIN_GRID_LEVEL_COUNT,
        suggestGridLevelsFromAtr,
        type GridLiquidationPreview,
    } from "../../../lib/calculators/gridEditorPreview";
    import { gridTrailReach } from "../../../lib/calculators/gridLadder";
    import type { PositionTier } from "../../../stores/market/types";
    import { uiState } from "../../../stores/ui.svelte";
    import {
        gridLiquidationGate,
        type GridLiquidationRisk,
    } from "../../../lib/calculators/gridLiquidationGate";
    import {
        gridPriceStops,
        protectiveStopPrices,
    } from "../../../services/alertEngine/gridPriceStop";
    import {
        renderExitConditionSentence,
        type SentenceTranslator,
    } from "../../../lib/rules/ruleSentence";
    import type {
        CompareOp,
        Condition,
        EvaluationCandle,
        GridDocument,
        GridSide,
        GridSpacing,
        PriceField,
        TimeframeString,
    } from "../../../lib/rules/types";

    interface ConditionRowState {
        field: PriceField;
        op: CompareOp;
        value: string;
        original?: Condition;
    }

    interface Props {
        /** Existing grid document in edit mode, or `null` in create mode. */
        grid: GridDocument | null;
        /** Taker fee of the account the grid trades on, as a fraction (6 bps → `0.0006`). */
        feeRate: Decimal;
        /** That account's maker fee; a backtest replays it, so a change retires the result. */
        makerFeeRate?: Decimal;
        /** Current paper account equity in quote currency. */
        accountEquity: Decimal;
        /** Lookup closed candles for `(symbol, timeframe)` to power ATR suggestion. */
        candlesFor?: (symbol: string, timeframe: TimeframeString) => readonly EvaluationCandle[];
        /**
         * Loads candles for a market no chart has open (device cache, else the
         * venue). Without it the editor sees only what a chart already loaded.
         */
        loadCandles?: (
            symbol: string,
            timeframe: TimeframeString,
            options?: GridLoadOptions,
        ) => Promise<{ candles: readonly EvaluationCandle[]; failed: boolean }>;
        /** Lookup tick/quantity step for `symbol`. */
        stepsFor?: (symbol: string) => { priceStep?: Decimal; quantityStep?: Decimal };
        /** Symbols offered in the symbol field (favourites, known markets); a suggestion, not a restriction. */
        symbols?: readonly string[];
        /** FEAT-0867 — the leverage the paper account books this symbol's grid fills at. */
        /** FEAT-0876 — prefills the grid's own leverage; `null` leaves the field empty. */
        leverageFor?: (symbol: string) => Decimal | null;
        /** FEAT-0867 — the venue's position tiers for the symbol, when loaded. */
        tiersFor?: (symbol: string) => readonly PositionTier[] | undefined;
        /** Locale translator passed down from host. */
        t: SentenceTranslator;
        /** Validates and persists `draft`. Returns an error message on refusal, or `null` on success. */
        onsave: (draft: GridDocument) => string | null;
        /** Validates, persists, and starts `draft`. Returns an error message on refusal, or `null` on success. */
        onsaveandstart?: (
            draft: GridDocument,
            options?: { confirmLiquidationRisk?: boolean },
        ) => Promise<string | null>;
        oncancel: () => void;
        /**
         * FEAT-0880 — replays `draft` on the candles the device cached. Absent:
         * the editor offers no backtest.
         */
        onbacktest?: (draft: GridDocument, options?: GridLoadOptions) => Promise<GridBacktestCacheOutcome>;
        /** FEAT-0853 — the market a new grid starts on; a stored grid keeps its own. */
        defaultSymbol?: string;
        /**
         * FEAT-0853 — called on an edit no input or change event reports: a row
         * or filter added or removed, a suggestion applied.
         */
        onedit?: () => void;
    }

    let {
        grid,
        feeRate,
        makerFeeRate,
        accountEquity,
        candlesFor,
        loadCandles,
        stepsFor,
        symbols,
        leverageFor,
        tiersFor,
        t,
        onsave,
        onsaveandstart,
        oncancel,
        onbacktest,
        defaultSymbol,
        onedit,
    }: Props = $props();

    const creating = untrack(() => grid === null);
    const idPrefix = untrack(() => (grid ? `grid-edit-${grid.id}` : "grid-create"));
    const priceFields: PriceField[] = ["close", "open", "high", "low", "hl2", "hlc3"];
    const ops: CompareOp[] = ["lte", "lt", "gte", "gt"];
    const timeframes: TimeframeString[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
    const WHOLE_NUMBER = /^\d+$/;

    function toRow(cond: Condition, tf: TimeframeString): ConditionRowState {
        if (
            cond.kind === "compare" &&
            cond.timeframe === tf &&
            cond.left.kind === "price" &&
            cond.left.source === undefined &&
            priceFields.includes(cond.left.field) &&
            cond.right.kind === "constant" &&
            ops.includes(cond.op)
        ) {
            return {
                field: cond.left.field,
                op: cond.op,
                value: cond.right.value,
            };
        }
        return {
            field: "close",
            op: "lte",
            value: "",
            original: cond,
        };
    }

    function toCondition(row: ConditionRowState, tf: TimeframeString): Condition {
        if (row.original !== undefined) {
            return $state.snapshot(row.original) as Condition;
        }
        return {
            kind: "compare",
            left: { kind: "price", field: row.field },
            op: row.op,
            right: { kind: "constant", value: row.value.trim() },
            timeframe: tf,
        };
    }

    let name = $state(untrack(() => grid?.name ?? ""));
    let symbol = $state(untrack(() => grid?.symbol ?? defaultSymbol ?? "BTCUSDT"));
    let side = $state<GridSide>(untrack(() => grid?.side ?? "long"));
    let timeframe = $state<TimeframeString>(
        untrack(() => grid?.evaluation_timeframe ?? "1h"),
    );
    let lowerPrice = $state(untrack(() => grid?.lower_price ?? ""));
    let upperPrice = $state(untrack(() => grid?.upper_price ?? ""));
    // FEAT-0851 — a range stated as prices, or as percentages of the start (ADR-0027 point 12).
    let rangeMode = $state<"absolute" | "relative">(
        untrack(() => (grid?.relative_range ? "relative" : "absolute")),
    );
    let belowPct = $state(untrack(() => grid?.relative_range?.below_pct ?? "5"));
    let abovePct = $state(untrack(() => grid?.relative_range?.above_pct ?? "5"));
    let stopPct = $state(untrack(() => grid?.relative_range?.stop_pct ?? "10"));
    let levelCountRaw = $state(untrack(() => String(grid?.level_count ?? 5)));
    let spacing = $state<GridSpacing>(untrack(() => grid?.spacing ?? "arithmetic"));
    let quoteBudget = $state(untrack(() => grid?.sizing.amount ?? "500"));
    let openOnStart = $state(untrack(() => grid?.open_on_start === true));
    /** FEAT-0872 — trail the range in the profitable direction; off unless chosen. */
    let trailingOn = $state(untrack(() => grid?.trailing !== undefined));
    let trailMaxShiftsRaw = $state(untrack(() => String(grid?.trailing?.max_shifts ?? 10)));
    let trailLimitRaw = $state(untrack(() => grid?.trailing?.limit_price ?? ""));
    const MAX_TRAIL_SHIFTS = 1000;
    let trailMaxShifts = $derived.by(() => {
        const trimmed = trailMaxShiftsRaw.trim();
        if (!WHOLE_NUMBER.test(trimmed)) return NaN;
        return Number(trimmed); // audit: safe — whole-number step count (core: u32), validated by WHOLE_NUMBER
    });
    let trailMaxShiftsValid = $derived(
        Number.isInteger(trailMaxShifts) && trailMaxShifts >= 1 && trailMaxShifts <= MAX_TRAIL_SHIFTS,
    );
    /**
     * FEAT-0876 — every grid states its own leverage. Until the trader types
     * one, the field shows the account's leverage for the symbol, which is
     * what a save writes; `null` means nothing was typed.
     */
    let leverageTyped = $state<string | null>(untrack(() => grid?.leverage ?? null));
    const MAX_GRID_LEVERAGE = 125;
    /** True for a whole number in range, or for an empty field (refused on save as missing). */
    let leverageValid = $derived.by(() => {
        const trimmed = leverageRaw.trim();
        if (trimmed === "") return true;
        if (!WHOLE_NUMBER.test(trimmed)) return false;
        const value = Number(trimmed); // audit: safe — whole-number leverage, validated by WHOLE_NUMBER and bounded below
        return value >= 1 && value <= MAX_GRID_LEVERAGE;
    });

    let trendRow = $state<ConditionRowState | null>(
        untrack(() =>
            grid?.trend_filter
                ? toRow(grid.trend_filter, grid.evaluation_timeframe)
                : null,
        ),
    );
    let triggerRow = $state<ConditionRowState | null>(
        untrack(() =>
            grid?.start_trigger
                ? toRow(grid.start_trigger, grid.evaluation_timeframe)
                : null,
        ),
    );
    let stopOutRows = $state<ConditionRowState[]>(
        untrack(() =>
            grid && grid.stop_out.length > 0
                ? grid.stop_out.map((c) => toRow(c, grid.evaluation_timeframe))
                : [{ field: "close", op: "lte", value: "" }],
        ),
    );

    let refusalMessage = $state<string | null>(null);
    let refusalField = $state<string | null>(null);
    let startingBusy = $state(false);
    let startDialog: HTMLDialogElement | null = null;
    let pendingStartDoc = $state<GridDocument | null>(null);
    let pendingStartCallback: Props["onsaveandstart"];
    // A create-and-start retry must upsert the same grid, not create a second one.
    let newGridId: string | null = null;

    let normalizedSym = $derived(symbol.trim().toUpperCase());
    let symbolOptions = $derived(symbols ?? []);
    let parsedLevelCount = $derived.by(() => {
        const trimmed = levelCountRaw.trim();
        if (!WHOLE_NUMBER.test(trimmed)) return NaN;
        return Number(trimmed); // audit: safe — whole-number level count (core: u32), validated by WHOLE_NUMBER
    });

    let currentSteps = $derived(
        normalizedSym ? (stepsFor?.(normalizedSym) ?? {}) : {},
    );
    let currentLeverage = $derived(normalizedSym ? (leverageFor?.(normalizedSym) ?? null) : null);
    let leverageRaw = $derived(leverageTyped ?? currentLeverage?.toString() ?? "");
    // FEAT-0869 — the estimate follows the leverage the grid will fill at.
    let previewLeverage = $derived(
        leverageValid && leverageRaw.trim() !== "" ? new Decimal(leverageRaw.trim()) : null,
    );
    let currentTiers = $derived(normalizedSym ? tiersFor?.(normalizedSym) : undefined);
    // What a chart already loaded wins; otherwise what this editor loaded itself.
    let chartCandles = $derived(
        normalizedSym ? (candlesFor?.(normalizedSym, timeframe) ?? []) : [],
    );
    let candleKey = $derived(`${normalizedSym}|${timeframe}`);
    let loadedCandles = $state<{
        key: string;
        candles: readonly EvaluationCandle[];
        failed: boolean;
    } | null>(null);
    let candlesLoading = $state(false);
    let candlesRetry = $state(0);
    let currentCandles = $derived(
        chartCandles.length > 0
            ? chartCandles
            : loadedCandles?.key === candleKey
              ? loadedCandles.candles
              : [],
    );
    let candlesFailed = $derived(
        !candlesLoading &&
            chartCandles.length === 0 &&
            loadedCandles?.key === candleKey &&
            loadedCandles.failed,
    );

    // The editor works for any market, not only those a chart has open. Typing
    // a symbol must not fire a request per keystroke, hence the pause.
    $effect(() => {
        const load = loadCandles;
        const symbol = normalizedSym;
        const tf = timeframe;
        const key = candleKey;
        void candlesRetry;
        if (!load || !symbol) return;
        if (untrack(() => chartCandles.length > 0 || (loadedCandles?.key === key && !loadedCandles.failed))) {
            return;
        }
        const ctl = new AbortController();
        const timer = setTimeout(async () => {
            candlesLoading = true;
            try {
                const result = await load(symbol, tf, { signal: ctl.signal });
                if (!ctl.signal.aborted) {
                    loadedCandles = { key, candles: result.candles, failed: result.failed };
                }
            } catch (e) {
                logger.warn("alerts", "[Automation] Candles for the grid editor failed to load", e);
                if (!ctl.signal.aborted) loadedCandles = { key, candles: [], failed: true };
            } finally {
                if (!ctl.signal.aborted) candlesLoading = false;
            }
        }, 400);
        return () => {
            clearTimeout(timer);
            ctl.abort();
            candlesLoading = false;
        };
    });

    let draftStopOut = $derived(stopOutRows.map((r) => toCondition(r, timeframe)));

    // FEAT-0851 — a relative range has no prices before its run; the preview
    // estimates them at the current price and says so. The run itself anchors on
    // the last closed candle, so the two can differ by up to one bucket.
    let lastPrice = $derived(currentCandles.at(-1)?.close ?? null);
    let relativeEstimate = $derived(
        rangeMode === "relative"
            ? estimateRelativeRange({ side, reference: lastPrice, belowPct, abovePct, stopPct })
            : null,
    );
    let previewLower = $derived(
        rangeMode === "relative" ? (relativeEstimate?.lower.toString() ?? "") : lowerPrice,
    );
    let previewUpper = $derived(
        rangeMode === "relative" ? (relativeEstimate?.upper.toString() ?? "") : upperPrice,
    );
    /** FEAT-0872 — the limit price, when it is a positive number. */
    let trailLimit = $derived.by(() => {
        if (trailLimitRaw.trim() === "") return null;
        const value = decimalOrNull(trailLimitRaw);
        return value !== null && value.gt(0) ? value : null;
    });
    /** FEAT-0872 — an absolute range shows at once whether the limit lies on the side it trails to. */
    let trailLimitBeyondRange = $derived.by(() => {
        if (trailLimit === null) return false;
        if (rangeMode === "relative") return true;
        const bound = decimalOrNull(side === "short" ? lowerPrice : upperPrice);
        if (bound === null) return true;
        return side === "short" ? trailLimit.lt(bound) : trailLimit.gt(bound);
    });
    let trailReach = $derived.by(() => {
        if (!trailingOn || side === "neutral" || trailLimit === null || !trailMaxShiftsValid) return null;
        const lower = decimalOrNull(previewLower);
        const upper = decimalOrNull(previewUpper);
        const levels = parsedLevelCount;
        if (lower === null || upper === null || !Number.isInteger(levels)) return null;
        return gridTrailReach(
            side,
            { lower, upper, levelCount: levels, spacing },
            trailMaxShifts,
            trailLimit,
            currentSteps.priceStep,
        );
    });

    let previewStopOut = $derived.by<Condition[]>(() => {
        if (relativeEstimate === null) return draftStopOut;
        const stopAt = (op: CompareOp, price: Decimal): Condition => ({
            kind: "compare",
            left: { kind: "price", field: "close" },
            op,
            right: { kind: "constant", value: price.toString() },
            timeframe,
        });
        // FEAT-0871: a neutral range stops below and above, as the core resolves it.
        const rangeStops =
            side === "neutral" && relativeEstimate.upperStop !== undefined
                ? [stopAt("lte", relativeEstimate.stop), stopAt("gte", relativeEstimate.upperStop)]
                : [stopAt(side === "long" ? "lte" : "gte", relativeEstimate.stop)];
        return [...draftStopOut.filter((_, i) => isFilledRow(stopOutRows[i])), ...rangeStops];
    });

    function isFilledRow(row: ConditionRowState | undefined): boolean {
        return row !== undefined && (row.original !== undefined || row.value.trim() !== "");
    }

    let preview = $derived(
        computeGridPreview({
            side,
            lowerPrice: previewLower,
            upperPrice: previewUpper,
            levelCount: parsedLevelCount,
            spacing,
            budgetAmount: quoteBudget,
            stopOut: previewStopOut,
            feeRate,
            accountEquity,
            priceStep: currentSteps.priceStep,
            quantityStep: currentSteps.quantityStep,
            referencePrice: lastPrice === null ? null : new Decimal(lastPrice),
            leverage: previewLeverage,
            tiers: currentTiers,
        }),
    );

    /**
     * FEAT-0874 — the start gate the runtime applies (ADR-0027 point 17), at the
     * leverage the grid will fill at. `null` while there is no ladder or leverage.
     */
    let liquidationGate = $derived.by(() => {
        if (!preview.ok || previewLeverage === null) return null;
        return gridLiquidationGate({
            slots: preview.slots,
            leverage: previewLeverage,
            feeRate,
            tiers: currentTiers,
            stops: protectiveStopPrices(gridPriceStops({ side, stop_out: previewStopOut })),
        });
    });
    let liquidationRisks = $derived<GridLiquidationRisk[]>(
        liquidationGate?.verdict === "confirm" ? liquidationGate.risks : [],
    );
    let liquidationRiskAccepted = $state(false);

    function applySafeLeverage(): void {
        if (liquidationGate?.verdict !== "refused" || liquidationGate.maxSafeLeverage === null) return;
        leverageTyped = liquidationGate.maxSafeLeverage.toFixed(0);
        onedit?.();
    }

    /** The liquidations a trader must not overlook, one per direction. */
    let liquidationWarnings = $derived(
        preview.ok
            ? preview.directions.flatMap((dir) =>
                  dir.liquidation &&
                  (dir.liquidation.insideRange || dir.liquidation.beforeStopOut || dir.liquidation.aboveMaxLeverage)
                      ? [{ direction: dir.direction, liquidation: dir.liquidation, stopOutPrice: dir.stopOutPrice }]
                      : [],
              )
            : [],
    );

    /*
      FEAT-0982 — the preview recomputes on every keystroke, so its warnings
      must not be role="alert" regions (they would repeat while typing). One
      polite status names which warnings are present; its text is built from
      the warning kinds only, never the prices that move as the trader types,
      so it changes exactly when the set of warnings does.
    */
    let liquidationWarningStatus = $derived.by(() => {
        const parts = liquidationWarnings.flatMap((warning) => {
            const liq = warning.liquidation;
            return [
                side === "neutral"
                    ? t(liq.direction === "long" ? "settings.automation.grid.directionLong" : "settings.automation.grid.directionShort")
                    : null,
                liq.insideRange ? t("settings.automation.grid.liquidationInsideRange") : null,
                liq.beforeStopOut ? t("settings.automation.grid.liquidationBeforeStopShort") : null,
                liq.aboveMaxLeverage ? t("settings.automation.grid.liquidationAboveMaxShort") : null,
            ];
        });
        // A refused start is the one announcement the typing trader needs:
        // static words per reason, so it appears exactly when the verdict does.
        if (liquidationGate?.verdict === "refused") {
            parts.push(
                t(
                    liquidationGate.reason === "leverage-above-limit"
                        ? "settings.automation.grid.liquidationGateAboveLimitShort"
                        : "settings.automation.grid.liquidationGateBeforeStopShort",
                ),
            );
        }
        // Both directions of a neutral grid may warn alike; each keeps its words.
        return parts.filter((part): part is string => part !== null).join(". ");
    });

    /**
     * ADR-0031 decision 9 — a live grid's openings only rest, so it takes no
     * position at start; the option is paper only.
     */
    let liveGridDoc = $derived(grid?.consequence_level === "send");

    /**
     * How many levels rest at once and how many wait for the price to cross
     * their line (BUG-0875) — or, with a start position, are taken at start.
     */
    let levelSplit = $derived.by(() => {
        if (!preview.ok) return null;
        const levels = preview.slots.length;
        if (preview.immediateEntry === null) return { levels, active: null, waiting: null };
        const waiting = preview.immediateEntry.levels;
        return { levels, active: levels - waiting, waiting };
    });

    let atrSuggestion = $derived(
        suggestGridLevelsFromAtr({
            lowerPrice: previewLower,
            upperPrice: previewUpper,
            spacing,
            timeframe,
            candles: currentCandles,
            feeRate,
            period: DEFAULT_GRID_ATR_PERIOD,
        }),
    );


    function formatDec(value: Decimal, dp = 2): string {
        return formatDecimalFixed(value, dp, { rounding: Decimal.ROUND_HALF_UP });
    }

    function formatPct(value: Decimal): string {
        return formatDecimalFixed(value, 3, { rounding: Decimal.ROUND_HALF_UP });
    }

    function applyAtrSuggestion(): void {
        if (!atrSuggestion) return;
        levelCountRaw = String(atrSuggestion.suggestedLevels);
        onedit?.();
    }

    function addTrendFilter(): void {
        onedit?.();
        trendRow = {
            field: "close",
            op: side === "short" ? "lte" : "gte",
            value: "",
        };
    }

    function removeTrendFilter(): void {
        onedit?.();
        trendRow = null;
    }

    function addStartTrigger(): void {
        onedit?.();
        triggerRow = {
            field: "close",
            op: side === "short" ? "lte" : "gte",
            value: "",
        };
    }

    function removeStartTrigger(): void {
        onedit?.();
        triggerRow = null;
    }

    function decimalOrNull(raw: string): Decimal | null {
        try {
            const value = new Decimal(raw.trim());
            return value.isFinite() ? value : null;
        } catch {
            return null;
        }
    }

    /** Client-side check of a relative range; the core holds the same rule (ADR-0027 point 12). */
    function relativeRangeRefusal(): { field: string; key: string } | null {
        const below = decimalOrNull(belowPct);
        const above = decimalOrNull(abovePct);
        const stop = decimalOrNull(stopPct);
        if (below === null || below.lte(0) || below.gte(100)) {
            return { field: `${idPrefix}-below`, key: "settings.automation.grid.relativeInvalid" };
        }
        if (above === null || above.lte(0)) {
            return { field: `${idPrefix}-above`, key: "settings.automation.grid.relativeInvalid" };
        }
        const belowLower = stop !== null && stop.gt(below) && stop.lt(100);
        const aboveUpper = stop !== null && stop.gt(above);
        const beyond =
            side === "long" ? belowLower : side === "short" ? aboveUpper : belowLower && aboveUpper;
        if (!beyond) {
            return {
                field: `${idPrefix}-stop`,
                key:
                    side === "long"
                        ? "settings.automation.grid.relativeStopInvalidLong"
                        : side === "short"
                          ? "settings.automation.grid.relativeStopInvalidShort"
                          : "settings.automation.grid.relativeStopInvalidNeutral",
            };
        }
        return null;
    }

    function addStopOutRow(): void {
        onedit?.();
        stopOutRows.push({
            field: "close",
            op: side === "short" ? "gte" : "lte",
            value: "",
        });
    }

    function removeStopOutRow(index: number): void {
        onedit?.();
        stopOutRows.splice(index, 1);
    }

    function conditionSentence(row: ConditionRowState): string {
        return renderExitConditionSentence(
            { when: toCondition(row, timeframe), close: "all" },
            timeframe,
            t,
        );
    }

    /**
     * BUG-1029 - the core reads a number it cannot parse as an unknown field
     * without a name, so the form names the field itself.
     */
    function unreadableNumber(): { field: string; title: string } | null {
        const fields = [
            { raw: quoteBudget, field: `${idPrefix}-budget`, title: "settings.automation.grid.quoteBudget" },
            { raw: triggerRow?.value, field: `${idPrefix}-trigger-value`, title: "settings.automation.grid.startTriggerTitle" },
            { raw: trendRow?.value, field: `${idPrefix}-trend-value`, title: "settings.automation.grid.trendFilterTitle" },
            ...stopOutRows.map((row, i) => ({
                raw: row.value,
                field: `${idPrefix}-stopout-${i}-value`,
                title: "settings.automation.grid.stopOutTitle",
            })),
        ];
        // An empty field has its own message further down. The pattern is the
        // core's number grammar (rust_decimal): signs, exponents, underscores.
        const readable = /^[+-]?(\d[\d_]*(\.[\d_]*)?|\.\d[\d_]*)([eE][+-]?\d+)?$/;
        const bad = fields.find((f) => f.raw?.trim() && !readable.test(f.raw.trim()));
        return bad ?? null;
    }

    function assembleAndValidate(): GridDocument | null {
        refusalMessage = null;
        refusalField = null;

        if (!normalizedSym) {
            refusalField = `${idPrefix}-symbol`;
            refusalMessage = t("settings.automation.editor.symbolRequired");
            return null;
        }
        const unreadable = unreadableNumber();
        if (unreadable !== null) {
            refusalField = unreadable.field;
            refusalMessage = t("rules.refusal.invalidDecimal", { field: t(unreadable.title) });
            return null;
        }
        if (
            !Number.isInteger(parsedLevelCount) ||
            parsedLevelCount < MIN_GRID_LEVEL_COUNT ||
            parsedLevelCount > MAX_GRID_LEVEL_COUNT
        ) {
            refusalField = `${idPrefix}-levels`;
            refusalMessage = t("settings.automation.grid.rangeInvalid");
            return null;
        }
        if (rangeMode === "relative") {
            const bad = relativeRangeRefusal();
            if (bad !== null) {
                refusalField = bad.field;
                refusalMessage = t(bad.key);
                return null;
            }
        }
        // Without a price to estimate from, a relative range has no preview to
        // check against; the core validates the document on save.
        const previewApplies = rangeMode === "absolute" || relativeEstimate !== null;
        if (previewApplies && !preview.ok) {
            if (preview.reason === "levels-collapse") {
                refusalField = `${idPrefix}-levels`;
                refusalMessage = t("settings.automation.grid.levelsCollapse", {
                    levels: levelCountRaw.trim(),
                });
            } else if (preview.reason === "slot-below-step") {
                refusalField = `${idPrefix}-budget`;
                refusalMessage = t("settings.automation.grid.slotBelowStep");
            } else {
                refusalField = rangeMode === "relative" ? `${idPrefix}-below` : `${idPrefix}-lower`;
                refusalMessage = t("settings.automation.grid.rangeInvalid");
            }
            return null;
        }
        if (trailingOn && side !== "neutral") {
            if (!trailMaxShiftsValid) {
                refusalField = `${idPrefix}-trail-max`;
                refusalMessage = t("settings.automation.grid.trailingMaxShiftsInvalid", {
                    max: groupThousands(String(MAX_TRAIL_SHIFTS)),
                });
                return null;
            }
            if (trailLimit === null || !trailLimitBeyondRange) {
                refusalField = `${idPrefix}-trail-limit`;
                refusalMessage = t(
                    side === "short"
                        ? "settings.automation.grid.trailingLimitInvalidShort"
                        : "settings.automation.grid.trailingLimitInvalidLong",
                );
                return null;
            }
        }
        if (leverageRaw.trim() === "") {
            refusalField = `${idPrefix}-leverage`;
            refusalMessage = t("settings.automation.grid.leverageRequired");
            return null;
        }
        if (!leverageValid) {
            refusalField = `${idPrefix}-leverage`;
            refusalMessage = t("settings.automation.grid.leverageInvalid", {
                max: MAX_GRID_LEVERAGE,
            });
            return null;
        }
        if (triggerRow !== null && triggerRow.original === undefined && !triggerRow.value.trim()) {
            refusalField = `${idPrefix}-trigger-value`;
            refusalMessage = t("settings.automation.editor.valueRequired");
            return null;
        }
        if (trendRow !== null && trendRow.original === undefined && !trendRow.value.trim()) {
            refusalField = `${idPrefix}-trend-value`;
            refusalMessage = t("settings.automation.editor.valueRequired");
            return null;
        }
        // A relative range carries its own stop, so its stop-out rows are
        // optional and an empty one is dropped rather than refused.
        const keptStopOutRows =
            rangeMode === "relative" ? stopOutRows.filter((row) => isFilledRow(row)) : stopOutRows;
        if (rangeMode === "absolute" && stopOutRows.length === 0) {
            refusalField = `${idPrefix}-stopout`;
            refusalMessage = t("settings.automation.grid.stopOutRequired");
            return null;
        }
        for (const [idx, row] of stopOutRows.entries()) {
            if (rangeMode === "absolute" && row.original === undefined && !row.value.trim()) {
                refusalField = `${idPrefix}-stopout-${idx}-value`;
                refusalMessage = t("settings.automation.editor.valueRequired");
                return null;
            }
        }
        // FEAT-0871: a neutral grid opens both directions, so an absolute one
        // needs a price stop below and one above; the core holds the same rule.
        if (side === "neutral" && rangeMode === "absolute") {
            const stops = extractDirectionalStopPrices(draftStopOut);
            if (stops.below === null || stops.above === null) {
                refusalField = `${idPrefix}-stopout`;
                refusalMessage = t("settings.automation.grid.stopOutBothSidesNeutral");
                return null;
            }
        }

        if (grid?.id === undefined && newGridId === null) {
            newGridId =
                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                    ? `grid-${crypto.randomUUID()}`
                    : `grid-${Date.now()}`;
        }
        const id = grid?.id ?? newGridId ?? "";
        const defaultName = `${normalizedSym} ${side.toUpperCase()} Grid`;

        return {
            kind: "grid",
            schema_version: grid?.schema_version ?? 1,
            id,
            name: name.trim() || defaultName,
            symbol: normalizedSym,
            side,
            evaluation_timeframe: timeframe,
            ...(rangeMode === "relative"
                ? {
                      relative_range: {
                          below_pct: belowPct.trim(),
                          above_pct: abovePct.trim(),
                          stop_pct: stopPct.trim(),
                      },
                  }
                : { lower_price: lowerPrice.trim(), upper_price: upperPrice.trim() }),
            ...(triggerRow !== null ? { start_trigger: toCondition(triggerRow, timeframe) } : {}),
            level_count: parsedLevelCount,
            spacing,
            sizing: {
                basis: "quote_budget",
                amount: quoteBudget.trim(),
            },
            // A neutral grid splits at the price it starts at, so no level lies
            // on its losing side and there is nothing to open at once.
            ...(openOnStart && side !== "neutral" && !liveGridDoc ? { open_on_start: true } : {}),
            // A neutral grid has no profitable direction to trail in (ADR-0027 point 15).
            ...(trailingOn && side !== "neutral" && trailLimit !== null
                ? { trailing: { max_shifts: trailMaxShifts, limit_price: trailLimit.toString() } }
                : {}),
            leverage: new Decimal(leverageRaw.trim()).toString(),
            ...(trendRow !== null ? { trend_filter: toCondition(trendRow, timeframe) } : {}),
            stop_out: keptStopOutRows.map((r) => toCondition(r, timeframe)),
            // ADR-0031 decision 2: editing keeps the level; only "Run live" writes `send`.
            consequence_level: grid?.consequence_level ?? "simulate",
            enabled: grid?.enabled ?? true,
            provenance: grid?.provenance ?? {
                source: "human",
                created_at_ms: Date.now(),
            },
        };
    }

    /** The period a backtest replays, in days. */
    let backtestDays = $state<number>(GRID_BACKTEST_DEFAULT_DAYS);

    /**
     * FEAT-0880 — what a backtest result was run for. Any change to the inputs
     * hides the result: a report beside a different grid would be read as that
     * grid's.
     */
    let draftKey = $derived(
        JSON.stringify([
            normalizedSym, side, timeframe, rangeMode, lowerPrice, upperPrice, belowPct, abovePct,
            stopPct, levelCountRaw, spacing, quoteBudget, openOnStart, trailingOn, trailMaxShiftsRaw,
            trailLimitRaw, leverageRaw, trendRow, triggerRow, stopOutRows, backtestDays,
            feeRate.toString(), makerFeeRate?.toString(),
        ]),
    );
    let backtestProgress = $state<number | null>(null);
    let backtestAbort: AbortController | null = null;
    // A backtest still loading candles when the form closes has nobody to report to.
    $effect(() => () => backtestAbort?.abort());
    /** A condition row the trader has not filled in yet: the draft cannot be run. */
    let backtestBlocked = $derived(
        [triggerRow, trendRow].some((row) => row !== null && row.original === undefined && !row.value.trim()),
    );
    let backtestResult = $state<{ key: string; outcome: GridBacktestCacheOutcome } | null>(null);
    let backtestBusy = $state(false);
    let backtestOutcome = $derived(backtestResult?.key === draftKey ? backtestResult.outcome : null);

    async function runBacktest(): Promise<void> {
        const backtest = onbacktest;
        if (!backtest || backtestBusy || backtestBlocked) return;
        const doc = assembleAndValidate();
        if (!doc) return;
        const key = draftKey;
        const ctl = new AbortController();
        backtestAbort = ctl;
        backtestBusy = true;
        backtestProgress = null;
        try {
            backtestResult = {
                key,
                outcome: await backtest(doc, {
                    windowMs: backtestDays * 86_400_000,
                    signal: ctl.signal,
                    onProgress: ({ loaded, wanted }) => {
                        backtestProgress = wanted > 0 ? loaded / wanted : null;
                    },
                }),
            };
        } catch (e) {
            logger.error("alerts", "[Automation] A grid backtest failed", e);
            backtestResult = { key, outcome: { ok: false, reason: "internal-error" } };
        } finally {
            backtestBusy = false;
            backtestProgress = null;
        }
    }

    /*
     * FEAT-0981 — a refusal names its input: the input points at the message,
     * and a refused save moves focus to the input, so the trader does not
     * hunt a long form for the field the message means.
     */
    const refusalId = `${idPrefix}-refusal`;

    function describedBy(field: string): string | undefined {
        return refusalField === field ? refusalId : undefined;
    }

    function focusRefusedField(): void {
        if (refusalField === null) return;
        // The input's invalid state and the message render with this update.
        flushSync();
        const anchor = document.getElementById(refusalField);
        // A refusal about a whole section (stop-out) focuses the section,
        // which carries the description; otherwise the input itself.
        const input =
            anchor?.matches("input, select, textarea") || anchor?.hasAttribute("tabindex")
                ? anchor
                : anchor?.querySelector<HTMLElement>("input, select, textarea");
        input?.focus();
    }

    function handleSave(): void {
        const doc = assembleAndValidate();
        if (!doc) {
            focusRefusedField();
            return;
        }
        const err = onsave(doc);
        if (err !== null) {
            refusalMessage = err;
        }
    }

    async function performSaveAndStart(
        doc: GridDocument,
        saveAndStart: NonNullable<Props["onsaveandstart"]>,
    ): Promise<void> {
        if (startingBusy) return;
        startingBusy = true;
        try {
            const err = await saveAndStart(
                doc,
                liquidationRisks.length > 0 && liquidationRiskAccepted
                    ? { confirmLiquidationRisk: true }
                    : undefined,
            );
            if (err !== null) {
                refusalMessage = err;
                return;
            }
            pendingStartDoc = null;
            pendingStartCallback = undefined;
            startDialog?.close();
        } catch (e) {
            logger.error("alerts", "[Automation] Starting a grid failed", e);
            refusalMessage = t("settings.automation.grid.startFailed");
        } finally {
            startingBusy = false;
        }
    }

    function requestSaveAndStart(): void {
        const saveAndStart = onsaveandstart;
        if (!saveAndStart || startingBusy) return;
        const doc = assembleAndValidate();
        if (!doc) {
            focusRefusedField();
            return;
        }
        if (!startDialog || typeof startDialog.showModal !== "function" || startDialog.open) {
            refusalMessage = t("settings.automation.grid.startFailed");
            return;
        }
        pendingStartDoc = doc;
        pendingStartCallback = saveAndStart;
        liquidationRiskAccepted = false;
        try {
            startDialog.showModal();
        } catch (e) {
            pendingStartDoc = null;
            pendingStartCallback = undefined;
            logger.error("alerts", "[Automation] Start confirmation could not open", e);
            refusalMessage = t("settings.automation.grid.startFailed");
        }
    }

    function confirmStart(): void {
        const doc = pendingStartDoc;
        const saveAndStart = pendingStartCallback;
        if (!doc || !saveAndStart) {
            cancelStart();
            return;
        }
        void performSaveAndStart(doc, saveAndStart);
    }

    function cancelStart(): void {
        pendingStartDoc = null;
        pendingStartCallback = undefined;
        startDialog?.close();
    }
</script>

<div
    class="flex flex-col gap-3"
    data-testid="grid-bot-editor"
    aria-busy={startingBusy}
>
    <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-[var(--text-primary)]">
            {t(creating ? "settings.automation.grid.createTitle" : "settings.automation.grid.editTitle")}
        </h3>
        <button
            type="button"
            class="rounded border border-[var(--border-color)] px-2 py-0.5 text-xs text-[var(--text-secondary)]"
            aria-label={t("settings.automation.grid.howItWorks")}
            title={t("settings.automation.grid.howItWorks")}
            data-testid="grid-editor-gridbot-help"
            onclick={() => uiState.toggleGridbotModal(true)}
        >
            ?
        </button>
    </div>
    <fieldset class="editor-fieldset">
        <legend>{t("settings.automation.grid.groupMarket")}</legend>
        <div class="editor-field-grid">
        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-name`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.name")}</span>
            <input
                id={`${idPrefix}-name`}
                type="text"
                bind:value={name}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
            />
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-symbol`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.symbol")}</span>
            <input
                id={`${idPrefix}-symbol`}
                type="text"
                list={`${idPrefix}-symbol-options`}
                autocomplete="off"
                bind:value={symbol}
                aria-invalid={refusalField === `${idPrefix}-symbol` ? "true" : "false"}
                aria-describedby={describedBy(`${idPrefix}-symbol`)}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 uppercase text-[var(--text-primary)]"
                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-symbol`}
            />
        </label>

        <datalist id={`${idPrefix}-symbol-options`} data-testid="grid-symbol-options">
            {#each symbolOptions as option (option)}
                <option value={option}></option>
            {/each}
        </datalist>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-side`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.side")}</span>
            <select
                id={`${idPrefix}-side`}
                value={side}
                onchange={(e) => {
                    side = e.currentTarget.value as GridSide;
                }}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
            >
                <option value="long">{t("settings.automation.grid.sideLong")}</option>
                <option value="short">{t("settings.automation.grid.sideShort")}</option>
                <option value="neutral">{t("settings.automation.grid.sideNeutral")}</option>
            </select>
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-timeframe`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.timeframe")}</span>
            <select
                id={`${idPrefix}-timeframe`}
                value={timeframe}
                onchange={(e) => {
                    timeframe = e.currentTarget.value as TimeframeString;
                }}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
            >
                {#each timeframes as tf (tf)}
                    <option value={tf}>{tf}</option>
                {/each}
            </select>
        </label>
        </div>
        {#if candlesLoading}
            <p class="text-xs text-[var(--text-secondary)]" role="status" data-testid="grid-candles-loading">
                {t("settings.automation.grid.candlesLoading")}
            </p>
        {:else if candlesFailed}
            <p class="text-xs text-[var(--text-secondary)]" role="status" data-testid="grid-candles-failed">
                {t("settings.automation.grid.candlesFailed")}
                <button
                    type="button"
                    class="underline"
                    data-testid="grid-candles-retry"
                    onclick={() => {
                        loadedCandles = null;
                        candlesRetry += 1;
                    }}
                >
                    {t("settings.automation.grid.candlesRetry")}
                </button>
            </p>
        {/if}
    </fieldset>

    <fieldset class="editor-fieldset">
        <legend>{t("settings.automation.grid.groupLadder")}</legend>
        <div class="editor-field-grid">
        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-range-mode`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.rangeMode")}</span>
            <select
                id={`${idPrefix}-range-mode`}
                value={rangeMode}
                onchange={(e) => {
                    rangeMode = e.currentTarget.value as "absolute" | "relative";
                }}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
            >
                <option value="absolute">{t("settings.automation.grid.rangeAbsolute")}</option>
                <option value="relative">{t("settings.automation.grid.rangeRelative")}</option>
            </select>
        </label>

        {#if rangeMode === "absolute"}
        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-lower`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.lowerPrice")}</span>
            <input
                id={`${idPrefix}-lower`}
                type="text"
                inputmode="decimal"
                {@attach fromAction(decimalText, () => lowerPrice)}
                bind:value={lowerPrice}
                aria-invalid={refusalField === `${idPrefix}-lower` ? "true" : "false"}
                aria-describedby={describedBy(`${idPrefix}-lower`)}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-lower`}
            />
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-upper`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.upperPrice")}</span>
            <input
                id={`${idPrefix}-upper`}
                type="text"
                inputmode="decimal"
                {@attach fromAction(decimalText, () => upperPrice)}
                bind:value={upperPrice}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
            />
        </label>
        {:else}
        {#each [
            { suffix: "below", key: "settings.automation.grid.belowPct" },
            { suffix: "above", key: "settings.automation.grid.abovePct" },
            { suffix: "stop", key: side === "long" ? "settings.automation.grid.stopPctLong" : side === "short" ? "settings.automation.grid.stopPctShort" : "settings.automation.grid.stopPctNeutral" },
        ] as field (field.suffix)}
            <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-${field.suffix}`}>
                <span class="text-[var(--text-secondary)]">{t(field.key)}</span>
                {#if field.suffix === "below"}
                    <input
                        id={`${idPrefix}-below`}
                        type="text"
                        inputmode="decimal"
                        {@attach fromAction(decimalText, () => belowPct)}
                        bind:value={belowPct}
                        aria-invalid={refusalField === `${idPrefix}-below` ? "true" : "false"}
                        aria-describedby={describedBy(`${idPrefix}-below`)}
                        class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-below`}
                    />
                {:else if field.suffix === "above"}
                    <input
                        id={`${idPrefix}-above`}
                        type="text"
                        inputmode="decimal"
                        {@attach fromAction(decimalText, () => abovePct)}
                        bind:value={abovePct}
                        aria-invalid={refusalField === `${idPrefix}-above` ? "true" : "false"}
                        aria-describedby={describedBy(`${idPrefix}-above`)}
                        class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-above`}
                    />
                {:else}
                    <input
                        id={`${idPrefix}-stop`}
                        type="text"
                        inputmode="decimal"
                        {@attach fromAction(decimalText, () => stopPct)}
                        bind:value={stopPct}
                        aria-invalid={refusalField === `${idPrefix}-stop` ? "true" : "false"}
                        aria-describedby={describedBy(`${idPrefix}-stop`)}
                        class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-stop`}
                    />
                {/if}
            </label>
        {/each}
        {/if}

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-levels`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.levelCount")}</span>
            <input
                id={`${idPrefix}-levels`}
                type="text"
                inputmode="numeric"
                {@attach fromAction(decimalText, () => levelCountRaw)}
                bind:value={levelCountRaw}
                aria-invalid={refusalField === `${idPrefix}-levels` ? "true" : "false"}
                aria-describedby={describedBy(`${idPrefix}-levels`)}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-levels`}
            />
            {#if levelSplit !== null}
                <span class="text-xs text-[var(--text-secondary)]" data-testid="grid-level-split">
                    {#if levelSplit.active === null}
                        {t("settings.automation.grid.levelSplitUnpriced", { levels: levelSplit.levels })}
                    {:else if openOnStart && side !== "neutral" && !liveGridDoc}
                        {t("settings.automation.grid.levelSplitOnStart", { levels: levelSplit.levels, active: levelSplit.active, waiting: levelSplit.waiting })}
                    {:else}
                        {t("settings.automation.grid.levelSplit", { levels: levelSplit.levels, active: levelSplit.active, waiting: levelSplit.waiting })}
                    {/if}
                </span>
            {/if}
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-spacing`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.spacing")}</span>
            <select
                id={`${idPrefix}-spacing`}
                value={spacing}
                onchange={(e) => {
                    spacing = e.currentTarget.value as GridSpacing;
                }}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
            >
                <option value="arithmetic">{t("settings.automation.grid.spacingArithmetic")}</option>
                <option value="geometric">{t("settings.automation.grid.spacingGeometric")}</option>
            </select>
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-budget`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.quoteBudget")}</span>
            <input
                id={`${idPrefix}-budget`}
                type="text"
                inputmode="decimal"
                {@attach fromAction(decimalText, () => quoteBudget)}
                bind:value={quoteBudget}
                aria-invalid={refusalField === `${idPrefix}-budget` ? "true" : "false"}
                aria-describedby={describedBy(`${idPrefix}-budget`)}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-budget`}
            />
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-leverage`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.leverage")}</span>
            <input
                id={`${idPrefix}-leverage`}
                type="text"
                inputmode="numeric"
                {@attach fromAction(decimalText, () => leverageRaw)}
                value={leverageRaw}
                oninput={(event) => (leverageTyped = event.currentTarget.value)}
                aria-invalid={refusalField === `${idPrefix}-leverage` || !leverageValid ? "true" : "false"}
                aria-describedby={describedBy(`${idPrefix}-leverage`)}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-leverage` || !leverageValid}
            />
            <InfoTip text={t("settings.automation.grid.leverageHint")} />
        </label>
        </div>
        {#if rangeMode === "relative"}
            <p class="text-xs text-[var(--text-secondary)]" data-testid="grid-relative-estimate">
                <InfoTip text={t("settings.automation.grid.relativeHint")} />
                {#if relativeEstimate !== null && lastPrice !== null}
                    {t("settings.automation.grid.relativeEstimate", {
                        price: lastPrice,
                        lower: relativeEstimate.lower.toSignificantDigits(8).toString(),
                        upper: relativeEstimate.upper.toSignificantDigits(8).toString(),
                        stop: relativeEstimate.stop.toSignificantDigits(8).toString(),
                    })}
                {:else}
                    {t("settings.automation.grid.relativeNoEstimate")}
                {/if}
            </p>
        {/if}
    </fieldset>

    {#if atrSuggestion}
        <div
            class="flex items-center justify-between gap-2 flex-wrap rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-3 py-2 text-xs text-[var(--text-secondary)]"
            data-testid="grid-atr-suggestion"
        >
            <span>
                {t("settings.automation.grid.atrSuggestion", {
                    period: DEFAULT_GRID_ATR_PERIOD,
                    atr: formatDec(atrSuggestion.atr),
                    levels: atrSuggestion.suggestedLevels,
                    step: formatDec(atrSuggestion.stepAmount),
                })}
            </span>
            <button
                type="button"
                data-testid="grid-atr-apply"
                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
                onclick={applyAtrSuggestion}
            >
                {t("settings.automation.grid.atrApply")}
            </button>
        </div>
    {/if}

    {#if preview.ok && (preview.lowerMovedInward || preview.upperMovedInward)}
        <p
            class="text-xs text-[var(--warning-ink)]"
            role="status"
            data-testid="grid-step-rounding-notice"
        >
            {t("settings.automation.grid.stepRoundingNotice", {
                lower: formatDecimalFixed(preview.effectiveLower, preview.effectiveLower.decimalPlaces()),
                upper: formatDecimalFixed(preview.effectiveUpper, preview.effectiveUpper.decimalPlaces()),
            })}
        </p>
    {/if}

    {#if preview.ok && preview.spacingBelowFee && preview.narrowestSpacingPct && preview.minViableSpacingPct}
        <p
            class="text-xs text-[var(--warning-ink)] rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-2"
            role="status"
            data-testid="grid-fee-warning"
        >
            {t("settings.automation.grid.feeWarning", {
                narrowest: formatPct(preview.narrowestSpacingPct),
                minViable: formatPct(preview.minViableSpacingPct),
            })}
        </p>
    {/if}

    <!-- FEAT-0851 — optional one-shot start trigger (ADR-0027 point 11) -->
    <fieldset class="editor-fieldset">
        <legend>{t("settings.automation.grid.startTriggerTitle")}</legend>
        <div class="flex items-center justify-between gap-2">
            {#if triggerRow === null}
                <button
                    type="button"
                    data-testid="grid-trigger-add"
                    class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    onclick={addStartTrigger}
                >
                    {t("settings.automation.grid.startTriggerAdd")}
                </button>
            {:else}
                <button
                    type="button"
                    data-testid="grid-trigger-remove"
                    class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--danger-ink)] hover:bg-[var(--bg-tertiary)] transition-colors"
                    onclick={removeStartTrigger}
                >
                    {t("settings.automation.grid.startTriggerRemove")}
                </button>
            {/if}
        </div>
        {#if triggerRow !== null}
            <div class="flex flex-col gap-1 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-2">
                {#if triggerRow.original === undefined}
                    <div class="flex flex-wrap items-end gap-2">
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-trigger-field`}>
                            <span class="text-[var(--text-secondary)]">{t("settings.automation.editor.exitWhen")}</span>
                            <select
                                id={`${idPrefix}-trigger-field`}
                                value={triggerRow.field}
                                onchange={(e) => {
                                    if (triggerRow) triggerRow.field = e.currentTarget.value as PriceField;
                                }}
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                            >
                                {#each priceFields as field (field)}
                                    <option value={field}>{t(`rules.sentence.price.${field}`)}</option>
                                {/each}
                            </select>
                        </label>
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-trigger-op`}>
                            <span class="text-[var(--text-secondary)]">&nbsp;</span>
                            <select
                                id={`${idPrefix}-trigger-op`}
                                aria-label={`${t("settings.automation.grid.startTriggerTitle")} – ${t("dashboard.alerts.combo.relationLabel")}`}
                                value={triggerRow.op}
                                onchange={(e) => {
                                    if (triggerRow) triggerRow.op = e.currentTarget.value as CompareOp;
                                }}
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                            >
                                {#each ops as op (op)}
                                    <option value={op}>{t(`rules.sentence.op.${op}`)}</option>
                                {/each}
                            </select>
                        </label>
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-trigger-value`}>
                            <span class="text-[var(--text-secondary)]">{t("settings.automation.editor.exitValue")}</span>
                            <input
                                id={`${idPrefix}-trigger-value`}
                                type="text"
                                inputmode="decimal"
                                {@attach fromAction(decimalText, () => triggerRow?.value)}
                                bind:value={triggerRow.value}
                                aria-invalid={refusalField === `${idPrefix}-trigger-value` ? "true" : "false"}
                                aria-describedby={describedBy(`${idPrefix}-trigger-value`)}
                                class="w-28 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-trigger-value`}
                            />
                        </label>
                    </div>
                {/if}
                <p class="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
                    {conditionSentence(triggerRow)}
                    <InfoTip text={t("settings.automation.grid.startTriggerHint")} />
                </p>
            </div>
        {/if}
    </fieldset>

    <!-- FEAT-0870 / ADR-0027 point 13 — off unless the user opts in. A neutral
         grid splits at its start price and has no level to take at once. -->
    {#if side !== "neutral"}
    <fieldset class="editor-fieldset" id={`${idPrefix}-open-on-start-field`}>
        <legend>{t("settings.automation.grid.openOnStartTitle")}</legend>
        <label class="flex items-center gap-2 text-xs text-[var(--text-primary)]">
            <input
                id={`${idPrefix}-open-on-start`}
                type="checkbox"
                bind:checked={openOnStart}
                disabled={liveGridDoc}
                data-testid="grid-open-on-start"
            />
            {t("settings.automation.grid.openOnStart")}
            {#if liveGridDoc}
                <span class="text-[var(--text-secondary)]" data-testid="grid-open-on-start-paper-only">
                    {t("settings.automation.grid.openOnStartPaperOnly")}
                </span>
            {/if}
            <InfoTip text={t(side === "long" ? "settings.automation.grid.openOnStartHintLong" : "settings.automation.grid.openOnStartHintShort")} />
        </label>
    </fieldset>
    {/if}

    <!-- FEAT-0872 / ADR-0027 point 15 — off unless chosen; never on a neutral grid. -->
    {#if side !== "neutral"}
    <fieldset class="editor-fieldset" id={`${idPrefix}-trailing-field`}>
        <legend>{t("settings.automation.grid.trailingTitle")}</legend>
        <label class="flex items-center gap-2 text-xs text-[var(--text-primary)]">
            <input
                id={`${idPrefix}-trailing`}
                type="checkbox"
                bind:checked={trailingOn}
                data-testid="grid-trailing"
            />
            {t("settings.automation.grid.trailing")}
            <InfoTip text={t(side === "long" ? "settings.automation.grid.trailingHintLong" : "settings.automation.grid.trailingHintShort")} />
        </label>
        {#if trailingOn}
            <div class="flex flex-wrap gap-3">
                <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-trail-max`}>
                    <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.trailingMaxShifts")}</span>
                    <input
                        id={`${idPrefix}-trail-max`}
                        type="text"
                        inputmode="numeric"
                        {@attach fromAction(decimalText, () => trailMaxShiftsRaw)}
                        bind:value={trailMaxShiftsRaw}
                        data-testid="grid-trail-max"
                        aria-invalid={refusalField === `${idPrefix}-trail-max` || !trailMaxShiftsValid ? "true" : "false"}
                        aria-describedby={describedBy(`${idPrefix}-trail-max`)}
                        class="w-24 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-trail-max` || !trailMaxShiftsValid}
                    />
                </label>
                <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-trail-limit`}>
                    <span class="text-[var(--text-secondary)]">
                        {t(side === "long" ? "settings.automation.grid.trailingLimitPriceLong" : "settings.automation.grid.trailingLimitPriceShort")}
                    </span>
                    <input
                        id={`${idPrefix}-trail-limit`}
                        type="text"
                        inputmode="decimal"
                        {@attach fromAction(decimalText, () => trailLimitRaw)}
                        bind:value={trailLimitRaw}
                        data-testid="grid-trail-limit"
                        aria-invalid={refusalField === `${idPrefix}-trail-limit` ? "true" : "false"}
                        aria-describedby={describedBy(`${idPrefix}-trail-limit`)}
                        class="w-32 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-trail-limit`}
                    />
                </label>
            </div>
            {#if trailReach !== null}
                <p class="text-xs text-[var(--text-secondary)]" data-testid="grid-trail-reach">
                    {#if trailReach.shifts === 0}
                        {t("settings.automation.grid.trailingReachNone")}
                    {:else}
                        {t("settings.automation.grid.trailingReach", {
                            shifts: trailReach.shifts,
                            shown: groupThousands(String(trailReach.shifts)),
                            lower: groupThousands(trailReach.lower.toSignificantDigits(8).toString()),
                            upper: groupThousands(trailReach.upper.toSignificantDigits(8).toString()),
                        })}
                    {/if}
                </p>
            {/if}
        {/if}
    </fieldset>
    {/if}

    <!-- Optional Trend Filter -->
    <fieldset class="editor-fieldset">
        <legend>{t("settings.automation.grid.trendFilterTitle")}</legend>
        <div class="flex items-center justify-between gap-2">
            {#if trendRow === null}
                <button
                    type="button"
                    data-testid="grid-trend-add"
                    class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    onclick={addTrendFilter}
                >
                    {t("settings.automation.grid.trendFilterAdd")}
                </button>
            {:else}
                <button
                    type="button"
                    data-testid="grid-trend-remove"
                    class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--danger-ink)] hover:bg-[var(--bg-tertiary)] transition-colors"
                    onclick={removeTrendFilter}
                >
                    {t("settings.automation.grid.trendFilterRemove")}
                </button>
            {/if}
        </div>
        {#if trendRow !== null}
            <div class="flex flex-col gap-1 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-2">
                {#if trendRow.original === undefined}
                    <div class="flex flex-wrap items-end gap-2">
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-trend-field`}>
                            <span class="text-[var(--text-secondary)]">{t("settings.automation.editor.exitWhen")}</span>
                            <select
                                id={`${idPrefix}-trend-field`}
                                value={trendRow.field}
                                onchange={(e) => {
                                    if (trendRow) trendRow.field = e.currentTarget.value as PriceField;
                                }}
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                            >
                                {#each priceFields as field (field)}
                                    <option value={field}>{t(`rules.sentence.price.${field}`)}</option>
                                {/each}
                            </select>
                        </label>
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-trend-op`}>
                            <span class="text-[var(--text-secondary)]">&nbsp;</span>
                            <select
                                id={`${idPrefix}-trend-op`}
                                aria-label={`${t("settings.automation.grid.trendFilterTitle")} – ${t("dashboard.alerts.combo.relationLabel")}`}
                                value={trendRow.op}
                                onchange={(e) => {
                                    if (trendRow) trendRow.op = e.currentTarget.value as CompareOp;
                                }}
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                            >
                                {#each ops as op (op)}
                                    <option value={op}>{t(`rules.sentence.op.${op}`)}</option>
                                {/each}
                            </select>
                        </label>
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-trend-value`}>
                            <span class="text-[var(--text-secondary)]">{t("settings.automation.editor.exitValue")}</span>
                            <input
                                id={`${idPrefix}-trend-value`}
                                type="text"
                                inputmode="decimal"
                                {@attach fromAction(decimalText, () => trendRow?.value)}
                                bind:value={trendRow.value}
                                aria-invalid={refusalField === `${idPrefix}-trend-value` ? "true" : "false"}
                                aria-describedby={describedBy(`${idPrefix}-trend-value`)}
                                class="w-28 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-trend-value`}
                            />
                        </label>
                    </div>
                {/if}
                <p class="text-xs text-[var(--text-secondary)]">{conditionSentence(trendRow)}</p>
            </div>
        {/if}
    </fieldset>

    <!-- Mandatory Stop-Out Rules -->
    <fieldset
        class="editor-fieldset"
        id={`${idPrefix}-stopout`}
        tabindex="-1"
        aria-describedby={describedBy(`${idPrefix}-stopout`)}
    >
        <legend>{t("settings.automation.grid.stopOutTitle")}</legend>
        {#if rangeMode === "relative"}
            <InfoTip text={t("settings.automation.grid.stopOutOptionalRelative")} />
        {/if}
        <div class="flex items-center justify-between gap-2">
            <button
                type="button"
                data-testid="grid-stopout-add"
                class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                onclick={addStopOutRow}
            >
                {t("settings.automation.grid.stopOutAdd")}
            </button>
        </div>

        {#each stopOutRows as row, idx (idx)}
            <div class="flex flex-col gap-1 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-2">
                <div class="flex flex-wrap items-end gap-2">
                    {#if row.original === undefined}
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-stopout-${idx}-field`}>
                            <span class="text-[var(--text-secondary)]">{t("settings.automation.editor.exitWhen")}</span>
                            <select
                                id={`${idPrefix}-stopout-${idx}-field`}
                                value={row.field}
                                onchange={(e) => {
                                    row.field = e.currentTarget.value as PriceField;
                                }}
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                            >
                                {#each priceFields as field (field)}
                                    <option value={field}>{t(`rules.sentence.price.${field}`)}</option>
                                {/each}
                            </select>
                        </label>
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-stopout-${idx}-op`}>
                            <span class="text-[var(--text-secondary)]">&nbsp;</span>
                            <select
                                id={`${idPrefix}-stopout-${idx}-op`}
                                aria-label={`${t("dashboard.alerts.combo.relationLabel")} ${idx + 1}`}
                                value={row.op}
                                onchange={(e) => {
                                    row.op = e.currentTarget.value as CompareOp;
                                }}
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                            >
                                {#each ops as op (op)}
                                    <option value={op}>{t(`rules.sentence.op.${op}`)}</option>
                                {/each}
                            </select>
                        </label>
                        <label class="flex flex-col gap-1 text-xs" for={`${idPrefix}-stopout-${idx}-value`}>
                            <span class="text-[var(--text-secondary)]">{t("settings.automation.editor.exitValue")}</span>
                            <input
                                id={`${idPrefix}-stopout-${idx}-value`}
                                type="text"
                                inputmode="decimal"
                                {@attach fromAction(decimalText, () => row.value)}
                                bind:value={row.value}
                                aria-invalid={refusalField === `${idPrefix}-stopout-${idx}-value` ? "true" : "false"}
                                aria-describedby={describedBy(`${idPrefix}-stopout-${idx}-value`)}
                                class="w-28 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                                class:border-[var(--danger-ink)]={refusalField === `${idPrefix}-stopout-${idx}-value`}
                            />
                        </label>
                    {/if}
                    <button
                        type="button"
                        class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-xs text-[var(--danger-ink)] hover:bg-[var(--bg-tertiary)] transition-colors"
                        onclick={() => removeStopOutRow(idx)}
                    >
                        {t("settings.automation.grid.stopOutRemove")}
                    </button>
                </div>
                <p class="text-xs text-[var(--text-secondary)]">{conditionSentence(row)}</p>
            </div>
        {/each}
    </fieldset>

    <!-- Outside the summary: a status inserted together with its text is not announced. -->
    <p class="visually-hidden" role="status" data-testid="grid-liquidation-status">
        {liquidationWarningStatus}
    </p>
    {#if preview.ok}
        <div
            class="flex flex-col gap-2 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-3 text-xs"
            data-testid="grid-prestart-summary"
        >
            <GridRiskPanel
                {preview}
                {side}
                price={lastPrice === null ? null : new Decimal(lastPrice)}
                openOnStart={openOnStart && !liveGridDoc}
                relative={rangeMode === "relative"}
                live={liveGridDoc}
                {t}
            />
            {#each liquidationWarnings as warning (warning.direction)}
                {@render liquidationWarning(warning.liquidation, warning.stopOutPrice)}
            {/each}
            {#if liquidationGate?.verdict === "refused"}
                <!-- FEAT-0874 — the runtime refuses this start; say so before it is tried. -->
                <div class="flex flex-col gap-1 text-[var(--danger-ink)]" data-testid="grid-liquidation-gate">
                    <p>
                        {liquidationGate.reason === "leverage-above-limit"
                            ? t("settings.automation.grid.liquidationGateAboveLimit", { leverage: previewLeverage?.toFixed() ?? "" })
                            : t("settings.automation.grid.liquidationGateBeforeStop")}
                    </p>
                    {#if liquidationGate.maxSafeLeverage !== null}
                        <p class="flex flex-wrap items-center gap-2">
                            {t("settings.automation.grid.liquidationGateSafeLeverage", { leverage: liquidationGate.maxSafeLeverage.toFixed(0) })}
                            <button
                                type="button"
                                data-testid="grid-apply-safe-leverage"
                                class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-0.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
                                onclick={applySafeLeverage}
                            >
                                {t("settings.automation.grid.liquidationGateApply", { leverage: liquidationGate.maxSafeLeverage.toFixed(0) })}
                            </button>
                        </p>
                    {:else}
                        <p>{t("settings.automation.grid.liquidationGateNoSafeLeverage")}</p>
                    {/if}
                </div>
            {/if}
        </div>
    {/if}

    {#if onbacktest}
        <GridBacktestPanel
            outcome={backtestOutcome}
            busy={backtestBusy}
            progress={backtestProgress}
            days={backtestDays}
            ondays={(days) => (backtestDays = days)}
            blocked={backtestBlocked}
            onrun={runBacktest}
            {t}
        />
    {/if}

    {#snippet liquidationWarning(liq: GridLiquidationPreview, stopPrice: Decimal | null)}
        {#if liq.insideRange || liq.beforeStopOut || liq.aboveMaxLeverage}
            <ul class="list-disc pl-4 text-[var(--danger-ink)]" data-testid="grid-liquidation-warning">
                {#if side === "neutral"}
                    <li class="list-none -ml-4">{t(liq.direction === "long" ? "settings.automation.grid.directionLong" : "settings.automation.grid.directionShort")}</li>
                {/if}
                {#if liq.insideRange}
                    <li>{t("settings.automation.grid.liquidationInsideRange")}</li>
                {/if}
                {#if liq.beforeStopOut && stopPrice}
                    <li>
                        {t("settings.automation.grid.liquidationBeforeStop", {
                            stopPrice: formatDecimalFixed(stopPrice, stopPrice.decimalPlaces()),
                        })}
                    </li>
                {/if}
                {#if liq.aboveMaxLeverage && liq.maxLeverage}
                    <li>
                        {t("settings.automation.grid.liquidationAboveMaxLeverage", {
                            leverage: liq.leverage.toFixed(),
                            max: liq.maxLeverage.toFixed(),
                        })}
                    </li>
                {/if}
            </ul>
        {/if}
    {/snippet}

    <dialog
        bind:this={startDialog}
        class="start-dialog"
        aria-labelledby={`${idPrefix}-start-confirm-title`}
        data-open={pendingStartDoc !== null}
        data-testid="grid-start-confirm"
        oncancel={cancelStart}
    >
        <h3 id={`${idPrefix}-start-confirm-title`}>
            {t(triggerRow !== null ? "settings.automation.grid.armConfirmTitle" : "settings.automation.grid.startConfirmTitle")}
        </h3>
        <!-- FEAT-0980 — the facts of the grid this answer starts, not of the form behind the dialog. -->
        {#if pendingStartDoc}
            {@const doc = pendingStartDoc}
            <dl class="start-facts" data-testid="grid-start-facts">
                <dt>{t("settings.automation.grid.startConfirmMode")}</dt>
                <dd data-testid="grid-start-fact-mode">
                    {doc.consequence_level === "send"
                        ? t("dashboard.controlCenter.liveBadge")
                        : t("settings.automation.grid.startConfirmPaper")}
                </dd>
                <dt>{t("settings.automation.grid.symbol")}</dt>
                <dd data-testid="grid-start-fact-symbol">{doc.symbol}</dd>
                <dt>{t("settings.automation.grid.side")}</dt>
                <dd data-testid="grid-start-fact-side">
                    {t(
                        doc.side === "long"
                            ? "settings.automation.grid.sideLong"
                            : doc.side === "short"
                              ? "settings.automation.grid.sideShort"
                              : "settings.automation.grid.sideNeutral",
                    )}
                </dd>
                <dt>{t("settings.automation.grid.rangeMode")}</dt>
                <dd data-testid="grid-start-fact-range">
                    {doc.relative_range
                        ? t("settings.automation.grid.startConfirmRangeRelative", {
                              below: doc.relative_range.below_pct,
                              above: doc.relative_range.above_pct,
                              stop: doc.relative_range.stop_pct,
                              levels: doc.level_count,
                          })
                        : t("settings.automation.grid.startConfirmRangeFixed", {
                              lower: doc.lower_price ?? "—",
                              upper: doc.upper_price ?? "—",
                              levels: doc.level_count,
                          })}
                </dd>
                <dt>{t("settings.automation.grid.tileBudget")}</dt>
                <dd data-testid="grid-start-fact-budget">{groupThousands(doc.sizing.amount)} USDT</dd>
                <dt>{t("settings.automation.grid.leverage")}</dt>
                <dd data-testid="grid-start-fact-leverage">{doc.leverage ? `${doc.leverage}x` : "—"}</dd>
            </dl>
            {#if doc.trend_filter}
                <p data-testid="grid-start-hint-trend">{t("settings.automation.grid.trendFilterHint")}</p>
            {/if}
            <!-- A relative range carries its own stop, so its stop-out list may be empty. -->
            {#if doc.stop_out.length > 0 || doc.relative_range}
                <p data-testid="grid-start-hint-stop-out">{t("settings.automation.grid.stopOutHint")}</p>
            {/if}
        {/if}
        {#if liquidationRisks.length > 0}
            <!-- FEAT-0874 — a liquidation nothing can check is accepted by name. -->
            <div class="text-sm text-[var(--warning-ink)]" data-testid="grid-liquidation-risk">
                <p>{t("settings.automation.grid.liquidationRiskTitle")}</p>
                <ul class="list-disc pl-4">
                    {#each liquidationRisks as risk (risk)}
                        <li>
                            {t(risk === "no-price-stop" ? "settings.automation.grid.liquidationRiskNoPriceStop" : "settings.automation.grid.liquidationRiskTiersUnknown")}
                        </li>
                    {/each}
                </ul>
                <label class="flex items-center gap-2 text-[var(--text-primary)]">
                    <input
                        type="checkbox"
                        bind:checked={liquidationRiskAccepted}
                        data-testid="grid-liquidation-risk-accept"
                    />
                    {t("settings.automation.grid.liquidationRiskAccept")}
                </label>
            </div>
        {/if}
        {#if refusalMessage}
            <!-- Inside the modal: while it is open everything outside is inert
                 and behind the backdrop, so a refusal rendered down there reads
                 as a dialog that does nothing. -->
            <p
                class="text-sm text-[var(--danger-ink)]"
                role="alert"
                data-testid="grid-start-refusal"
            >
                {refusalMessage}
            </p>
        {/if}
        <div class="start-dialog-actions">
            <Button id={`${idPrefix}-start-confirm-cancel`} variant="ghost" size="sm" onClick={cancelStart}>
                {t("settings.automation.cancel")}
            </Button>
            <Button
                id={`${idPrefix}-start-confirm-execute`}
                variant="accent"
                size="sm"
                onClick={confirmStart}
                disabled={startingBusy ||
                    liquidationGate?.verdict === "refused" ||
                    (liquidationRisks.length > 0 && !liquidationRiskAccepted)}
            >
                {t(triggerRow !== null ? "settings.automation.grid.saveAndArm" : "settings.automation.grid.saveAndStart")}
            </Button>
        </div>
    </dialog>

    {#if refusalMessage && !pendingStartDoc}
        <p
            class="text-sm text-[var(--danger-ink)]"
            id={refusalId}
            role="alert"
            data-testid="grid-editor-refusal"
        >
            {refusalMessage}
        </p>
    {/if}

    <div class="flex items-center gap-2 flex-wrap">
        <button
            type="button"
            data-testid="grid-editor-save"
            class="rounded px-3 py-1.5 text-xs font-semibold bg-accent-paired hover-bg-accent-paired transition-colors"
            onclick={handleSave}
        >
            {t("settings.automation.save")}
        </button>
        {#if onsaveandstart}
            <button
                type="button"
                data-testid="grid-editor-save-start"
                disabled={startingBusy}
                class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors disabled:opacity-75"
                onclick={requestSaveAndStart}
            >
                {t(triggerRow !== null ? "settings.automation.grid.saveAndArm" : "settings.automation.grid.saveAndStart")}
            </button>
        {/if}
        <button
            type="button"
            data-testid="grid-editor-cancel"
            class="rounded px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
            onclick={oncancel}
        >
            {t("settings.automation.cancel")}
        </button>
    </div>
</div>

<style>
    .editor-fieldset {
        display: flex;
        min-inline-size: 0;
        flex-direction: column;
        gap: var(--space-3);
        padding: var(--space-2) var(--space-3);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
    }

    .editor-fieldset legend {
        padding-inline: var(--space-2);
        color: var(--text-secondary);
        font-size: var(--text-2xs);
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }

    .editor-field-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: var(--space-3);
    }

    .start-dialog {
        inline-size: min(460px, calc(100vw - 2rem));
        padding: var(--space-4);
        border: 1px solid var(--border-color);
        border-radius: var(--radius-sm);
        background: var(--bg-secondary);
        color: var(--text-primary);
    }

    .start-dialog::backdrop {
        background: var(--overlay-color);
    }

    .visually-hidden {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }

    .start-dialog h3 {
        margin: 0 0 var(--space-3);
        font-size: 0.9rem;
        font-weight: 650;
    }

    .start-facts {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--space-1) var(--space-3);
        margin: 0 0 var(--space-3);
        font-size: 0.78rem;
    }

    .start-facts dt {
        color: var(--text-secondary);
    }

    .start-facts dd {
        margin: 0;
        overflow-wrap: anywhere;
        font-variant-numeric: tabular-nums;
    }

    .start-dialog p {
        margin: 0 0 var(--space-2);
        color: var(--text-secondary);
        font-size: 0.78rem;
        line-height: 1.5;
    }

    .start-dialog-actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
        margin-block-start: var(--space-4);
    }
</style>
