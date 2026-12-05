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

/**
 * FEAT-0819 stage 5 + FEAT-0820 — pure Decimal preview, ATR spacing suggestion,
 * and chart level derivation for grid bots.
 *
 * Pure functions over `Decimal` and rule/candle types; imports zero stores and
 * zero services so both editor surfaces and chart views share one exact model.
 */

import { Decimal } from "decimal.js";

import {
  gridBufferLine,
  gridLineAt,
  gridExposure,
  gridLines,
  gridSlots,
  gridWorstCase,
  minimumViableSpacing,
  narrowestSpacing,
  type GridExposure,
  type GridLadderRefusal,
  type GridSlot,
  type GridWorstCase,
} from "./gridLadder";
import { computeIndicatorSeries } from "../rules/indicatorSeries";
import {
  gridPathLiquidation,
  tierForNotional,
  type GridPathLiquidation,
} from "./gridLiquidation";
import type { PositionTier } from "../../stores/market/types";
import type {
  Condition,
  EvaluationCandle,
  GridDirection,
  GridDocument,
  GridSide,
  GridSpacing,
  TimeframeString,
} from "../rules/types";

export const MIN_GRID_LEVEL_COUNT = 2;
export const MAX_GRID_LEVEL_COUNT = 100;
export const DEFAULT_GRID_ATR_PERIOD = 14;

export interface ParsedGridClientId {
  gridId: string;
  slotIndex: number;
  leg: "open" | "close";
}

// FEAT-0872: a short grid trailing down places slots below index 0.
const GRID_CLIENT_ID_RE = /^grid:(.+):s(-?\d+):(open|close)(?::c\d+)?$/;

/**
 * Parse deterministic `grid:<gridId>:s<slotIndex>:(open|close)` client IDs; a
 * live slot's later orders carry a `:c<n>` cycle suffix.
 */
export function parseGridOrderClientId(
  clientOrderId: string | undefined | null,
): ParsedGridClientId | null {
  if (typeof clientOrderId !== "string") return null;
  const match = GRID_CLIENT_ID_RE.exec(clientOrderId);
  if (!match) return null;
  const slotIndex = Number(match[2]); // audit: safe — regex-verified integer slot index, not a financial value
  if (!Number.isSafeInteger(slotIndex)) return null;
  return {
    gridId: match[1],
    slotIndex,
    leg: match[3] as "open" | "close",
  };
}

export interface GridPreviewInput {
  side: GridSide;
  lowerPrice: string;
  upperPrice: string;
  levelCount: number;
  spacing: GridSpacing;
  budgetAmount: string;
  stopOut: readonly Condition[];
  feeRate: Decimal;
  accountEquity: Decimal;
  priceStep?: Decimal;
  quantityStep?: Decimal;
  /** The live price, when known; prices the levels `open_on_start` takes at once. */
  referencePrice?: Decimal | null;
  /** FEAT-0867 — the leverage the grid's fills will be booked at. */
  leverage?: Decimal | null;
  /** FEAT-0867 — the venue's position tiers for the symbol, when loaded. */
  tiers?: readonly PositionTier[];
}

/**
 * FEAT-0870 — what `open_on_start` buys (long) or sells (short) when the run
 * starts: every level whose opening line is at or beyond the price on the
 * losing side. All of them fill on the first tick, at the taker fee.
 *
 * `notional` prices each level the way the paper book books it: a long grid's
 * buy at the live price (`min(limit, price)`), a short grid's sell at its own
 * line, which is the maker price a bot sell is booked at.
 */
export interface GridImmediateEntry {
  levels: number;
  quantity: Decimal;
  notional: Decimal;
  fee: Decimal;
}

export function gridImmediateEntry(
  slots: readonly GridSlot[],
  price: Decimal,
  feeRate: Decimal,
): GridImmediateEntry {
  // Each level by its own direction: a neutral grid's levels never lie on the
  // losing side of the price they split at, so it takes none (FEAT-0871).
  const taken = slots.filter((slot) =>
    slot.side === "long" ? slot.openPrice.gte(price) : slot.openPrice.lte(price),
  );
  const quantity = taken.reduce((sum, slot) => sum.plus(slot.quantity), new Decimal(0));
  const notional = taken.reduce(
    (sum, slot) => sum.plus(slot.quantity.times(slot.side === "long" ? price : slot.openPrice)),
    new Decimal(0),
  );
  return { levels: taken.length, quantity, notional, fee: notional.times(feeRate) };
}

