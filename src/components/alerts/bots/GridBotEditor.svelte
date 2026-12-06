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
    import { untrack } from "svelte";
    import { Decimal } from "decimal.js";
    import { logger } from "../../../services/logger";
    import Button from "../../shared/Button.svelte";
    import GridBacktestPanel from "./GridBacktestPanel.svelte";
    import InfoTip from "../../shared/InfoTip.svelte";
    import type { GridBacktestCacheOutcome } from "../../../services/alertEngine/gridBacktestOnCache";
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
        /** Active paper taker fee rate as a fraction (e.g. `0.0006` for 6 bps). */
        feeRate: Decimal;
        /** Current paper account equity in quote currency. */
        accountEquity: Decimal;
        /** Lookup closed candles for `(symbol, timeframe)` to power ATR suggestion. */
        candlesFor?: (symbol: string, timeframe: TimeframeString) => readonly EvaluationCandle[];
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
        onbacktest?: (draft: GridDocument) => Promise<GridBacktestCacheOutcome>;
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
        accountEquity,
        candlesFor,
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
    let currentCandles = $derived(
        normalizedSym ? (candlesFor?.(normalizedSym, timeframe) ?? []) : [],
    );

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

    /** FEAT-0871 — the neutral buffer line's price in the preview, for the hint. */
    let bufferPrice = $derived(
        preview.ok && preview.bufferLine !== null ? preview.lines[preview.bufferLine] : null,
    );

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
        return value.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP).toFixed(dp);
    }

    function formatPct(value: Decimal): string {
        return value.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);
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

    function assembleAndValidate(): GridDocument | null {
        refusalMessage = null;
        refusalField = null;

        if (!normalizedSym) {
            refusalField = `${idPrefix}-symbol`;
            refusalMessage = t("settings.automation.editor.symbolRequired");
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
                    max: MAX_TRAIL_SHIFTS,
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
            ...(openOnStart && side !== "neutral" ? { open_on_start: true } : {}),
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

    /**
     * FEAT-0880 — what a backtest result was run for. Any change to the inputs
     * hides the result: a report beside a different grid would be read as that
     * grid's.
     */
    let draftKey = $derived(
        JSON.stringify([
            normalizedSym, side, timeframe, rangeMode, lowerPrice, upperPrice, belowPct, abovePct,
            stopPct, levelCountRaw, spacing, quoteBudget, openOnStart, trailingOn, trailMaxShiftsRaw,
            trailLimitRaw, leverageRaw, trendRow, triggerRow, stopOutRows,
        ]),
    );
    let backtestResult = $state<{ key: string; outcome: GridBacktestCacheOutcome } | null>(null);
    let backtestBusy = $state(false);
    let backtestOutcome = $derived(backtestResult?.key === draftKey ? backtestResult.outcome : null);

    async function runBacktest(): Promise<void> {
        const backtest = onbacktest;
        if (!backtest || backtestBusy) return;
        const doc = assembleAndValidate();
        if (!doc) return;
        const key = draftKey;
        backtestBusy = true;
        try {
            backtestResult = { key, outcome: await backtest(doc) };
        } catch (e) {
            logger.error("alerts", "[Automation] A grid backtest failed", e);
            backtestResult = { key, outcome: { ok: false, reason: "internal-error" } };
        } finally {
            backtestBusy = false;
        }
    }

    function handleSave(): void {
        const doc = assembleAndValidate();
        if (!doc) return;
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
        if (!doc) return;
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
>
    <h4 class="text-sm font-semibold text-[var(--text-primary)]">
        {t(creating ? "settings.automation.grid.createTitle" : "settings.automation.grid.editTitle")}
    </h4>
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
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 uppercase text-[var(--text-primary)]"
                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-symbol`}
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
                bind:value={lowerPrice}
                aria-invalid={refusalField === `${idPrefix}-lower` ? "true" : "false"}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-lower`}
            />
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-upper`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.upperPrice")}</span>
            <input
                id={`${idPrefix}-upper`}
                type="text"
                inputmode="decimal"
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
                        bind:value={belowPct}
                        aria-invalid={refusalField === `${idPrefix}-below` ? "true" : "false"}
                        class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-color)]={refusalField === `${idPrefix}-below`}
                    />
                {:else if field.suffix === "above"}
                    <input
                        id={`${idPrefix}-above`}
                        type="text"
                        inputmode="decimal"
                        bind:value={abovePct}
                        aria-invalid={refusalField === `${idPrefix}-above` ? "true" : "false"}
                        class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-color)]={refusalField === `${idPrefix}-above`}
                    />
                {:else}
                    <input
                        id={`${idPrefix}-stop`}
                        type="text"
                        inputmode="decimal"
                        bind:value={stopPct}
                        aria-invalid={refusalField === `${idPrefix}-stop` ? "true" : "false"}
                        class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-color)]={refusalField === `${idPrefix}-stop`}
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
                bind:value={levelCountRaw}
                aria-invalid={refusalField === `${idPrefix}-levels` ? "true" : "false"}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-levels`}
            />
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
                bind:value={quoteBudget}
                aria-invalid={refusalField === `${idPrefix}-budget` ? "true" : "false"}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-budget`}
            />
        </label>

        <label class="flex flex-col gap-1 text-sm" for={`${idPrefix}-leverage`}>
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.leverage")}</span>
            <input
                id={`${idPrefix}-leverage`}
                type="text"
                inputmode="numeric"
                value={leverageRaw}
                oninput={(event) => (leverageTyped = event.currentTarget.value)}
                aria-invalid={refusalField === `${idPrefix}-leverage` || !leverageValid ? "true" : "false"}
                class="w-full min-w-0 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-leverage` || !leverageValid}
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
            class="text-xs text-[var(--warning-color)]"
            role="status"
            data-testid="grid-step-rounding-notice"
        >
            {t("settings.automation.grid.stepRoundingNotice", {
                lower: preview.effectiveLower.toFixed(),
                upper: preview.effectiveUpper.toFixed(),
            })}
        </p>
    {/if}

    {#if preview.ok && preview.spacingBelowFee && preview.narrowestSpacingPct && preview.minViableSpacingPct}
        <p
            class="text-xs text-[var(--warning-color)] rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-2"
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
                    class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--danger-color)] hover:bg-[var(--bg-tertiary)] transition-colors"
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
                                bind:value={triggerRow.value}
                                aria-invalid={refusalField === `${idPrefix}-trigger-value` ? "true" : "false"}
                                class="w-28 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-trigger-value`}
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
                data-testid="grid-open-on-start"
            />
            {t("settings.automation.grid.openOnStart")}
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
                        bind:value={trailMaxShiftsRaw}
                        data-testid="grid-trail-max"
                        aria-invalid={refusalField === `${idPrefix}-trail-max` || !trailMaxShiftsValid ? "true" : "false"}
                        class="w-24 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-color)]={refusalField === `${idPrefix}-trail-max` || !trailMaxShiftsValid}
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
                        bind:value={trailLimitRaw}
                        data-testid="grid-trail-limit"
                        aria-invalid={refusalField === `${idPrefix}-trail-limit` ? "true" : "false"}
                        class="w-32 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1.5 text-[var(--text-primary)]"
                        class:border-[var(--danger-color)]={refusalField === `${idPrefix}-trail-limit`}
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
                            lower: trailReach.lower.toSignificantDigits(8).toString(),
                            upper: trailReach.upper.toSignificantDigits(8).toString(),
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
                    class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-1 text-xs text-[var(--danger-color)] hover:bg-[var(--bg-tertiary)] transition-colors"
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
                                bind:value={trendRow.value}
                                aria-invalid={refusalField === `${idPrefix}-trend-value` ? "true" : "false"}
                                class="w-28 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-trend-value`}
                            />
                        </label>
                    </div>
                {/if}
                <p class="text-xs text-[var(--text-secondary)]">{conditionSentence(trendRow)}</p>
            </div>
        {/if}
    </fieldset>

    <!-- Mandatory Stop-Out Rules -->
    <fieldset class="editor-fieldset" id={`${idPrefix}-stopout`}>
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
                                bind:value={row.value}
                                aria-invalid={refusalField === `${idPrefix}-stopout-${idx}-value` ? "true" : "false"}
                                class="w-28 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-[var(--text-primary)]"
                                class:border-[var(--danger-color)]={refusalField === `${idPrefix}-stopout-${idx}-value`}
                            />
                        </label>
                    {/if}
                    <button
                        type="button"
                        class="rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] px-2 py-1 text-xs text-[var(--danger-color)] hover:bg-[var(--bg-tertiary)] transition-colors"
                        onclick={() => removeStopOutRow(idx)}
                    >
                        {t("settings.automation.grid.stopOutRemove")}
                    </button>
                </div>
                <p class="text-xs text-[var(--text-secondary)]">{conditionSentence(row)}</p>
            </div>
        {/each}
    </fieldset>

    {#if preview.ok}
        <div
            class="flex flex-col gap-1 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] p-3 text-xs"
            data-testid="grid-prestart-summary"
        >
            <span class="font-semibold text-[var(--text-primary)]">
                {t("settings.automation.grid.prestartTitle")}
            </span>
            <p class="text-[var(--text-secondary)]" data-testid="grid-estimated-budget">
                {t("settings.automation.grid.estimatedBudget", {
                    reserve: formatDec(preview.exposure.reserveWithFees),
                    notional: formatDec(preview.exposure.notional),
                    openFees: formatDec(preview.exposure.openFees),
                    roundTripFees: formatDec(preview.exposure.roundTripFees),
                })}
            </p>
            {#if side === "neutral"}
                <p class="text-[var(--text-secondary)]" data-testid="grid-buffer-line">
                    {#if bufferPrice !== null}
                        {t("settings.automation.grid.bufferLine", { price: bufferPrice.toFixed() })}
                    {/if}
                </p>
                <ul class="list-disc pl-4 text-[var(--text-secondary)]" data-testid="grid-worst-case-directions">
                    {#each preview.directions as dir (dir.direction)}
                        <li data-testid={`grid-worst-case-${dir.direction}`}>
                            {#if dir.levels === 0}
                                {t(dir.direction === "long" ? "settings.automation.grid.worstCaseNoLevelsLong" : "settings.automation.grid.worstCaseNoLevelsShort")}
                            {:else if dir.worstCase && dir.stopOutPrice}
                                {t(dir.direction === "long" ? "settings.automation.grid.worstCaseLong" : "settings.automation.grid.worstCaseShort", {
                                    count: dir.levels,
                                    stopPrice: dir.stopOutPrice.toFixed(),
                                    loss: formatDec(dir.worstCase.loss),
                                })}
                            {:else}
                                {t(dir.direction === "long" ? "settings.automation.grid.worstCaseNoStopLong" : "settings.automation.grid.worstCaseNoStopShort")}
                            {/if}
                        </li>
                    {/each}
                </ul>
            {/if}
            <p class="text-[var(--text-secondary)]" data-testid="grid-worst-case">
                {#if preview.worstCase && preview.stopOutPrice}
                    {#if preview.worstCaseSharePct !== null}
                        {t("settings.automation.grid.worstCaseWithShare", {
                            stopPrice: preview.stopOutPrice.toFixed(),
                            loss: formatDec(preview.worstCase.loss),
                            share: formatDec(preview.worstCaseSharePct),
                        })}
                    {:else}
                        {t("settings.automation.grid.worstCaseNoShare", {
                            stopPrice: preview.stopOutPrice.toFixed(),
                            loss: formatDec(preview.worstCase.loss),
                        })}
                    {/if}
                {:else}
                    {t("settings.automation.grid.worstCaseNonPrice")}
                {/if}
                {#if rangeMode === "relative"}
                    {t("settings.automation.grid.worstCaseEstimate")}
                {/if}
            </p>
            {#if openOnStart && side !== "neutral"}
                <p class="text-[var(--warning-color)]" data-testid="grid-immediate-entry">
                    {#if preview.immediateEntry === null}
                        {t("settings.automation.grid.immediateEntryUnpriced")}
                    {:else if preview.immediateEntry.levels === 0}
                        {t("settings.automation.grid.immediateEntryNone")}
                    {:else}
                        {t("settings.automation.grid.immediateEntry", {
                            count: preview.immediateEntry.levels,
                            notional: formatDec(preview.immediateEntry.notional),
                            fee: formatDec(preview.immediateEntry.fee),
                        })}
                    {/if}
                    {#if preview.immediateEntry !== null && preview.immediateEntry.levels > 0}
                        {t("settings.automation.grid.immediateEntryEstimate")}
                    {/if}
                </p>
            {/if}
            {#if side === "neutral"}
                {#each preview.directions as dir (dir.direction)}
                    {#if dir.liquidation}
                        {@render liquidationBlock(dir.liquidation, dir.stopOutPrice)}
                    {/if}
                {/each}
            {:else if preview.liquidation}
                {@render liquidationBlock(preview.liquidation, preview.stopOutPrice)}
            {/if}
            {#if liquidationGate?.verdict === "refused"}
                <!-- FEAT-0874 — the runtime refuses this start; say so before it is tried. -->
                <div
                    class="flex flex-col gap-1 text-[var(--danger-color)]"
                    role="alert"
                    data-testid="grid-liquidation-gate"
                >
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
        <GridBacktestPanel outcome={backtestOutcome} busy={backtestBusy} onrun={runBacktest} {t} />
    {/if}

    {#snippet liquidationBlock(liq: GridLiquidationPreview, stopPrice: Decimal | null)}
        {#if liq.direction === "long" && side === "neutral"}
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.directionLong")}</span>
        {:else if side === "neutral"}
            <span class="text-[var(--text-secondary)]">{t("settings.automation.grid.directionShort")}</span>
        {/if}
        <p class="text-[var(--text-secondary)]" data-testid="grid-liquidation">
            {#if liq.price}
                {t("settings.automation.grid.liquidationEstimate", {
                    leverage: liq.leverage.toFixed(),
                    price: liq.price.toSignificantDigits(8).toFixed(),
                    filled: liq.filledLevels,
                    total: liq.totalLevels,
                })}
            {:else}
                {t("settings.automation.grid.liquidationNone", {
                    leverage: liq.leverage.toFixed(),
                })}
            {/if}
            {#if !liq.maintenanceKnown}
                {t("settings.automation.grid.liquidationMaintenanceUnknown")}
            {/if}
        </p>
        {#if liq.insideRange || liq.beforeStopOut || liq.aboveMaxLeverage}
            <ul
                class="list-disc pl-4 text-[var(--danger-color)]"
                role="alert"
                data-testid="grid-liquidation-warning"
            >
                {#if liq.insideRange}
                    <li>{t("settings.automation.grid.liquidationInsideRange")}</li>
                {/if}
                {#if liq.beforeStopOut && stopPrice}
                    <li>
                        {t("settings.automation.grid.liquidationBeforeStop", {
                            stopPrice: stopPrice.toFixed(),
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
        <h5 id={`${idPrefix}-start-confirm-title`}>
            {t(triggerRow !== null ? "settings.automation.grid.armConfirmTitle" : "settings.automation.grid.startConfirmTitle")}
        </h5>
        <p>{t("settings.automation.grid.trendFilterHint")}</p>
        <p>{t("settings.automation.grid.stopOutHint")}</p>
        {#if liquidationRisks.length > 0}
            <!-- FEAT-0874 — a liquidation nothing can check is accepted by name. -->
            <div class="text-sm text-[var(--warning-color)]" data-testid="grid-liquidation-risk">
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
                class="text-sm text-[var(--danger-color)]"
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
            class="text-sm text-[var(--danger-color)]"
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
                class="rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors disabled:opacity-50"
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
        font-size: 0.68rem;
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

    .start-dialog h5 {
        margin: 0 0 var(--space-3);
        font-size: 0.9rem;
        font-weight: 650;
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
