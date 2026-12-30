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

import { Decimal } from "decimal.js";
import { markNow, markOf, unresolvedMarkTime } from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import { parseTimestamp } from "../utils/utils";
import { directionOfSide, type TradeDirection } from "../lib/tradeDirection";

/**
 * BUG-1047 — the journal entries the history sync wrote for positions that
 * were open at the time, and what becomes of them once the venue no longer
 * lists the position.
 */

/** What the venue says about a position, as far as this module reads it. */
interface VenuePosition {
  positionId?: string;
  symbol: string;
  side?: string;
  positionMode?: string;
  ctime?: number;
  mtime?: number;
  /** An open position names its entry price `avgOpenPrice`, a closed one `entryPrice`. */
  avgOpenPrice?: string | number;
  entryPrice?: string | number;
  leverage?: string | number;
  unrealizedPNL?: string | number;
  funding?: string | number;
  qty?: string | number;
  size?: string | number;
}

/** Without a venue position id, an open position is known by symbol and opening time. */
export const openFallbackId = (position: { symbol: string; ctime?: number }): string =>
  `OPEN-${position.symbol}-${position.ctime}`;

/** An amount as the venue wrote it; `null` when it is absent or no number. */
export function venueAmount(raw: unknown): Decimal | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  try {
    const amount = new Decimal(raw);
    return amount.isFinite() ? amount : null;
  } catch {
    return null;
  }
}

/** The first of these that is a price. A zero is none: stored, it would read as one (BUG-1048). */
export const priceOf = (...raw: unknown[]): Decimal | undefined =>
  raw.map((r) => (Decimal.isDecimal(r) ? new Decimal(r) : venueAmount(r))).find((price) => price?.gt(0)) ?? undefined;

/** Whether the venue wrote something in place of an amount that is none; an absent one is just absent. */
export const isUnreadable = (raw: unknown): boolean =>
  raw !== undefined && raw !== null && raw !== "" && venueAmount(raw) === null;

/** The venue states received funding as positive (FEAT-0913); the journal keeps funding as a cost. */
export const fundingCost = (position: { funding?: string | number }): Decimal =>
  new Decimal(0).minus(venueAmount(position.funding) ?? 0);

/** BUG-1044 — what the journal stores: nothing for a figure that was not read, never 0. */
export const storedFunding = (position: { funding?: string | number }): Decimal | undefined =>
  venueAmount(position.funding) === null ? undefined : fundingCost(position);

/**
 * BUG-1014 — what a closed position made, net of fee and funding whatever the
 * venue's docs say. `null` when the venue names none: a zero in its place
 * would count as a measured result and hide a loss from the daily limit.
 */
export const venueResult = (closed: {
  realizedPNL?: string | number;
  realizedPnl?: string | number;
  pnl?: string | number;
}): Decimal | null =>
  venueAmount(closed.realizedPNL) ?? venueAmount(closed.realizedPnl) ?? venueAmount(closed.pnl);

/** The note the sync writes on an open position; the trader's own never matches. */
export const openPositionNote = (funding: string): string => `Open Position. Funding: ${funding}`;
const OPEN_POSITION_NOTE = /^Open Position\. Funding: (-?[\d.]+|—)$/;

/**
 * Whether the sync wrote this entry for a position of this account. A grid, a
 * bot, paper trading and the trader each keep their own entries.
 */
export function isSyncedEntry(entry: JournalEntry, accountId: string, provider: string): boolean {
  if (entry.isManual !== false || entry.isPaper === true) return false;
  if (entry.origin === "bot" || entry.botId || entry.venuePositionId || !entry.tradeId) return false;
  // The sync recorded no account before FEAT-0026, and never a provider.
  return entry.accountId === undefined
    ? entry.provider === undefined || entry.provider === provider
    : entry.accountId === accountId;
}

/** A marked entry waits for its result whatever its status says: a status is not a result. */
export const awaitsResult = (entry: JournalEntry): boolean =>
  entry.status === "Open" || entry.unresolvedSince !== undefined;

/** The first entry of this position; without an id, symbol and opening time have to agree. */
export function entryOf(entries: readonly JournalEntry[], position: VenuePosition): JournalEntry | undefined {
  const openedAt = parseTimestamp(position.ctime);
  const ids = [
    ...(position.positionId ? [String(position.positionId)] : []),
    ...(openedAt > 0 || !position.positionId ? [openFallbackId(position)] : []),
  ];
  return (
    entries.find(({ tradeId }) => ids.includes(String(tradeId))) ??
    (position.positionId || openedAt <= 0
      ? undefined
      : entries.find((e) => e.symbol === position.symbol && Date.parse(e.entryDate ?? e.date) === openedAt))
  );
}

