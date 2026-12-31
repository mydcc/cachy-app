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
  // One style object for all tokens instead of one per read.
  const style =
    typeof document === "undefined" ? undefined : getComputedStyle(document.documentElement);
  const read = (token: string, fallback: string) => readCssColor(token, fallback, style);
  const text = read("--text-secondary", "#94a3b8");
  const success = read("--success-color", "#22c55e");
  const danger = read("--danger-color", "#ef4444");
  const card = read("--bg-tertiary", "#1e293b");
  const accent = read("--accent-color", "#36a2eb");
  const tile = read("--bg-secondary", "#0f172a");
  // Faint: these lines sit behind the data.
  const faint = withAlpha(text, 0.2);
  return {
    text,
    muted: read("--text-tertiary", "#64748b"),
    // Several themes wire the border to a surface colour, which hides the grid.
    grid: ensureContrast(read("--border-color", "#334155"), tile, faint, 1.5),
    guide: faint,
    success,
    successFill: withAlpha(success, 0.6),
    danger,
    dangerFill: withAlpha(danger, 0.6),
    accent,
    accentFill: withAlpha(accent, 0.2),
    card,
  };
}

export function applyChartDefaults(colors = chartJsColors()): void {
  Chart.defaults.color = colors.text;
  Chart.defaults.borderColor = colors.grid;
  Chart.defaults.scale.grid.color = colors.grid;
}

/**
 * Call inside a `$derived` with the current theme name: passing it is what
 * rebuilds the value on a theme switch.
 */
export function themedChartColors(_theme: string) {
  return chartJsColors();
}
