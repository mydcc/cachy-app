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

import { get } from "svelte/store";
import { groupThousands } from "../lib/i18n/formatDecimal";
import { _ } from "../locales/i18n";
import { parseExternalNumber } from "../utils/externalNumber";
import {
  parseDateString,
} from "../utils/utils";
import { normalizeJournalEntry, normalizeRepairTimeframe } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import {
  KNOWN_JOURNAL_STATUSES,
  type JournalStatus,
  CLOSED_JOURNAL_STATUSES,
} from "../lib/journalStatus";
import { MAX_ID, MAX_TEXT, type CsvRowFacts } from "../lib/importUnresolvedRows";
import { Decimal } from "decimal.js";
import { symbolKey } from "../lib/symbolInputs";
import { isRiskUnknown } from "../lib/calculators/stats";
import { UNKNOWN_DIRECTION } from "../lib/tradeDirection";

const MAX_IMPORT_COLUMNS = 200;

/** German spreadsheets save with semicolons; no known header contains either. */
function detectSeparator(text: string): "," | ";" {
  const header = (/^.*\S.*$/m.exec(text)?.[0] ?? "").replace(/"[^"]*"/g, "");
  return !header.includes(",") && header.includes(";") ? ";" : ",";
}

/**
 * Walks CSV text and reports every separator and line break outside quotes.
 * A quote opens a quoted field only as the field's first character; anywhere
 * else it is text. Returns where the first badly closed field opened.
 */
function scanCSV(
  text: string,
  separator: "," | ";",
  onBreak: (at: number, length: number, endsRecord: boolean) => void,
): number | null {
  let quoted = false;
  let closed = false;
  let fieldStart = true;
  let openedAt = 0;
  let badAt: number | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') continue;
      if (text[i + 1] === '"') {
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === separator || ch === "\n" || ch === "\r") {
      const length = ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      onBreak(i, length, ch !== separator);
      i += length - 1;
      fieldStart = true;
      closed = false;
    } else if (/\S/.test(ch)) {
      if (closed) badAt ??= openedAt;
      if (fieldStart && ch === '"') {
        quoted = true;
        openedAt = i;
      }
      fieldStart = false;
    }
  }

  return quoted ? (badAt ?? openedAt) : badAt;
}

/**
 * CSV import validation (BUG-0727).
 *
 * The journal knows long, short and a direction the sync could not read
 * (BUG-1048); any other string would pass for that one. The screenshot becomes an
 * `<img src>`, so a `javascript:` or `data:` URL must not survive the import.
 */
// Common export spellings are accepted and stored as the canonical ones.
const TRADE_TYPE_ALIASES: Record<string, string> = {
  long: "long",
  buy: "long",
  short: "short",
  sell: "short",
  [UNKNOWN_DIRECTION]: UNKNOWN_DIRECTION,
};

function normalizeTradeType(raw: string): string {
  const value = raw.trim().toLowerCase();
  const normalized = TRADE_TYPE_ALIASES[value];
  if (!normalized) {
    throw new CsvCellError("Typ");
  }
  return normalized;
}

function safeScreenshotUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    // Store the normalized form whose scheme was checked, not the raw spelling.
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/** A cell that skips its row. Carries the column only: cells can hold anything. */
class CsvCellError extends Error {
  constructor(readonly column: string) {
    super(`Unreadable cell in column ${column}`);
  }
}

// In a semicolon file the comma is the decimal sign, so "65.000" may well be
// sixty-five thousand (BUG-1070).
const LONE_POINT_GROUP = /^[+-]?[1-9]\d{0,2}\.\d{3}$/;

// Only what says one thing. `parseDateString` otherwise falls back to the
// browser's own reading, which takes "05.03.26" for 3 May (BUG-1070).
const IMPORT_DATE = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\.(\d{1,2})\.(\d{4}))$/;
const IMPORT_TIME = /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?$/;

