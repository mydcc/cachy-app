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

import {
  columnKey,
  csvService,
  derivedId,
  type CsvConflictRow,
  type CsvParseResult,
} from "./csvService";
import type { CsvRowFacts } from "../lib/importUnresolvedRows";
import { withResultAsked } from "../lib/journalEntry";
import { CLOSED_JOURNAL_STATUSES, type JournalStatus } from "../lib/journalStatus";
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
  /** IDs stored when the review began: one that is gone was deleted since. */
  known: Set<string>;
  /** Set by a cancel the trader was left no choice about: rows to hold. */
  heldOnCancel?: CsvRowFacts[];
}

export const emptyChoices = (): ImportChoices => ({
  status: new Map(),
  conflicts: new Map(),
  changes: new Map(),
  known: new Set(),
});

export interface ImportChange {
  key: string;
  stored: JournalEntry;
  incoming: JournalEntry;
  /** CSV columns in which the file differs from the stored trade. */
  columns: string[];
  choice: StoredChoice;
  fingerprint: string;
  /** What the file leaves to be guessed; any of it blocks preselecting a replace. */
  missing: ("noCloseDay" | "noResult" | "oldTargets")[];
}

export interface ImportPlan {
  added: JournalEntry[];
  changes: ImportChange[];
  unchanged: number;
  conflicts: { id: string; rows: CsvConflictRow[]; choice: ConflictChoice; allAllowed: boolean }[];
  unknownStatuses: CsvParseResult["unknownStatuses"];
  unreadable: CsvParseResult["unreadable"];
  skippedCount: number;
  skippedColumns: string[];
  /** Stored trades named by a row that is left out. */
  keptStored: number;
  /** Rows left out because their trade was deleted during the review. */
  vanished: number;
  /** Two writes share an ID: nothing may be written. */
  collision: boolean;
  /** Rows that reach the journal neither way; paper rows are not money. */
  unresolved: CsvRowFacts[];
  /** Lines whose trade the journal holds after this import, with its ID. */
  settles: { row: CsvRowFacts; id: string }[];
  /** Lines the writes come from: held if the import is given up or not saved. */
  booking: CsvRowFacts[];
  /** What the import adds or overwrites. */
  writes: JournalEntry[];
}

type ParseOptions = {
  useUtcDateParsing: boolean;
  /** Reuses the reads of one review across its plans. */
  cache?: Map<string, unknown>;
};

/** Asks the trader; null is a cancel. */
export type ReviewImport = (text: string, options: ParseOptions) => Promise<ImportChoices | null>;

// Which CSV columns a stored field is read from. A field that is not listed, or
// whose columns the file lacks, stays as stored.
const FIELD_COLUMNS: Partial<Record<keyof JournalEntry, string[]>> = {
  date: ["Datum", "Uhrzeit"],
  exitDate: ["Exit Date"],
  entryDate: ["Einstiegsdatum"],
  symbol: ["Symbol"],
  tradeType: ["Typ"],
  status: ["Status"],
  accountSize: ["Konto Guthaben"],
  riskPercentage: ["Risiko %"],
  leverage: ["Hebel"],
  fees: ["Gebuehren %"],
  entryPrice: ["Einstieg"],
  exitPrice: ["Exit"],
  mae: ["MAE"],
  mfe: ["MFE"],
  efficiency: ["Efficiency"],
  stopLossPrice: ["Stop Loss"],
  totalRR: ["Gewichtetes R/R"],
  totalNetProfit: ["Gesamt Netto-Gewinn"],
  riskAmount: ["Risiko pro Trade (Waehrung)"],
  totalFees: ["Gesamte Gebuehren"],
  maxPotentialProfit: ["Max. potenzieller Gewinn"],
  notes: ["Notizen"],
  tags: ["Tags"],
  screenshot: ["Screenshot"],
  targets: Array.from({ length: 5 }, (_, i) => [`TP${i + 1} Preis`, `TP${i + 1} %`]).flat(),
  tradeId: ["Trade ID"],
  orderId: ["Order ID"],
  fundingFee: ["Funding Fee"],
  tradingFee: ["Trading Fee"],
  realizedPnl: ["Realized PnL"],
  isManual: ["Is Manual"],
  positionSize: ["Position Size"],
  atrValue: ["ATR"],
  entryFee: ["Entry Fee"],
  exitFee: ["Exit Fee"],
  isPaper: ["Is Paper"],
  origin: ["Origin"],
  botId: ["Bot ID"],
  strategyHash: ["Strategy Hash"],
  accountId: ["Account ID"],
  provider: ["Provider"],
  timeframe: ["Timeframe"],
  unresolvedSince: ["Unresolved Since"],
  exitOrigin: ["Exit Origin"],
  venuePositionId: ["Venue Position ID"],
  resultInCloseRow: ["Result In Close Row"],
  resultIsNet: ["Result Is Net"],
};

