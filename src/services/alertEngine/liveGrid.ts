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
import { liveGridReadiness, type LiveGridLimits, type LiveGridRefusal } from "./liveGridReadiness";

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
 * Decision 11 — the confirmations a run would need. A run places, cancels by
 * order and closes; it never sends `cancel-all` (decision 9), so that toggle
 * does not stop a live grid.
 */
export interface LiveRunConfirmations {
  "place-order": boolean;
  "cancel-order": boolean;
  "close-position": boolean;
}

export interface LiveGridContext {
  limits: LiveGridLimits;
  /** The budgets every other live grid holds a reservation for. */
  otherLiveBudgets: Decimal;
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
    provenance: {
      source: paper.provenance.source,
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
  if (!isLiveGrid(grid)) return refuse("not-a-live-grid");
  if (grid.leverage === undefined) return refuse("leverage-required");
  const leverage = new Decimal(grid.leverage);

  const [notReady] = liveGridReadiness(ctx.limits, {
    budget: new Decimal(grid.sizing.amount),
    leverage,
    otherLiveBudgets: ctx.otherLiveBudgets,
  });
  if (notReady) return refuse(liveNotReadyReason(notReady));

  const executing = ctx.executing;
  if (executing === null) return refuse("account_unavailable");
  if (!ctx.bind && ctx.boundAccountId !== executing.id) return refuse("account_unavailable");
  if (executing.venue !== LIVE_GRID_VENUE) return refuse("live-venue-unsupported");

  const { policy } = ctx;
  if (policy["place-order"] || policy["cancel-order"] || policy["close-position"]) {
    return refuse("live-confirmation-per-order");
  }

  const venue = ctx.venue;
  if (venue === null) return refuse("live-venue-settings-unknown");
  if (venue.marginMode !== "ISOLATION") return refuse("live-margin-not-isolated");
  if (!venue.leverage.eq(leverage)) return refuse("live-leverage-mismatch");
  if (grid.side === "neutral" && venue.positionMode !== "HEDGE") {
    return refuse("live-hedge-mode-required");
  }
  return { ok: true, accountId: executing.id };
}

/** What the gate's live grid admission reads (decision 4). */
export interface LiveGridAdmissionPorts {
  grid: (gridId: string) => GridDocument | undefined;
  record: (gridId: string) => GridRuntimeRecord | undefined;
  limits: () => LiveGridLimits;
  executingAccount: () => LiveExecutingAccount | null;
}

/** States in which a live grid may still close what it holds. */
const RUNNING = new Set<GridLifecycleStatus>(["active", "paused", "stopping"]);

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
      const botId = intent.attribution?.botId;
      if (botId === undefined) return false;
      if (intent.kind !== "grid" && intent.kind !== "reduce") return false;
      const grid = ports.grid(botId);
      if (grid === undefined || !isLiveGrid(grid)) return false;
      const record = ports.record(botId);
      const executing = ports.executingAccount();
      if (record === undefined || executing === null) return false;
      if (executing.venue !== LIVE_GRID_VENUE) return false;
      if (record.liveAccountId !== executing.id) return false;
      if (intent.displayed.accountId !== executing.id) return false;
      if (!RUNNING.has(record.status)) return false;
      if (intent.kind === "reduce") return true;
      return record.status === "active" && liveGridReadiness(ports.limits()).length === 0;
    } catch {
      return false;
    }
  };
}
