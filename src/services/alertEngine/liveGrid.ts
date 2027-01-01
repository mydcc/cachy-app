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
 * FEAT-0879 stage 2 — ADR-0031.
 *
 * `deriveLiveGrid` writes the live copy "Run live" stores (decision 2);
 * `checkLiveGrid` is every check a live start, arming or resume passes before
 * anything is placed (decisions 3, 6, 7 and 11), as one pure function so the
 * runtime and its tests read the same answer.
 *
 * Nothing here changes an account setting: a mismatch is refused, never
 * fixed (decision 7).
 */

import { Decimal } from "decimal.js";

import type { GridDocument } from "../../lib/rules/types";
import type { OrderIntent } from "../orderGate";
import { isGridPaperOnly, isLiveGrid } from "./botAccount";
import type { GridLifecycleStatus, GridRuntimeRecord } from "./gridStore";
import type { JournalEntry } from "../../stores/types";
import { liveGridReadiness, type LiveGridLimits, type LiveGridRefusal } from "./liveGridReadiness";
import { CLOCK_SKEW_MS } from "./liveGridVenueReads";

/** Decision 3 — the only venue a live grid trades until another passes the conformance tests. */
export const LIVE_GRID_VENUE = "bitunix";

/** The exchange account executing right now, or `null` while paper is on or none is set up. */
export interface LiveExecutingAccount {
  /** The account's stable id (FEAT-0333). */
  id: string;
  /** Its exchange. */
  venue: string;
}

/** Decision 7 — the account's settings for the grid's symbol, as the venue reports them. */
export interface LiveVenueSettings {
  marginMode: "ISOLATION" | "CROSS";
  leverage: Decimal;
  positionMode: "ONE_WAY" | "HEDGE";
}

/**
 * Decision 11 — the confirmations a run would need. A run places and cancels
 * by order; its close is a `place-order` reduce (`trade/closePosition.ts`),
 * so the `close-position` toggle never reaches it. It never sends `cancel-all`
 * either (decision 9).
 */
export interface LiveRunConfirmations {
  "place-order": boolean;
  "cancel-order": boolean;
}

export interface LiveGridContext {
  limits: LiveGridLimits;
  /** The budgets every other live grid holds a reservation for. */
  otherLiveBudgets: Decimal;
  /**
   * Whether the paper book is the one executing. A live grid never runs then,
   * whatever account the port names: it would trade the paper book while
   * carrying a live binding.
   */
  paperEnabled: boolean;
  executing: LiveExecutingAccount | null;
  /**
   * `true` when this action is the trader's own confirmation of a live start
   * or the arming of a live trigger: the executing account is bound. `false`
   * for a triggered start or a resume, which use `boundAccountId`.
   */
  bind: boolean;
  /** The account stored beside the grid, if any. */
  boundAccountId?: string;
  policy: LiveRunConfirmations;
  /** `null` when they could not be read; never assumed. */
  venue: LiveVenueSettings | null;
}

export type LiveGridCheck =
  | { ok: true; accountId: string }
  | { ok: false; reason: string };

/** The runtime reason for a readiness refusal: its code, and the limit an unset one names. */
export function liveNotReadyReason(refusal: LiveGridRefusal): string {
  return refusal.code === "limit-unset"
    ? `live-not-ready:limit-unset:${refusal.limit}`
    : `live-not-ready:${refusal.code}`;
}

function refuse(reason: string): LiveGridCheck {
  return { ok: false, reason };
}

/** Decision 2 — the `send` copy of a paper grid, naming the hash it came from. */
export function deriveLiveGrid(
  paper: GridDocument,
  copy: { id: string; nowMs: number; paperHash: string },
): GridDocument {
  if (!isGridPaperOnly(paper)) {
    throw new Error(`only a paper grid has a live copy; ${paper.id} is ${paper.consequence_level}`);
  }
  return {
    ...paper,
    id: copy.id,
    consequence_level: "send",
    // Keep the author (a model's `model` field included): the copy records
    // where it came from, not who wrote it a second time.
    provenance: {
      ...paper.provenance,
      created_at_ms: copy.nowMs,
      derived_from_hash: copy.paperHash,
    },
  };
}

/**
 * Whether a live grid may start, arm or resume now, and on which account.
 * The first failing check is named; the order follows the ADR: the grid's
 * own leverage, the trader's limits, the account, the venue, the
 * confirmation policy, the venue's settings.
 */