const idKey = (id: unknown) => String(id).toLowerCase();

function cells(entry: JournalEntry): { headers: string[]; values: string[] } {
  const [headerLine, ...rest] = csvService.splitCSVRecords(csvService.generateCSVContent([entry]));
  return {
    headers: csvService.splitCSV(headerLine),
    values: csvService.splitCSV(rest.join("\n")).map((v) => csvService.cleanCSVValue(v)),
  };
}

/** The columns, of those the file has, in which two trades differ. */
function differingColumns(a: JournalEntry, b: JournalEntry, columns: ReadonlySet<string>): string[] {
  const left = cells(a);
  const right = cells(b);
  return left.headers.filter((header, i) => {
    const key = columnKey(header);
    if (header === "ID" || !key || !columns.has(key)) return false;
    // A UUID may be spelled in either case.
    return header === "Trade ID"
      ? left.values[i]?.toLowerCase() !== right.values[i]?.toLowerCase()
      : left.values[i] !== right.values[i];
  });
}

/**
 * A stored trade as the same file would hand it back, so that comparing it with
 * an imported row ignores what a CSV cannot hold. Undefined if unreadable.
 */
function asImported(entry: JournalEntry, options: ParseOptions): JournalEntry | undefined {
  const text = csvService.generateCSVContent([entry]);
  // Keyed by the exported text, so a trade that changes is read again.
  const key = `${options.useUtcDateParsing}\u0000${text}`;
  if (options.cache?.has(key)) return options.cache.get(key) as JournalEntry | undefined;
  const { useUtcDateParsing } = options;
  const read = csvService.parseCSVContentDetailed(text, { useUtcDateParsing, quiet: true }).entries[0];
  options.cache?.set(key, read);
  return read;
}

function read(text: string, options: ParseOptions, statusMap?: ImportChoices["status"]): CsvParseResult {
  const { useUtcDateParsing } = options;
  const key = `file\u0000${useUtcDateParsing}\u0000${JSON.stringify([...(statusMap ?? [])])}\u0000${text}`;
  const known = options.cache?.get(key);
  if (known) return known as CsvParseResult;
  const result = csvService.parseCSVContentDetailed(text, { useUtcDateParsing, quiet: true, statusMap });
  options.cache?.set(key, result);
  return result;
}

const closes = (from: JournalEntry, to: JournalEntry) =>
  !CLOSED_JOURNAL_STATUSES.has(from.status) && CLOSED_JOURNAL_STATUSES.has(to.status);

// Figures worked out from these no longer apply once one of them changes.
const DETAIL_INPUTS = [
  "symbol",
  "tradeType",
  "entryPrice",
  "stopLossPrice",
  "leverage",
  "fees",
  "accountSize",
  "riskPercentage",
  "targets",
];