/** FEAT-0867 — the venue liquidation estimate the editor shows before start. */
export interface GridLiquidationPreview extends GridPathLiquidation {
  /** The position this estimate is for. */
  direction: GridDirection;
  leverage: Decimal;
  /** Whether a venue tier supplied the maintenance rate; otherwise it is 0. */
  maintenanceKnown: boolean;
  /** The tier's highest leverage, when known. */
  maxLeverage: Decimal | null;
  /** The leverage is above what the venue allows for this size. */
  aboveMaxLeverage: boolean;
  totalLevels: number;
}

/**
 * FEAT-0871 — what one direction of the ladder risks: its levels, the stop on
 * its losing side, its worst case and its liquidation. A long or short grid
 * has one; a neutral grid one per direction, each its own position.
 */
export interface GridDirectionPreview {
  direction: GridDirection;
  levels: number;
  stopOutPrice: Decimal | null;
  worstCase: GridWorstCase | null;
  liquidation: GridLiquidationPreview | null;
}

export interface GridPreviewSuccess {
  ok: true;
  lines: Decimal[];
  slots: GridSlot[];
  /**
   * FEAT-0871 — a neutral grid's buffer line: the index of the line nearest
   * the live price, or the range's middle while there is none. The run fixes
   * it at the price it starts at. `null` for a long or short grid.
   */
  bufferLine: number | null;
  /** Every direction the ladder trades, long first. */
  directions: GridDirectionPreview[];
  effectiveLower: Decimal;
  effectiveUpper: Decimal;
  lowerMovedInward: boolean;
  upperMovedInward: boolean;
  narrowestSpacingPct: Decimal | null;
  minViableSpacingPct: Decimal | null;
  spacingBelowFee: boolean;
  exposure: GridExposure;
  /**
   * The stop the worst case is measured against. For a neutral grid, the stop
   * of the direction with the larger worst case (ADR-0027 point 14).
   */
  stopOutPrice: Decimal | null;
  /** For a neutral grid the larger of its two directions; `null` unless both are known. */
  worstCase: GridWorstCase | null;
  worstCaseSharePct: Decimal | null;
  /** What `open_on_start` would take at the live price; `null` without one. */
  immediateEntry: GridImmediateEntry | null;
  /** A long or short grid's liquidation; a neutral grid's are in `directions`. */
  liquidation: GridLiquidationPreview | null;
}

export type GridPreviewResult =
  | GridPreviewSuccess
  | { ok: false; reason: GridLadderRefusal };

function parsePositiveDecimal(raw: string): Decimal | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    const d = new Decimal(trimmed);
    return d.isFinite() && d.gt(0) ? d : null;
  } catch {
    return null;
  }
}

/**
 * FEAT-0851 — estimate a relative range at `reference`, the price the editor is
 * showing, for the editor's preview only. The run's own range is resolved by the
 * core from the last closed candle (ADR-0027 point 12), so the estimate can
 * differ from it by up to one bucket; this never reaches a ladder.
 *
 * Returns `null` while any input is missing or not positive.
 */
export function estimateRelativeRange(input: {
  side: GridSide;
  reference: string | null;
  belowPct: string;
  abovePct: string;
  stopPct: string;
}): { lower: Decimal; upper: Decimal; stop: Decimal; upperStop?: Decimal } | null {
  const reference = input.reference === null ? null : parsePositiveDecimal(input.reference);
  const below = parsePositiveDecimal(input.belowPct);
  const above = parsePositiveDecimal(input.abovePct);
  const stop = parsePositiveDecimal(input.stopPct);
  if (reference === null || below === null || above === null || stop === null) return null;
  const pct = (p: Decimal): Decimal => reference.times(p).div(100);
  return {
    lower: reference.minus(pct(below)),
    upper: reference.plus(pct(above)),
    // A neutral grid's `stop` is the one below, as the core resolves it.
    stop: input.side === "short" ? reference.plus(pct(stop)) : reference.minus(pct(stop)),
    ...(input.side === "neutral" ? { upperStop: reference.plus(pct(stop)) } : {}),
  };
}