export function checkLiveGrid(grid: GridDocument, ctx: LiveGridContext): LiveGridCheck {
  const shape = liveGridPrecheck(grid, ctx);
  if (shape !== null) return refuse(shape);
  const accountId = ctx.executing?.id;
  if (accountId === undefined) return refuse("account_unavailable");
  const venue = ctx.venue;
  if (venue === null) return refuse("live-venue-settings-unknown");
  const mismatch = venueSettingsRefusal(grid, venue);
  return mismatch === null ? { ok: true, accountId } : refuse(mismatch);
}

/** The account's position mode as Cachy last read it, or `null` when it states none. */
export function positionModeOf(raw: string | undefined): LiveVenueSettings["positionMode"] | null {
  const text = (raw ?? "").toUpperCase().replace("-", "_");
  if (text === "HEDGE") return "HEDGE";
  if (text === "ONE_WAY" || text === "ONEWAY") return "ONE_WAY";
  return null;
}

/** Decision 7 — why the account's settings for the symbol do not fit the grid, or `null`. */
export function venueSettingsRefusal(grid: GridDocument, venue: LiveVenueSettings): string | null {
  if (venue.marginMode !== "ISOLATION") return "live-margin-not-isolated";
  if (!venue.leverage.eq(new Decimal(grid.leverage ?? "0"))) return "live-leverage-mismatch";
  // One-way netting would let an opposite order eat the grid's position, and
  // the venue documents `tradeSide` for hedge mode only.
  if (venue.positionMode !== "HEDGE") return "live-hedge-mode-required";
  return null;
}

/**
 * Every check of `checkLiveGrid` that needs no venue read, as its reason or
 * `null`. The runtime runs this first, so a grid that fails on its own data
 * costs no venue request.
 */
export function liveGridPrecheck(grid: GridDocument, ctx: LiveGridContext): string | null {
  if (!isLiveGrid(grid)) return "not-a-live-grid";
  if (grid.leverage === undefined) return "leverage-required";
  // Decision 9: a live opening rests as a maker; one placed through the price
  // would be a taker order the venue cancels, pass after pass.
  if (grid.open_on_start === true) return "live-open-on-start-unsupported";
  const leverage = new Decimal(grid.leverage);

  const [notReady] = liveGridReadiness(ctx.limits, {
    budget: new Decimal(grid.sizing.amount),
    leverage,
    otherLiveBudgets: ctx.otherLiveBudgets,
  });
  if (notReady) return liveNotReadyReason(notReady);

  const executing = ctx.executing;
  if (ctx.paperEnabled || executing === null) return "account_unavailable";
  // A grid belongs to one account for good: a stored binding is never replaced,
  // not even by the trader's own start. Only a grid never bound takes the
  // executing account, and only on that confirmation.
  if (ctx.boundAccountId !== undefined && ctx.boundAccountId !== executing.id) return "account_unavailable";
  if (!ctx.bind && ctx.boundAccountId === undefined) return "account_unavailable";
  if (executing.venue !== LIVE_GRID_VENUE) return "live-venue-unsupported";

  const { policy } = ctx;
  if (policy["place-order"] || policy["cancel-order"]) return "live-confirmation-per-order";
  return null;
}

/** What the gate's live grid admission reads (decision 4). */
export interface LiveGridAdmissionPorts {
  grid: (gridId: string) => GridDocument | undefined;
  record: (gridId: string) => GridRuntimeRecord | undefined;
  limits: () => LiveGridLimits;
  /**
   * The budgets every other live grid holds a reservation for (decision 6);
   * `null` when the stores cannot be read — never zero in its place.
   */
  otherLiveBudgets: (gridId: string) => Decimal | null;
  executingAccount: () => LiveExecutingAccount | null;
}

/**
 * States in which a live grid may still close what it holds — and, with
 * `active`, open. The runtime reads the same set when it counts the budgets
 * of the other live grids.
 */
export const LIVE_GRID_RUNNING: ReadonlySet<GridLifecycleStatus> = new Set<GridLifecycleStatus>([
  "active",
  "paused",
  "stopping",
]);

/**
 * Review 2, N3 — the `SYMBOL:side` slots running live grids hold on one
 * account. A position there is the grid's, whether or not an entry names it
 * yet; a neutral grid holds both sides.
 */
export function liveGridHeldSides(
  grids: readonly GridDocument[],
  records: Readonly<Record<string, GridRuntimeRecord>>,
  accountId: string | undefined,
): Set<string> {
  const held = new Set<string>();
  if (accountId === undefined) return held;
  for (const grid of grids) {
    const record = records[grid.id];
    if (!isLiveGrid(grid) || record === undefined || !LIVE_GRID_RUNNING.has(record.status)) continue;
    if (record.liveAccountId !== accountId) continue;
    const symbol = grid.symbol.trim().toUpperCase();
    for (const side of grid.side === "neutral" ? (["long", "short"] as const) : [grid.side]) {
      held.add(`${symbol}:${side}`);
    }
  }
  return held;
}