/**
 * Whether an entry settled before the venue named this position's id is this
 * position's, known by symbol and opening time (BUG-1048). `synced` are the
 * account's own entries. Unless the account holds one position at a time, it
 * can be a hedge's other one, so both sides have to be known and agree: a
 * result booked twice is seen, a missing loss is not.
 */
export function settledWithoutId(synced: readonly JournalEntry[], closed: VenuePosition): boolean {
  const openedAt = parseTimestamp(closed.ctime);
  // On a full second the time may be rounded, and two positions can follow within
  // one. A missing time reads as 0.
  if (!closed.positionId || openedAt % 1000 === 0) return false;
  const side = directionOfSide(closed.side);
  const prefix = `OPEN-${closed.symbol}-`;
  return synced.some((entry) => {
    const id = String(entry.tradeId);
    if (awaitsResult(entry) || !id.startsWith(prefix)) return false;
    if (parseTimestamp(id.slice(prefix.length)) !== openedAt) return false;
    if (closed.positionMode === "ONE_WAY") return true;
    return side !== undefined && side === directionOfSide(entry.tradeType);
  });
}

/**
 * Whether the trader entered a result since `before` was read. Setting only
 * the status leaves the last figure from while the position was open.
 */
export const settledByHand = (before: JournalEntry, now: JournalEntry): boolean =>
  !awaitsResult(now) &&
  (before.unresolvedSince !== undefined ||
    !new Decimal(now.totalNetProfit ?? 0).eq(before.totalNetProfit ?? 0));

/** What an entry holds whose result other entries hold: it counts nothing, and as no trade. */
export const heldElsewhere = () => ({
  status: "Closed" as const,
  totalNetProfit: new Decimal(0),
  totalFees: new Decimal(0),
  fundingFee: new Decimal(0),
  entryFee: undefined,
  exitFee: undefined,
  resultInCloseRow: true,
  unresolvedSince: undefined,
});

/** A second entry of a position whose result another entry holds: kept, but it counts nothing. */
export const closedElsewhere = (entry: JournalEntry): JournalEntry => ({ ...entry, ...heldElsewhere() });

/** A row a live grid wrote. */
export const isGridRow = (row: JournalEntry): boolean => row.origin === "bot" && row.isPaper !== true;

/**
 * A live grid's row that carries a result. Its closes name an exit origin; a
 * row imported from an older export lost it, and is known by its amount.
 */
export const isGridResult = (row: JournalEntry): boolean =>
  isGridRow(row) &&
  row.status !== "Open" &&
  row.resultInCloseRow !== true &&
  (row.exitOrigin !== undefined || !new Decimal(row.totalNetProfit ?? 0).isZero());

const GRID_TIME_SLACK_MS = 5_000;

/** A grid keeps its symbol as the trader wrote it. */
const sameSymbol = (a: string, b: string): boolean => {
  // An imported row can lack its symbol.
  const [own, other] = [a, b].map((symbol) => String(symbol ?? "").trim().toUpperCase());
  return own !== "" && own === other;
};

/** Whether a grid row opened or closed around this time, so that it could be of a position held then. */
const tradedWithin = (row: JournalEntry, from: number, to: number): boolean =>
  [row.entryDate ?? row.date, row.exitDate].some((iso) => {
    const at = Date.parse(iso ?? "");
    return at >= from - GRID_TIME_SLACK_MS && at <= to + GRID_TIME_SLACK_MS;
  });

/** A grid dates a close whose opening it does not know by the close alone; an older export has no opening at all. */
const knowsOpening = (row: JournalEntry): boolean =>
  row.status === "Open" || (row.entryDate !== undefined && row.entryDate !== row.exitDate);

/**
 * Whether a grid row is of the position held in this time. The venue holds one
 * per symbol and side, so what opened within it is. A row that only knows its
 * close counts by that, but not right at the opening: there it can be the end
 * of an earlier trade.
 */
const tradedAsPart = (row: JournalEntry, from: number, to: number): boolean => {
  if (knowsOpening(row)) {
    const openedAt = Date.parse(row.entryDate ?? row.date);
    return openedAt >= from - GRID_TIME_SLACK_MS && openedAt <= to;
  }
  const closedAt = Date.parse(row.exitDate ?? row.date);
  return closedAt > from + GRID_TIME_SLACK_MS && closedAt <= to + GRID_TIME_SLACK_MS;
};

type ClosedPosition = Omit<VenuePosition, "side"> & { side: TradeDirection | undefined };

