/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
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

/*
 * Colours of the live chart (BUG-1066). The chart draws on a canvas, so it reads
 * theme tokens in script. The literals here apply when a token cannot be read,
 * or when a price line gets no colour: a stop or liquidation line must never be
 * drawn invisibly.
 */
const FALLBACKS = {
  "--success-color": "#26a69a",
  "--danger-color": "#ef5350",
  "--warning-color": "#ffb300",
  "--accent-color": "#2962ff",
  "--info-color": "#42a5f5",
  "--text-secondary": "#787b86",
  "--text-tertiary": "#9aa0a6",
  "--border-color": "rgba(255, 255, 255, 0.1)",
} as const;

export type ChartToken = keyof typeof FALLBACKS;
export const CHART_TOKENS = Object.keys(FALLBACKS) as ChartToken[];

// Uses whose fallback differs from the usual one of their token.
const USE_FALLBACKS = {
  chartText: "#d1d4dc",
  initialGrid: "rgba(255, 255, 255, 0.05)",
  crosshair: "rgba(255, 255, 255, 0.2)",
} as const;

export type ChartColorUse = keyof typeof USE_FALLBACKS;

export function chartColor(
  token: ChartToken,
  read: (name: string) => string | null,
  use?: ChartColorUse,
): string {
  return read(token) || (use ? USE_FALLBACKS[use] : FALLBACKS[token]);
}

/** Used for a price line whose caller passes no colour. */
export const PRICE_LINE_DEFAULTS = {
  entry: FALLBACKS["--text-secondary"],
  liquidation: FALLBACKS["--danger-color"],
  breakEven: FALLBACKS["--warning-color"],
  takeProfit: FALLBACKS["--success-color"],
  stopLoss: FALLBACKS["--danger-color"],
  pendingOrder: FALLBACKS["--text-secondary"],
  gridResting: undefined,
  gridFilled: undefined,
} as const;
