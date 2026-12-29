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
 * What an import would do to the journal, given what the trader has decided in
 * the review dialog. Pure: the dialog shows this plan and the import writes it.
 */

import { csvService, derivedId, type CsvConflictRow, type CsvParseResult } from "./csvService";
import type { JournalStatus } from "../lib/journalStatus";
import type { JournalEntry } from "../stores/types";
import { symbolKey } from "../lib/symbolInputs";

export type StoredChoice = "replace" | "keep";
/** Which of the rows sharing an ID to take; a number is the row in the file. */
export type ConflictChoice = "none" | "all" | number;

export interface ImportChoices {
  /** Keyed by the status word in lower case. */
  status: Map<string, JournalStatus>;
  conflicts: Map<string, ConflictChoice>;
  /** `seen` is the stored trade the choice was made against. */
  changes: Map<string, { choice: StoredChoice; seen: string }>;
}

export const emptyChoices = (): ImportChoices => ({
  status: new Map(),
  conflicts: new Map(),
  changes: new Map(),
});

export interface ImportChange {
  key: string;
  stored: JournalEntry;
  incoming: JournalEntry;
  /** CSV columns in which the file differs from the stored trade. */
  columns: string[];
  choice: StoredChoice;
  fingerprint: string;
}

export interface ImportPlan {
  added: JournalEntry[];
  changes: ImportChange[];
  unchanged: number;
  conflicts: { id: string; rows: CsvConflictRow[]; choice: ConflictChoice }[];
  unknownStatuses: CsvParseResult["unknownStatuses"];
  unreadable: CsvParseResult["unreadable"];
  skippedCount: number;
  skippedColumns: string[];
  /** Stored trades named by a row that is left out. */
  keptStored: number;
  /** What the import adds or overwrites. */
  writes: JournalEntry[];
}

type ParseOptions = { useUtcDateParsing: boolean };

/** Asks the trader; null is a cancel. */
export type ReviewImport = (text: string, options: ParseOptions) => Promise<ImportChoices | null>;

const DATE_FIELDS = ["date", "entryDate", "exitDate"] as const;
// A UUID may be spelled in either case.
const ID_COLUMNS = new Set(["ID", "Trade ID"]);

const idKey = (id: unknown) => String(id).toLowerCase();

function cells(entry: JournalEntry): { headers: string[]; values: string[] } {
  const [headerLine, ...rest] = csvService.splitCSVRecords(csvService.generateCSVContent([entry]));
  return {
    headers: csvService.splitCSV(headerLine),
    values: csvService.splitCSV(rest.join("\n")).map((v) => csvService.cleanCSVValue(v)),
  };
}

/**
 * A stored trade as the same file would hand it back. Comparing that with an
 * imported row ignores what a CSV cannot hold.
 */
function asImported(entry: JournalEntry, options: ParseOptions): JournalEntry {
  const text = csvService.generateCSVContent([entry]);
  return csvService.parseCSVContentDetailed(text, { ...options, quiet: true }).entries[0] ?? entry;
}

function differingColumns(a: JournalEntry, b: JournalEntry): string[] {
  const left = cells(a);
  const right = cells(b);
  return left.headers.filter((header, i) => {
    if (header === "ID") return false;
    return ID_COLUMNS.has(header)
      ? left.values[i]?.toLowerCase() !== right.values[i]?.toLowerCase()
      : left.values[i] !== right.values[i];
  });
}

const identity = (e: JournalEntry) =>
  [symbolKey(e.symbol), e.tradeType, e.entryPrice?.toString() ?? "", String(e.date).slice(0, 19)];

function resolveConflict(
  id: string,
  rows: CsvConflictRow[],
  choice: ConflictChoice,
  stored: JournalEntry | undefined,
): JournalEntry[] {
  if (choice === "none") return [];
  if (choice !== "all") return rows.filter((r) => r.row === choice).map((r) => r.entry);

  // The row that already is the stored trade keeps the ID, the others get one
  // derived from what they say, so a second import finds them again.
  const wanted = stored ? identity(stored).join("|") : "";
  const keeper = Math.max(0, rows.findIndex((r) => identity(r.entry).join("|") === wanted));
  const seen = new Map<string, number>();
  return rows.map((r, index) => {
    if (index === keeper) return r.entry;
    const base = derivedId(["split", id, ...identity(r.entry)]);
    const nth = (seen.get(base) ?? 0) + 1;
    seen.set(base, nth);
    return { ...r.entry, id: nth > 1 ? `${base}-${nth}` : base };
  });
}

export function buildImportPlan(
  text: string,
  journal: readonly JournalEntry[],
  choices: ImportChoices,
  options: ParseOptions,
): ImportPlan {
  const written = csvService.parseCSVContentDetailed(text, { ...options, quiet: true });
  const parsed =
    choices.status.size > 0
      ? csvService.parseCSVContentDetailed(text, { ...options, quiet: true, statusMap: choices.status })
      : written;

  const stored = new Map(journal.map((entry) => [idKey(entry.id), entry]));
  const conflicts = parsed.conflicts.map((c) => ({
    ...c,
    choice: choices.conflicts.get(c.id) ?? ("none" as ConflictChoice),
  }));
  const resolved = conflicts.flatMap((c) => resolveConflict(c.id, c.rows, c.choice, stored.get(idKey(c.id))));

  const added: JournalEntry[] = [];
  const changes: ImportChange[] = [];
  const writes: JournalEntry[] = [];
  const touched = new Set<string>();
  let unchanged = 0;

  for (const incoming of [...parsed.entries, ...resolved]) {
    const key = idKey(incoming.id);
    const old = stored.get(key);
    if (!old) {
      added.push(incoming);
      writes.push(incoming);
      continue;
    }
    touched.add(key);
    const roundTrip = asImported(old, options);
    const columns = differingColumns(roundTrip, incoming);
    if (columns.length === 0) {
      unchanged++;
      continue;
    }
    const fingerprint = cells(old).values.join("\u0000");
    const made = choices.changes.get(key);
    const choice =
      made?.seen === fingerprint ? made.choice : old.status === "Open" ? "replace" : "keep";
    changes.push({ key, stored: old, incoming, columns, choice, fingerprint });
    if (choice !== "replace") continue;

    // A time the file does not change stays as stored: a CSV drops the
    // milliseconds, and may be read in another time zone than it was written.
    const next: JournalEntry = { ...incoming, id: old.id };
    for (const field of DATE_FIELDS) {
      if (old[field] && roundTrip[field] === incoming[field]) next[field] = old[field] as string;
    }
    writes.push(next);
  }

  const booked = new Set(resolved.map((e) => idKey(e.id)));
  const takenRows = conflicts.reduce(
    (sum, c) => sum + (c.choice === "none" ? 0 : c.choice === "all" ? c.rows.length : 1),
    0,
  );
  const skippedIds = new Set(parsed.skippedIds.map(idKey));
  const keptStored = journal.filter((entry) => {
    const key = idKey(entry.id);
    if (touched.has(key) || booked.has(key)) return false;
    return skippedIds.has(key) || (!!entry.tradeId && skippedIds.has(idKey(entry.tradeId)));
  }).length;

  return {
    added,
    changes,
    unchanged,
    conflicts,
    unknownStatuses: written.unknownStatuses,
    unreadable: parsed.unreadable,
    skippedCount: parsed.skippedCount - takenRows,
    skippedColumns: parsed.skippedColumns,
    keptStored,
    writes,
  };
}