/** A stored trade with what its row states, and nothing else, changed. */
function merged(
  old: JournalEntry,
  incoming: JournalEntry,
  stated: ReadonlySet<string>,
  options: ParseOptions,
): JournalEntry {
  const before = asImported(old, options);
  const updates: Record<string, unknown> = {};
  const next = incoming as unknown as Record<string, unknown>;
  const was = (before ?? old) as unknown as Record<string, unknown>;

  for (const [field, needed] of Object.entries(FIELD_COLUMNS)) {
    // An empty cell, or one the parser cannot use, never removes a stored value.
    if (!needed.some((column) => stated.has(column))) continue;
    // A stated flag reads as undefined when it is false.
    if (next[field] === undefined && field !== "resultInCloseRow" && field !== "resultIsNet") continue;
    // Targets are a list: a new one has to state every place of the stored one.
    if (
      field === "targets" &&
      Array.from({ length: Math.max(old.targets?.length ?? 0, 1) }, (_, i) => i + 1).some(
        (n) => !stated.has(`TP${n} Preis`) || !stated.has(`TP${n} %`),
      )
    )
      continue;
    if (JSON.stringify(next[field]) !== JSON.stringify(was[field])) updates[field] = next[field];
  }

  const finished =
    CLOSED_JOURNAL_STATUSES.has(incoming.status) &&
    stated.has("Gesamt Netto-Gewinn") &&
    // Beside a synced position's unrealised figure, only another one is a result.
    (!old.resultIsNet || "totalNetProfit" in updates);
  if (old.unresolvedSince) {
    // A missing result keeps its day until the file states a finished one.
    delete updates.unresolvedSince;
    if (finished) updates.unresolvedSince = undefined;
  }
  if (DETAIL_INPUTS.some((field) => field in updates)) updates.calculatedTpDetails = [];

  const asked = withResultAsked(old, updates as Partial<JournalEntry>) as Partial<JournalEntry>;
  // The day the file states beats the moment of this import.
  if (!old.unresolvedSince && asked.unresolvedSince && updates.unresolvedSince) {
    asked.unresolvedSince = updates.unresolvedSince as string;
  }
  const result: JournalEntry = { ...old, ...asked, id: old.id };
  // A trade closed here needs a close day; the parser takes the entry day for none.
  if (!result.exitDate && closes(old, result)) result.exitDate = incoming.exitDate;
  return result;
}

const identity = (e: JournalEntry) =>
  [symbolKey(e.symbol), e.tradeType, e.entryPrice?.toString() ?? "", String(e.date).slice(0, 19)];

/** The rows of one ID as separate trades, or null if the stored one cannot be told apart. */
function splitRows(
  id: string,
  rows: CsvConflictRow[],
  stored: ReadonlyMap<string, JournalEntry>,
  columns: ReadonlySet<string>,
  options: ParseOptions,
): JournalEntry[] | null {
  const same = (a: JournalEntry, b: JournalEntry) =>
    differingColumns(asImported(a, options) ?? a, b, columns).length === 0;
  const old = stored.get(idKey(id));
  let keeper = 0;
  if (old) {
    const equal = rows.findIndex((r) => same(old, r.entry));
    const alike = rows.flatMap((r, i) => (identity(r.entry).join() === identity(old).join() ? [i] : []));
    if (equal >= 0) keeper = equal;
    else if (alike.length === 1) keeper = alike[0];
    else return null;
  }

  // IDs derived from what a row says, so a second import finds them again,
  // whatever order the rows come in.
  const bases = rows.map((r) => derivedId(["split", id, ...identity(r.entry)]));
  const taken = new Set<string>();
  const ids: (string | undefined)[] = rows.map((_, i) => (i === keeper ? id : undefined));
  const candidates = (i: number) =>
    rows.map((_, n) => (n ? `${bases[i]}-${n + 1}` : bases[i])).filter((c) => !taken.has(c));
  const assign = (i: number, value: string) => {
    ids[i] = value;
    taken.add(value);
  };
  rows.forEach((r, i) => {
    if (ids[i]) return;
    const found = candidates(i).find((c) => stored.has(c) && same(stored.get(c) as JournalEntry, r.entry));
    if (found) assign(i, found);
  });
  rows.forEach((_, i) => {
    if (ids[i]) return;
    const free = candidates(i);
    assign(i, free.find((c) => stored.has(c)) ?? free[0]);
  });
  return rows.map((r, i) => (i === keeper ? r.entry : { ...r.entry, id: ids[i] as string }));
}

