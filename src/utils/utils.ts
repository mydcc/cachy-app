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

import { Decimal } from "decimal.js";
import type { JournalEntry } from "../stores/types";
import {
  coerceJournalStatus,
  CLOSED_JOURNAL_STATUSES,
} from "../lib/journalStatus";

/**
 * Unwraps the `{ success, data }` / `{ success, error }` envelope produced
 * server-side by `jsonSuccess`/`jsonError`/`handleApiError`
 * (`src/utils/apiResponse.ts`). Only some routes use this envelope (e.g.
 * `/api/positions`, `/api/account`, `/api/sync/*`) — others (`/api/orders`)
 * still return a flat body. Call this only for routes that are documented
 * to use the envelope; it is not a generic "detect the shape" parser.
 *
 * Introduced after BUG-0060: `PositionsSidebar.svelte` read `data.positions`/
 * `data.error` directly on an envelope-wrapped response — the real payload
 * was nested under `data.data`/`data.error.message` — so a fetch neither
 * populated its store nor surfaced an error; it just silently did nothing.
 */
export interface ApiEnvelope<T> {
  success?: boolean;
  data?: T;
  error?: { code?: string | number; message?: string; details?: unknown };
}

/**
 * Rejects the three property names that let a bracket-assignment
 * (`obj[key] = value`) walk onto an object's prototype chain instead of
 * setting an own property. Use before any `obj[externallyDerivedKey] = ...`
 * where the key ultimately traces back to exchange/WS data or user-entered
 * strings (trade tags, symbols) rather than a fixed internal enum.
 */
export function isUnsafeObjectKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

export function unwrapApiEnvelope<T>(
  body: ApiEnvelope<T>,
): { data: T | null; code?: string | number; message?: string } {
  if (body.success === false) {
    return { data: null, code: body.error?.code, message: body.error?.message };
  }
  return { data: body.data ?? null };
}

/**
 * `crypto.randomUUID()` throws outside a secure context (exactly `https://` or
 * `http://localhost`/`127.0.0.1` — a LAN IP like `http://192.168.1.20:3000` does
 * NOT qualify). Cachy's own default self-hosted quick-start (docs/INSTALL.md) runs
 * over plain HTTP, and opening it from another device via a LAN IP is a normal
 * self-hosting shape. This wraps randomUUID with a Math.random()-based fallback for
 * general-purpose, non-cryptographic ids (list/dedup keys, DOM ids). Never use this
 * where unpredictability actually matters (exchange signing nonces, order ids) —
 * see docs/adr/0013-client-side-exchange-signing.md.
 */
export function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    try {
      return crypto.randomUUID();
    } catch {
      // fall through to the non-secure-context fallback below
    }
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * `never[]` rather than `unknown[]` in the constraint: parameters are
 * contravariant, so `unknown[]` rejects any callback with concrete parameter
 * types — it forced callers to type their debounced function as taking
 * `unknown` (or `any`) and cast inside. `never[]` accepts every parameter list
 * while `Parameters<T>` still resolves to the real one.
 */
export function debounce<T extends (...args: never[]) => void>(
  func: T,
  delay: number,
) {
  let timeout: ReturnType<typeof setTimeout>;
  const debounced = function (this: ThisParameterType<T>, ...args: Parameters<T>) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const context = this;
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(context, args), delay);
  };
  debounced.cancel = () => clearTimeout(timeout);
  return debounced;
}

/**
 * Safely adds two numbers using Decimal.js
 */
export function safeAdd(a: Decimal.Value, b: Decimal.Value): Decimal {
  return new Decimal(a).plus(b);
}

/**
 * Safely subtracts two numbers using Decimal.js
 */
export function safeSub(a: Decimal.Value, b: Decimal.Value): Decimal {
  return new Decimal(a).minus(b);
}

/**
 * Safely multiplies two numbers using Decimal.js
 */
export function safeMul(a: Decimal.Value, b: Decimal.Value): Decimal {
  return new Decimal(a).times(b);
}