/**
 * A live grid's rows of this closed position: by its id, or by side and time
 * where either names none. Without a side only the id tells: rows of the other
 * side could match by chance, and a real loss would go for them (BUG-1048).
 */
function gridRowsOf(
  stored: readonly JournalEntry[],
  closed: ClosedPosition,
  accountId: string,
  inTime: typeof tradedWithin,
): JournalEntry[] {
  const from = parseTimestamp(closed.ctime);
  const to = parseTimestamp(closed.mtime);
  return stored.filter((row) => {
    if (!isGridRow(row)) return false;
    if (row.venuePositionId && closed.positionId) return row.venuePositionId === String(closed.positionId);
    if (!sameSymbol(row.symbol, closed.symbol) || row.accountId !== accountId) return false;
    if (closed.side === undefined || row.tradeType !== closed.side) return false;
    return from > 0 && to > 0 && inTime(row, from, to);
  });
}

/** Whether a live grid has rows that could be of this closed position. */
export const hasGridRowsBeside = (stored: readonly JournalEntry[], closed: ClosedPosition, accountId: string): boolean =>
  gridRowsOf(stored, closed, accountId, tradedWithin).length > 0;

/**
 * Whether a live grid's own rows hold the result the venue names for this
 * position. Rows can be missing, deleted or closed by hand, and a grid trades
 * more than once within a position, so neither their number nor their size
 * tells. The amounts do: they have to agree up to the fee and the funding,
 * which one side can include and the other not.
 */
export function gridBookedResult(
  stored: readonly JournalEntry[],
  closed: ClosedPosition & { realizedPnl: Decimal; costs: Decimal },
  accountId: string,
): boolean {
  const rows = gridRowsOf(stored, closed, accountId, tradedAsPart);
  if (rows.some((row) => row.status === "Open")) return false;
  const results = rows.filter(isGridResult);
  if (results.length === 0) return false;
  const booked = results.reduce((sum, row) => sum.plus(row.totalNetProfit ?? 0), new Decimal(0));
  return booked.minus(closed.realizedPnl).abs().lte(closed.costs.plus("0.01"));
}

/**
 * Whether a live grid books the result of this marked entry in rows of its
 * own, where one entered here would count twice: "yes" while it has the
 * position open. "maybe" when results of a grid are booked that could be this
 * position's; the next sync compares them with the venue, and where it cannot
 * tell the trader decides. The side is not compared: the sync does not always
 * know it (BUG-1048).
 */
export function bookedInGrid(entry: JournalEntry, stored: readonly JournalEntry[]): "yes" | "maybe" | "no" {
  const id = String(entry.tradeId);
  const markedAt = unresolvedMarkTime(entry);
  let answer: "maybe" | "no" = "no";
  for (const row of stored) {
    if (!isGridRow(row) || (row.status !== "Open" && !isGridResult(row))) continue;
    const own = row.venuePositionId === id;
    if (!own) {
      // A position with another id is another one, unless this entry never learned its own.
      if (row.venuePositionId && !id.startsWith("OPEN-")) continue;
      if (!sameSymbol(row.symbol, entry.symbol)) continue;
      // Entries from before accounts were recorded count as the synced account's.
      if (entry.accountId !== undefined && row.accountId !== entry.accountId) continue;
      // One that may or may not be part of it leaves the comparison to the trader.
      const inTime = knowsOpening(row) ? tradedAsPart : tradedWithin;
      if (!inTime(row, Date.parse(entry.entryDate ?? entry.date), markedAt ?? Infinity)) continue;
    }
    // Without a usable mark any later grid trade is in time; that must not hide the form for good.
    if (row.status === "Open" && (own || markedAt !== null)) return "yes";
    answer = "maybe";
  }
  return answer;
}

/** The mark of a position without a result: when it closed where the venue says so, to hold that day only. */
export const markFor = (closed: VenuePosition | undefined): string =>
  closed && namesCloseTime(closed)
    ? new Date(parseTimestamp(closed.mtime)).toISOString()
    : markNow(parseTimestamp(closed?.ctime));

/**
 * The later of two marks. One set before the position closed, by hand or by an
 * older sync, would leave the day unheld on which the loss was made (BUG-1048).
 */
const laterMark = (own: string | undefined, other: string): string =>
  own !== undefined && Date.parse(own) >= Date.parse(other) ? own : other;

/**
 * A closed position without a result, as an entry that waits for one. Without
 * a close time, the mark of the entry that already waited stays, unless it lies
 * before the opening.
 */
