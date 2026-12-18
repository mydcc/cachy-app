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
 * FEAT-0387 — the record the shadow period produces.
 *
 * The question the shadow run has to answer is not "does the evaluator work"
 * but "does close-driven evaluation agree with the per-tick path it replaces".
 * That is a question about *two* sequences, so both are written here: what the
 * legacy engine actually fired, and what the rule loop would have fired. A
 * ledger holding only the new path could show that it fires, never that it
 * fires the same things.
 *
 * The migration pins migrated rules to `1m` Close (FEAT-0388), so the expected
 * disagreements are known in advance and are exactly what this measures:
 * a legacy firing with a later shadow counterpart is the up-to-one-minute
 * delay; a legacy firing with no counterpart at all is a mid-candle
 * touch-and-recover that close evaluation does not see.
 *
 * Class A: `localStorage` only. Which levels a trader watches and when they
 * were hit is user data — it is never reported anywhere, not as telemetry and
 * not as a debug log (ADR-0001).
 */

import { browser } from "$app/env";
import { logger } from "../logger";
import { safeLocalStorage } from "../../utils/storageWrapper";
import type { Condition } from "../../lib/rules/types";
import type { FeedReading } from "../../lib/rules/feedReadings";

export const SHADOW_LEDGER_STORAGE_KEY = "cachy_shadow_firings_v1";

export const SHADOW_LEDGER_SCHEMA_VERSION = 1;

/**
 * How many records are kept. Oldest are dropped first.
 *
 * Bounded because `localStorage` is: an unbounded append that grows until the
 * quota throws would take the trader's *alerts* down with it, since the same
 * storage holds them (BUG-0008 is the same shape of bug in a toast array).
 * 500 records is several weeks of ordinary alerting and a few hundred KB at
 * most.
 */
export const SHADOW_LEDGER_MAX_RECORDS = 500;

/**
 * Which path produced the record.
 *
 * `shadow` is a rule verdict that notified nobody, `rule` one that did. They
 * are kept apart rather than merged on cutover: a ledger spanning the switch
 * has to stay readable afterwards, and "would have fired" and "did fire" are
 * not the same event no matter how similar the row looks.
 */
/**
 * `veto` (FEAT-0814) is a trigger that held but was suppressed by the rule's
 * veto. A source of its own rather than a `rule` record with another verdict,
 * because every existing reader counts a `rule` record as an announcement --
 * the unread badge, "last fired", the shadow comparison -- and a suppression
 * is precisely not one.
 */
export type FiringSource = "legacy" | "shadow" | "rule" | "veto";

export interface ShadowFiringRecord {
  source: FiringSource;
  /** When this was written, epoch ms. Not when the candle closed. */
  recordedAtMs: number;
  symbol: string;
  /** Rule id for a shadow record, legacy alert id for a legacy one. */
  id: string;
  /** Shadow only: the trigger timeframe evaluated. */
  timeframe?: string;
  /**
   * Shadow only: open time of the closed candle the verdict was computed on.
   *
   * Diagnostic context, not a comparison basis. Subtracting this from a legacy
   * record's `recordedAtMs` yields the candle's age, not a delay between the
   * two paths — the two values sit on different footings. `compareShadowLedger`
   * subtracts the two wall-clock `recordedAtMs` values instead; `delaysMs`
   * carries the full reasoning. Reinstating an `anchorMs`-based subtraction
   * here reintroduces the round-1 bug.
   */
  anchorMs?: number;
  /** Shadow only: the verdict, kept verbatim so a refusal reason survives. */
  verdict?: string;
  /** Legacy only: the price that tripped the alert. */
  price?: string;
  /**
   * Veto only (FEAT-0814): the veto as it stood when it refused. Data, not a
   * sentence, so the log phrases it in the reader's language -- and stored,
   * so editing or removing the veto later cannot re-attribute old entries.
   */
  veto?: Condition;
  /**
   * Veto only (FEAT-0816): the feed readings the veto was judged against,
   * present only when it reads a feed.
   *
   * The condition above carries the feed and the threshold; this carries the
   * number that was compared with it, which endpoint produced that number and
   * when it was current. Without the last two, "funding was 0.012" is a claim
   * nobody can check later (ADR-0029 decision 6).
   */
  feeds?: FeedReading[];
}