/**
 * Safely divides two numbers using Decimal.js
 */
export function safeDiv(a: Decimal.Value, b: Decimal.Value): Decimal {
  return new Decimal(a).div(b);
}

export function parseDecimal(
  value: string | number | null | undefined | Decimal,
): Decimal {
  if (value === null || value === undefined) {
    return new Decimal(0);
  }

  if (Decimal.isDecimal(value)) return value.isFinite() ? value : new Decimal(0);
  if (typeof value === "number") {
    return Number.isFinite(value) ? new Decimal(value) : new Decimal(0);
  }

  let str = String(value).trim();
  if (str === "") return new Decimal(0);

  // Handle German/English formats
  const hasComma = str.includes(",");
  const hasDot = str.includes(".");

  if (hasComma && hasDot) {
    const lastComma = str.lastIndexOf(",");
    const lastDot = str.lastIndexOf(".");
    if (lastComma > lastDot) {
      // German: 1.200,50 -> 1200.50
      str = str.replace(/\./g, "").replace(",", ".");
    } else {
      // English: 1,200.50 -> 1200.50
      str = str.replace(/,/g, "");
    }
  } else if (hasComma) {
    // HARDENING: Ambiguous Comma (1,200)
    // Previous heuristic (length=3) guessed thousands separator, risking 1.2 -> 1200.
    // New logic: Comma is ALWAYS a decimal separator if no dot is present.
    // This prioritizes safety/European inputs (1,5) over English Thousands (1,000).
    // Users must NOT input thousands separators.
    // "1,200" -> "1.200" (1.2)
    // "1,000" -> "1.000" (1)
    str = str.replace(",", ".");
  }
  // If only dot, usually safe for Decimal (1200.50)
  // But could be 1.200 (DE thousands).
  // If multiple dots: 1.200.000 -> remove dots.
  else if (hasDot) {
    const parts = str.split(".");
    if (parts.length > 2) {
      str = str.replace(/\./g, "");
    }
    // Single dot: 1.200 -> 1.2
  }

  try {
    const d = new Decimal(str);
    return d.isFinite() ? d : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
}

/**
 * Robust wrapper for new Decimal() that handles null/undefined/NaN/Infinity by returning 0.
 * Prefer this over direct 'new Decimal()' for unsafe inputs.
 */
export function safeDecimal(value: string | number | Decimal | null | undefined): Decimal {
    if (value === null || value === undefined) return new Decimal(0);
    try {
        const d = new Decimal(value);
        return d.isFinite() ? d : new Decimal(0);
    } catch {
        return new Decimal(0);
    }
}

/**
 * Formats a number for API payloads, ensuring no scientific notation (e.g. 1e-7) is used.
 * Uses high precision (20 decimals) and trims trailing zeros.
 * Returns "" for non-finite values (NaN, Infinity, -Infinity) so callers never
 * serialize non-finite tokens into signed exchange payloads.
 *
 * The overloads keep the caller's nullability: a required value never comes
 * back as `string | undefined` (BUG-0777 review).
 */
export function formatApiNum(val: string | number | Decimal): string;
export function formatApiNum(val: undefined | null): undefined;
export function formatApiNum(
  val: string | number | undefined | null | Decimal,
): string | undefined;
export function formatApiNum(
  val: string | number | undefined | null | Decimal,
): string | undefined {
  if (val === undefined || val === null) return undefined;
  const normalized = typeof val === "string" ? val.trim() : val;
  if (normalized === "") return "";
  try {
    // Use Decimal to ensure we get a full string representation (no 1e-7)
    // toFixed(20) ensures high precision, then we strip trailing zeros
    const d = Decimal.isDecimal(normalized) ? normalized : new Decimal(normalized);
    if (!d.isFinite()) return "";
    const stripped = d.toFixed(20).replace(/\.?0+$/, "");
    return stripped === "-0" ? "0" : stripped;
  } catch {
    return "";
  }
}

export function formatDynamicDecimal(
  value: Decimal | string | number | null | undefined,
  maxPlaces = 4,
): string {
  if (value === null || value === undefined) return "-";

  // decimal.js throws on a non-numeric string (e.g. an order's `type` field
  // ending up here by mistake) rather than returning NaN like Number() does.
  // This is a render-layer choke point called from dozens of list/tooltip
  // components on live exchange data, so one bad field must degrade to "-"
  // rather than crash the whole reactive tree.
  let dec: Decimal;
  try {
    dec = new Decimal(value);
  } catch {
    return "-";
  }
  if (dec.isNaN()) return "-";

  // Format to a fixed number of decimal places, then remove trailing zeros
  const formatted = dec.toFixed(maxPlaces);

  // If it's a whole number after formatting, return it without decimals.
  if (new Decimal(formatted).isInteger()) {
    return new Decimal(formatted).toFixed(0);
  }

  // Otherwise, remove only the trailing zeros and the decimal point if it's the last char
  return formatted.replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Derives a price tick size from an observed price by its decimal places —
 * the fallback for symbols whose trading-pair metadata (`quotePrecision`)
 * has not loaded yet, so chart drag-snapping degrades to "the precision the
 * exchange actually sends" instead of a blind 0.01 that collapses
 * low-priced symbols onto zero. Returns null for invalid/non-positive
 * input; decimal places are clamped to the 0-8 range the chart renders.
 */
export function deriveTickSizeFromPrice(
  price: Decimal | string | number | null | undefined,
): Decimal | null {
  if (price === null || price === undefined) return null;
  let dec: Decimal;
  try {
    dec = price instanceof Decimal ? price : new Decimal(price);
  } catch {
    return null;
  }
  if (dec.isNaN() || !dec.gt(0)) return null;
  const places = Math.min(8, Math.max(0, dec.dp()));
  return new Decimal(10).pow(-places);
}

/**
 * Parses a date string which might be in German format (DD.MM.YYYY) into a Date object.
 * @param dateStr Date string (e.g., "23.12.2025" or "2025-12-23")
 * @param timeStr Time string (e.g., "19:40:08")
 * @param useUtc Whether to treat as UTC (adds 'Z' suffix) or local time
 * @returns Date object
 */
export function parseDateString(
  dateStr: string,
  timeStr: string,
  useUtc: boolean = true,
): Date {
  if (!dateStr) return new Date();

  let isoDate = dateStr;
  // Check for German format DD.MM.YYYY
  if (dateStr.includes(".")) {
    const parts = dateStr.split(".");
    if (parts.length === 3) {
      // Reassemble to YYYY-MM-DD
      // Assuming DD.MM.YYYY
      const day = parts[0].padStart(2, "0");
      const month = parts[1].padStart(2, "0");
      const year = parts[2];
      isoDate = `${year}-${month}-${day}`;
    }
  }

  const isoTime = timeStr ? timeStr.trim() : "00:00:00";

  // Attempt to construct ISO string YYYY-MM-DDTHH:mm:ss
  const combined = `${isoDate}T${isoTime}${useUtc ? "Z" : ""}`;
  const d = new Date(combined);

  if (isNaN(d.getTime())) {
    // Fallback for other formats if ISO construction fails
    // Note: JS parsing might fallback to local time here if no zone is provided
    return new Date(`${dateStr} ${timeStr}`);
  }
  return d;
}

/**
 * Robustly parses a timestamp from various formats (seconds, milliseconds, string, ISO, Date).
 * Returns a timestamp in milliseconds.
 * If parsing fails, returns 0.
 *
 * Heuristic: Values < 10,000,000,000 (10 billion) are treated as seconds.
 * This covers dates up to year 2286 for seconds, and avoids confusion with milliseconds (starting 1970).
 */
export function parseTimestamp(
  input: string | number | null | undefined | Date,
): number {
  if (input === null || input === undefined) return 0;

  if (typeof input === "number") {
    // Handle NaN explicitly if passed as number type
    if (isNaN(input)) return 0;

    // Check for seconds vs milliseconds
    // 1e10 (10 billion) seconds is year 2286.
    // 1e10 milliseconds is year 1970 (April).
    // Current TS is ~1.7e12 (ms) or ~1.7e9 (sec).
    if (Math.abs(input) < 10000000000) {
      return Math.floor(input * 1000);
    }
    return Math.floor(input);
  }

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return 0;

    // Check if strictly numeric
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const parsed = parseFloat(trimmed); // audit: safe — parseFloat used to parse a numeric timestamp string, not a financial value
      if (isNaN(parsed)) return 0;
      return parseTimestamp(parsed); // Recurse to handle seconds logic
    }

    // Try Date.parse for ISO strings etc.
    const dateTs = Date.parse(trimmed);
    if (!isNaN(dateTs)) {
      return dateTs;
    }
  }

  if (input instanceof Date) {
    const time = input.getTime();
    return isNaN(time) ? 0 : time;
  }

  return 0;
}

