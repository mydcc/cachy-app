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
 * FEAT-0850 — save a grid edited in the desk or the composer.
 *
 * A new grid is written as it always was. An edit is checked twice before
 * anything is written, because the form and the store can drift apart while
 * the form is open:
 *
 * - **the grid is still the one that was opened.** Another tab may have
 *   changed or deleted it; writing the stale form would silently undo that.
 *   The comparison is over sorted keys, so key order alone is not a change.
 * - **the grid is not running.** The desk offers "Edit" only for an armed or
 *   closed grid, but a grid can be started between opening the form and
 *   saving it. Rewriting the ladder of a running grid would leave its resting
 *   orders and open slots describing a ladder the document no longer has.
 *
 * A live grid has two more (BUG-0918): its own account's venue book must be
 * readable, and no fill may still wait for the journal.
 *
 * Every refusal writes nothing.
 */

import type { Decimal } from "decimal.js";
import type { EvaluationCandle, GridDocument, TimeframeString } from "../../lib/rules/types";
import type { GridActionResult, GridStartOptions } from "./gridRuntime";
import type { GridBacktestCacheOutcome } from "./gridBacktestOnCache";
import type { GridLoadOptions } from "./gridCandleLoader";
import type { PositionTier } from "../../stores/market/types";
import { readGrids, readGridState, saveGrid } from "./gridStore";
import { deriveGridState, isIdleSwitchedOffPaperGrid, type GridBook } from "./gridState";
import { isGridAccountExecuting, isLiveGrid } from "./botAccount";
import { gridJournalHold, type GridJournalHold } from "./liveGridFillHold";

/**
 * What the grid editor's host reads from the app: the paper account, the
 * market, and the runtime's start. Built once, in the alerts store, and
 * handed to `GridEditorHost` as a prop — the host imports no store, so it
 * stays out of the import cycle those stores sit in (BUG-0799 ratchet).
 * Read through getters: every read is live.
 */
export interface GridEditorContext {
  /** Taker fee as a fraction (6 bps → `0.0006`) of the account the grid trades on (BUG-0916). */
  feeRate(live: boolean): Decimal;
  /** The maker fee of the same account. */
  makerFeeRate(live: boolean): Decimal;
  /** Paper account equity in quote currency. */
  readonly equity: Decimal;
  /**
   * FEAT-0867 — the leverage the trader works at, which prefills a grid's own
   * (FEAT-0876); `null` when unknown, so nothing is prefilled.
   */
  leverageFor(symbol: string): Decimal | null;
  /** FEAT-0867 — the venue's position tiers for `symbol`, when loaded. */
  tiersFor(symbol: string): readonly PositionTier[] | undefined;
  /** Save & start needs a paper account to start on. */
  readonly paperEnabled: boolean;
  /**
   * The book `saveGridEdit` judges a grid against: the venue's for a live grid,
   * marked unreadable when there is none, else the paper book (BUG-0918).
   */
  book(live: boolean): GridBook;
  candlesFor(symbol: string, timeframe: TimeframeString): readonly EvaluationCandle[];
  stepsFor(symbol: string): { priceStep?: Decimal; quantityStep?: Decimal };
  /** Symbols the symbol field suggests: favourites and the markets already loaded. */
  symbols?(): readonly string[];
  /**
   * FEAT-0880 — replay a grid on the candles cached for the venue (ADR-0033).
   * Absent where no cache is read.
   */
  backtest?(grid: GridDocument, options?: GridLoadOptions): Promise<GridBacktestCacheOutcome>;
  /**
   * Candles for a market nobody has open: read from the device cache, else
   * fetched from the venue and cached. Closed candles only. `failed` says the
   * venue could not be reached, so an empty result is not "no such market".
   */
  loadCandles?(
    symbol: string,
    timeframe: TimeframeString,
    options?: GridLoadOptions,
  ): Promise<{ candles: readonly EvaluationCandle[]; failed: boolean }>;
  /** Start a stored grid through the runtime. */
  start(gridId: string, options?: GridStartOptions): Promise<GridActionResult>;
  /** The grid store changed; lists re-read it. */
  changed(): void;
}

/** The grid changed or was deleted since the form opened it. */
export class GridConflictError extends Error {
  public readonly translationKey = "settings.automation.grid.changedElsewhere";

  constructor(gridId: string) {
    super(`grid ${gridId} changed or was deleted since it was opened`);
    this.name = "GridConflictError";
  }
}

/** The grid is running, or still holds a position or an order. */
export class GridRunningError extends Error {
  public readonly translationKey = "settings.automation.grid.editWhileRunning";

  constructor(gridId: string) {
    super(`grid ${gridId} is not armed or closed`);
    this.name = "GridRunningError";
  }
}