export interface ShadowLedger {
  schema_version: number;
  records: ShadowFiringRecord[];
}

export function emptyShadowLedger(): ShadowLedger {
  return { schema_version: SHADOW_LEDGER_SCHEMA_VERSION, records: [] };
}

function isRecord(value: unknown): value is ShadowFiringRecord {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<ShadowFiringRecord>;
  return (
    (candidate.source === "legacy" ||
      candidate.source === "shadow" ||
      candidate.source === "rule" ||
      candidate.source === "veto") &&
    typeof candidate.recordedAtMs === "number" &&
    typeof candidate.symbol === "string" &&
    typeof candidate.id === "string"
  );
}

/**
 * The last ledger read, kept with the stored text it was parsed from (FEAT-0992).
 *
 * A firing makes the desk, the log list and the sidebar badge each ask for the
 * ledger. Keying the result on the text itself means every write — this tab's,
 * another tab's, a clear — changes the key and the next read parses again, so
 * there is no version to keep in step and nothing to invalidate.
 */
let lastRead: { raw: string; records: readonly ShadowFiringRecord[] } | null = null;

/**
 * Deep-freezes a freshly parsed value. Cached records are handed to every
 * later reader as-is; freezing turns a caller mutating a record (or its
 * nested veto/feeds) from silent cache poisoning into a loud error.
 * Parsed JSON is acyclic, so plain recursion terminates.
 */
function freezeParsed(value: unknown): void {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const nested of Object.values(value)) freezeParsed(nested);
}

function ledgerOf(records: readonly ShadowFiringRecord[]): ShadowLedger {
  // A copy of the list, so a caller that sorts or pushes cannot change what
  // the next reader sees. The records themselves are shared with the cache
  // and deep-frozen at parse time (see freezeParsed).
  return { schema_version: SHADOW_LEDGER_SCHEMA_VERSION, records: [...records] };
}

/**
 * Reads the ledger, keeping every record that survives validation.
 *
 * A single corrupt record does not discard the rest — the value of this file
 * is the sequence, and one bad row is not a reason to lose a week of evidence.
 * A structurally unusable file is treated as empty and rebuilt.
 */
export function readShadowLedger(): ShadowLedger {
  if (!browser) return emptyShadowLedger();

  let raw: string | null = null;
  try {
    raw = safeLocalStorage.getItem(SHADOW_LEDGER_STORAGE_KEY);
    if (raw === null) {
      lastRead = null;
      return emptyShadowLedger();
    }
    if (lastRead !== null && lastRead.raw === raw) return ledgerOf(lastRead.records);

    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") {
      lastRead = { raw, records: [] };
      return emptyShadowLedger();
    }

    const records = (parsed as Partial<ShadowLedger>).records;
    if (!Array.isArray(records)) {
      lastRead = { raw, records: [] };
      return emptyShadowLedger();
    }

    const valid = records.filter(isRecord);
    valid.forEach(freezeParsed);
    lastRead = { raw, records: valid };
    return ledgerOf(valid);
  } catch (e) {
    // Cache the unreadable text as empty too: re-reading the same corrupt
    // bytes must not reparse (and re-warn) on every read. A later write
    // changes the raw text and misses the cache.
    lastRead = raw !== null ? { raw, records: [] } : null;
    logger.warn("alerts", "[Shadow] Ledger unreadable — starting a fresh one", e);
    return emptyShadowLedger();
  }
}

/**
 * Appends one record, dropping the oldest once the cap is reached.
 *
 * Never throws and never propagates a storage failure: this is measurement,
 * and measurement must not be able to break either alerting path it observes.
 * Returns whether the write landed, so a caller that cares can tell.
 */