/**
 * ADR-0031 decision 12 — whether a live grid keeps this account's keys from
 * being edited in place. A `stopping` grid does not: keys the venue revoked
 * must be replaceable, or the stop could never finish.
 */
export function liveGridLocksKeys(
  grids: readonly GridDocument[],
  records: Readonly<Record<string, GridRuntimeRecord>>,
  accountId: string,
): boolean {
  return grids.some((grid) => {
    const record = records[grid.id];
    return (
      isLiveGrid(grid) &&
      record?.liveAccountId === accountId &&
      (record.status === "active" || record.status === "paused")
    );
  });
}

/** What the manual-add hold reads. */
export interface LiveGridHoldPorts {
  grids: () => readonly GridDocument[];
  records: () => Readonly<Record<string, GridRuntimeRecord>>;
  activeAccountId: () => string | undefined;
}

/**
 * Whether a manual order would open or add on a side a running live grid holds.
 * The venue keeps one position per side and cannot split ownership, so the
 * grid's stop-out would close the add with it. Unreadable stores hold
 * everything; a side the order does not name is any side of the symbol.
 */
export function createLiveGridHold(ports: LiveGridHoldPorts): (intent: OrderIntent) => boolean {
  return (intent) => {
    try {
      const held = liveGridHeldSides(
        ports.grids(),
        ports.records(),
        intent.displayed.accountId ?? ports.activeAccountId(),
      );
      const symbol = String(intent.payload.symbol ?? intent.displayed.symbol ?? "")
        .trim()
        .toUpperCase();
      const side = String(intent.payload.side ?? intent.displayed.side ?? "").toUpperCase();
      const sides = side === "BUY" ? ["long"] : side === "SELL" ? ["short"] : ["long", "short"];
      return sides.some((direction) => held.has(`${symbol}:${direction}`));
    } catch {
      return true;
    }
  };
}

/** The clock difference allowed between a fill's time and its position's. */
const POSITION_TIME_SLACK_MS = 5_000;

/** A symbol as rows and positions are compared; an imported row or a venue record can lack it. */
const symbolKey = (symbol: string | undefined): string => String(symbol ?? "").trim().toUpperCase();

/** How long after a grid's end a read it began before can still write a row. */
const LATE_ROW_MS = 10 * 60_000;

/** A closed position as `liveGridMayBook` reads it; a time that cannot be read is 0 or NaN. */
export interface ClosedVenuePosition {
  symbol: string | undefined;
  side: "long" | "short" | undefined;
  /** Venue clock. */
  openedAt: number;
}

/**
 * BUG-1055 — whether a live grid may still journal this closed position itself.
 * One that owes the journal a fill (`owing`) may, whatever became of its run
 * since. Otherwise it runs or ended only just now, and the position opened
 * during that run: a start refuses a position already on the grid's side.
 * Whatever is not known, the account included, counts as the grid's.
 */
export function liveGridMayBook(
  grids: readonly GridDocument[],
  records: Readonly<Record<string, GridRuntimeRecord>>,
  owing: ReadonlySet<string>,
  accountId: string | undefined,
  position: ClosedVenuePosition,
  now = Date.now(),
): boolean {
  const symbol = symbolKey(position.symbol);
  return grids.some((grid) => {
    if (!isLiveGrid(grid)) return false;
    if (symbol !== "" && symbolKey(grid.symbol) !== symbol) return false;
    if (position.side !== undefined && grid.side !== "neutral" && grid.side !== position.side) return false;
    const record = records[grid.id];
    const boundTo = record?.liveAccountId;
    if (accountId !== undefined && boundTo !== undefined && boundTo !== accountId) return false;
    if (owing.has(grid.id)) return true;
    if (record === undefined) return false;
    const { startedAt, endedAt } = record;
    if (!LIVE_GRID_RUNNING.has(record.status)) {
      if (endedAt === undefined || now - endedAt > LATE_ROW_MS) return false;
      if (position.openedAt > endedAt + CLOCK_SKEW_MS) return false;
    }
    return startedAt === undefined || !(position.openedAt > 0) || position.openedAt >= startedAt - CLOCK_SKEW_MS;
  });
}

