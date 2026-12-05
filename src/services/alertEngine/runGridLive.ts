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
 * action writes a `send` copy of a paper grid and starts it. The start binds
 * the executing account and runs every check; this adds none of its own.
 */

import { ruleSchema } from "../../lib/rules/ruleSchema";
import { isGridPaperOnly } from "./botAccount";
import type { GridActionResult, GridStartOptions } from "./gridRuntime";
import { deleteGrid, getGrid, readGridState, saveGrid } from "./gridStore";
import { deriveLiveGrid } from "./liveGrid";

export interface RunGridLivePorts {
  start: (gridId: string, options?: GridStartOptions) => Promise<GridActionResult>;
  newId: () => string;
  now: () => number;
}

export async function runGridLive(
  paperGridId: string,
  ports: RunGridLivePorts,
  options?: GridStartOptions,
): Promise<GridActionResult> {
  const paper = getGrid(paperGridId);
  if (paper === undefined || !isGridPaperOnly(paper)) return { ok: false, reason: "grid-not-found" };
  const copy = deriveLiveGrid(paper, {
    id: ports.newId(),
    nowMs: ports.now(),
    paperHash: ruleSchema.gridContentHash(paper),
  });
  saveGrid(copy);
  const result = await ports.start(copy.id, options);
  // A refusal that recorded nothing leaves no copy: asking again would pile
  // them up. With a record the run may hold orders, so the copy stays.
  if (!result.ok && readGridState(copy.id) === undefined) deleteGrid(copy.id);
  return result;
}