export function withoutResult(entry: JournalEntry, closed: VenuePosition, waited?: JournalEntry): JournalEntry {
  const date = entry.entryDate ?? entry.date;
  return {
    ...entry,
    tradeId: closed.positionId ? String(closed.positionId) : openFallbackId(closed),
    status: "Open",
    date,
    exitDate: undefined,
    // Both would measure a result that is not there.
    totalRR: new Decimal(0),
    efficiency: undefined,
    unresolvedSince: namesCloseTime(closed) ? markFor(closed) : markOf(waited?.unresolvedSince, Date.parse(date)),
  };
}

/** Whether an entry without a result already has the direction and every price and cost this record names, and a mark not before its close time. Then it is not written again. */
export function holdsFiguresOf(
  entry: JournalEntry,
  closed: Pick<VenuePosition, "side" | "mtime" | "avgOpenPrice" | "entryPrice" | "funding"> & {
    closePrice?: string | number;
    fee?: string | number;
  },
): boolean {
  const holds = (own: Decimal | undefined, venue: Decimal | undefined) =>
    venue === undefined || new Decimal(own ?? 0).eq(venue);
  return (
    entry.unresolvedSince !== undefined &&
    !(Date.parse(entry.unresolvedSince) < parseTimestamp(closed.mtime)) &&
    (directionOfSide(closed.side) ?? entry.tradeType) === entry.tradeType &&
    holds(entry.entryPrice, priceOf(closed.entryPrice, closed.avgOpenPrice)) &&
    holds(entry.exitPrice, venueAmount(closed.closePrice) ?? undefined) &&
    holds(entry.totalFees, venueAmount(closed.fee)?.abs()) &&
    holds(entry.fundingFee, storedFunding(closed))
  );
}

/** Whether the venue says when it closed. A guessed day could move a loss out of today's limit. */
export const namesCloseTime = (closed: VenuePosition): boolean => parseTimestamp(closed.mtime) > 0;

/**
 * The entry of a position the venue still lists, with its live figures. One
 * closed by hand opens again: beside a closed status the live figure would
 * count as its result, and the real one would find the position booked.
 */
export function refreshOpenEntry(entry: JournalEntry, position: VenuePosition): JournalEntry {
  const openedAt = parseTimestamp(position.ctime);
  return {
    ...entry,
    // An entry from before the venue named the position can be asked for by id from here on.
    tradeId: position.positionId ? String(position.positionId) : entry.tradeId,
    tradeType: directionOfSide(position.side) ?? entry.tradeType,
    entryPrice: priceOf(position.avgOpenPrice, position.entryPrice, entry.entryPrice),
    leverage: new Decimal(position.leverage || 0),
    totalNetProfit: new Decimal(position.unrealizedPNL || 0),
    positionSize: new Decimal(position.qty || position.size || 0),
    totalFees: new Decimal(0),
    // An earlier reading stays; one from an older version holds the other sign (BUG-1014).
    fundingFee: storedFunding(position) ?? (entry.resultIsNet === true ? entry.fundingFee : undefined),
    resultIsNet: true,
    ...(entry.status === "Open" && entry.unresolvedSince === undefined
      ? {}
      : {
          status: "Open" as const,
          date: openedAt > 0 ? new Date(openedAt).toISOString() : (entry.entryDate ?? entry.date),
          exitDate: undefined,
          resultInCloseRow: undefined,
          unresolvedSince: undefined,
        }),
  };
}

/** What the history route accepts as a position id; an imported entry can carry anything. */
const POSITION_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The venue takes ten reads a second per account, and a live grid shares them. */
const READ_PACE_MS = 150;
const READ_BUDGET_MS = 60_000;
/** How long one read may take before it counts as failed. */
const READ_TIMEOUT_MS = 10_000;
const MAX_FAILED_READS = 3;
const ASK_AGAIN_MS = 7 * 24 * 3600 * 1000;

/** A result the venue has not named within a week is the trader's to enter. */
export function stillAsked(entry: JournalEntry, now = Date.now()): boolean {
  const markedAt = unresolvedMarkTime(entry);
  return markedAt === null || now - markedAt < ASK_AGAIN_MS;
}

/**
 * Asks the venue once for each closed position by its id, one after the other.
 * Entries not asked before come first, then the latest opened. `complete` is
 * false when a read failed or time ran out; what is missing then stays
 * unresolved.
 */
