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
 * Theme colours of the journal charts (BUG-1066). Chart.js draws on a canvas,
 * so the theme tokens are read in script; the literals are the fallbacks.
 */
import { Chart } from "chart.js";
import { ensureContrast, parseColorToRgb, readCssColor } from "../themeColors";

function withAlpha(color: string, alpha: number): string {
  const rgb = parseColorToRgb(color);
  return rgb ? `rgba(${rgb.join(", ")}, ${alpha})` : color;
}

export function chartJsColors() {
  const text = readCssColor("--text-secondary", "#94a3b8");
  const success = readCssColor("--success-color", "#22c55e");
  const danger = readCssColor("--danger-color", "#ef4444");
  const card = readCssColor("--bg-tertiary", "#1e293b");
  const accent = readCssColor("--accent-color", "#36a2eb");
  return {
    text,
    muted: readCssColor("--text-tertiary", "#64748b"),
    // Several themes wire the border to the card itself, which hides the grid.
    grid: ensureContrast(readCssColor("--border-color", "#334155"), card, text, 1.5),
    guide: withAlpha(text, 0.4),
    success,
    successFill: withAlpha(success, 0.6),
    danger,
    dangerFill: withAlpha(danger, 0.6),
    accent,
    accentFill: withAlpha(accent, 0.2),
    card,
  };
}

export function applyChartDefaults(): void {
  const { text, grid } = chartJsColors();
  Chart.defaults.color = text;
  Chart.defaults.borderColor = grid;
  Chart.defaults.scale.grid.color = grid;
}

/**
 * Call inside a `$derived` with the current theme name: passing it is what
 * rebuilds the value on a theme switch.
 */
export function themedChartColors(_theme: string) {
  applyChartDefaults();
  return chartJsColors();
}
