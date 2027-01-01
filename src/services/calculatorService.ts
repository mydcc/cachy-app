/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { groupThousands } from "../lib/i18n/formatDecimal";
import Decimal from "decimal.js";
import { parseDecimal, formatDynamicDecimal } from "../utils/utils";
import { CONSTANTS } from "../lib/constants";
import { resolveFeeFallback } from "../lib/fees/feeProvenance";
import type {
  TradeValues,
  IndividualTpResult,
  BaseMetrics,
  TotalMetrics,
} from "../stores/types";
import { tradeState, type TradeStateSnapshot } from "../stores/trade.svelte";
import {
  resultsState,
  type ResultsState,
} from "../stores/results.svelte";
import { marketState } from "../stores/market.svelte";
import { settingsState } from "../stores/settings.svelte";
import { normalizeSymbol } from "../utils/symbolUtils";
import { trackCustomEvent } from "./trackingService";
import { get } from "svelte/store";
import { _ } from "../locales/i18n";
import { isTradeDirection } from "../lib/tradeDirection";

// Define interfaces for dependencies to improve testability
interface Calculator {
  calculateBaseMetrics: (
    values: TradeValues,
    tradeType: string,
  ) => BaseMetrics | null;
  deriveMoneyMetrics: (
    positionSize: Decimal,
    values: Pick<
      TradeValues,
      "entryPrice" | "stopLossPrice" | "leverage" | "fees" | "entryFees" | "exitFees"
    >,
    riskAmount: Decimal,
  ) => { requiredMargin: Decimal; netLoss: Decimal; entryFee: Decimal };
  calculateIndividualTp: (
    price: Decimal,
    percent: Decimal,
    baseMetrics: BaseMetrics,
    values: TradeValues,
    index: number,
    tradeType?: string,
  ) => IndividualTpResult;
  calculateTotalMetrics: (
    targets: Array<{ price: Decimal; percent: Decimal }>,
    baseMetrics: BaseMetrics,
    values: TradeValues,
    tradeType: string,
  ) => TotalMetrics;
}

interface UiManager {
  showError: (message: string) => void;
  hideError: () => void;
}

/**
 * BUG-0953 — the symbol's price step, or undefined while its metadata is
 * missing. Lives here because this service already owns the store imports
 * (the architecture ratchet counts every new service→store edge).
 */
export function bracketPricePrecision(symbol: string): number | undefined {
  const venue = settingsState.apiProvider || "bitunix";
  const meta = marketState.symbolMeta[normalizeSymbol(symbol, venue)];
  // BUG-0961: a venue switch leaves the previous venue's entry in place until
  // the new read lands. That step is not the active venue's, so a bracket
  // price must not be rounded with it — no orderable size is emitted until the
  // read lands (ADR-0035 rule 5), instead of sending a foreign precision.
  if (meta?.venue !== venue) return undefined;
  const raw = meta.quotePrecision;
  // A malformed value would throw inside decimal.js and surface as a generic
  // calculation error; treat it as missing and let the caller refuse.
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0
    ? raw
    : undefined;
}

export class CalculatorService {
  constructor(
    private calculator: Calculator,
    private uiManager: UiManager,
  ) { }

