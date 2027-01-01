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
 * FEAT-0879 stage 4 — "Run live" (ADR-0031 decision 2): the trader's confirmed
 * action derives a `send` copy of a paper grid and starts it. The start binds
 * the executing account, runs every check and stores the copy once they all
 * passed (BUG-1033); this adds no check of its own.
 */

import { ruleRefusalOf } from "./gridPlacementRefusal";
import { isRuleRefusedError, ruleSchema } from "../../lib/rules/ruleSchema";
import type { GridDocument } from "../../lib/rules/types";
import { logger } from "../logger";
import { isGridPaperOnly } from "./botAccount";
import { gridConfirmationRevision, type GridActionResult, type GridStartOptions } from "./gridRuntime";
import { deleteGrid, getGrid, patchGridState, readGridState } from "./gridStore";
import { deriveLiveGrid } from "./liveGrid";
import { gridJournalHold } from "./liveGridFillHold";

export interface RunGridLivePorts {
  start: (gridId: string, options?: GridStartOptions) => Promise<GridActionResult>;
  newId: () => string;
  now: () => number;
}

export interface RunGridLiveOptions extends GridStartOptions {
  /**
   * BUG-0976 (review) — the paper grid the trader confirmed, as
   * `gridConfirmationRevision` returns it. An edit made before the copy is
   * derived refuses the run; the copy's own revision is checked at its start.
   */
  expectedPaperRevision?: string;
}

export async function runGridLive(
  paperGridId: string,
  ports: RunGridLivePorts,
  options?: RunGridLiveOptions,
): Promise<GridActionResult> {
  const paper = getGrid(paperGridId);
  if (paper === undefined || !isGridPaperOnly(paper)) return { ok: false, reason: "grid-not-found" };
  const { expectedPaperRevision, ...rest } = options ?? {};
  let copy: GridDocument;
  let copyRevision: string;
  try {
    if (
      expectedPaperRevision !== undefined &&
      gridConfirmationRevision(paper) !== expectedPaperRevision
    ) {
      return { ok: false, reason: "grid-changed" };
    }
    copy = deriveLiveGrid(paper, {
      id: ports.newId(),
      nowMs: ports.now(),
      paperHash: ruleSchema.gridContentHash(paper),
    });
    copyRevision = gridConfirmationRevision(copy);
  } catch (e) {
    if (isRuleRefusedError(e)) return { ok: false, ...ruleRefusalOf(e) };
    logger.error("alerts", `[RunLive] Could not validate the copy of ${paperGridId}`, e);
    return { ok: false, reason: "start-failed" };
  }
  const result = await ports.start(copy.id, {
    ...rest,
    expectedGridRevision: copyRevision,
    unsavedGrid: copy,
  });
  if (result.ok) return result;
  try {
    settleRefusedCopy(copy.id, result.ordersSentOn);
  } catch (e) {
    // An unreadable store cannot say what the copy holds, so it stays.
    logger.error("alerts", `[RunLive] Could not settle the refused copy ${copy.id}`, e);
  }
  return result;
}

/** Removes the copy of a refused start, unless it may still own an order or a fill. */
function settleRefusedCopy(copyId: string, ordersSentOn: string | undefined): void {
  if (readGridState(copyId) !== undefined) return;
  // BUG-0887: once a placement was tried (a thrown one may still have reached
  // the venue) only the copy can journal its fill. It stays, closed and bound
  // to that account.
  if (ordersSentOn !== undefined) {
    patchGridState(copyId, { status: "closed", liveAccountId: ordersSentOn, openSlots: [] });
    return;
  }
  // Stored, but it neither tried nor recorded anything: asking again would
  // pile such copies up.
  if (gridJournalHold(copyId) === null) deleteGrid(copyId);
}
