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

import type { Decimal } from "decimal.js";
import type { CurrentTradeData } from "../stores/types";
import { normalizeSymbol } from "../utils/symbolUtils";

/**
 * BUG-1016 — which trade inputs belong to one symbol, and when two spellings
 * mean the same one.
 */

/**
 * A removed value that does not come back by itself. Entry price and ATR are
 * missing here on purpose: both are read again for the new symbol.
 */
export type ClearedInput = "targets" | "stopLoss" | "positionSize";

const CLEARED_INPUTS: readonly ClearedInput[] = [
  "targets",
  "stopLoss",
  "positionSize",
];

/**
 * What is measured in the price or contract of one symbol, plus what the venue
 * confirmed for it. Everything else in the form is the trader's choice or
 * belongs to the account.
 */
export interface SymbolBoundInputs {
  entryPrice: string | null;
  stopLossPrice: string | null;
  atrValue: string | null;
  targets: Array<{ price: string | null; percent: string | null; isLocked: boolean }>;
  isPositionSizeLocked: boolean;
  lockedPositionSize: Decimal | null;
  /** The order panel builds its order from this calculation. */
  currentTradeData: CurrentTradeData | null;
  remoteLeverage: Decimal | undefined;
  remoteAccountStateAt: number | undefined;
  remoteMarginMode: string | undefined;
}

/** The same fields without any value of the old symbol. */
export function emptySymbolInputs(current: SymbolBoundInputs): SymbolBoundInputs {
  return {
    entryPrice: null,
    stopLossPrice: null,
    atrValue: null,
    // The split and its locks are a choice; only the prices go.
    targets: current.targets.map((target) => ({ ...target, price: null })),
    isPositionSizeLocked: false,
    lockedPositionSize: null,
    currentTradeData: null,
    remoteLeverage: undefined,
    remoteAccountStateAt: undefined,
    remoteMarginMode: undefined,
  };
}

/** The values of one symbol, copied so a later in-place edit cannot change them. */
export type EnteredValues = Pick<
  SymbolBoundInputs,
  "entryPrice" | "stopLossPrice" | "atrValue" | "lockedPositionSize"
> & { targetPrices: Array<string | null> };

export function copyEnteredValues(current: SymbolBoundInputs): EnteredValues {
  return {
    entryPrice: current.entryPrice,
    stopLossPrice: current.stopLossPrice,
    atrValue: current.atrValue,
    lockedPositionSize: current.lockedPositionSize,
    targetPrices: current.targets.map((target) => target.price),
  };
}

/**
 * What a state written together with another symbol may bring along. Callers
 * spread or clone the old state, so a value equal to the old one was carried
 * over, not entered for the new symbol. Compared by value: a cloned target is
 * still the old target. When in doubt the value goes and has to be entered
 * again. A value that differs from every old one was written in the same step as
 * the new symbol, and so belongs to it.
 */
export function withoutCarriedOver<T extends Partial<SymbolBoundInputs>>(
  next: T,
  old: EnteredValues,
): T {
  const kept = { ...next };
  for (const field of ["entryPrice", "stopLossPrice", "atrValue"] as const) {
    if (kept[field] === old[field]) delete kept[field];
  }
  if (kept.targets) {
    // Any old price, not the one at the same index: a removed row shifts them.
    kept.targets = kept.targets.map((target) =>
      old.targetPrices.includes(target.price) ? { ...target, price: null } : target,
    );
  }
  const size = kept.lockedPositionSize;
  // The lock is only as good as its size.
  if (!size || (old.lockedPositionSize && old.lockedPositionSize.eq(size))) {
    delete kept.lockedPositionSize;
    delete kept.isPositionSizeLocked;
  }
  // These are established for the new symbol afterwards, never brought along.
  delete kept.currentTradeData;
  delete kept.remoteLeverage;
  delete kept.remoteAccountStateAt;
  delete kept.remoteMarginMode;
  return kept;
}

/** Which of these inputs hold a value the trader entered. */
export function enteredInputs(
  s: Pick<SymbolBoundInputs, "targets" | "stopLossPrice" | "isPositionSizeLocked"> & {
    useAtrSl: boolean;
  },
): ClearedInput[] {
  const entered: Record<ClearedInput, boolean> = {
    targets: s.targets.some((target) => target.price),
    // With an ATR stop the field is a result, not an entry.
    stopLoss: !s.useAtrSl && Boolean(s.stopLossPrice),
    positionSize: s.isPositionSizeLocked,
  };
  return CLEARED_INPUTS.filter((field) => entered[field]);
}

/** One key per contract: `sol`, `SOL/USDT`, `SOL_USDT` and `SOLUSDT.P` are the same. */
export function symbolKey(symbol: string | null | undefined): string {
  return symbol
    ? normalizeSymbol(symbol.replace("/", ""), "").replace(/[\s_-]/g, "")
    : "";
}

export function isSameSymbol(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return symbolKey(a) === symbolKey(b);
}