/**
 * FEAT-0871 — the price stops of `conditions` split by the side they guard:
 * a stop the price reaches by falling (`lt`, `lte`, a cross below) guards the
 * long levels, one it reaches by rising guards the short levels. Of several,
 * the farthest, so a worst case is never understated. Groups are read like
 * `extractStopOutPrice` reads them.
 */
export function extractDirectionalStopPrices(
  conditions: readonly Condition[],
): { below: Decimal | null; above: Decimal | null } {
  let below: Decimal | null = null;
  let above: Decimal | null = null;
  const take = (falling: boolean, value: string): void => {
    const price = parsePositiveDecimal(value);
    if (price === null) return;
    if (falling) below = below === null || price.lt(below) ? price : below;
    else above = above === null || price.gt(above) ? price : above;
  };
  const visit = (cond: Condition): void => {
    if (cond.kind === "compare") {
      const falls = cond.op === "lt" || cond.op === "lte";
      const rises = cond.op === "gt" || cond.op === "gte";
      if (!falls && !rises) return;
      if (cond.left.kind === "price" && cond.right.kind === "constant") {
        take(falls, cond.right.value);
      } else if (cond.right.kind === "price" && cond.left.kind === "constant") {
        // `constant > price` is the price falling below it.
        take(rises, cond.left.value);
      }
      return;
    }
    if (cond.kind === "cross") {
      if (cond.direction === "any") return;
      if (cond.left.kind === "price" && cond.right.kind === "constant") {
        take(cond.direction === "below", cond.right.value);
      } else if (cond.right.kind === "price" && cond.left.kind === "constant") {
        take(cond.direction === "above", cond.left.value);
      }
      return;
    }
    if (cond.kind === "group") {
      for (const child of cond.of) visit(child);
    }
  };
  for (const c of conditions) visit(c);
  return { below, above };
}

/**
 * Extract a protective stop-out price threshold from `stop_out` conditions when
 * one is stated directly as a price comparison or cross against a constant.
 *
 * Returns `null` when all `stop_out` conditions are non-price conditions
 * (e.g. RSI, ADX, or account unrealized PnL), so the UI can state honestly
 * why a price-anchored worst-case loss requires a price stop-out.
 */
export function extractStopOutPrice(
  side: GridSide,
  conditions: readonly Condition[],
): Decimal | null {
  const candidates: Decimal[] = [];

  const visit = (cond: Condition): void => {
    if (cond.kind === "compare") {
      if (cond.left.kind === "price" && cond.right.kind === "constant") {
        const val = parsePositiveDecimal(cond.right.value);
        if (val !== null) candidates.push(val);
      } else if (cond.right.kind === "price" && cond.left.kind === "constant") {
        const val = parsePositiveDecimal(cond.left.value);
        if (val !== null) candidates.push(val);
      }
      return;
    }
    if (cond.kind === "cross") {
      if (cond.left.kind === "price" && cond.right.kind === "constant") {
        const val = parsePositiveDecimal(cond.right.value);
        if (val !== null) candidates.push(val);
      } else if (cond.right.kind === "price" && cond.left.kind === "constant") {
        const val = parsePositiveDecimal(cond.left.value);
        if (val !== null) candidates.push(val);
      }
      return;
    }
    if (cond.kind === "group") {
      for (const child of cond.of) visit(child);
    }
  };

  for (const c of conditions) visit(c);
  if (candidates.length === 0) return null;

  // Any one stop_out holding triggers the stop-out (`stop_out` is OR-joined at top level).
  // For worst-case loss across multiple price thresholds, pick the furthest protective level
  // (lowest price for long, highest price for short) so worst-case loss is never understated.
  let chosen = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (side === "long" ? candidates[i].lt(chosen) : candidates[i].gt(chosen)) {
      chosen = candidates[i];
    }
  }
  return chosen;
}

/**
 * Compute the pre-start ladder preview: inward bound rounding, fee-vs-spacing
 * viability, budget/fee reserve, and worst-case stop-out loss.
 */