  /**
   * Main calculation and display method with robust error handling
   */
  public calculateAndDisplay(): void {
    try {
      /*
       * BUG-0651. `hideError` here and the `showError` that `clearResults`
       * performs for incomplete input are load-bearing as a pair: the shared
       * error surface is an `aria-live` region (components/shared/
       * ErrorMessage.svelte), and only because both happen in the same tick
       * does Svelte collapse them into one flush. If they end up separated —
       * an `await` between them, or a caller that hides and re-shows across a
       * tick — the region is emptied and refilled on every keystroke and the
       * guidance is re-announced each time. Keep them synchronous.
       */
      this.uiManager.hideError();
      resultsState.refused = false;
      // Access state directly
      const currentTradeState = tradeState;

      // We iterate on a fresh results object or update state directly?
      // The original code created a `newResults` object, validated against it, and then set the store.
      // We can replicate this pattern to avoid partial updates during calculation.
      const newResults: ResultsState = {
        positionSize: "-",
        requiredMargin: "-",
        netLoss: "-",
        entryFee: "-",
        liquidationPrice: "-",
        breakEvenPrice: "-",
        totalRR: "-",
        totalNetProfit: "-",
        totalPercentSold: "-",
        riskAmountCurrency: "-",
        totalFees: "-",
        maxPotentialProfit: "-",
        calculatedTpDetails: [],
        showTotalMetricsGroup: false,
        showAtrFormulaDisplay: false,
        atrFormulaText: "",
        isAtrSlInvalid: false,
        isMarginExceeded: false,
      };

      const validationResult = this.getAndValidateInputs(
        currentTradeState,
        newResults,
      );

      if (this.handleValidationResult(validationResult, newResults)) {
        return;
      }

      // If status is Valid, proceed with calculation
      if (
        validationResult.status === CONSTANTS.STATUS_VALID &&
        validationResult.data
      ) {
        const values = validationResult.data;
        this.performCalculation(currentTradeState, values, newResults);
      }
    } catch (error) {
      this.handleCalculationError(error);
    }
  }

  /** A refusal with its reason: what was calculated before is not shown again. */
  private refuse(message: string): void {
    resultsState.reset();
    resultsState.refused = true;
    this.uiManager.showError(message);
  }

  public clearResults(showGuidance = false): void {
    resultsState.reset();
    resultsState.refused = false;
    if (showGuidance) {
      this.uiManager.showError("dashboard.promptForData");
    } else {
      this.uiManager.hideError();
    }
  }

  private handleValidationResult(
    validationResult: { status: string; message?: string; fields?: string[] },
    newResults: ResultsState,
  ): boolean {
    if (newResults.isAtrSlInvalid) {
      // Here we just update the specific fields in the state
      resultsState.update({
        positionSize: "-",
        requiredMargin: "-",
        netLoss: "-",
        entryFee: "-",
        liquidationPrice: "-",
        breakEvenPrice: "-",
        totalRR: "-",
        totalNetProfit: "-",
        totalPercentSold: "-",
        riskAmountCurrency: "-",
        totalFees: "-",
        maxPotentialProfit: "-",
        calculatedTpDetails: [],
        /// Keep only these:
        showAtrFormulaDisplay: newResults.showAtrFormulaDisplay,
        atrFormulaText: newResults.atrFormulaText,
        isAtrSlInvalid: true,
      });
      // BUG-1021: earlier figures must not read as current. Not through
      // `refuse()`, which would drop the ATR formula kept above.
      resultsState.refused = true;
      return true; // Stop
    }

    if (validationResult.status === CONSTANTS.STATUS_INVALID) {
      trackCustomEvent("Calculation", "Error", validationResult.message);
      // BUG-0650 — clear first, then explain. In the other order `clearResults`
      // ends in `hideError()` and withdraws the message in the same synchronous
      // block, so the reason existed for less time than a frame and the trader
      // saw the figures disappear without being told why. Both effects are still
      // wanted; only their sequence was wrong.
      this.clearResults();
      resultsState.refused = true;
      this.uiManager.showError(validationResult.message || "");
      return true; // Stop
    }

    if (validationResult.status === CONSTANTS.STATUS_INCOMPLETE) {
      this.clearResults(true);
      return true; // Stop
    }

    return false; // Continue
  }

