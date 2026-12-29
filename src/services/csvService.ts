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
import { _ } from "../locales/i18n";
import { parseExternalNumber } from "../utils/externalNumber";
import {
  parseDateString,
  generateId,
} from "../utils/utils";
import { normalizeJournalEntry, normalizeRepairTimeframe } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import {
  coerceJournalStatus,
  CLOSED_JOURNAL_STATUSES,
} from "../lib/journalStatus";
import { Decimal } from "decimal.js";
import { UNKNOWN_DIRECTION } from "../lib/tradeDirection";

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

/** Spellings of "no value" that have always been imported as zero. */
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
   */
  splitCSVRecords(text: string): string[] {
    const records: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (inQuotes && text[i + 1] === '"') {
          current += '""';
          i++;
        } else {
          inQuotes = !inQuotes;
          current += ch;
        }
      } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
        if (ch === "\r" && text[i + 1] === "\n") {
          i++;
        }
        if (current.trim() !== "") {
          records.push(current);
        }
        current = "";
      } else {
        current += ch;
      }
    }

    if (inQuotes) {
      throw new Error("CSV contains an unclosed quoted field");
    }

    if (current.trim() !== "") {
      records.push(current);
    }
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
      const dateStr = validDate ? isoString.split("T")[0] : "";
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
        this.quoteCSVField(trade.symbol),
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
        this.formatCsvDecimal(trade.stopLossPrice || new Decimal(0), 4),
        this.formatCsvDecimal(trade.totalRR || new Decimal(0), 2),
        this.formatCsvDecimal(trade.totalNetProfit || new Decimal(0), 2),
        this.formatCsvDecimal(trade.riskAmount || new Decimal(0), 2),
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
        trade.entryDate || "",
        trade.exitDate || "",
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
    // Matches a separator only if an even number of quotes (or 0) follows it
    const regex = new RegExp(`${separator}(?=(?:(?:[^"]*"){2})*[^"]*$)`);
    return str.split(regex);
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
    options: { useUtcDateParsing: boolean },
  ): { entries: JournalEntry[]; skippedCount: number; skippedColumns: string[] } {
    const lines = this.splitCSVRecords(text);

    // Validation: Maximum 1000 trades per import
    const MAX_IMPORT_LINES = 1001; // 1 header + 1000 trades
    if (lines.length > MAX_IMPORT_LINES) {
      const translate = get(_);
      const msg = translate("journal.csvTooManyLines", {
        values: {
          count: lines.length - 1,
          max: 1000,
        },
      });
      throw new Error(msg);
    }

    if (lines.length < 2) {
      const translate = get(_);
      throw new Error(translate("journal.csvEmpty"));
    }

    // German spreadsheets save with semicolons; no known header contains either.
    const separator =
      this.splitCSV(lines[0]).length === 1 && this.splitCSV(lines[0], ";").length > 1 ? ";" : ",";

    const headers = this.splitCSV(lines[0], separator).map((h) =>
      this.cleanCSVValue(h.replace(/^\uFEFF/, "")),
    );

    // Map possible headers to internal keys
    const headerMap: { [key: string]: string } = {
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
    };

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

    const { useUtcDateParsing } = options;

    // Column as the file names it, mapped to the lines it spoiled.
    const badCells = new Map<string, number[]>();
    const otherRows: number[] = [];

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

          if (mappedKey) {
            entry[mappedKey] = cleanVal;
          } else if (
            header.startsWith("TP") &&
            (header.includes("Preis") ||
              header.includes("Price") ||
              header.includes("%"))
          ) {
            const match = header.match(/TP(\d+)\s*(Preis|Price|%)/);
            if (match) {
              const num = match[1];
              const type = match[2] === "%" ? "%" : "Preis";
              entry[`TP${num} ${type}`] = cleanVal;
            }
          }
        });

        try {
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

          // Handle large IDs / precision loss
          // HARDENING: Replaced djb2 hash with random integer fallback to avoid collisions
          const originalIdAsString = entry.ID;
          let internalId: string;

          // UUID v4 pattern: xxxxxxxx-xxxx-4xxx-[89ab]xxx-xxxxxxxxxxxx
          const uuidV4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

          if (uuidV4Regex.test(originalIdAsString)) {
            // Preserve existing UUID IDs (e.g. from a previous export)
            internalId = originalIdAsString;
          } else {
            // HARDENING: Skip parseFloat entirely for large IDs to avoid precision loss
            const isTooLarge = originalIdAsString.length >= 16;
            const parsedId = isTooLarge ? NaN : parseFloat(originalIdAsString); // audit: safe — trade ID numeric comparison for import deduplication, not a financial value

            const isSafe = !isTooLarge &&
                           !isNaN(parsedId) &&
                           Number.isSafeInteger(parsedId);

            if (isSafe) {
              internalId = String(parsedId);
            } else {
              // Generate a safe unique internal ID (UUID)
              // This ensures uniqueness during the import session better than a hash or predictable random
              internalId = generateId();
            }
          }

          const parsedDate = parseDateString(entry.Datum, entry.Uhrzeit, useUtcDateParsing);
          if (Number.isNaN(parsedDate.getTime())) throw new CsvCellError("Datum");
          const rowDate = parsedDate.toISOString();

          const rowStatus = coerceJournalStatus(entry.Status);

          const parseOptionalIsoDate = (raw?: string): string | undefined => {
            if (!raw) return undefined;
            const d = new Date(raw);
            return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
          };

          const parsedExitDate = parseOptionalIsoDate(entry["Exit Date"]);
          const parsedEntryDate = parseOptionalIsoDate(entry["Einstiegsdatum"]);

          const num = (column: string) => readNumberCell(entry, column, separator);
          const numOr = (column: string, fallback: string) => num(column) ?? new Decimal(fallback);

          const importedTrade: JournalEntry = {
            id: internalId,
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
            isManual: entry["Is Manual"] ? entry["Is Manual"] === "true" : true,
            entryDate: parsedEntryDate,
            positionSize: num("Position Size"),
            atrValue: num("ATR"),
            entryFee: num("Entry Fee"),
            exitFee: num("Exit Fee"),
            isPaper:
              entry["Is Paper"] === "true"
                ? true
                : entry["Is Paper"] === "false"
                  ? false
                  : undefined,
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
              entry["Result In Close Row"] === "true" &&
              rowStatus === "Closed" &&
              // Written out: a missing amount is unknown, not zero.
              /^-?0+([.,]0+)?$/.test((entry["Gesamt Netto-Gewinn"] ?? "").trim())
                ? true
                : undefined,
            resultIsNet: entry["Result Is Net"] === "true" ? true : undefined,
            calculatedTpDetails: [],
          };
          return normalizeJournalEntry(importedTrade);
        } catch (err) {
          // Column and row number only: cells can hold notes and screenshot
          // URLs that should not be copied into a log (BUG-0727 review).
          const rowNumber = lineIndex + 2;
          if (err instanceof CsvCellError) {
            const name =
              headers.find((h) => (headerMap[h] ?? h) === err.column) ?? err.column;
            badCells.set(name, [...(badCells.get(name) ?? []), rowNumber]);
          } else {
            otherRows.push(rowNumber);
          }
          return null;
        }
      });

    const entries = parsedRows.filter(
      (entry): entry is JournalEntry => entry !== null,
    );
    const skippedCount = parsedRows.length - entries.length;

    if (skippedCount > 0) {
      const reasons = [...badCells].map(([name, rows]) => `${name} (rows ${rows.join(", ")})`);
      if (otherRows.length > 0) reasons.push(`other (rows ${otherRows.join(", ")})`);
      console.warn(`Skipped ${skippedCount} CSV rows: ${reasons.join("; ")}`);
    }

    return { entries, skippedCount, skippedColumns: [...badCells.keys()] };
  },

  /**
   * Parses CSV content string into JournalEntry objects.
   * Returns a list of normalized trades.
   * Throws errors if format is invalid or limits are exceeded.
   */
  parseCSVContent(
    text: string,
    options: { useUtcDateParsing: boolean },
  ): JournalEntry[] {
    return this.parseCSVContentDetailed(text, options).entries;
  },
};
