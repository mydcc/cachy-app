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
 * FEAT-0880 — the ladder of one grid run, built from the document and a
 * resolved range. The runtime and the backtest both ask here, so the lines,
 * the slots and the trailed window of a replay are the ones a live run has
 * (ADR-0033, one shared rule core). Pure: no environment, no store.
 */

import { Decimal } from "decimal.js";
import {
  gridBufferLine,
  gridLines,
  gridSlots,
  gridTrailedSlots,
  type GridRange,
  type GridSlot,
} from "../../lib/calculators/gridLadder";
import type { GridDocument } from "../../lib/rules/types";

export interface GridLadderSteps {
  priceStep?: Decimal;
  quantityStep?: Decimal;
}

/** What of a run fixes its ladder: the neutral start price and the trailed steps. */
export interface GridLadderRun {
  startPrice?: string;
  trailShifts?: number;
}

export type GridLadderBuild =
  | {
      ok: true;
      range: GridRange;
      lines: Decimal[];
      priceStep?: Decimal;
      slots: GridSlot[];
      retired: GridSlot[];
    }
  | { ok: false; reason: string };

export function buildGridLadder(
  grid: Pick<GridDocument, "side" | "level_count" | "spacing" | "sizing" | "trailing">,
  resolved: { lower: Decimal; upper: Decimal },
  steps: GridLadderSteps,
  run: GridLadderRun = {},
  retiredWanted: ReadonlySet<number> = new Set(),
): GridLadderBuild {
  const range: GridRange = {
    lower: resolved.lower,
    upper: resolved.upper,
    levelCount: grid.level_count,
    spacing: grid.spacing,
  };
  const linesRes = gridLines(range, steps.priceStep);
  if (!linesRes.ok) return { ok: false, reason: linesRes.reason };

  let bufferLine: number | undefined;
  if (grid.side === "neutral") {
    const buffer =
      run.startPrice === undefined
        ? null
        : gridBufferLine(linesRes.value, new Decimal(run.startPrice));
    if (buffer === null) return { ok: false, reason: "start-price-missing" };
    bufferLine = buffer;
  }

  const slotsRes = gridSlots(
    grid.side,
    linesRes.value,
    new Decimal(grid.sizing.amount),
    steps.quantityStep,
    bufferLine,
  );
  if (!slotsRes.ok) return { ok: false, reason: slotsRes.reason };

  const base = { ok: true as const, range, lines: linesRes.value, priceStep: steps.priceStep };
  // FEAT-0872: never more than the document allows, whatever the record says.
  const shifts = Math.min(run.trailShifts ?? 0, grid.trailing?.max_shifts ?? 0);
  if (shifts === 0 || grid.side === "neutral") {
    return { ...base, slots: slotsRes.value, retired: [] };
  }
  const trailed = gridTrailedSlots(
    grid.side,
    range,
    linesRes.value,
    slotsRes.value,
    shifts,
    steps.priceStep,
    retiredWanted,
  );
  if (!trailed.ok) return { ok: false, reason: trailed.reason };
  return { ...base, slots: trailed.value.slots, retired: trailed.value.retired };
}