  private performCalculation(
    currentTradeState: TradeStateSnapshot,
    values: TradeValues,
    newResults: ResultsState,
  ) {
    let baseMetrics: BaseMetrics | null;

    if (currentTradeState.isRiskAmountLocked) {
      const riskAmount = parseDecimal(currentTradeState.riskAmount);
      if (riskAmount.gt(0) && values.accountSize.gt(0)) {
        // No store write-back: the stored amount is the source of truth in
        // this mode and the percentage is a lens over it (`lib/risk.ts`).
        // The local value below feeds the metrics; the display derives it.
        values.riskPercentage = riskAmount.div(values.accountSize).times(100);
      }
      baseMetrics = this.calculator.calculateBaseMetrics(
        values,
        currentTradeState.tradeType,
      );
    } else if (
      currentTradeState.isPositionSizeLocked &&
      currentTradeState.lockedPositionSize &&
      currentTradeState.lockedPositionSize.gt(0)
    ) {
      const riskPerUnit = values.entryPrice.minus(values.stopLossPrice).abs();
      if (riskPerUnit.lte(0)) {
        const $t = get(_);
        this.uiManager.showError(
          $t("calculator.errors.slDistance"),
        );
        this.clearResults();
        return;
      }
      const riskAmount = riskPerUnit.times(
        currentTradeState.lockedPositionSize,
      );
      // No store write-back: in this mode both risk fields are a lens over
      // the locked size (`lib/risk.ts`). The local values below feed the
      // metrics; the display derives them.
      values.riskPercentage = values.accountSize.isZero()
        ? new Decimal(0)
        : riskAmount.div(values.accountSize).times(100);

      baseMetrics = this.calculator.calculateBaseMetrics(
        values,
        currentTradeState.tradeType,
      );
      if (baseMetrics)
        baseMetrics.positionSize = currentTradeState.lockedPositionSize;
    } else {
      baseMetrics = this.calculator.calculateBaseMetrics(
        values,
        currentTradeState.tradeType,
      );
      // No store write-back: the stored percentage is the source of truth in
      // this mode and the amount is a lens over it (`lib/risk.ts`). The risk
      // amount the metrics carry already reflects the inputs.
    }

    if (!baseMetrics || baseMetrics.positionSize.lte(0)) {
      this.clearResults();
      if (currentTradeState.isPositionSizeLocked) {
        tradeState.isPositionSizeLocked = false;
      }
      return;
    }

    const venue = settingsState.apiProvider || "bitunix";
    // Venue-normalized key only — BUG-0501. Metadata is addressed by the symbol
    // key rather than by the raw user string, so a mismatch surfaces as missing
    // metadata rather than as silently wrong rounding. BUG-0599 then removed the
    // reason the venue argument existed: there is no longer a Bitget-shaped key
    // that a Bitunix-shaped lookup could miss, so this is now simply the
    // canonical key for either provider.
    const rawSymbol = currentTradeState.symbol || "";
    const meta = marketState.symbolMeta[normalizeSymbol(rawSymbol, venue)];
    // BUG-0501: metadata is a precondition, not an optimisation. Without it
    // no rounding, no volume check and no leverage check can run — so no
    // orderable size is emitted, and the reason is surfaced instead of a
    // number that skipped its guards.
    if (!meta || meta.basePrecision === undefined) {
        const $t = get(_);
        this.refuse($t("calculator.errors.noSymbolMeta", { values: { symbol: rawSymbol } }));
        return;
    }
    const unroundedSize = baseMetrics.positionSize;
    {
      const rounded = baseMetrics.positionSize.toDecimalPlaces(
        meta.basePrecision,
        Decimal.ROUND_DOWN,
      );
      if (!rounded.equals(baseMetrics.positionSize)) {
        // Required margin, net loss and entry fee scale with position size —
        // re-derive them from what will actually be ordered (BUG-0252),
        // instead of leaving them reflecting the pre-rounding size.
        const refreshed = this.calculator.deriveMoneyMetrics(
          rounded,
          values,
          baseMetrics.riskAmount,
        );
        baseMetrics.requiredMargin = refreshed.requiredMargin;
        baseMetrics.netLoss = refreshed.netLoss;
        baseMetrics.entryFee = refreshed.entryFee;
      }
      baseMetrics.positionSize = rounded;
    }

    // The rounded size is what will actually be ordered, so the venue's
    // volume and leverage bounds are enforced against it here — refusing
    // with the figures reset, never clamping silently (BUG-0501).
    {
        const $t = get(_);
        if (meta.minTradeVolume !== undefined && meta.minTradeVolume !== null &&
            baseMetrics.positionSize.lt(meta.minTradeVolume)) {
            const size = groupThousands(baseMetrics.positionSize.toString());
            const minimum = groupThousands(meta.minTradeVolume.toString());
            // The size grows in proportion to the risk, so this is the risk
            // that reaches the minimum. Rounded up: rounding down would refuse again.
            const needed = (risk: Decimal) =>
                groupThousands(risk.times(meta.minTradeVolume!).div(unroundedSize).toSignificantDigits(3, Decimal.ROUND_UP).toFixed());
            // An amount of 0 drove nothing: the percentage sized this.
            if (currentTradeState.isRiskAmountLocked && parseDecimal(currentTradeState.riskAmount).gt(0)) {
                this.refuse($t("calculator.errors.sizeBelowMinimumAmount", {
                    values: { size, minimum, needed: needed(parseDecimal(currentTradeState.riskAmount)) },
                }));
            } else if (currentTradeState.isPositionSizeLocked) {
                this.refuse($t("calculator.errors.sizeBelowMinimumLocked", { values: { size, minimum } }));
            } else {
                this.refuse($t("calculator.errors.sizeBelowMinimum", {
                    values: { size, minimum, needed: needed(values.riskPercentage) },
                }));
            }
            return;
        }
        if (meta.maxMarketOrderVolume !== undefined && meta.maxMarketOrderVolume !== null &&
            baseMetrics.positionSize.gt(meta.maxMarketOrderVolume)) {
            this.refuse($t("calculator.errors.sizeAboveMaximum", {
                values: { size: groupThousands(baseMetrics.positionSize.toString()), maximum: groupThousands(meta.maxMarketOrderVolume.toString()) },
            }));
            return;
        }
        if (meta.maxLeverage !== undefined && values.leverage.gt(meta.maxLeverage)) {
            this.refuse($t("calculator.errors.leverageAboveMaximum", {
                values: { leverage: values.leverage.toString(), maximum: String(meta.maxLeverage) },
            }));
            return;
        }
    }

    // --- Fill Results ---
    newResults.positionSize = formatDynamicDecimal(baseMetrics.positionSize, meta?.basePrecision ?? 4);
    newResults.requiredMargin = formatDynamicDecimal(
      baseMetrics.requiredMargin,
      2,
    );

    // Check if required margin exceeds account size
    if (
      values.accountSize.gt(0) &&
      baseMetrics.requiredMargin.gt(values.accountSize)
    ) {
      newResults.isMarginExceeded = true;
    } else {
      newResults.isMarginExceeded = false;
    }

    newResults.netLoss = `-${formatDynamicDecimal(baseMetrics.netLoss, 2)}`;
    newResults.liquidationPrice = values.leverage.gt(1)
      ? formatDynamicDecimal(baseMetrics.liquidationPrice)
      : "N/A";
    newResults.breakEvenPrice = baseMetrics.breakEvenPrice.isFinite()
      ? formatDynamicDecimal(baseMetrics.breakEvenPrice)
      : "N/A";
    newResults.entryFee = formatDynamicDecimal(baseMetrics.entryFee, 4);

    // --- TP Details ---
    const calculatedTpDetails: IndividualTpResult[] = [];
    values.targets.forEach((tp, index: number) => {
      if (tp.price.gt(0) && tp.percent.gt(0)) {
        const details = this.calculator.calculateIndividualTp(
          tp.price,
          tp.percent,
          baseMetrics!, // asserted non-null
          values,
          index,
          currentTradeState.tradeType,
        );
        if (
          (currentTradeState.tradeType === "long" &&
            tp.price.gt(values.entryPrice)) ||
          (currentTradeState.tradeType === "short" &&
            tp.price.lt(values.entryPrice))
        ) {
          calculatedTpDetails.push(details);
        }
      }
    });
    // @ts-expect-error - type matching between old and new might need casting
    newResults.calculatedTpDetails = calculatedTpDetails;

    // --- Total Metrics ---
    const totalMetrics = this.calculator.calculateTotalMetrics(
      values.targets,
      baseMetrics,
      values,
      currentTradeState.tradeType,
    );
    if (values.totalPercentSold.gt(0)) {
      newResults.totalRR = formatDynamicDecimal(totalMetrics.totalRR, 2);
      newResults.totalNetProfit = `+${formatDynamicDecimal(
        totalMetrics.totalNetProfit,
        2,
      )}`;
      newResults.totalPercentSold = `${values.totalPercentSold.toDecimalPlaces(2).toString()}%`;
      newResults.riskAmountCurrency = `-${formatDynamicDecimal(
        totalMetrics.riskAmount,
        2,
      )}`;
      newResults.totalFees = formatDynamicDecimal(totalMetrics.totalFees, 2);
      newResults.maxPotentialProfit = `+${formatDynamicDecimal(
        totalMetrics.maxPotentialProfit,
        2,
      )}`;
      newResults.showTotalMetricsGroup = true;
    } else {
      newResults.showTotalMetricsGroup = false;
    }

    // --- Final Store Update ---
    resultsState.set(newResults);

    // Note: Event tracking moved to explicit user actions (e.g., addTrade)
    // to prevent hundreds of redundant events from reactive calculations
    const newStopLoss = new Decimal(values.stopLossPrice).toString();
    const storedSL = parseDecimal(currentTradeState.stopLossPrice);
    const stopLossChange = storedSL.minus(values.stopLossPrice).abs();

    const currentTradeData = {
      ...values,
      ...baseMetrics!,
      ...totalMetrics,
      tradeType: currentTradeState.tradeType,
      // `as const`: without it the literal widens to `string`, which the
      // `JournalStatus` union on `CurrentTradeData.status` rejects.
      status: "Open" as const,
      calculatedTpDetails,
    };

    // The form must hold exactly what was calculated: the staleness gate
    // compares the two and would otherwise refuse every submit (BUG-0953).
    let targetsChanged = false;
    const targets = currentTradeState.targets.map((leg, i) => {
      const price = values.targets[i]?.price;
      if (!price?.gt(0) || price.eq(parseDecimal(leg.price))) return leg;
      targetsChanged = true;
      return { ...leg, price: price.toString() };
    });

    if (stopLossChange.gt(0) || targetsChanged) {
      tradeState.update((s) => ({
        ...s,
        currentTradeData,
        ...(stopLossChange.gt(0) ? { stopLossPrice: newStopLoss } : {}),
        ...(targetsChanged ? { targets } : {}),
      }));
    } else {
      tradeState.currentTradeData = currentTradeData;
    }
  }