export function recordFiring(record: ShadowFiringRecord): boolean {
  if (!browser) return false;

  try {
    const ledger = readShadowLedger();
    const records = [...ledger.records, record];
    const trimmed =
      records.length > SHADOW_LEDGER_MAX_RECORDS
        ? records.slice(records.length - SHADOW_LEDGER_MAX_RECORDS)
        : records;

    return safeLocalStorage.setItem(
      SHADOW_LEDGER_STORAGE_KEY,
      JSON.stringify({ schema_version: SHADOW_LEDGER_SCHEMA_VERSION, records: trimmed }),
    );
  } catch (e) {
    logger.warn("alerts", "[Shadow] Could not record a firing", e);
    return false;
  }
}

/**
 * How many suppression records the ledger keeps, out of its total cap. A veto
 * that refuses on every 1m close writes 1440 a day; without a share of its
 * own it would push every real announcement out of the log within hours.
 */
export const SUPPRESSION_MAX_RECORDS = 100;

/** What `recordSuppression` did; a duplicate and a failed write mean different things. */
export type SuppressionWrite = "written" | "duplicate" | "failed";

/**
 * FEAT-0814 — records one vetoed trigger, once per rule and candle.
 *
 * The oldest suppression goes first when its share is full, so announcements
 * keep the rest of the cap. A repeat of a candle already recorded writes
 * nothing and says `duplicate`; a storage failure says `failed`, so a caller
 * can still surface the veto elsewhere instead of going silent.
 */
export function recordSuppression(
  record: Pick<ShadowFiringRecord, "id" | "symbol" | "timeframe" | "anchorMs" | "veto" | "feeds">,
  recordedAtMs: number = Date.now(),
): SuppressionWrite {
  if (!browser) return "failed";

  try {
    const { records } = readShadowLedger();
    const isSuppression = (r: ShadowFiringRecord) => r.source === "veto";
    // A candle is identified by its market and timeframe as well as its open
    // time: an edited rule keeps its id, and a 1h candle can open at the same
    // instant a 1m one did under the rule's previous timeframe.
    const sameCandle = (r: ShadowFiringRecord) =>
      r.id === record.id &&
      r.symbol === record.symbol &&
      r.timeframe === record.timeframe &&
      r.anchorMs === record.anchorMs;
    if (records.some((r) => isSuppression(r) && sameCandle(r))) {
      return "duplicate";
    }
    let next = [...records, { ...record, source: "veto" as const, recordedAtMs, verdict: "suppressed" }];
    const suppressions = next.filter(isSuppression).length;
    if (suppressions > SUPPRESSION_MAX_RECORDS) {
      let drop = suppressions - SUPPRESSION_MAX_RECORDS;
      next = next.filter((r) => !(isSuppression(r) && drop-- > 0));
    }
    if (next.length > SHADOW_LEDGER_MAX_RECORDS) next = next.slice(next.length - SHADOW_LEDGER_MAX_RECORDS);

    const landed = safeLocalStorage.setItem(
      SHADOW_LEDGER_STORAGE_KEY,
      JSON.stringify({ schema_version: SHADOW_LEDGER_SCHEMA_VERSION, records: next }),
    );
    return landed ? "written" : "failed";
  } catch (e) {
    logger.warn("alerts", "[Shadow] Could not record a suppression", e);
    return "failed";
  }
}

/**
 * The legacy engine's side of the comparison.
 *
 * Lives here rather than with the loop's wiring so the alert store can record
 * a legacy firing without importing that wiring — and with it the market store
 * — on the module path. `initAlertEngine` returns before any of that during
 * SSR, and the import graph has to agree with that or the client-only half is
 * pulled in anyway.
 */
export function recordLegacyFiring(alertId: string, symbol: string, price: string): void {
  recordFiring({
    source: "legacy",
    recordedAtMs: Date.now(),
    symbol,
    id: alertId,
    price,
  });
}