export function computeGridPreview(input: GridPreviewInput): GridPreviewResult {
  const lower = parsePositiveDecimal(input.lowerPrice);
  const upper = parsePositiveDecimal(input.upperPrice);
  const budget = parsePositiveDecimal(input.budgetAmount);
  if (lower === null || upper === null || budget === null) {
    return { ok: false, reason: "invalid-input" };
  }
  if (
    !Number.isInteger(input.levelCount) ||
    input.levelCount < MIN_GRID_LEVEL_COUNT ||
    input.levelCount > MAX_GRID_LEVEL_COUNT
  ) {
    return { ok: false, reason: "invalid-range" };
  }

  const linesRes = gridLines(
    {
      lower,
      upper,
      levelCount: input.levelCount,
      spacing: input.spacing,
    },
    input.priceStep,
  );
  if (!linesRes.ok) return linesRes;

  const lines = linesRes.value;
  const effectiveLower = lines[0];
  const effectiveUpper = lines[lines.length - 1];
  const lowerMovedInward = effectiveLower.gt(lower);
  const upperMovedInward = effectiveUpper.lt(upper);

  // FEAT-0871: a neutral ladder splits at the line nearest the live price; the
  // run fixes it at the price it starts at, so this is an estimate.
  const bufferLine =
    input.side === "neutral"
      ? gridBufferLine(
          lines,
          input.referencePrice ??
            effectiveLower.plus(effectiveUpper).div(2),
        )
      : null;
  const slotsRes = gridSlots(
    input.side,
    lines,
    budget,
    input.quantityStep,
    bufferLine ?? undefined,
  );
  if (!slotsRes.ok) return slotsRes;

  const narrowest = narrowestSpacing(lines);
  const minViable = minimumViableSpacing(input.feeRate);
  const spacingBelowFee =
    narrowest !== null && minViable !== null && narrowest.lte(minViable);

  const exposure = gridExposure(slotsRes.value, input.feeRate);
  const directions = directionPreviews(input, slotsRes.value);
  let stopOutPrice: Decimal | null;
  let worstCase: GridWorstCase | null;
  if (input.side === "neutral") {
    // ADR-0027 point 14: the larger of the two directions, known only when both are.
    const known = directions.filter((d) => d.levels === 0 || d.worstCase !== null);
    const larger =
      known.length === directions.length
        ? directions
            .filter((d) => d.worstCase !== null)
            .reduce<GridDirectionPreview | null>(
              (max, d) =>
                max === null || d.worstCase!.loss.gt(max.worstCase!.loss) ? d : max,
              null,
            )
        : null;
    stopOutPrice = larger?.stopOutPrice ?? null;
    worstCase = larger?.worstCase ?? null;
  } else {
    stopOutPrice = directions[0].stopOutPrice;
    worstCase = directions[0].worstCase;
  }

  return {
    ok: true,
    liquidation: input.side === "neutral" ? null : directions[0].liquidation,
    bufferLine,
    directions,
    lines,
    slots: slotsRes.value,
    effectiveLower,
    effectiveUpper,
    lowerMovedInward,
    upperMovedInward,
    narrowestSpacingPct: narrowest !== null ? narrowest.times(100) : null,
    minViableSpacingPct: minViable !== null ? minViable.times(100) : null,
    spacingBelowFee,
    exposure,
    stopOutPrice,
    worstCase,
    worstCaseSharePct:
      worstCase?.shareOfAccount !== null && worstCase?.shareOfAccount !== undefined
        ? worstCase.shareOfAccount.times(100)
        : null,
    immediateEntry:
      input.referencePrice != null
        ? gridImmediateEntry(slotsRes.value, input.referencePrice, input.feeRate)
        : null,
  };
}

/**
 * One preview per direction the ladder trades. A long or short grid keeps its
 * stop rule as before (the farthest price stop of any kind); a neutral grid
 * reads the stop below for its long levels and the one above for its shorts.
 */