export function buildImportPlan(
  text: string,
  journal: readonly JournalEntry[],
  choices: ImportChoices,
  options: ParseOptions,
): ImportPlan {
  const written = read(text, options);
  const parsed = choices.status.size > 0 ? read(text, options, choices.status) : written;
  const { columns } = parsed;
  const statedBy = new Map<JournalEntry, ReadonlySet<string>>();
  const stated = (entry: JournalEntry) => statedBy.get(entry) ?? parsed.stated.get(entry) ?? new Set<string>();

  const stored = new Map(journal.map((entry) => [idKey(entry.id), entry]));
  const resolved: JournalEntry[] = [];
  let takenRows = 0;
  const picked: string[][] = [];
  const conflicts = parsed.conflicts.map((c) => {
    const choice = choices.conflicts.get(c.id) ?? ("none" as ConflictChoice);
    const split = splitRows(c.id, c.rows, stored, columns, options);
    const taken =
      choice === "all" ? (split ?? []) : c.rows.filter((r) => r.row === choice).map((r) => r.entry);
    // A split row is a copy under another ID; it states what its original does.
    if (choice === "all") {
      split?.forEach((entry, i) => statedBy.set(entry, stated(c.rows[i].entry)));
    }
    resolved.push(...taken);
    takenRows += taken.length;
    picked.push(taken.map((entry) => idKey(entry.id)));
    return { ...c, choice: choice === "all" && !split ? ("none" as const) : choice, allAllowed: !!split };
  });

  const added: JournalEntry[] = [];
  const changes: ImportChange[] = [];
  const writes: JournalEntry[] = [];
  const touched = new Set<string>();
  let unchanged = 0;
  let vanished = 0;
  // Trades the journal holds as the file says, once written.
  const booked = new Set<string>();
  // Of those, the ones the journal holds as closed.
  const closed = new Set<string>();
  const book = (key: string, entry: JournalEntry) => {
    booked.add(key);
    if (CLOSED_JOURNAL_STATUSES.has(entry.status)) closed.add(key);
  };
  // A close the file states that nobody chose to book or to leave.
  const undecided = new Set<string>();

  for (const incoming of [...parsed.entries, ...resolved]) {
    const key = idKey(incoming.id);
    const old = stored.get(key);
    if (!old) {
      // Deleted while the trader was deciding: not to be booked again.
      if (choices.known.has(key)) vanished++;
      else {
        added.push(incoming);
        writes.push(incoming);
        book(key, incoming);
      }
      continue;
    }
    touched.add(key);
    const next = merged(old, incoming, stated(incoming), options);
    const differing = differingColumns(asImported(old, options) ?? old, next, columns);
    if (differing.length === 0) {
      unchanged++;
      book(key, next);
      continue;
    }
    // Both sides of the decision: everything stored, and what the row says.
    const fingerprint = JSON.stringify([old, incoming]);
    // Another instrument or direction under one ID is not preselected.
    const another = symbolKey(old.symbol) !== symbolKey(incoming.symbol) || old.tradeType !== incoming.tradeType;
    const missing: ImportChange["missing"] = [];
    if (closes(old, next)) {
      if (!stated(incoming).has("Exit Date")) missing.push("noCloseDay");
      if (!stated(incoming).has("Gesamt Netto-Gewinn")) missing.push("noResult");
    }
    const moved = !!next.entryPrice && !next.entryPrice.equals(old.entryPrice ?? 0);
    if (moved && old.targets?.length && JSON.stringify(next.targets) === JSON.stringify(old.targets)) missing.push("oldTargets");
    const made = choices.changes.get(key);
    // A choice made for another state of the trade writes nothing.
    const choice = made
      ? made.seen === fingerprint
        ? made.choice
        : "keep"
      : old.status === "Open" && !another && missing.length === 0
        ? "replace"
        : "keep";
    changes.push({ key, stored: old, incoming: next, columns: differing, choice, fingerprint, missing });
    if (choice === "replace") {
      writes.push(next);
      book(key, next);
    } else if (made?.seen !== fingerprint && closes(old, incoming)) undecided.add(key);
  }

  const taken = new Set(resolved.map((e) => idKey(e.id)));
  const skippedIds = new Set(parsed.skippedIds.map(idKey));
  const keptStored = journal.filter((entry) => {
    const key = idKey(entry.id);
    if (touched.has(key) || taken.has(key)) return false;
    return skippedIds.has(key) || (!!entry.tradeId && skippedIds.has(idKey(entry.tradeId)));
  }).length;

  // A line that never became an entry is held. So is a close left undecided.
  const unresolved: CsvRowFacts[] = [...parsed.skipped];
  const settles: ImportPlan["settles"] = [];
  for (const entry of parsed.entries) {
    const facts = parsed.rowOf.get(entry);
    const id = idKey(entry.id);
    if (!facts) continue;
    if (booked.has(id)) settles.push({ row: facts, id });
    else if (undecided.has(id)) unresolved.push({ ...facts, column: "Status" });
  }
  // Picking one row of a shared ID decides the others only once it is booked as
  // closed: until then another row may name a loss the journal lacks.
  const factsOf = new Map(parsed.rows.map((facts) => [facts.row, facts]));
  conflicts.forEach((conflict, n) => {
    const ids = picked[n];
    const rows = conflict.rows.flatMap((r) => factsOf.get(r.row) ?? []);
    if (ids.length > 0 && ids.every((id) => booked.has(id))) {
      rows.forEach((facts, i) => {
        const all = ids.length > 1;
        if (all || facts.row === conflict.choice || facts.open || closed.has(ids[0])) {
          settles.push({ row: facts, id: ids[all ? i : 0] });
        } else unresolved.push({ ...facts, column: "ID" });
      });
    } else if (ids.length === 0 || ids.some((id) => undecided.has(id))) {
      unresolved.push(...rows.map((facts) => ({ ...facts, column: "ID" })));
    }
  });

  const writtenIds = new Set(writes.map((e) => idKey(e.id)));
  const booking = new Map<number, CsvRowFacts>();
  const addBooking = (facts: CsvRowFacts | undefined) => {
    if (facts && !facts.paper) booking.set(facts.row, facts);
  };
  for (const entry of parsed.entries) if (writtenIds.has(idKey(entry.id))) addBooking(parsed.rowOf.get(entry));
  conflicts.forEach((conflict, n) => {
    if (picked[n].some((id) => writtenIds.has(id))) conflict.rows.forEach((r) => addBooking(factsOf.get(r.row)));
  });
  // Nothing of a colliding file is written, so none of it is settled.
  const collision = writtenIds.size !== writes.length;
  if (collision) {
    const held = new Set(unresolved.map((row) => row.row));
    for (const facts of booking.values()) if (!held.has(facts.row)) unresolved.push({ ...facts, column: "ID" });
  }

  const leftOpen = conflicts.some((c) => c.choice !== "all");
  const unreadableColumns = parsed.unreadable.map((u) => u.column).filter(Boolean);
  const unknownColumn = parsed.skippedColumns.filter((name) => columnKey(name) === "Status");
  const idColumn = parsed.skippedColumns.filter((name) => columnKey(name) === "ID");

  return {
    added,
    changes,
    unchanged,
    conflicts,
    unknownStatuses: written.unknownStatuses,
    unreadable: parsed.unreadable,
    skippedCount: parsed.skippedCount - takenRows,
    skippedColumns: [
      ...new Set([...unreadableColumns, ...unknownColumn, ...(leftOpen ? idColumn : [])]),
    ],
    keptStored,
    vanished,
    collision,
    unresolved: unresolved.filter((row) => !row.paper),
    settles: collision ? [] : settles,
    booking: [...booking.values()],
    writes,
  };
}
