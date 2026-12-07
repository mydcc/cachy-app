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

/**
 * FEAT-0868 — a grid run's PnL, split the way a trader has to read it.
 *
 * A grid closes a level only at its take-profit, so its completed cycles are
 * almost always green, while the inventory it is still holding can be deep in
 * loss. Showing one of the two alone misleads. This splits the run's fills
 * into the grid profit (completed open/close pairs of a level, net of both
 * fees) and the realised total (every close, less every opening fee). The
 * unrealised part is the caller's, because it moves with the price.
 *
 * The paper account books no funding, so the fill PnL has no funding term. A
 * live run's funding is the venue's position figure, kept apart in
 * `gridRunFunding` below.
 */

import { Decimal } from "decimal.js";
import type { PaperFill } from "../../stores/paperTrading.svelte";
import { parseGridOrderClientId } from "./gridEditorPreview";

export interface GridRunBoundary {
  startedAt?: number;
  startedAfterFillId?: string;
}

/**
 * The fills of the current run. Uses `startedAfterFillId` when the boundary
 * fill is still in the book (handles same-millisecond restarts), falling
 * back to `startedAt` once older fills were evicted.
 */
export function runFillsSince(
  fills: readonly PaperFill[],
  startedAt: number | undefined,
  startedAfterFillId: string | undefined,
): readonly PaperFill[] {
  if (startedAfterFillId !== undefined) {
    const idx = fills.findIndex((f) => f.fillId === startedAfterFillId);
    if (idx !== -1) return fills.slice(idx + 1);
  }
  if (startedAt !== undefined) {
    return fills.filter((f) => f.createdAt >= startedAt);
  }
  return fills;
}

export interface GridRunPnl {
  /** Completed cycles of a level, net of the opening and the closing fee. */
  gridProfit: Decimal;
  cycles: number;
  /** Every close of the run (net of its fee) less every opening fee. */
  realized: Decimal;
}

/** FEAT-0904 — the record fields the funding line reads. */
export interface GridFundingBoundary {
  positionIds?: Record<string, string>;
  fundingBaseline?: Record<string, string>;
}

/**
 * FEAT-0904 — funding the run has paid on the positions it holds now: the
 * venue's cumulative figure per position less the baseline recorded when the
 * run first saw it. `null` when the run knows no positions, or one position's
 * funding was not read: a missing term must not read as a zero cost.
 */
export function gridRunFunding(
  run: GridFundingBoundary | undefined,
  positions: readonly { positionId?: string; funding?: Decimal }[],
): Decimal | null {
  const ids = run?.positionIds;
  if (ids === undefined) return null;
  const byId = new Map<string, { positionId?: string; funding?: Decimal }>();
  for (const position of positions) {
    if (position.positionId !== undefined) byId.set(position.positionId, position);
  }
  let total = new Decimal(0);
  for (const id of Object.values(ids)) {
    const funding = byId.get(id)?.funding;
    if (funding === undefined) return null;
    total = total.plus(funding.minus(run?.fundingBaseline?.[id] ?? 0));
  }
  return total;
}

interface OpenLot {
  qty: Decimal;
  price: Decimal;
  fee: Decimal;
  /** 1 for a long lot, −1 for a short one: read off the opening fill. */
  direction: 1 | -1;
}

/**
 * The PnL of one run. Each level's direction is the one its opening fill
 * traded (a buy opens a long), so a neutral grid's long and short levels
 * are each counted their own way (FEAT-0871).
 */
export function gridRunPnl(
  gridId: string,
  fills: readonly PaperFill[],
  run: GridRunBoundary,
): GridRunPnl {
  const lots = new Map<number, OpenLot[]>();
  const runFills = runFillsSince(fills, run.startedAt, run.startedAfterFillId);
  let gridProfit = new Decimal(0);
  let realized = new Decimal(0);
  let cycles = 0;

  // A position has exactly one bot owner, so a foreign close that carries a
  // bot share belongs to this grid exactly when it closed the position this
  // grid traded (BUG-0865 books the share, FEAT-0868 must count it). The
  // positions are read from every fill, not the run: the open that names the
  // position usually lies before the run's boundary.
  const botPositions = new Set<string>();
  for (const f of fills) {
    if (f.origin === "bot" && f.botId === gridId) botPositions.add(f.positionId);
  }

  for (const f of runFills) {
    if (f.origin !== "bot" || f.botId !== gridId) {
      // A manual close or a flash close took part of this grid's inventory.
      // Its own realised PnL is not ours; the share the book booked is.
      if (
        f.tradeSide === "CLOSE" &&
        f.botShareQty !== undefined &&
        botPositions.has(f.positionId)
      ) {
        realized = realized.plus(new Decimal(f.botShareRealizedPnl ?? 0));
      }
      continue;
    }
    const qty = new Decimal(f.qty);
    const price = new Decimal(f.price);
    const fee = new Decimal(f.fee);
    const slot = parseGridOrderClientId(f.clientOrderId);
    const slotIndex = slot !== null && slot.gridId === gridId ? slot.slotIndex : null;

    if (f.tradeSide === "OPEN") {
      realized = realized.minus(fee);
      if (slotIndex !== null && qty.gt(0)) {
        const direction = f.side === "BUY" ? 1 : -1;
        lots.set(slotIndex, [...(lots.get(slotIndex) ?? []), { qty, price, fee, direction }]);
      }
      continue;
    }

    realized = realized.plus(f.realizedPnl);
    if (slotIndex === null || qty.lte(0)) continue;
    const stack = [...(lots.get(slotIndex) ?? [])];
    let remaining = qty;
    let matchedAny = false;
    // Newest open first: the level re-opened last is the one this close ends.
    while (remaining.gt(0) && stack.length > 0) {
      const lot = stack[stack.length - 1];
      const matched = Decimal.min(remaining, lot.qty);
      const openFee = lot.fee.times(matched).div(lot.qty);
      const closeFee = fee.times(matched).div(qty);
      gridProfit = gridProfit
        .plus(price.minus(lot.price).times(matched).times(lot.direction))
        .minus(openFee)
        .minus(closeFee);
      matchedAny = true;
      remaining = remaining.minus(matched);
      if (matched.eq(lot.qty)) {
        stack.pop();
      } else {
        stack[stack.length - 1] = {
          qty: lot.qty.minus(matched),
          price: lot.price,
          fee: lot.fee.minus(openFee),
          direction: lot.direction,
        };
      }
    }
    lots.set(slotIndex, stack);
    if (matchedAny) cycles += 1;
  }

  return { gridProfit, cycles, realized };
}
