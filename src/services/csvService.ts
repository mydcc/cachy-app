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
import {
  parseDecimal,
  parseDateString,
  generateId,
} from "../utils/utils";
import { normalizeJournalEntry } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import {
  coerceJournalStatus,
  CLOSED_JOURNAL_STATUSES,
} from "../lib/journalStatus";
import { Decimal } from "decimal.js";

/**
 * CSV import validation (BUG-0727).
 *
 * The journal only has two directions; anything else would render as "short"
 * in the table while carrying an arbitrary string. The screenshot becomes an
 * `<img src>`, so a `javascript:` or `data:` URL must not survive the import.
 */
// Common export spellings are accepted; the journal itself only knows the two
// canonical directions (BUG-0727 review).
const TRADE_TYPE_ALIASES: Record<string, string> = {
  long: "long",
  buy: "long",
  short: "short",
  sell: "short",
};

function normalizeTradeType(raw: string): string {
  const value = raw.trim().toLowerCase();
  const normalized = TRADE_TYPE_ALIASES[value];
  if (!normalized) {
    throw new Error(`Invalid trade type: ${raw}`);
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

export const csvService = {
  /**
   * Generates a CSV string from an array of JournalEntry objects.
   * Includes protection against CSV Injection (Formula Injection).
   */
  generateCSV(journalData: JournalEntry[]): string {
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
      // New headers
      "Trade ID",
      "Order ID",
      "Funding Fee",
      "Trading Fee",
      "Realized PnL",
      "Is Manual",
      "Entry Date",
      ...Array.from({ length: 5 }, (_, i) => [
        `TP${i + 1} Preis`,
        `TP${i + 1} %`,
      ]).flat(),
    ];

    const rows = journalData.map((trade) => {
      const date = new Date(trade.date);
      // Use ISO format (UTC) for robustness instead of locale-specific "de-DE"
      // YYYY-MM-DD and HH:mm:ss
      const isoString = date.toISOString();
      const dateStr = isoString.split("T")[0];
      const timeStr = isoString.split("T")[1].split(".")[0];

      const escape = (val: string | undefined | null) =>
        this.escapeCSVValue(val);

      const notes = trade.notes
        ? `"${escape(trade.notes)?.replace(/"/g, '""').replace(/\n/g, " ")}"`
        : "";
      const tags =
        trade.tags && trade.tags.length > 0
          ? `"${escape(trade.tags.join(";"))}"`
          : "";
      const screenshot = escape(trade.screenshot) || "";

      const tpData = Array.from({ length: 5 }, (_, i) => [
        (trade.targets?.[i]?.price || new Decimal(0)).toFixed(4),
        (trade.targets?.[i]?.percent || new Decimal(0)).toFixed(2),
      ]).flat();

      return [
        trade.id,
        dateStr,
        timeStr,
        escape(trade.symbol),
        escape(trade.tradeType),
        escape(trade.status),
        (trade.accountSize || new Decimal(0)).toFixed(2),
        (trade.riskPercentage || new Decimal(0)).toFixed(2),
        (trade.leverage || new Decimal(0)).toFixed(2),
        (trade.fees || new Decimal(0)).toFixed(2),
        (trade.entryPrice || new Decimal(0)).toFixed(4),
        trade.exitPrice ? trade.exitPrice.toFixed(4) : "",
        trade.mae ? trade.mae.toFixed(4) : "",
        trade.mfe ? trade.mfe.toFixed(4) : "",
        trade.efficiency ? trade.efficiency.toFixed(2) : "",
        (trade.stopLossPrice || new Decimal(0)).toFixed(4),
        (trade.totalRR || new Decimal(0)).toFixed(2),
        (trade.totalNetProfit || new Decimal(0)).toFixed(2),
        (trade.riskAmount || new Decimal(0)).toFixed(2),
        (trade.totalFees || new Decimal(0)).toFixed(2),
        (trade.maxPotentialProfit || new Decimal(0)).toFixed(2),
        notes,
        tags,
        screenshot,
        // New values
        escape(trade.tradeId) || "",
        escape(trade.orderId) || "",
        (trade.fundingFee || new Decimal(0)).toFixed(4),
        (trade.tradingFee || new Decimal(0)).toFixed(4),
        (trade.realizedPnl || new Decimal(0)).toFixed(4),
        trade.isManual !== false ? "true" : "false",
        trade.entryDate || "",
        ...tpData,
      ].join(",");
    });

    return (
      "data:text/csv;charset=utf-8," +
      headers.join(",") +
      "\n" +
      rows.join("\n")
    );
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
   * Robustly splits a CSV line handling commas inside quotes.
   */
  splitCSV(str: string): string[] {
    // Regex matches a comma only if it is followed by an even number of quotes (or 0) until the end of the line
    const regex = /,(?=(?:(?:[^"]*"){2})*[^"]*$)/;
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
    // Remove potential CSV injection escape character
    if (val.startsWith("'")) {
      return val.substring(1);
    }
    return val;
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
    const lines = text.split("\n").filter((line) => line.trim() !== "");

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

    const headers = this.splitCSV(lines[0]).map((h) =>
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
    };

    const requiredKeys = [
      "ID",
      "Datum",
      "Uhrzeit",
      "Symbol",
      "Typ",
      "Status",
      "Einstieg",
      "Stop Loss",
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

    const entries = lines
      .slice(1)
      .map((line, lineIndex) => {
        const values = this.splitCSV(line);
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
            if (entry[priceKey] && entry[percentKey]) {
              targets.push({
                price: parseDecimal(entry[priceKey] as string),
                percent: parseDecimal(entry[percentKey] as string),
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

          const rowDate = parseDateString(
            entry.Datum,
            entry.Uhrzeit,
            useUtcDateParsing,
          ).toISOString();

          const rowStatus = coerceJournalStatus(entry.Status);

          const importedTrade: JournalEntry = {
            id: internalId,
            date: rowDate,
            // BUG-0499: an import row carries no separate close time, so a
            // closed row's date doubles as its close day — the same
            // attribution the gate used implicitly before, now explicit and
            // measurable. Open rows get none: they have no close day yet,
            // and stamping one would confuse duration stats.
            exitDate: CLOSED_JOURNAL_STATUSES.has(rowStatus)
              ? rowDate
              : undefined,
            symbol: entry.Symbol,
            tradeType: normalizeTradeType(entry.Typ),
            status: rowStatus,
            accountSize: parseDecimal(entry["Konto Guthaben"] || "0"),
            riskPercentage: parseDecimal(entry["Risiko %"] || "0"),
            leverage: parseDecimal(entry.Hebel || "1"),
            fees: parseDecimal(entry["Gebuehren %"] || "0.1"),
            entryPrice: parseDecimal(entry.Einstieg),
            exitPrice: entry.Exit ? parseDecimal(entry.Exit) : undefined,
            mae: entry.MAE ? parseDecimal(entry.MAE) : undefined,
            mfe: entry.MFE ? parseDecimal(entry.MFE) : undefined,
            efficiency: entry.Efficiency
              ? parseDecimal(entry.Efficiency)
              : undefined,
            stopLossPrice: parseDecimal(entry["Stop Loss"]),
            totalRR: parseDecimal(entry["Gewichtetes R/R"] || "0"),
            totalNetProfit: parseDecimal(entry["Gesamt Netto-Gewinn"] || "0"),
            riskAmount: parseDecimal(
              entry["Risiko pro Trade (Waehrung)"] || "0",
            ),
            totalFees: parseDecimal(entry["Gesamte Gebuehren"] || "0"),
            maxPotentialProfit: parseDecimal(
              entry["Max. potenzieller Gewinn"] || "0",
            ),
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
            fundingFee: parseDecimal(entry["Funding Fee"] || "0"),
            tradingFee: parseDecimal(entry["Trading Fee"] || "0"),
            realizedPnl: parseDecimal(entry["Realized PnL"] || "0"),
            isManual: entry["Is Manual"] ? entry["Is Manual"] === "true" : true,
            entryDate: entry["Einstiegsdatum"]
              ? new Date(entry["Einstiegsdatum"]).toISOString()
              : undefined,
            calculatedTpDetails: [],
          };
          return normalizeJournalEntry(importedTrade);
        } catch (err) {
          // Row number only: the entry object can contain notes and screenshot
          // URLs that should not be copied into a log (BUG-0727 review).
          console.warn(`Skipping CSV row ${lineIndex + 2}:`, err);
          return null;
        }
      })
      .filter((entry): entry is JournalEntry => entry !== null);

    return entries;
  },
};
