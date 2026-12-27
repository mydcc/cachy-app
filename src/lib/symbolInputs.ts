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

/** One key per contract: `sol`, `SOL/USDT` and `SOLUSDT.P` are the same. */
export function symbolKey(symbol: string | null | undefined): string {
  return symbol ? normalizeSymbol(symbol.replace("/", ""), "") : "";
}

export function isSameSymbol(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return symbolKey(a) === symbolKey(b);
}