function directionPreviews(
  input: GridPreviewInput,
  slots: readonly GridSlot[],
): GridDirectionPreview[] {
  const directional =
    input.side === "neutral" ? extractDirectionalStopPrices(input.stopOut) : null;
  const directions: readonly GridDirection[] =
    input.side === "neutral" ? ["long", "short"] : [input.side];
  return directions.map((direction) => {
    const own = slots.filter((slot) => slot.side === direction);
    const stopOutPrice =
      directional === null
        ? extractStopOutPrice(input.side, input.stopOut)
        : direction === "long"
          ? directional.below
          : directional.above;
    let worstCase: GridWorstCase | null = null;
    if (stopOutPrice !== null) {
      const wcRes = gridWorstCase(direction, own, stopOutPrice, input.feeRate, input.accountEquity);
      if (wcRes.ok) worstCase = wcRes.value;
    }
    const notional = own.reduce((sum, s) => sum.plus(s.quantity.times(s.openPrice)), new Decimal(0));
    return {
      direction,
      levels: own.length,
      stopOutPrice,
      worstCase,
      liquidation:
        own.length === 0 ? null : liquidationPreview(input, direction, own, notional, stopOutPrice),
    };
  });
}

function liquidationPreview(
  input: GridPreviewInput,
  direction: GridDirection,
  slots: readonly GridSlot[],
  notional: Decimal,
  stopOutPrice: Decimal | null,
): GridLiquidationPreview | null {
  const leverage = input.leverage;
  if (leverage === undefined || leverage === null) return null;
  const tier = tierForNotional(input.tiers, notional);
  const res = gridPathLiquidation(direction, slots, {
    leverage,
    maintenanceMarginRate: tier?.maintenanceMarginRate ?? new Decimal(0),
    feeRate: input.feeRate,
    stopOutPrice,
  });
  if (!res.ok) return null;
  return {
    ...res.value,
    direction,
    leverage,
    maintenanceKnown: tier !== null,
    maxLeverage: tier?.maxLeverage ?? null,
    aboveMaxLeverage: tier !== null && leverage.gt(tier.maxLeverage),
    totalLevels: slots.length,
  };
}

export interface GridAtrSuggestion {
  atr: Decimal;
  suggestedLevels: number;
  stepAmount: Decimal;
}

/**
 * Derive an optional ATR-based level count suggestion from existing closed
 * candles on the normative JS indicator path (`computeIndicatorSeries`).
 *
 * Returns `null` when candles have not warmed up ATR yet or the range is invalid.
 * Never mutates form state; the trader explicitly accepts the suggestion.
 */
export function suggestGridLevelsFromAtr(input: {
  lowerPrice: string;
  upperPrice: string;
  spacing: GridSpacing;
  timeframe: TimeframeString;
  candles: readonly EvaluationCandle[];
  feeRate: Decimal;
  period?: number;
}): GridAtrSuggestion | null {
  const lower = parsePositiveDecimal(input.lowerPrice);
  const upper = parsePositiveDecimal(input.upperPrice);
  if (lower === null || upper === null || upper.lte(lower)) return null;
  const period = input.period ?? DEFAULT_GRID_ATR_PERIOD;
  if (input.candles.length < period) return null;

  const series = computeIndicatorSeries(
    {
      indicator: { id: "atr", params: { period } },
      timeframe: input.timeframe,
    },
    input.candles,
  );
  if (!series.supported) return null;

  let latestAtr: Decimal | null = null;
  for (let i = series.values.length - 1; i >= 0; i--) {
    const v = series.values[i];
    if (v !== null) {
      const parsed = parsePositiveDecimal(v);
      if (parsed !== null) {
        latestAtr = parsed;
        break;
      }
    }
  }
  if (latestAtr === null) return null;

  const span = upper.minus(lower);
  const rawLevels = span.div(latestAtr).floor();
  const clampedNumeric = Decimal.min(
    MAX_GRID_LEVEL_COUNT,
    Decimal.max(MIN_GRID_LEVEL_COUNT, rawLevels),
  ).toNumber(); // audit: safe — integer level count clamped to [2, 100], not money

  let candidate = clampedNumeric;
  const minViable = minimumViableSpacing(input.feeRate);
  if (minViable !== null && minViable.gt(0)) {
    while (candidate > MIN_GRID_LEVEL_COUNT) {
      const checkLines = gridLines({
        lower,
        upper,
        levelCount: candidate,
        spacing: input.spacing,
      });
      if (!checkLines.ok) {
        candidate -= 1;
        continue;
      }
      const narrowest = narrowestSpacing(checkLines.value);
      if (narrowest !== null && narrowest.gt(minViable)) break;
      candidate -= 1;
    }
  }

  return {
    atr: latestAtr,
    suggestedLevels: candidate,
    stepAmount: span.div(candidate),
  };
}

