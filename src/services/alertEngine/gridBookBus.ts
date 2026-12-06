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

import type { LiveSlotFill } from "./liveGridVenue";

/**
 * Leaf event & reservation bus between `paperTradingService` / `paperExchange`
 * and `gridRuntime` (matching `botSubmissionBus.ts` so services stay out of import cycles).
 */

import type { Decimal } from "decimal.js";

type GridBookChangeListener = () => void;
type GridBookResetListener = () => void;
export type GridSlotReservationCheck = (
  symbol: string,
  side: "long" | "short",
  botId?: string,
  /** Present on an add: the policy may allow it only into its own grid position. */
  positionId?: string,
) => boolean;

/**
 * BUG-0862 — refuses a grid's opening order the grid may no longer place: the
 * grid is gone, no longer active, or another owner holds the slot. A book reset
 * can land between the runtime's decision and the exchange, so the exchange
 * asks again at the last point.
 */
export type GridEntryCheck = (gridId: string, symbol: string, side: "long" | "short") => boolean;

let listener: GridBookChangeListener | null = null;
let entryCheck: GridEntryCheck | null = null;
let resetListener: GridBookResetListener | null = null;
let slotReservationCheck: GridSlotReservationCheck | null = null;

export function setGridBookChangeListener(next: GridBookChangeListener | null): void {
  listener = next;
}

export function notifyGridBookChanged(): void {
  listener?.();
}

export function setGridBookResetListener(next: GridBookResetListener | null): void {
  resetListener = next;
}

export function notifyGridBookReset(): void {
  resetListener?.();
}

type GridPriceListener = (symbol: string, price: Decimal) => void;

let priceListener: GridPriceListener | null = null;
let watchedSymbols: () => readonly string[] = () => [];

/**
 * BUG-0875 — a grid holds back the levels it cannot place as resting orders
 * and places them once the price has moved past their line. The paper book
 * reports each price it settles against here.
 */
export function setGridPriceListener(next: GridPriceListener | null): void {
  priceListener = next;
}

export function notifyGridPrice(symbol: string, price: Decimal): void {
  priceListener?.(symbol, price);
}

/**
 * Symbols a grid is waiting on. The paper book only ticks symbols it holds
 * orders or positions in, and a grid started below its whole range holds
 * neither, so it names the symbols it still needs prices for.
 */
export function setGridWatchedSymbols(next: (() => readonly string[]) | null): void {
  watchedSymbols = next ?? (() => []);
}

export function gridWatchedSymbols(): readonly string[] {
  return watchedSymbols();
}

type GridAccountLeaver = (change: () => void) => Promise<{ failed: number; refused?: boolean }>;

let accountLeaver: GridAccountLeaver | null = null;

export function setGridAccountLeaver(next: GridAccountLeaver | null): void {
  accountLeaver = next;
}

/**
 * ADR-0031 decision 12 — runs `change` (a switch away from the executing
 * account) after live openings are withdrawn. Without a grid runtime it runs
 * at once.
 */
export function leaveGridAccount(
  change: () => void,
): Promise<{ failed: number; refused?: boolean }> {
  if (accountLeaver !== null) return accountLeaver(change);
  change();
  return Promise.resolve({ failed: 0 });
}

type GridAccountRemover = (accountId: string, remove: () => void) => Promise<boolean>;

let accountRemover: GridAccountRemover | null = null;

export function setGridAccountRemover(next: GridAccountRemover | null): void {
  accountRemover = next;
}

/** Runs `remove` unless a live grid runs on the account; `false` when held. */
export function removeGridAccount(accountId: string, remove: () => void): Promise<boolean> {
  if (accountRemover !== null) return accountRemover(accountId, remove);
  remove();
  return Promise.resolve(true);
}

/** BUG-0887 — what only the running live engine knows of a grid's unjournalled fills. */
export interface GridJournalPort {
  /** The grid's unsettled fills as this page remembers them. */
  queued: (gridId: string) => readonly LiveSlotFill[];
  /** Books the waiting fills of a grid whose account is gone, under that account. */
  journalOrphaned: (gridId: string, accountId: string) => void;
  /** ADR-0032 — drops a fill the trader chose to discard from what this page remembers. */
  settle?: (fill: LiveSlotFill) => void;
}

let journalPort: GridJournalPort | null = null;

export function setGridJournalPort(next: GridJournalPort | null): void {
  journalPort = next;
}

export function queuedGridFills(gridId: string): readonly LiveSlotFill[] {
  return journalPort?.queued(gridId) ?? [];
}

export function settleGridFill(fill: LiveSlotFill): void {
  journalPort?.settle?.(fill);
}

/** Without a live engine nothing is booked: the fills stay on the device. */
export function journalOrphanedGridFills(gridId: string, accountId: string): void {
  journalPort?.journalOrphaned(gridId, accountId);
}

/** BUG-0883 — a resting grid order whose fate the venue does not give. */
export interface UnsettledGridOrder {
  orderId: string;
  gridId: string;
  symbol: string;
  leg: "open" | "close";
  qty: string;
}

let unsettledOrders: readonly UnsettledGridOrder[] = [];
const unsettledListeners = new Set<(orders: readonly UnsettledGridOrder[]) => void>();
let orderSettler: ((orderId: string) => Promise<boolean>) | null = null;

export function publishUnsettledGridOrders(next: readonly UnsettledGridOrder[]): void {
  if (JSON.stringify(next) === JSON.stringify(unsettledOrders)) return;
  unsettledOrders = next;
  for (const fn of unsettledListeners) fn(next);
}

export function unsettledGridOrders(): readonly UnsettledGridOrder[] {
  return unsettledOrders;
}

export function subscribeUnsettledGridOrders(
  fn: (orders: readonly UnsettledGridOrder[]) => void,
): () => void {
  unsettledListeners.add(fn);
  return () => unsettledListeners.delete(fn);
}

export function setGridOrderSettler(next: ((orderId: string) => Promise<boolean>) | null): void {
  orderSettler = next;
}

/** The trader checked the order at the exchange; `false` when it was not settled. */
export function settleGridOrder(orderId: string): Promise<boolean> {
  return orderSettler === null ? Promise.resolve(false) : orderSettler(orderId);
}

export function setGridSlotReservationCheck(next: GridSlotReservationCheck | null): void {
  slotReservationCheck = next;
}

export function setGridEntryCheck(next: GridEntryCheck | null): void {
  entryCheck = next;
}

export function isGridEntryRefused(gridId: string, symbol: string, side: "long" | "short"): boolean {
  return entryCheck ? entryCheck(gridId, symbol, side) : false;
}

export function isGridSlotReservedForOther(
  symbol: string,
  side: "long" | "short",
  botId?: string,
  positionId?: string,
): boolean {
  return slotReservationCheck ? slotReservationCheck(symbol, side, botId, positionId) : false;
}