/**
 * Whether a live grid already journalled this closed venue position, though no
 * row learned its id (a round trip inside a socket gap). The venue holds one
 * position per symbol and side at a time, so a grid fill on that side within
 * the position's lifetime belongs to it.
 */
export interface LiveGridJournalIndex {
  /**
   * Whether a live grid already journalled this closed venue position, though
   * no row learned its id (a round trip inside a socket gap). The venue holds
   * one position per symbol and side at a time, so a grid fill on that side
   * within the position's lifetime belongs to it.
   */
  matches(position: { symbol: string; side: "long" | "short"; openedAt: number; closedAt: number }): boolean;
}

/**
 * The journal read once, so a history sync compares each position against its
 * own symbol and side instead of dating every row again per position.
 */
export function createLiveGridJournalIndex(
  entries: readonly JournalEntry[],
  accountId: string | undefined,
): LiveGridJournalIndex {
  if (accountId === undefined) return { matches: () => false };
  const times = new Map<string, number[]>();
  for (const row of entries) {
    if (row.origin !== "bot" || row.botId === undefined || row.isPaper !== false) continue;
    if (row.provider !== LIVE_GRID_VENUE || row.accountId !== accountId) continue;
    if (row.venuePositionId !== undefined || row.tradeType === undefined) continue;
    const key = `${symbolKey(row.symbol)}:${row.tradeType}`;
    const at = times.get(key) ?? [];
    for (const iso of [row.entryDate, row.exitDate]) {
      if (iso === undefined) continue;
      const when = Date.parse(iso);
      if (!Number.isNaN(when)) at.push(when);
    }
    times.set(key, at);
  }
  for (const at of times.values()) at.sort((a, b) => a - b);
  return {
    matches(position) {
      if (position.openedAt <= 0) return false;
      const at = times.get(`${symbolKey(position.symbol)}:${position.side}`);
      if (at === undefined) return false;
      const from = position.openedAt - POSITION_TIME_SLACK_MS;
      const to = position.closedAt + POSITION_TIME_SLACK_MS;
      // First time at or after the window's start; the rows are sorted.
      let lo = 0;
      let hi = at.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (at[mid] < from) lo = mid + 1;
        else hi = mid;
      }
      return lo < at.length && at[lo] <= to;
    },
  };
}

/**
 * Decision 4 — the gate's admission of a bot's order outside paper. It names
 * a live grid whose bound account is the executing one, on Bitunix, and the
 * account the order was approved for. An opening (`grid`) also needs the
 * run active and the trader's readiness to hold now; a close (`reduce`) needs
 * only a running grid, so switching live grids off or unsetting a limit
 * mid-run stops new openings without trapping the position — as the kill
 * switch lets closes through. Anything unreadable admits nothing.
 */
export function createLiveGridAdmission(
  ports: LiveGridAdmissionPorts,
): (intent: OrderIntent) => boolean {
  return (intent) => {
    try {
      const attribution = intent.attribution;
      if (attribution === undefined) return false;
      const botId = attribution.botId;
      // A bot's grid id and its rule id are the same id (ADR-0026); an intent
      // that names a grid through one and another rule through the other is
      // refused rather than trusted.
      if (attribution.ruleId !== botId) return false;
      const kind = intent.kind;
      if (kind !== "grid" && kind !== "reduce" && kind !== "cancel") return false;
      const grid = ports.grid(botId);
      if (grid === undefined || !isLiveGrid(grid)) return false;
      const record = ports.record(botId);
      const executing = ports.executingAccount();
      if (record === undefined || executing === null) return false;
      if (executing.venue !== LIVE_GRID_VENUE) return false;
      if (record.liveAccountId !== executing.id) return false;
      if (intent.displayed.accountId !== executing.id) return false;
      // A cancel stays allowed on a closed grid: that is how a stop-out or an
      // account switch withdraws what it left resting (decisions 9 and 12).
      if (kind === "cancel") return true;
      if (!LIVE_GRID_RUNNING.has(record.status)) return false;
      if (kind === "reduce") return true;
      if (record.status !== "active") return false;
      // Unread is not zero: counted as nothing, an opening could pass the
      // trader's total (M7).
      const otherLiveBudgets = ports.otherLiveBudgets(grid.id);
      if (otherLiveBudgets === null) return false;
      const refusals = liveGridReadiness(ports.limits(), {
        budget: new Decimal(grid.sizing.amount),
        leverage: new Decimal(grid.leverage ?? "0"),
        otherLiveBudgets,
      });
      return refusals.length === 0;
    } catch {
      return false;
    }
  };
}