export function normalizeTimeframeInput(input: string): string {
  if (!input) return "";
  let val = input.trim();

  // Handle German abbreviations first
  // 1T -> 1d, 1S -> 1h
  val = val.replace(/(\d+)\s*[Tt]/, "$1d");
  val = val.replace(/(\d+)\s*[Ss]/, "$1h");

  // Handle number only -> minutes
  if (/^\d+$/.test(val)) {
    val = val + "m";
  }

  // Extract number and unit
  const match = val.match(/^(\d+)\s*([a-zA-Z]+)$/);
  if (match) {
    const num = parseInt(match[1]);
    const rawUnit = match[2];
    // A capital `M` is the app's month (`parseTimeframe`'s notation). Lower-casing
    // it first is how a monthly request became a one-minute chart: `1M` -> `1m`,
    // and every downstream parser then agrees it is a minute.
    if (rawUnit === "M") return num + "M";

    let unit = rawUnit.toLowerCase();

    // Normalize unit
    if (unit.startsWith("m") && unit !== "m") unit = "m"; // min -> m
    if (unit.startsWith("h")) unit = "h";
    if (unit.startsWith("d")) unit = "d";
    if (unit.startsWith("w")) unit = "w";

    // Uppercase 'M' for Month if needed, but usually we use lowercase m for minutes.
    // Bitunix/Bitget use '1M' for month, '1m' for minute.
    // If user typed '1M' (uppercase), we might assume Month if it's explicitly uppercase?
    // But prompt says "1d, 1D" -> acceptable.
    // Let's assume standard crypto notation: m=minute, h=hour, d=day, w=week, M=month.
    // User prompt: "Gibt der User 240m ein wird es in 4h formatiert".

    // Logic for converting minutes to hours/days
    if (unit === "m") {
      if (num % 1440 === 0 && num !== 0) {
        return num / 1440 + "d";
      }
      if (num % 60 === 0 && num !== 0) {
        return num / 60 + "h";
      }
      return num + "m";
    }

    // Logic for converting hours to days
    if (unit === "h") {
      if (num % 24 === 0 && num !== 0) {
        return num / 24 + "d";
      }
      return num + "h";
    }

    return num + unit;
  }

  return val;
}