export interface GridChartLevelDescriptor {
  id: string;
  gridId: string;
  gridName: string;
  levelIndex: number;
  price: Decimal;
  filled: boolean;
}

/**
 * Compute read-only horizontal chart levels for an active or paused grid.
 *
 * Returns `[]` when the grid is stopped (`"closed"` / `"stopping"`), not yet
 * started (`"armed"`), or `account_unavailable`, so stopping a grid removes
 * its lines immediately.
 */
export function deriveGridChartLevels(input: {
  grid: GridDocument;
  status: string;
  openSlots?: readonly number[];
  restingClientIds?: ReadonlySet<string>;
  priceStep?: Decimal;
  /** The run's range in prices. Required for a relative grid (FEAT-0851); defaults to the document's. */
  range?: { lower: Decimal; upper: Decimal };
  /** FEAT-0871 — the live price a neutral run started at; its nearest line is the buffer. */
  startPrice?: Decimal;
  /** FEAT-0872 — steps a trailing run has moved; its lines are the moved window's. */
  trailShifts?: number;
}): GridChartLevelDescriptor[] {
  if (input.status !== "active" && input.status !== "paused") {
    return [];
  }

  let lower: Decimal;
  let upper: Decimal;
  if (input.range) {
    ({ lower, upper } = input.range);
  } else {
    if (input.grid.lower_price === undefined || input.grid.upper_price === undefined) return [];
    try {
      lower = new Decimal(input.grid.lower_price);
      upper = new Decimal(input.grid.upper_price);
    } catch {
      return [];
    }
  }

  const ladder = {
    lower,
    upper,
    levelCount: input.grid.level_count,
    spacing: input.grid.spacing,
  };
  const linesRes = gridLines(ladder, input.priceStep);
  if (!linesRes.ok) return [];

  // FEAT-0872: a trailed window's lines run from absolute index `first`, up
  // for a long grid and down (below 0) for a short one.
  const shifts = input.grid.side === "neutral" ? 0 : Math.max(0, input.trailShifts ?? 0);
  const first = input.grid.side === "short" ? -shifts : shifts;
  const windowLines: { index: number; price: Decimal }[] = [];
  for (let k = first; k <= first + input.grid.level_count; k++) {
    const price = gridLineAt(ladder, linesRes.value, k, input.priceStep);
    if (price === null) return [];
    windowLines.push({ index: k, price });
  }

  const filledSlots = new Set<number>(input.openSlots ?? []);
  if (input.restingClientIds) {
    for (const cid of input.restingClientIds) {
      const parsed = parseGridOrderClientId(cid);
      if (parsed && parsed.gridId === input.grid.id && parsed.leg === "close") {
        filledSlots.add(parsed.slotIndex);
      }
    }
  }

  // A long slot `i` opens on line `i`; a short slot `i` opens on line `i + 1`.
  // On a neutral grid the slots below the buffer line are long (FEAT-0871).
  const bufferLine =
    input.grid.side === "neutral" && input.startPrice !== undefined
      ? gridBufferLine(linesRes.value, input.startPrice)
      : null;
  const slotIsLong = (slotIdx: number): boolean =>
    input.grid.side === "neutral" ? bufferLine !== null && slotIdx < bufferLine : input.grid.side === "long";
  const filledLineIndices = new Set<number>();
  for (const slotIdx of filledSlots) {
    filledLineIndices.add(slotIsLong(slotIdx) ? slotIdx : slotIdx + 1);
  }

  return windowLines.map(({ index, price }) => ({
    id: `grid-line:${input.grid.id}:${index}`,
    gridId: input.grid.id,
    gridName: input.grid.name,
    levelIndex: index,
    price,
    filled: filledLineIndices.has(index),
  }));
}