function isCalendarDay(text: string): boolean {
  const match = IMPORT_DATE.exec(text);
  if (!match) return false;
  const year = Number(match[1] ?? match[6]); // audit: safe — calendar field of an imported date
  const month = Number(match[2] ?? match[5]); // audit: safe — calendar field of an imported date
  const day = Number(match[3] ?? match[4]); // audit: safe — calendar field of an imported date
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The journal status a cell names, in any capitalisation. Anything else skips
 * the row: `coerceJournalStatus` would book it as closed (BUG-1075).
 */
function readStatusCell(
  raw: string | undefined,
  column: string,
  mapped?: ReadonlyMap<string, JournalStatus>,
): JournalStatus {
  const written = raw?.trim().toLowerCase();
  const status =
    KNOWN_JOURNAL_STATUSES.find((s) => s.toLowerCase() === written) ??
    // The trader's own word for a status, assigned for this import.
    (written ? mapped?.get(written) : undefined);
  if (!status) throw new CsvCellError(column);
  return status;
}

/** A day, which must be written, and an optional time. */
function readDate(
  date: string,
  time: string,
  dateColumn: string,
  timeColumn: string,
): Date {
  const day = date?.trim() ?? "";
  const clock = time?.trim() ?? "";
  // `parseDateString` answers an empty day with the current time.
  if (!isCalendarDay(day)) throw new CsvCellError(dateColumn);
  if (clock && !IMPORT_TIME.test(clock)) throw new CsvCellError(timeColumn);
  const parsed = parseDateString(day, clock.replace(/^(\d):/, "0$1:"));
  if (Number.isNaN(parsed.getTime())) throw new CsvCellError(dateColumn);
  return parsed;
}

// Cachy's export of a stored date nobody can read. It comes back as it was
// stored, instead of costing the row (BUG-1075).
const UNREADABLE = "unreadable:";

/** Whether an exported date cell would be read again. */
function isReadableDate(value: string): boolean {
  try {
    return readOptionalDate({ value }, "value") !== undefined;
  } catch (err) {
    if (err instanceof CsvCellError) return false;
    throw err;
  }
}

// Ids the journal takes as written: UUID v4, up to 15 digits, or one an earlier
// import derived (Cachy's export hands it back).
const KEPT_ID =
  /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0|[1-9]\d{0,14}|csv-[0-9a-f]{16}(-\d{1,4})?)$/i;

// A spreadsheet's "1,23E+15" stands for many different long ids.
const SHORTENED_ID = /^\d+([.,]\d+)?e\+?\d+$/i;

/** FNV-1a, 64 bit. Not cryptographic: it only has to repeat itself (BUG-1076). */
export function derivedId(parts: string[]): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(JSON.stringify(parts))) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `csv-${hash.toString(16).padStart(16, "0")}`;
}

/** What a row says about itself, for keeping it when it is not imported. */
function rowFacts(
  row: number,
  entry: Record<string, string>,
  values: readonly string[],
  shifted: boolean,
): CsvRowFacts {
  const text = (column: string) => (entry[column]?.trim() ?? "").slice(0, MAX_TEXT);
  // An exported unreadable value is repeated as it is: here it states no date.
  const stated = !shifted && !entry["Exit Date"]?.trim().startsWith(UNREADABLE);
  let exitAt: string | undefined;
  try {
    exitAt = stated ? readOptionalDate(entry, "Exit Date") : undefined;
  } catch (err) {
    if (!(err instanceof CsvCellError)) throw err;
  }
  return {
    key: derivedId(["row", ...values]),
    row,
    id: (entry.ID?.trim().toLowerCase() ?? "").slice(0, MAX_ID),
    symbol: text("Symbol"),
    status: text("Status"),
    amount: text("Gesamt Netto-Gewinn"),
    paper: !shifted && FLAGS.get(text("Is Paper").toLowerCase()) === true,
    open: !shifted && text("Status").toLowerCase() === "open",
    ...(exitAt ? { exitAt } : {}),
  };
}

/** An ISO timestamp, or a day with optional time. */
function readOptionalDate(
  entry: Record<string, string>,
  column: string,
): string | undefined {
  const raw = entry[column]?.trim();
  if (!raw) return undefined;
  if (raw.startsWith(UNREADABLE)) return raw.slice(UNREADABLE.length);
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const parsed = new Date(raw);
    if (!isCalendarDay(raw.slice(0, 10)) || Number.isNaN(parsed.getTime())) {
      throw new CsvCellError(column);
    }
    return parsed.toISOString();
  }
  const [day, time = "", ...rest] = raw.split(/\s+/);
  if (rest.length > 0) throw new CsvCellError(column);
  return readDate(day, time, column, column).toISOString();
}

// German spreadsheets rewrite true and false on save.
const FLAGS = new Map([
  ["true", true],
  ["false", false],
  ["wahr", true],
  ["falsch", false],
]);

function readFlagCell(entry: Record<string, string>, column: string): boolean | undefined {
  const raw = entry[column]?.trim().toLowerCase();
  if (!raw) return undefined;
  const flag = FLAGS.get(raw);
  if (flag === undefined) throw new CsvCellError(column);
  return flag;
}

/** The internal key of a take-profit header such as "TP1 Price". */
function targetKey(header: string): string | undefined {
  const match = /^TP(\d+)\s*(Preis|Price|%)/.exec(header);
  return match ? `TP${match[1]} ${match[2] === "%" ? "%" : "Preis"}` : undefined;
}

/**
 * Spellings of "no value" that have always been imported as zero. The entry
 * price is the exception: such a row is skipped (BUG-1075).
 */
const PLACEHOLDER = /^(n\/a|na|null|-|–|—)$/i;

/**
 * A number cell of an imported row, or undefined when empty. A cell that cannot
 * be read without guessing throws, which skips and counts the row (BUG-1067).
 */