/**
 * Converts a timeframe string (e.g., '15m', '1h', '1d') into milliseconds.
 * Defaults to 1 hour (3600000ms) if invalid.
 */
export function getIntervalMs(timeframe: string): number {
  if (!timeframe) return 3600000;

  const match = timeframe.match(/^(\d+)([a-zA-Z]+)$/);
  if (!match) return 3600000;

  const num = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();

  let multiplier = 60 * 1000; // Default to minute
  switch (unit) {
    case "m":
      multiplier = 60 * 1000;
      break;
    case "h":
      multiplier = 60 * 60 * 1000;
      break;
    case "d":
      multiplier = 24 * 60 * 60 * 1000;
      break;
    case "w":
      multiplier = 7 * 24 * 60 * 60 * 1000;
      break;
  }

  // Special handling for Month '1M' if unit became 'm' but we need to distinguish?
  // Given normalized inputs usually use 'm' for minute.
  // Let's rely on standard 'm', 'h', 'd'.

  return num * multiplier;
}

/**
 * Normalizes a plain object into a properly typed JournalEntry with Decimal instances.
 * This is crucial for data loaded from localStorage or imported via CSV.
 *
 * `trade` stays `any`: it's untrusted external data (localStorage, CSV import)
 * of genuinely unknown shape, touched by name, by a dynamic-key loop, and by
 * two nested `.map()`s below — the type safety this function actually
 * provides is at the return boundary (`JournalEntry`), not the input. Typing
 * the input as `unknown` would just push the same `any` onto every one of
 * those access points without catching anything new.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeJournalEntry(trade: any): JournalEntry {
  if (!trade || typeof trade !== "object") {
    // Return a minimal valid dummy if completely malformed
    return {
      id: generateId(),
      date: new Date().toISOString(),
      symbol: "UNKNOWN",
      tradeType: "long",
      status: "Closed",
      tags: [],
    } as unknown as JournalEntry;
  }
  const newTrade = { ...trade };

  // Normalize ID to string for consistent comparisons
  if (newTrade.id !== undefined && newTrade.id !== null) {
    newTrade.id = String(newTrade.id);
  }

  // Numerical fields that must be Decimal
  const decimalFields = [
    "accountSize",
    "riskPercentage",
    "entryPrice",
    "exitPrice",
    "stopLossPrice",
    "leverage",
    "fees",
    "atrValue",
    "atrMultiplier",
    "totalRR",
    "totalNetProfit",
    "netLoss",
    "riskAmount",
    "totalFees",
    "entryFee",
    "exitFee",
    "maxPotentialProfit",
    "positionSize",
    "fundingFee",
    "tradingFee",
    "realizedPnl",
    "mae",
    "mfe",
    "efficiency",
  ];

  decimalFields.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(newTrade, key)) {
      newTrade[key] = parseDecimal(newTrade[key]);
    }
  });

  // Handle nested targets array
  if (newTrade.targets && Array.isArray(newTrade.targets)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reasoning as normalizeJournalEntry's trade param above
    newTrade.targets = newTrade.targets.map((tp: any) => ({
      ...tp,
      price: parseDecimal(tp.price),
      percent: parseDecimal(tp.percent),
      isLocked: !!tp.isLocked,
    }));
  } else {
    newTrade.targets = [];
  }

  // Handle nested calculatedTpDetails
  if (
    newTrade.calculatedTpDetails &&
    Array.isArray(newTrade.calculatedTpDetails)
  ) {
    newTrade.calculatedTpDetails = newTrade.calculatedTpDetails.map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reasoning as normalizeJournalEntry's trade param above
      (tp: any) => ({
        ...tp,
        netProfit: parseDecimal(tp.netProfit),
        riskRewardRatio: parseDecimal(tp.riskRewardRatio),
        priceChangePercent: parseDecimal(tp.priceChangePercent),
        returnOnCapital: parseDecimal(tp.returnOnCapital),
        partialVolume: parseDecimal(tp.partialVolume),
        exitFee: parseDecimal(tp.exitFee),
        percentSold: parseDecimal(tp.percentSold),
      }),
    );
  } else {
    newTrade.calculatedTpDetails = [];
  }

  // Default flags and arrays
  if (newTrade.isManual === undefined) newTrade.isManual = true;
  if (!Array.isArray(newTrade.tags)) newTrade.tags = [];

  // BUG-0499: a status no counter understands must not flow through as a
  // string the union never named — coerce it to the legacy terminal status
  // so amount and close-day completeness apply instead of silent exclusion.
  newTrade.status = coerceJournalStatus(newTrade.status);

  // BUG-0499: `exitDate` is newer than the journal, so legacy rows predate
  // it. A closed entry loaded without one gets its row date as close day —
  // the same attribution the gate used implicitly before, now explicit and
  // measurable, so history cannot poison today. Open entries are left
  // alone: they have no close day yet.
  if (
    !newTrade.exitDate &&
    CLOSED_JOURNAL_STATUSES.has(newTrade.status) &&
    newTrade.date
  ) {
    newTrade.exitDate = newTrade.date;
  }

  return newTrade as JournalEntry;
}

/**
 * Escapes HTML characters to prevent XSS attacks when rendering user content in HTML contexts.
 */
