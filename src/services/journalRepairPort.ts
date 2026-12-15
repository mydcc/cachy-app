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
 * Journal port for `dataRepairService`.
 *
 * The repair service reads the journal and writes repaired entries back. Doing
 * that through a direct `stores/journal.svelte` import is both an uphill
 * `services -> stores` edge and one half of a cycle: the journal imports the
 * repair service lazily to fill missing ATR values after load (BUG-0852 keeps
 * that lazy import on purpose). The store registers itself here instead, so
 * the edge runs `stores -> services` and the cycle is gone.
 *
 * Only a type import crosses into `stores/` — the shape the entry has, not the
 * store that holds it.
 */

import type { JournalEntry } from "../stores/types";

export interface JournalRepairPort {
  /** The live journal list. Read at call time; never copied by the port. */
  readonly entries: readonly JournalEntry[];
  /** Persists one repaired entry. */
  updateEntry(entry: JournalEntry): void;
  /** Atomically merges partial fields into the current entry by ID to avoid stale-snapshot overwrites. */
  patchEntry?(id: string | number, partial: Partial<JournalEntry>): void;
  /** Atomically merges partial fields across multiple entries in one store update. */
  patchEntries?(
    patches: ReadonlyArray<{ id: string | number; partial: Partial<JournalEntry> }>,
  ): number;
}

let registered: JournalRepairPort | null = null;

/** Called once by `stores/journal.svelte.ts` when the store is constructed. */
export function registerJournalRepairPort(port: JournalRepairPort): void {
  registered = port;
}

/**
 * The registered port. Throws instead of returning an empty journal: a repair
 * that silently found nothing to do would look like a clean journal.
 */
export function journalRepairPort(): JournalRepairPort {
  if (!registered) {
    throw new Error(
      "Journal repair port is not registered; stores/journal.svelte.ts registers it at module load",
    );
  }
  return registered;
}