  /**
   * BUG-0953 — Bitunix takes a bracket price only to the symbol's decimal
   * precision (`quotePrecision`). The captured `10002` is consistent with a
   * finer price, not proof of the cause. Rounded before sizing, so size,
   * display, order gate and wire carry one number — including a manual stop
   * and user-entered TP legs. Rounded towards the entry, so the sent stop is
   * never farther from entry than the ATR stop and a locked position size
   * cannot derive a larger risk.
   */
  private roundBracketPrices(
    values: TradeValues,
    state: TradeStateSnapshot,
    precision: number,
  ): { changed: boolean; zeroedTarget: number | null } {
    const long = state.tradeType === CONSTANTS.TRADE_TYPE_LONG;
    const round = (price: Decimal, up: boolean) =>
      price.gt(0)
        ? price.toDecimalPlaces(precision, up ? Decimal.ROUND_UP : Decimal.ROUND_DOWN)
        : price;

    const stop = round(values.stopLossPrice, long);
    let changed = !stop.eq(values.stopLossPrice);
    let zeroedTarget: number | null = null;
    values.targets = values.targets.map((tp, index) => {
      if (!tp.price.gt(0)) return tp;
      const rounded = round(tp.price, !long);
      if (rounded.isZero()) zeroedTarget = index;
      if (!rounded.eq(tp.price)) changed = true;
      return { ...tp, price: rounded };
    });
    values.stopLossPrice = stop;
    return { changed, zeroedTarget };
  }