export function escapeHtml(unsafe: string | null | undefined): string {
  if (unsafe === null || unsafe === undefined) return "";
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Smart parsing of AI-generated number strings, handling international formats (DE/EN).
 *
 * Scenarios:
 * - "1,200.50" (EN) -> 1200.5
 * - "1.200,50" (DE) -> 1200.5
 * - "50k" -> 50000
 * - "1.5m" -> 1500000
 * - "100" -> 100
 */
export function parseAiValue(value: string | number | boolean): Decimal {
  if (typeof value === "number") return new Decimal(value);
  if (typeof value === "boolean") return value ? new Decimal(1) : new Decimal(0);
  if (!value) return new Decimal(0);

  let str = String(value).trim().toLowerCase();

  // Multipliers
  let multiplier = new Decimal(1);
  if (str.endsWith("k")) {
    multiplier = new Decimal(1000);
    str = str.slice(0, -1);
  } else if (str.endsWith("m")) {
    multiplier = new Decimal(1000000);
    str = str.slice(0, -1);
  }

  // Detect format
  const hasComma = str.includes(",");
  const hasDot = str.includes(".");

  if (hasComma && hasDot) {
    // Both present. The last one is the decimal separator.
    const lastComma = str.lastIndexOf(",");
    const lastDot = str.lastIndexOf(".");

    if (lastComma > lastDot) {
      // German format: 1.200,50
      str = str.replace(/\./g, "").replace(",", ".");
    } else {
      // English format: 1,200.50
      str = str.replace(/,/g, "");
    }
  } else if (hasComma) {
    // Only comma. Could be 1,200 (EN) or 1,5 (DE).
    // Heuristic: If there are exactly 3 digits after comma, and more digits before, it MIGHT be thousands.
    // But "1,200" is ambiguous (1.200 DE vs 1200 EN).
    // AI context usually implies standard English format for large numbers, or German if explicitly prompted.
    // However, safest assumption for "X,Y" where Y is 1-2 digits is Decimal.
    // "1,200" -> Assume 1200 (EN) if it looks like thousands sep.
    // "50,5" -> Assume 50.5 (DE).

    const parts = str.split(",");
    // If multiple commas "1,000,000", definitely EN thousands.
    if (parts.length > 2) {
      str = str.replace(/,/g, "");
    } else if (parts.length === 2) {
      // One comma. "1,200" (EN) vs "50,5" (DE) vs "0,005" (DE).
      const suffix = parts[1];

      // Special case: "0,..." is always decimal in DE context (English would be "0....")
      if (str.startsWith("0,")) {
        str = str.replace(",", ".");
      }
      // "1,200" -> 3 digits -> Assume Thousands (EN)
      else if (suffix.length === 3) {
        str = str.replace(/,/g, "");
      }
      // "50,5" or "50,50" -> Assume Decimal (DE)
      else {
        str = str.replace(",", ".");
      }
    }
  }
  // If only dot, usually standard float (1200.50) or German thousands (1.200).
  // AI outputting "1.200" is ambiguous. We assume standard float unless it has multiple dots "1.000.000".
  else if (hasDot) {
    const parts = str.split(".");
    if (parts.length > 2) {
      // "1.000.000" -> German thousands
      str = str.replace(/\./g, "");
    }
    // "1.200" -> treated as 1.2 in standard JS.
  }

  try {
    const d = new Decimal(str);
    if (d.isNaN()) return new Decimal(0);
    return d.times(multiplier);
  } catch {
    return new Decimal(0);
  }
}