function readNumberCell(
  entry: Record<string, string>,
  column: string,
  separator: string,
): Decimal | undefined {
  const raw = entry[column]?.trim();
  if (!raw) return undefined;
  if (PLACEHOLDER.test(raw)) return new Decimal(0);
  const value =
    separator === ";" && LONE_POINT_GROUP.test(raw) ? null : parseExternalNumber(raw);
  if (value === null) throw new CsvCellError(column);
  return value;
}

// Every header an import understands, and the key it is read under.
const HEADER_MAP: { [key: string]: string } = {
    ID: "ID",
    Datum: "Datum",
    Date: "Datum",
    Uhrzeit: "Uhrzeit",
    Time: "Uhrzeit",
    Symbol: "Symbol",
    Typ: "Typ",
    Type: "Typ",
    Status: "Status",
    "Konto Guthaben": "Konto Guthaben",
    "Account Balance": "Konto Guthaben",
    "Risiko %": "Risiko %",
    "Risk %": "Risiko %",
    Hebel: "Hebel",
    Leverage: "Hebel",
    "Gebuehren %": "Gebuehren %",
    "Fees %": "Gebuehren %",
    Einstieg: "Einstieg",
    "Entry Price": "Einstieg",
    Entry: "Einstieg",
    Exit: "Exit",
    "Exit Price": "Exit",
    MAE: "MAE",
    MFE: "MFE",
    Efficiency: "Efficiency",
    "Stop Loss": "Stop Loss",
    "Gewichtetes R/R": "Gewichtetes R/R",
    "Weighted R/R": "Gewichtetes R/R",
    "Gesamt Netto-Gewinn": "Gesamt Netto-Gewinn",
    "Total Net Profit": "Gesamt Netto-Gewinn",
    "Risiko pro Trade (Waehrung)": "Risiko pro Trade (Waehrung)",
    "Risk Amount": "Risiko pro Trade (Waehrung)",
    "Gesamte Gebuehren": "Gesamte Gebuehren",
    "Total Fees": "Gesamte Gebuehren",
    "Max. potenzieller Gewinn": "Max. potenzieller Gewinn",
    "Max Potential Profit": "Max. potenzieller Gewinn",
    Notizen: "Notizen",
    Notes: "Notizen",
    Tags: "Tags",
    Screenshot: "Screenshot",
    Bild: "Screenshot",
    Image: "Screenshot",
    "Funding Fee": "Funding Fee",
    "Trading Fee": "Trading Fee",
    "Realized PnL": "Realized PnL",
    "Is Manual": "Is Manual",
    "Trade ID": "Trade ID",
    "Order ID": "Order ID",
    "Entry Date": "Einstiegsdatum",
    Einstiegsdatum: "Einstiegsdatum",
    "Exit Date": "Exit Date",
    "Position Size": "Position Size",
    ATR: "ATR",
    "Entry Fee": "Entry Fee",
    "Exit Fee": "Exit Fee",
    "Is Paper": "Is Paper",
    Origin: "Origin",
    "Bot ID": "Bot ID",
    "Strategy Hash": "Strategy Hash",
    "Account ID": "Account ID",
    Provider: "Provider",
    Timeframe: "Timeframe",
    "Unresolved Since": "Unresolved Since",
    "Exit Origin": "Exit Origin",
    "Venue Position ID": "Venue Position ID",
    "Result In Close Row": "Result In Close Row",
    "Result Is Net": "Result Is Net",
    "Current Stop": "Current Stop",
  };

/** The internal key a CSV header is read under, if it is one the import knows. */
export function columnKey(header: string): string | undefined {
  return Object.hasOwn(HEADER_MAP, header) ? HEADER_MAP[header] : targetKey(header);
}

export interface CsvConflictRow {
  row: number;
  entry: JournalEntry;
}

export interface CsvParseResult {
  entries: JournalEntry[];
  skippedCount: number;
  skippedColumns: string[];
  skippedIds: string[];
  /** Status words the journal does not know, with how many rows use each. */
  unknownStatuses: { key: string; word: string; rows: number }[];
  /** Differing rows that share an ID; none of them is in `entries`. */
  conflicts: { id: string; rows: CsvConflictRow[] }[];
  /** Rows left out for another reason. An empty column names the row's shape. */
  unreadable: { row: number; column: string; value: string; duplicate?: true }[];
  /** Every data row, in file order. */
  rows: CsvRowFacts[];
  /** Rows that could not be read. */
  skipped: (CsvRowFacts & { column: string })[];
  /** The keys of the columns the file has. */
  columns: ReadonlySet<string>;
  /** For every parsed entry, the keys whose cell in its row says something. */
  stated: WeakMap<JournalEntry, ReadonlySet<string>>;
  /** The line every parsed entry was read from. */
  rowOf: WeakMap<JournalEntry, CsvRowFacts>;
}

