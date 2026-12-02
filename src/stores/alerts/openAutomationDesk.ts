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

/*
 * Its own module on purpose: `open-entry` imports the desk window, and the
 * desk's list imports `openAlertPanel`. Together they would close an import
 * cycle (cycle_ratchet.test.ts).
 */

import { ENTRY_POINTS } from "../../lib/navigation/entry-points";
import { openEntry } from "../navigation/open-entry";

/**
 * FEAT-0843 — open the Automation desk, where a bot is made from an alert.
 *
 * Through the rail's own entry, so the composer opens the desk exactly the
 * way the bell does (and clears its unread badge the same way) instead of
 * keeping a second opener that could drift from it.
 */
export function openAutomationDesk(): void {
  const entry = ENTRY_POINTS.find((candidate) => candidate.id === "alerts");
  if (!entry) throw new Error("the Automation desk has no registered entry point");
  openEntry(entry);
}