export async function readClosedPositions<T>(
  open: readonly JournalEntry[],
  read: (positionId: string, signal: AbortSignal) => Promise<T | undefined>,
  hooks: { current: () => boolean; progress: (done: number, total: number) => void },
): Promise<{ closed: T[]; complete: boolean }> {
  const askedBefore = (entry: JournalEntry) => (entry.unresolvedSince === undefined ? 0 : 1);
  // Two entries can hold one position; it is asked for once.
  const ids = new Set(
    open
      .filter((entry) => stillAsked(entry))
      .sort((a, b) => askedBefore(a) - askedBefore(b) || Date.parse(b.date) - Date.parse(a.date))
      .map((entry) => String(entry.tradeId))
      .filter((id) => POSITION_ID.test(id) && !id.startsWith("OPEN-")),
  );
  const closed: T[] = [];
  const deadline = Date.now() + READ_BUDGET_MS;
  let failed = 0;
  let done = 0;
  for (const id of ids) {
    if (done > 0) await new Promise((r) => setTimeout(r, READ_PACE_MS));
    const left = deadline - Date.now();
    if (!hooks.current() || left <= 0) return { closed, complete: false };
    hooks.progress(done++, ids.size);
    try {
      const answer = await read(id, AbortSignal.timeout(Math.min(READ_TIMEOUT_MS, left)));
      if (answer !== undefined) closed.push(answer);
    } catch (e) {
      console.warn("[Sync] A closed position could not be read; its entry stays unresolved", e);
      failed += 1;
      if (failed >= MAX_FAILED_READS) break;
    }
  }
  return { closed, complete: failed === 0 };
}

/** Risk and realized R of a position by its entry stop; both 0 where they cannot be measured. */
export function riskFigures(
  stop: Decimal,
  entryPrice: Decimal | undefined,
  qty: Decimal | undefined,
  netPnl: Decimal,
): { riskAmount: Decimal; totalRR: Decimal } {
  const riskAmount =
    stop.gt(0) && entryPrice !== undefined && qty !== undefined && qty.gt(0)
      ? entryPrice.minus(stop).abs().times(qty)
      : new Decimal(0);
  return { riskAmount, totalRR: riskAmount.gt(0) ? netPnl.div(riskAmount) : new Decimal(0) };
}

/**
 * The entry-order stop of the closed trade wins. Only where that stop is unknown
 * a plausible stop already on the open entry takes over, on the losing side of
 * its entry; any other positive stop is cleared rather than turned into a
 * measured-looking R (BUG-1045).
 */
function keptStop(open: JournalEntry, closed: JournalEntry) {
  const closedStop = new Decimal(closed.stopLossPrice ?? 0);
  const openStop = new Decimal(open.stopLossPrice ?? 0);
  const direction = directionOfSide(closed.tradeType);
  const plausible = (stop: Decimal) =>
    stop.gt(0) &&
    closed.entryPrice !== undefined &&
    (direction === "long" ? stop.lt(closed.entryPrice) : direction === "short" ? stop.gt(closed.entryPrice) : false);
  if (plausible(closedStop)) return {};
  if (!plausible(openStop)) {
    return !closedStop.isZero() || !openStop.isZero()
      ? { stopLossPrice: new Decimal(0), riskAmount: new Decimal(0), totalRR: new Decimal(0) }
      : {};
  }
  const figures = riskFigures(openStop, closed.entryPrice, closed.positionSize, new Decimal(closed.totalNetProfit ?? 0));
  return {
    stopLossPrice: openStop,
    riskAmount: figures.riskAmount,
    totalRR: closed.unresolvedSince === undefined ? figures.totalRR : new Decimal(0),
  };
}

/**
 * The open entry as the closed trade: the venue's figures, the trader's own
 * words and settings. One still without a result keeps its opening and the later mark.
 */
export function closeOpenEntry(open: JournalEntry, closed: JournalEntry): JournalEntry {
  const ownTimeframe = open.timeframe !== undefined && open.timeframe !== closed.timeframe;
  return {
    ...open,
    ...closed,
    id: open.id,
    notes: OPEN_POSITION_NOTE.test(open.notes ?? "") ? closed.notes : open.notes,
    tags: open.tags,
    targets: open.targets,
    calculatedTpDetails: open.calculatedTpDetails,
    accountSize: open.accountSize,
    riskPercentage: open.riskPercentage,
    fees: open.fees,
    maxPotentialProfit: open.maxPotentialProfit,
    // An ATR belongs to its timeframe (ADR-0034): the sync's own is dropped with it.
    ...(ownTimeframe ? { timeframe: open.timeframe, atrValue: open.atrValue } : {}),
    ...keptStop(open, closed),
    ...(closed.unresolvedSince === undefined
      ? { unresolvedSince: undefined }
      : {
          date: open.date,
          entryDate: open.entryDate,
          unresolvedSince: laterMark(open.unresolvedSince, closed.unresolvedSince),
        }),
  };
}