/** Empties the ledger — for a fresh measurement window. */
export function clearShadowLedger(): boolean {
  if (!browser) return false;

  try {
    return safeLocalStorage.removeItem(SHADOW_LEDGER_STORAGE_KEY);
  } catch (e) {
    logger.warn("alerts", "[Shadow] Could not clear the ledger", e);
    return false;
  }
}

export interface ShadowComparison {
  legacyCount: number;
  /** Records from either "shadow" or "rule" — the rule path, notifying or not. */
  shadowCount: number;
  /** Legacy firings with no rule-path record for the same symbol and id. */
  legacyOnly: ShadowFiringRecord[];
  /** Rule-path firings with no legacy record for the same symbol and id. */
  shadowOnly: ShadowFiringRecord[];
  /**
   * Delays in ms between a legacy firing and its counterpart on the rule path,
   * both measured on the wall clock.
   *
   * Not computed against `anchorMs`: that is the candle's *open* time, an
   * epoch value on a different footing from `recordedAtMs`, and subtracting
   * one from the other yields the candle's age rather than any delay. Both
   * sides already carry the quantity being compared — when each path decided
   * to fire — so that is what is subtracted.
   */
  delaysMs: number[];
}

/**
 * Pairs the two sequences so the cutover decision rests on counts, not on
 * scrolling a console.
 *
 * Matching is by `symbol` and `id` — the migration reuses the alert's id as
 * the rule id (`legacy.rs`), so the two sides share a key. A record on one
 * side with no partner on the other is the interesting case and is returned
 * whole rather than counted away.
 *
 * Pairing is chronological, not "always the first ever seen for this key": a
 * re-armed alert fires more than once inside the 500-record window, which is
 * the normal cycle for a trader who re-arms after a hit, not an edge case.
 * Reusing the very first rule-path record for every later legacy firing of
 * the same alert would compare a real second delay against an already-spent
 * first one — a huge, meaningless number standing in for the metric this
 * whole file exists to produce. Both sequences are walked oldest-first and
 * each legacy firing consumes the oldest not-yet-consumed rule-path record
 * for its key, which is its nearest counterpart as long as the two paths
 * roughly alternate — the shape a legacy/rule pair for one alert actually has.
 */
export function compareShadowLedger(ledger: ShadowLedger = readShadowLedger()): ShadowComparison {
  const keyOf = (r: ShadowFiringRecord) => `${r.symbol}:${r.id}`;

  const legacy = [...ledger.records.filter((r) => r.source === "legacy")].sort(
    (a, b) => a.recordedAtMs - b.recordedAtMs,
  );
  // Both "shadow" (evaluated, notified nobody) and "rule" (evaluated and
  // notified) are the rule path's side of the comparison. Filtering to
  // "shadow" alone would read the ledger of a live-cutover session as if the
  // rule engine had never fired at all — the opposite of what this reports.
  const shadow = ledger.records.filter((r) => r.source === "shadow" || r.source === "rule");

  const shadowQueues = new Map<string, ShadowFiringRecord[]>();
  for (const record of shadow) {
    const key = keyOf(record);
    const queue = shadowQueues.get(key);
    if (queue) queue.push(record);
    else shadowQueues.set(key, [record]);
  }
  for (const queue of shadowQueues.values()) queue.sort((a, b) => a.recordedAtMs - b.recordedAtMs);

  const consumed = new Set<ShadowFiringRecord>();
  const delaysMs: number[] = [];
  const legacyOnly: ShadowFiringRecord[] = [];
  for (const record of legacy) {
    const counterpart = shadowQueues.get(keyOf(record))?.shift();
    if (counterpart === undefined) {
      legacyOnly.push(record);
      continue;
    }
    consumed.add(counterpart);
    delaysMs.push(counterpart.recordedAtMs - record.recordedAtMs);
  }

  return {
    legacyCount: legacy.length,
    shadowCount: shadow.length,
    legacyOnly,
    shadowOnly: shadow.filter((r) => !consumed.has(r)),
    delaysMs,
  };
}