export const csvService = {
  /**
   * Formats a Decimal/number preserving full precision when it exceeds `minDecimals`.
   */
  formatCsvDecimal(
    val: Decimal | number | string | undefined | null,
    minDecimals: number,
  ): string {
    if (val === undefined || val === null || val === "") return "";
    const d = val instanceof Decimal ? val : new Decimal(val);
    if (!d.isFinite()) return "";
    return d.decimalPlaces() > minDecimals ? d.toString() : d.toFixed(minDecimals);
  },

  /**
   * RFC-4180 field quoting with CSV formula injection protection.
   */
  quoteCSVField(val: string | number | undefined | null): string {
    const escaped = this.escapeCSVValue(val);
    if (escaped === "") return "";
    if (/[",\n\r]/.test(escaped)) {
      return `"${escaped.replace(/"/g, '""')}"`;
    }
    return escaped;
  },

  /**
   * Splits CSV text into logical records on newlines outside quoted fields.
   * A quoted field that is not closed properly refuses the whole text, so two
   * rows are never read as one (BUG-1093).
   */
  splitCSVRecords(text: string): string[] {
    const records: string[] = [];
    let start = 0;
    const take = (end: number) => {
      const record = text.slice(start, end);
      if (record.trim() !== "") records.push(record);
    };
    const badQuote = scanCSV(text, detectSeparator(text), (at, length, endsRecord) => {
      if (!endsRecord) return;
      take(at);
      start = at + length;
    });

    if (badQuote !== null) {
      const line = text.slice(0, badQuote).split(/\r\n|\r|\n/).length;
      throw new Error(
        get(_)("journal.csvBadQuote", { values: { line: groupThousands(String(line)) } }),
      );
    }

    take(text.length);
    return records;
  },

  /**
   * Generates raw CSV content (without data: URI prefix) from JournalEntry objects.
   * Includes protection against CSV Injection (Formula Injection) and preserves full Decimal precision.
   */
  generateCSVContent(journalData: JournalEntry[]): string {
    const headers = [
      "ID",
      "Datum",
      "Uhrzeit",
      "Symbol",
      "Typ",
      "Status",
      "Konto Guthaben",
      "Risiko %",
      "Hebel",
      "Gebuehren %",
      "Einstieg",
      "Exit",
      "MAE",
      "MFE",
      "Efficiency",
      "Stop Loss",
      "Gewichtetes R/R",
      "Gesamt Netto-Gewinn",
      "Risiko pro Trade (Waehrung)",
      "Gesamte Gebuehren",
      "Max. potenzieller Gewinn",
      "Notizen",
      "Tags",
      "Screenshot",
      // Extended & round-trip headers
      "Trade ID",
      "Order ID",
      "Funding Fee",
      "Trading Fee",
      "Realized PnL",
      "Is Manual",
      "Entry Date",
      "Exit Date",
      "Position Size",
      "ATR",
      "Entry Fee",
      "Exit Fee",
      "Is Paper",
      "Origin",
      "Bot ID",
      "Strategy Hash",
      "Account ID",
      "Provider",
      "Timeframe",
      "Unresolved Since",
      "Exit Origin",
      "Venue Position ID",
      "Result In Close Row",
      "Result Is Net",
      "Current Stop",
      ...Array.from({ length: 5 }, (_, i) => [
        `TP${i + 1} Preis`,
        `TP${i + 1} %`,
      ]).flat(),
    ];

    const rows = journalData.map((trade) => {
      const date = new Date(trade.date);
      // Use ISO format (UTC) for robustness instead of locale-specific "de-DE"
      // YYYY-MM-DD and HH:mm:ss; guard invalid dates so one corrupt beyondLimit
      // row never crashes the entire export.
      const validDate = Number.isFinite(date.getTime());
      const isoString = validDate ? date.toISOString() : "";
      const dateStr = validDate
        ? isoString.split("T")[0]
        : this.quoteCSVField(`${UNREADABLE}${trade.date ?? ""}`);
      // Stored rows can be corrupt; one odd value must not stop the export.
      const dateCell = (value: string | undefined) => {
        const text = String(value ?? "");
        return !text || isReadableDate(text) ? text : this.quoteCSVField(`${UNREADABLE}${text}`);
      };
      const timeStr = validDate ? isoString.split("T")[1].split(".")[0] : "";

      const escape = (val: string | undefined | null) =>
        this.escapeCSVValue(val);

      const notes = trade.notes
        ? `"${escape(trade.notes).replace(/"/g, '""')}"`
        : "";
      const tags =
        trade.tags && trade.tags.length > 0
          ? `"${escape(trade.tags.join(";")).replace(/"/g, '""')}"`
          : "";
      const screenshot = this.quoteCSVField(trade.screenshot);

      const tpData = Array.from({ length: 5 }, (_, i) => [
        this.formatCsvDecimal(trade.targets?.[i]?.price || new Decimal(0), 4),
        this.formatCsvDecimal(trade.targets?.[i]?.percent || new Decimal(0), 2),
      ]).flat();

      return [
        this.quoteCSVField(String(trade.id)),
        dateStr,
        timeStr,
        // An import refuses an empty symbol; "UNKNOWN" is the journal's own word for it.
        this.quoteCSVField(String(trade.symbol ?? "").trim() ? trade.symbol : "UNKNOWN"),
        this.quoteCSVField(trade.tradeType),
        this.quoteCSVField(trade.status),
        this.formatCsvDecimal(trade.accountSize || new Decimal(0), 2),
        this.formatCsvDecimal(trade.riskPercentage || new Decimal(0), 2),
        this.formatCsvDecimal(trade.leverage || new Decimal(0), 2),
        this.formatCsvDecimal(trade.fees || new Decimal(0), 2),
        trade.entryPrice ? this.formatCsvDecimal(trade.entryPrice, 4) : "",
        trade.exitPrice ? this.formatCsvDecimal(trade.exitPrice, 4) : "",
        trade.mae ? this.formatCsvDecimal(trade.mae, 4) : "",
        trade.mfe ? this.formatCsvDecimal(trade.mfe, 4) : "",
        trade.efficiency ? this.formatCsvDecimal(trade.efficiency, 2) : "",
        // A known stop is exported even where no R can be measured from it.
        isRiskUnknown(trade) && !trade.stopLossPrice?.gt(0) ? "" : this.formatCsvDecimal(trade.stopLossPrice || new Decimal(0), 4),
        isRiskUnknown(trade) ? "" : this.formatCsvDecimal(trade.totalRR || new Decimal(0), 2),
        this.formatCsvDecimal(trade.totalNetProfit || new Decimal(0), 2),
        isRiskUnknown(trade) ? "" : this.formatCsvDecimal(trade.riskAmount || new Decimal(0), 2),
        this.formatCsvDecimal(trade.totalFees || new Decimal(0), 2),
        this.formatCsvDecimal(trade.maxPotentialProfit || new Decimal(0), 2),
        notes,
        tags,
        screenshot,
        // Extended & round-trip values
        this.quoteCSVField(trade.tradeId),
        this.quoteCSVField(trade.orderId),
        // BUG-1044 — an empty cell for "not read", so that a re-import keeps it unknown.
        trade.fundingFee === undefined ? this.quoteCSVField("") : this.formatCsvDecimal(trade.fundingFee, 4),
        this.formatCsvDecimal(trade.tradingFee || new Decimal(0), 4),
        this.formatCsvDecimal(trade.realizedPnl || new Decimal(0), 4),
        trade.isManual !== false ? "true" : "false",
        dateCell(trade.entryDate),
        dateCell(trade.exitDate),
        trade.positionSize ? this.formatCsvDecimal(trade.positionSize, 4) : "",
        trade.atrValue ? this.formatCsvDecimal(trade.atrValue, 4) : "",
        trade.entryFee ? this.formatCsvDecimal(trade.entryFee, 4) : "",
        trade.exitFee ? this.formatCsvDecimal(trade.exitFee, 4) : "",
        trade.isPaper !== undefined ? String(trade.isPaper) : "",
        this.quoteCSVField(trade.origin),
        this.quoteCSVField(trade.botId),
        this.quoteCSVField(trade.strategyHash),
        this.quoteCSVField(trade.accountId),
        this.quoteCSVField(trade.provider),
        this.quoteCSVField(trade.timeframe),
        this.quoteCSVField(trade.unresolvedSince),
        this.quoteCSVField(trade.exitOrigin),
        this.quoteCSVField(trade.venuePositionId),
        trade.resultInCloseRow === true ? "true" : "",
        trade.resultIsNet === true ? "true" : "",
        trade.currentStopPrice ? this.formatCsvDecimal(trade.currentStopPrice, 4) : "",
        ...tpData,
      ].join(",");
    });

    return headers.join(",") + "\n" + rows.join("\n");
  },

  /**
   * Sanitizes a value to prevent CSV Formula Injection.
   * If a value starts with =, +, -, or @, it prepends a single quote.
   */
  escapeCSVValue(val: string | number | undefined | null): string {
    if (val === undefined || val === null) return "";
    const str = String(val);
    if (/^[=+\-@]/.test(str)) {
      return "'" + str;
    }
    return str;
  },

  /**
   * Robustly splits a CSV line handling separators inside quotes.
   */
  splitCSV(str: string, separator: "," | ";" = ","): string[] {
    const cells: string[] = [];
    let start = 0;
    scanCSV(str, separator, (at, length, endsRecord) => {
      if (endsRecord) return;
      cells.push(str.slice(start, at));
      start = at + length;
    });
    cells.push(str.slice(start));
    return cells;
  },

  /**
   * Cleans a CSV value by removing surrounding quotes and unescaping double quotes.
   */
  cleanCSVValue(val: string): string {
    val = val.trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
      val = val.replace(/""/g, '"');
    }
    // Only strip the CSV-injection guard quote when followed by formula-trigger chars
    if (/^'[=+\-@]/.test(val)) {
      return val.substring(1);
    }
    return val;
  },

  /**
   * Parses CSV content string into JournalEntry objects and skipped row count.
   * Throws errors if format is invalid or limits are exceeded.
   */
  parseCSVContentDetailed(
    text: string,
    options: {
      statusMap?: ReadonlyMap<string, JournalStatus>;
      /** No console summary, for the repeated reads of the review dialog. */
      quiet?: boolean;
    } = {},
  ): CsvParseResult {
    const lines = this.splitCSVRecords(text);

    // Validation: Maximum 1000 trades per import
    const MAX_IMPORT_LINES = 1001; // 1 header + 1000 trades
    if (lines.length > MAX_IMPORT_LINES) {
      const translate = get(_);
      const msg = translate("journal.csvTooManyLines", {
        values: {
          count: groupThousands(String(lines.length - 1)),
          max: groupThousands(String(MAX_IMPORT_LINES - 1)),
        },
      });
      throw new Error(msg);
    }

    if (lines.length < 2) {
      const translate = get(_);
      throw new Error(translate("journal.csvEmpty"));
    }

    const separator = detectSeparator(lines[0]);

    const headerCells = this.splitCSV(lines[0], separator);
    // Every row is read once per column; an export has far fewer (BUG-1094).
    if (headerCells.length > MAX_IMPORT_COLUMNS) {
      throw new Error(
        get(_)("journal.csvTooManyColumns", {
          values: {
            count: groupThousands(String(headerCells.length)),
            max: String(MAX_IMPORT_COLUMNS),
          },
        }),
      );
    }

    const headers = headerCells.map((h) => this.cleanCSVValue(h.replace(/^\uFEFF/, "")));

    const headerMap = HEADER_MAP;

    const requiredKeys = [
      "ID",
      "Datum",
      "Uhrzeit",
      "Symbol",
      "Typ",
      "Status",
      "Einstieg",
    ];

    const presentMappedKeys = new Set(
      headers.map((h) => headerMap[h]).filter(Boolean),
    );
    const missingKeys = requiredKeys.filter((k) => !presentMappedKeys.has(k));

    if (missingKeys.length > 0) {
      const translate = get(_);
      const msg =
        translate("journal.csvMissingColumns", {
          values: {
            columns: missingKeys.join(", "),
          },
        }) ||
        `CSV file missing required columns: ${missingKeys.join(", ")}`;
      throw new Error(msg);
    }

    // Column as the file names it, mapped to the lines it spoiled.
    const badCells = new Map<string, number[]>();
    const otherRows: number[] = [];
    const skippedIds: string[] = [];
    const unknownStatuses = new Map<string, { key: string; word: string; rows: number }>();
    const unreadable: CsvParseResult["unreadable"] = [];
    const rows: CsvRowFacts[] = [];
    const skipped: CsvParseResult["skipped"] = [];
    const stated = new WeakMap<JournalEntry, ReadonlySet<string>>();
    const rowOf = new WeakMap<JournalEntry, CsvRowFacts>();
    // How often a trade without a usable id has occurred, so twins stay two trades.
    const seenIdentity = new Map<string, number>();

    const parsedRows = lines
      .slice(1)
      .map((line, lineIndex) => {
        const values = this.splitCSV(line, separator);
        const entry: Record<string, string> = {};

        headers.forEach((header, index) => {
          const mappedKey = headerMap[header];
          const cleanVal = values[index]
            ? this.cleanCSVValue(values[index])
            : "";

          const key = mappedKey ?? targetKey(header);
          if (key) entry[key] = cleanVal;
        });

        // The cell until the row's id is known; a skipped row reports either.
        let rowId = entry.ID;

        // A shifted row puts every later value under the wrong column.
        const shifted =
          values.length < headers.length ||
          values.slice(headers.length).some((v) => this.cleanCSVValue(v) !== "");
        const facts = rowFacts(lineIndex + 2, entry, values, shifted);
        rows.push(facts);

        try {
          if (shifted) {
            throw new Error("Cell count differs from the header");
          }

          const targets = [];
          for (let j = 1; j <= 5; j++) {
            const priceKey = `TP${j} Preis`;
            const percentKey = `TP${j} %`;
            // Read both first: an unreadable cell skips the row even when its
            // partner is empty and no target comes of it.
            const price = readNumberCell(entry, priceKey, separator);
            const percent = readNumberCell(entry, percentKey, separator);
            if (price && percent) {
              targets.push({
                price,
                percent,
                isLocked: false,
              });
            }
          }

          const originalIdAsString = entry.ID;

          const rowDate = entry.Datum?.startsWith(UNREADABLE)
            ? entry.Datum.slice(UNREADABLE.length)
            : readDate(entry.Datum, entry.Uhrzeit, "Datum", "Uhrzeit").toISOString();

          // "n/a" is no price. An empty cell stays unknown: Cachy exports
          // synced trades without one.
          if (PLACEHOLDER.test(entry.Einstieg?.trim() ?? "")) throw new CsvCellError("Einstieg");

          // The same trade must get the same id from any copy of its file, or a
          // second import books it twice (BUG-1076). Only what closing a trade
          // leaves alone takes part, read so that the spelling does not change it.
          const written = originalIdAsString?.trim() ?? "";
          const usable = written !== "" && !SHORTENED_ID.test(written);
          let numbered = false;
          if (usable && KEPT_ID.test(written)) {
            // A UUID copied through another program may come back in capitals.
            rowId = written.toLowerCase();
          } else {
            rowId = derivedId([
              usable ? written : "",
              symbolKey(entry.Symbol),
              normalizeTradeType(entry.Typ),
              readNumberCell(entry, "Einstieg", separator)?.toString() ?? "",
              entry.Datum?.startsWith(UNREADABLE) ? rowDate : rowDate.slice(0, 19),
            ]);
            numbered = !usable;
          }

          const rowStatus = readStatusCell(entry.Status, "Status", options.statusMap);
          // No instrument name is this long; a longer cell is damaged or hostile.
          if (!entry.Symbol?.trim() || entry.Symbol.trim().length > 64) throw new CsvCellError("Symbol");

          const parsedExitDate = readOptionalDate(entry, "Exit Date");
          // The entry day decides nothing, so an unreadable one is left out; the
          // exit day drives the daily loss limit and skips the row instead.
          let parsedEntryDate: string | undefined;
          try {
            parsedEntryDate = readOptionalDate(entry, "Einstiegsdatum");
          } catch (err) {
            if (!(err instanceof CsvCellError)) throw err;
          }

          const num = (column: string) => readNumberCell(entry, column, separator);
          const numOr = (column: string, fallback: string) => num(column) ?? new Decimal(fallback);

          const importedTrade: JournalEntry = {
            id: rowId,
            date: rowDate,
            // BUG-0499: an import row without Exit Date falls back to its close day
            // for closed statuses; Open rows get none.
            exitDate:
              parsedExitDate ??
              (CLOSED_JOURNAL_STATUSES.has(rowStatus) ? rowDate : undefined),
            symbol: entry.Symbol,
            tradeType: normalizeTradeType(entry.Typ),
            status: rowStatus,
            accountSize: numOr("Konto Guthaben", "0"),
            riskPercentage: numOr("Risiko %", "0"),
            leverage: numOr("Hebel", "1"),
            fees: numOr("Gebuehren %", "0.1"),
            entryPrice: num("Einstieg"),
            exitPrice: num("Exit"),
            mae: num("MAE"),
            mfe: num("MFE"),
            efficiency: num("Efficiency"),
            stopLossPrice: numOr("Stop Loss", "0"),
            currentStopPrice: num("Current Stop"),
            totalRR: numOr("Gewichtetes R/R", "0"),
            totalNetProfit: numOr("Gesamt Netto-Gewinn", "0"),
            riskAmount: numOr("Risiko pro Trade (Waehrung)", "0"),
            totalFees: numOr("Gesamte Gebuehren", "0"),
            maxPotentialProfit: numOr("Max. potenzieller Gewinn", "0"),
            notes: entry.Notizen || "",
            tags: entry.Tags
              ? entry.Tags.split(";")
                .map((t) => t.trim())
                .filter(Boolean)
              : [],
            screenshot: safeScreenshotUrl(entry.Screenshot),
            targets: targets,
            // HARDENING: Always store original large ID in tradeId (string)
            tradeId:
              entry["Trade ID"] ||
              originalIdAsString ||
              undefined,
            orderId: entry["Order ID"] || undefined,
            fundingFee: num("Funding Fee"),
            tradingFee: numOr("Trading Fee", "0"),
            realizedPnl: numOr("Realized PnL", "0"),
            isManual: readFlagCell(entry, "Is Manual") ?? true,
            entryDate: parsedEntryDate,
            positionSize: num("Position Size"),
            atrValue: num("ATR"),
            entryFee: num("Entry Fee"),
            exitFee: num("Exit Fee"),
            isPaper: readFlagCell(entry, "Is Paper"),
            origin:
              entry.Origin === "bot" || entry.Origin === "manual"
                ? entry.Origin
                : undefined,
            botId: entry["Bot ID"] || undefined,
            strategyHash: entry["Strategy Hash"] || undefined,
            accountId: entry["Account ID"] || undefined,
            provider:
              entry.Provider === "bitunix" ||
              entry.Provider === "bitget" ||
              entry.Provider === "custom"
                ? entry.Provider
                : undefined,
            timeframe: normalizeRepairTimeframe(entry.Timeframe),
            // Kept as written: the daily limit holds on a mark it cannot date.
            unresolvedSince: entry["Unresolved Since"] || undefined,
            exitOrigin:
              entry["Exit Origin"] === "bot" || entry["Exit Origin"] === "manual"
                ? entry["Exit Origin"]
                : undefined,
            venuePositionId: entry["Venue Position ID"] || undefined,
            // The daily limit skips such a row, so a file must not hide an amount behind it.
            resultInCloseRow:
              readFlagCell(entry, "Result In Close Row") === true &&
              rowStatus === "Closed" &&
              // Written out: a missing amount is unknown, not zero.
              /^-?0+([.,]0+)?$/.test((entry["Gesamt Netto-Gewinn"] ?? "").trim())
                ? true
                : undefined,
            resultIsNet: readFlagCell(entry, "Result Is Net") === true ? true : undefined,
            calculatedTpDetails: [],
          };
          // Numbered only now: a row that is skipped takes no number.
          if (numbered) {
            const nth = (seenIdentity.get(rowId) ?? 0) + 1;
            seenIdentity.set(rowId, nth);
            if (nth > 1) importedTrade.id = `${rowId}-${nth}`;
          }
          const normalized = normalizeJournalEntry(importedTrade);
          // An empty cell and a placeholder such as "n/a" state nothing.
          stated.set(
            normalized,
            new Set(Object.keys(entry).filter((key) => entry[key].trim() && !PLACEHOLDER.test(entry[key].trim()))),
          );
          rowOf.set(normalized, facts);
          return normalized;
        } catch (err) {
          // Column and row number only: cells can hold notes and screenshot
          // URLs that should not be copied into a log (BUG-0727 review).
          const rowNumber = lineIndex + 2;
          if (rowId) skippedIds.push(rowId);
          skipped.push({ ...facts, column: "" });
          if (err instanceof CsvCellError) {
            const name =
              headers.find((h) => (headerMap[h] ?? targetKey(h)) === err.column) ?? err.column;
            badCells.set(name, [...(badCells.get(name) ?? []), rowNumber]);
            skipped[skipped.length - 1].column = name.slice(0, MAX_TEXT);
            const value = entry[err.column] ?? "";
            const word = value.trim();
            if (err.column === "Status" && word && word.length <= 32) {
              const key = word.toLowerCase();
              const known = unknownStatuses.get(key);
              if (known) known.rows++;
              else unknownStatuses.set(key, { key, word, rows: 1 });
            } else {
              unreadable.push({ row: rowNumber, column: name, value: value.slice(0, 40) });
            }
          } else {
            otherRows.push(rowNumber);
            unreadable.push({ row: rowNumber, column: "", value: "" });
          }
          return null;
        }
      });

    // Rows sharing an id would silently overwrite each other on merge. Identical
    // ones count once; differing ones are all left out, as none is the right one.
    const rowsById = new Map<string, number[]>();
    parsedRows.forEach((entry, index) => {
      if (!entry) return;
      const id = String(entry.id);
      rowsById.set(id, [...(rowsById.get(id) ?? []), index]);
    });
    const dropped = new Set<number>();
    const idColumn = headers.find((h) => headerMap[h] === "ID") ?? "ID";
    const conflicts: CsvParseResult["conflicts"] = [];
    for (const [id, indexes] of rowsById) {
      if (indexes.length < 2) continue;
      const first = JSON.stringify(parsedRows[indexes[0]]);
      const identical = indexes.every((i) => JSON.stringify(parsedRows[i]) === first);
      if (!identical) {
        conflicts.push({
          id,
          rows: indexes.map((i) => ({ row: i + 2, entry: parsedRows[i] as JournalEntry })),
        });
      }
      for (const index of identical ? indexes.slice(1) : indexes) {
        if (identical) unreadable.push({ row: index + 2, column: idColumn, value: id, duplicate: true });
        dropped.add(index);
        skippedIds.push(id);
        badCells.set(idColumn, [...(badCells.get(idColumn) ?? []), index + 2]);
      }
    }

    const entries = parsedRows.filter(
      (entry, index): entry is JournalEntry => entry !== null && !dropped.has(index),
    );
    const skippedCount = parsedRows.length - entries.length;

    if (skippedCount > 0 && !options.quiet) {
      const reasons = [...badCells].map(([name, rows]) => `${name} (rows ${rows.join(", ")})`);
      if (otherRows.length > 0) reasons.push(`other (rows ${otherRows.join(", ")})`);
      console.warn(`Skipped ${skippedCount} CSV rows: ${reasons.join("; ")}`);
    }

    return {
      entries,
      skippedCount,
      skippedColumns: [...badCells.keys()],
      skippedIds,
      unknownStatuses: [...unknownStatuses.values()],
      conflicts,
      unreadable,
      rows,
      skipped,
      columns: new Set(headers.map(columnKey).filter((key): key is string => !!key)),
      stated,
      rowOf,
    };
  },

  /**
   * Parses CSV content string into JournalEntry objects.
   * Returns a list of normalized trades.
   * Throws errors if format is invalid or limits are exceeded.
   */
  parseCSVContent(text: string): JournalEntry[] {
    return this.parseCSVContentDetailed(text).entries;
  },
};
