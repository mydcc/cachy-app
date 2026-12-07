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

/*
 * FEAT-0904 — funding of a live grid run, apart from its PnL.
 *
 * A live start refuses a position already on the grid's side, so each position
 * of a run is counted from its opening: the venue's cumulative figure is the
 * run's, unless the position also holds trades the grid did not make.
 */

import { Decimal } from "decimal.js";

export interface GridPositionFunding {
  side: "long" | "short";
  /** The venue's cumulative funding as last read; `null` while unread. */
  amount: string | null;
  /** The amount at which the position's trades were last checked. */
  verified?: string;
  /** The position holds quantity the grid did not open; stays set. */
  shared?: boolean;
  /** The venue no longer lists it; without `final`, later settlements are unknown. */
  closed?: boolean;
  /** `amount` is the closed position's figure from the position history. */
  final?: boolean;
  /**
   * Still listed after its run ended: what it accrues from then on is not the
   * run's, so the history's whole-life figure is never taken. Stays set.
   */
  leftOpen?: boolean;
}

/** By venue position id. */
export type GridFundingMap = Record<string, GridPositionFunding>;

const decimalText = (value: unknown): value is string => {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    return new Decimal(value).isFinite();
  } catch {
    return false;
  }
};

/**
 * A venue funding figure; `undefined` when absent or unreadable. `parseDecimal`
 * would answer 0, which reads as "no funding paid".
 */
export function fundingFigure(value: unknown): Decimal | undefined {
  if (value instanceof Decimal) return value.isFinite() ? value : undefined;
  if (typeof value === "number") return Number.isFinite(value) ? new Decimal(value) : undefined;
  return decimalText(value) ? new Decimal(value) : undefined;
}

/** The stored map, entry by entry; `undefined` when the run is not tracked. */
export function readGridFunding(raw: unknown): GridFundingMap | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: GridFundingMap = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = (value ?? {}) as Record<string, unknown>;
    out[id] = {
      side: entry.side === "short" ? "short" : "long",
      // A damaged amount reads as unread, never as a position that is not there.
      amount: decimalText(entry.amount) ? entry.amount : null,
      ...(decimalText(entry.verified) ? { verified: entry.verified } : {}),
      ...(entry.shared === true ? { shared: true } : {}),
      ...(entry.closed === true ? { closed: true } : {}),
      ...(entry.final === true ? { final: true } : {}),
      ...(entry.leftOpen === true ? { leftOpen: true } : {}),
    };
  }
  return out;
}

/** The map after one current read of the positions the run holds. */
export function sampleGridFunding(
  previous: GridFundingMap,
  held: readonly { positionId: string; side: "long" | "short"; funding?: string }[],
): GridFundingMap {
  const next: GridFundingMap = {};
  const heldIds = new Set(held.map((position) => position.positionId));
  for (const [id, entry] of Object.entries(previous)) {
    next[id] = heldIds.has(id) ? entry : { ...entry, closed: true };
  }
  for (const position of held) {
    const known = previous[position.positionId];
    next[position.positionId] = {
      ...known,
      side: position.side,
      amount: decimalText(position.funding) ? position.funding : (known?.amount ?? null),
    };
    delete next[position.positionId].closed;
    delete next[position.positionId].final;
  }
  return next;
}

/**
 * The map of an ended run after a current read of the venue's listed positions.
 * `stayed` are those the read before listed too: one stale listing of a
 * position just closed must not cost it its final figure.
 */
export function endGridFunding(
  previous: GridFundingMap,
  listed: ReadonlySet<string>,
  stayed: ReadonlySet<string>,
): GridFundingMap {
  const next: GridFundingMap = {};
  for (const [id, entry] of Object.entries(previous)) {
    if (entry.final || entry.shared || entry.leftOpen) next[id] = entry;
    else if (listed.has(id)) {
      const { closed: _open, ...rest } = entry;
      next[id] = stayed.has(id) ? { ...rest, leftOpen: true } : rest;
    } else next[id] = { ...entry, closed: true };
  }
  return next;
}

/** A figure other than zero counts once the position's trades have been seen at it. */
export function needsFundingCheck(entry: GridPositionFunding): boolean {
  if (entry.shared || entry.amount === null || new Decimal(entry.amount).isZero()) return false;
  return entry.verified !== entry.amount;
}

/** A closed position's figure is read once more, from the position history. */
export function needsFinalFunding(entry: GridPositionFunding): boolean {
  return entry.closed === true && entry.final !== true && entry.shared !== true && entry.leftOpen !== true;
}

export interface GridRunFunding {
  /** `null` when a position's share is unread, unchecked or shared. */
  total: Decimal | null;
  /**
   * A final figure is still unread or unchecked, or the row is frozen. A shared
   * position owes none.
   */
  incomplete: boolean;
}

/**
 * `null` when there is nothing to show: no tracked position. An `ended` run is
 * complete once every position it held has its final figure.
 */
export function gridRunFunding(
  funding: GridFundingMap | undefined,
  run: "running" | "ended" | "frozen",
): GridRunFunding | null {
  const entries = Object.values(funding ?? {});
  if (entries.length === 0) return null;
  const incomplete =
    run === "frozen" ||
    entries.some(needsFinalFunding) ||
    entries.some((entry) => entry.final === true && needsFundingCheck(entry)) ||
    (run === "ended" && entries.some((entry) => !entry.final && !entry.shared));
  let total = new Decimal(0);
  for (const entry of entries) {
    if (entry.shared || entry.amount === null || needsFundingCheck(entry)) {
      return { total: null, incomplete };
    }
    total = total.plus(entry.amount);
  }
  return { total, incomplete };
}