  private handleCalculationError(error: unknown): void {
    console.error("Calculation Error:", error);
    const $t = get(_);
    this.refuse($t("calculator.errors.generic"));
  }

  private getAndValidateInputs(
    currentTradeState: TradeStateSnapshot,
    newResults: ResultsState,
  ): {
    status: string;
    message?: string;
    fields?: string[];
    data?: TradeValues;
  } {
    if (!isTradeDirection(currentTradeState.tradeType)) {
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: get(_)("calculator.errors.unknownTradeType"),
        fields: ["tradeType"],
      };
    }

    const values: TradeValues = {
      accountSize: parseDecimal(currentTradeState.accountSize),
      riskPercentage: parseDecimal(currentTradeState.riskPercentage),
      entryPrice: parseDecimal(currentTradeState.entryPrice),
      leverage: parseDecimal(
        currentTradeState.leverage || CONSTANTS.DEFAULT_LEVERAGE,
      ),
      // BUG-0379: when the user has not overridden the flat rate, prefer the
      // account's broker-derived taker rate over the global constant. The
      // per-leg `entryFees`/`exitFees` below still take precedence inside the
      // calculator; this only hardens the flat fallback.
      fees: resolveFeeFallback(
        currentTradeState.fees,
        currentTradeState.remoteTakerFee,
      ),
      // FEAT-0253: the per-leg rates, resolved upstream in `GeneralInputs`
      // (which knows the entry order type and the declared exit assumption).
      // Passed straight through — `undefined` falls back to the flat `fees`
      // inside the calculator, so nothing that predates the split shifts.
      entryFees: currentTradeState.entryFees,
      exitFees: currentTradeState.exitFees,
      symbol: currentTradeState.symbol || "",
      useAtrSl: currentTradeState.useAtrSl,
      atrValue: parseDecimal(currentTradeState.atrValue),
      atrMultiplier: parseDecimal(
        currentTradeState.atrMultiplier ||
        CONSTANTS.DEFAULT_ATR_MULTIPLIER,
      ),
      stopLossPrice: parseDecimal(currentTradeState.stopLossPrice),
      targets: currentTradeState.targets.map((t) => ({
        price: parseDecimal(t.price),
        percent: parseDecimal(t.percent),
        isLocked: t.isLocked,
      })),
      totalPercentSold: new Decimal(0),
    };