/** A started paper grid while paper trading is off: it can be stopped only once it is on. */
export class GridPaperOffError extends Error {
  public readonly translationKey = "settings.automation.grid.editPaperOff";

  constructor(gridId: string) {
    super(`grid ${gridId} was started and paper trading is off`);
    this.name = "GridPaperOffError";
  }
}

/** The paper book cannot be read, so what a paper grid holds is unknown. */
export class GridPaperUnreadError extends Error {
  public readonly translationKey = "settings.automation.grid.editPaperUnread";

  constructor(gridId: string) {
    super(`the paper book of grid ${gridId} cannot be read`);
    this.name = "GridPaperUnreadError";
  }
}

/** A live grid whose own account's book cannot be read right now. */
export class GridVenueUnreadError extends Error {
  public readonly translationKey = "settings.automation.grid.editVenueUnread";

  constructor(gridId: string) {
    super(`the venue book of grid ${gridId} cannot be read`);
    this.name = "GridVenueUnreadError";
  }
}

const FILL_HOLD_KEYS: Record<GridJournalHold, string> = {
  waiting: "settings.automation.grid.editFillWaiting",
  unreadable: "settings.automation.grid.editFillsUnreadable",
  "journal-unreadable": "settings.automation.grid.editJournalUnreadable",
  decision: "settings.automation.grid.editFillDecision",
};

/** A live grid the journal holds back: only this document can book its fills. */
export class GridFillWaitingError extends Error {
  public readonly translationKey: string;

  constructor(gridId: string, hold: GridJournalHold) {
    super(`grid ${gridId} is held by its journal: ${hold}`);
    this.name = "GridFillWaitingError";
    this.translationKey = FILL_HOLD_KEYS[hold];
  }
}

/** BUG-0918 — a closed grid's state says nothing about the venue, so ask here. */
function assertLiveEditable(grid: GridDocument, book: GridBook): void {
  const boundAccountId = readGridState(grid.id)?.liveAccountId;
  if (book.bookUnreadable || !isGridAccountExecuting(grid, book.executingAccount, boundAccountId)) {
    throw new GridVenueUnreadError(grid.id);
  }
  const hold = gridJournalHold(grid.id);
  if (hold !== null) throw new GridFillWaitingError(grid.id, hold);
}

/** Why `isGridEditable` said no, so that no refusal names what may not exist. */
function refusalFor(grid: GridDocument, book: GridBook): Error {
  if (!isLiveGrid(grid)) {
    if (book.bookUnreadable) return new GridPaperUnreadError(grid.id);
    if (deriveGridState(grid, readGridState(grid.id), book).status === "account_unavailable") {
      return new GridPaperOffError(grid.id);
    }
  }
  return new GridRunningError(grid.id);
}

export interface GridEdit {
  /** The grid as it was opened, or `null` for a new one. */
  snapshot: GridDocument | null;
  /** The document the form produced. */
  edited: GridDocument;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

function sameDocument(a: GridDocument, b: GridDocument): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

/**
 * Whether a grid may be rewritten: armed or closed, holding nothing. A paper
 * grid that was never started stays so while paper trading is off (BUG-1031).
 *
 * The desk's row hides its edit buttons on the same grounds, read from its own
 * reactive view; this is the check that counts, at the moment of the write.
 */
export function isGridEditable(grid: GridDocument, book: GridBook): boolean {
  const record = readGridState(grid.id);
  if (isIdleSwitchedOffPaperGrid(grid, record, book)) return true;
  const life = deriveGridState(grid, record, book);
  if (life.status !== "armed" && life.status !== "closed") return false;
  return !life.hasPosition && life.openOrderCount === 0 && life.counterOrderCount === 0;
}

/**
 * Write `edited`. Throws `GridConflictError` or `GridRunningError` for an
 * edit that may not be written, and whatever `saveGrid` throws (an unreadable
 * store, a document the core refuses) — in every case before writing.
 */
export function saveGridEdit({ snapshot, edited }: GridEdit, book: GridBook): GridDocument {
  if (snapshot !== null) {
    // The form edits the grid it was given; a different id would be a new
    // grid written under the guise of an edit.
    if (edited.id !== snapshot.id) throw new GridConflictError(snapshot.id);
    const current = readGrids().find((grid) => grid.id === snapshot.id);
    if (!current || !sameDocument(current, snapshot)) {
      throw new GridConflictError(snapshot.id);
    }
    if (isLiveGrid(current)) assertLiveEditable(current, book);
    if (!isGridEditable(current, book)) throw refusalFor(current, book);
  }
  const written = saveGrid(edited).find((grid) => grid.id === edited.id);
  if (!written) throw new GridConflictError(edited.id);
  return written;
}