    const requiredFieldMap: { [key: string]: Decimal } = {
      accountSize: values.accountSize,
      riskPercentage: values.riskPercentage,
      entryPrice: values.entryPrice,
    };

    if (values.useAtrSl) {
      requiredFieldMap.atrValue = values.atrValue;
      requiredFieldMap.atrMultiplier = values.atrMultiplier;
    } else {
      requiredFieldMap.stopLossPrice = values.stopLossPrice;
    }

    const emptyFields = Object.keys(requiredFieldMap).filter((field) =>
      requiredFieldMap[field].isZero(),
    );

    if (emptyFields.length > 0) {
      return { status: CONSTANTS.STATUS_INCOMPLETE };
    }

    const $t = get(_);
    const precision = bracketPricePrecision(currentTradeState.symbol || "");
    if (precision === undefined) {
      // Fail closed: without the venue's price step neither the stop nor the
      // targets can be rounded, and the venue rejects a finer price.
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: $t("calculator.errors.pricePrecisionMissing", {
          values: { symbol: currentTradeState.symbol || "" },
        }),
        fields: ["symbol"],
      };
    }

    if (
      currentTradeState.entryOrderType !== "market" &&
      values.entryPrice.gt(0) &&
      values.entryPrice.decimalPlaces() > precision
    ) {
      // Never move a limit/trigger price silently: that changes the fill
      // probability. Refuse and let the trader round it.
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: $t("calculator.errors.entryPricePrecision", {
          values: {
            price: values.entryPrice.toString(),
            decimals: precision,
          },
        }),
        fields: ["entryPrice"],
      };
    }

    if (!values.useAtrSl) {
      newResults.showAtrFormulaDisplay = false;
      newResults.atrFormulaText = "";
    } else if (
      values.entryPrice.gt(0) &&
      values.atrValue.gt(0) &&
      values.atrMultiplier.gt(0)
    ) {
      values.stopLossPrice =
        currentTradeState.tradeType === CONSTANTS.TRADE_TYPE_LONG
          ? values.entryPrice.minus(values.atrValue.times(values.atrMultiplier))
          : values.entryPrice.plus(values.atrValue.times(values.atrMultiplier));

      newResults.showAtrFormulaDisplay = true;
    } else if (values.atrValue.gt(0) && values.atrMultiplier.gt(0)) {
      return { status: CONSTANTS.STATUS_INCOMPLETE };
    }

    const rounding = this.roundBracketPrices(values, currentTradeState, precision);
    if (rounding.zeroedTarget !== null) {
      // Writing 0 would leave the gate with a "missing" leg forever; writing
      // the old price would send something below the smallest tick. Refuse.
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: $t("calculator.errors.targetBelowTick", {
          values: {
            price: currentTradeState.targets[rounding.zeroedTarget]?.price ?? "",
          },
        }),
        fields: ["targets"],
      };
    }
    // Built after rounding, so the formula states the stop that is sent. The
    // operands are shown at four decimals, so the equation is approximate
    // whenever rounding moved the stop.
    if (newResults.showAtrFormulaDisplay) {
      const operator =
        currentTradeState.tradeType === CONSTANTS.TRADE_TYPE_LONG ? "-" : "+";
      newResults.atrFormulaText = `SL = ${formatDynamicDecimal(
        values.entryPrice,
        4,
      )} ${operator} (${formatDynamicDecimal(
        values.atrValue,
        4,
      )} × ${formatDynamicDecimal(
        values.atrMultiplier,
        2,
      )}) ${rounding.changed ? "≈" : "="} ${formatDynamicDecimal(values.stopLossPrice, 4)}`;
    }

    newResults.isAtrSlInvalid = values.useAtrSl && values.stopLossPrice.lte(0);

    if (values.stopLossPrice.lte(0) && !newResults.isAtrSlInvalid) {
      return { status: CONSTANTS.STATUS_INCOMPLETE };
    }

    if (
      currentTradeState.tradeType === CONSTANTS.TRADE_TYPE_LONG &&
      values.entryPrice.lte(values.stopLossPrice)
    ) {
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: $t("calculator.errors.slBelowEntry"),
        fields: ["stopLossPrice", "entryPrice"],
      };
    }
    if (
      currentTradeState.tradeType === CONSTANTS.TRADE_TYPE_SHORT &&
      values.entryPrice.gte(values.stopLossPrice)
    ) {
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: $t("calculator.errors.slAboveEntry"),
        fields: ["stopLossPrice", "entryPrice"],
      };
    }

    // Validate Targets
    for (const tp of values.targets) {
      if (tp.price.gt(0)) {
        if (currentTradeState.tradeType === CONSTANTS.TRADE_TYPE_LONG) {
          if (tp.price.lte(values.stopLossPrice))
            return {
              status: CONSTANTS.STATUS_INVALID,
              message: $t("calculator.errors.tpBelowSl", { values: { price: groupThousands(tp.price.toFixed(4)) } }),
              fields: ["targets"],
            };
          if (tp.price.lte(values.entryPrice))
            return {
              status: CONSTANTS.STATUS_INVALID,
              message: $t("calculator.errors.tpAboveEntry", { values: { price: groupThousands(tp.price.toFixed(4)) } }),
              fields: ["targets"],
            };
        } else {
          if (tp.price.gte(values.stopLossPrice))
            return {
              status: CONSTANTS.STATUS_INVALID,
              message: $t("calculator.errors.tpAboveSl", { values: { price: groupThousands(tp.price.toFixed(4)) } }),
              fields: ["targets"],
            };
          if (tp.price.gte(values.entryPrice))
            return {
              status: CONSTANTS.STATUS_INVALID,
              message: $t("calculator.errors.tpBelowEntry", { values: { price: groupThousands(tp.price.toFixed(4)) } }),
              fields: ["targets"],
            };
        }
      }
    }

    values.totalPercentSold = values.targets.reduce(
      (sum: Decimal, t) => sum.plus(t.percent),
      new Decimal(0),
    );
    if (values.totalPercentSold.gt(100)) {
      return {
        status: CONSTANTS.STATUS_INVALID,
        message: $t("calculator.errors.totalPercentExceeded", { values: { percent: values.totalPercentSold.toDecimalPlaces(2).toString() } }),
        fields: [],
      };
    }

    return { status: CONSTANTS.STATUS_VALID, data: values };
  }
}
