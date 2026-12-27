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
 * FEAT-0819 stage 4 — local persistence for grid bot documents and runtime state.
 *
 * Stored separately from `cachy_rules_v1` because a `GridDocument` (`kind: "grid"`)
 * is not a `RuleDocument` and must never pass through the rule parser or migrator.
 * Fail-closed on corrupt array storage (`GridStoreUnreadableError`) so a transient
 * parse failure never overwrites saved grids.
 *
 * Class A (ADR-0001): strategy and execution ledger, `localStorage` only.
 */

import { readGridFunding, type GridFundingMap } from "../../lib/calculators/gridRunFunding";
import { Decimal } from "decimal.js";
import { ruleSchema } from "../../lib/rules/ruleSchema";
import type { GridDocument } from "../../lib/rules/types";
import { stripLegacyVenueSuffix } from "../../utils/symbolUtils";
import { logger } from "../logger";
import { readPlacementRefusal, type GridPlacementRefusal } from "./gridPlacementRefusal";

/**
 * `localStorage` reached directly, not through `utils/storageWrapper`.
 *
 * `storageWrapper` sits inside the import graph's frozen 196-file cycle, so a
 * store-layer module importing it pulls both itself and `gridRuntime` into
 * that cycle (`cycle_ratchet.test.ts`). Guarded helpers below preserve the same
 * try/catch discipline without crossing that edge.
 */
function readStorageRaw(key: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch (e) {
    throw new GridStoreUnreadableError(e);
  }
}

function writeStorageRaw(key: string, value: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(key, value);
}

export const GRIDS_STORAGE_KEY = "cachy_grids_v1";
export const GRID_STATE_STORAGE_KEY = "cachy_grid_state_v1";

/**
 * `waiting` (FEAT-0851, ADR-0027 point 11): armed for its start trigger. It holds
 * no orders, no slot and no budget.
 */
export type GridLifecycleStatus =
  | "armed"
  | "waiting"
  | "active"
  | "paused"
  | "stopping"
  | "closed";
/** `start_refused`: the start trigger fired and the start was refused; not retried. */
/** `price_stop`: a pure price stop reached by the mark price (FEAT-0873). */
/**
 * `position_mismatch` (BUG-0900): the venue made a live grid's position smaller
 * with no fill of the grid's own (ADL, a tiered liquidation reduction). The run
 * is paused with its orders withdrawn and its position left as it is.
 */
export type GridStopReason =
  | "manual"
  | "stop_out"
  | "price_stop"
  | "start_refused"
  | "position_mismatch";

/** FEAT-0872 — the most shifts any grid document may state (core: `GRID_MAX_SHIFTS`). */
export const GRID_MAX_TRAIL_SHIFTS = 1000;

export interface GridRuntimeRecord {
  status: GridLifecycleStatus;
  startedAt?: number;
  startedAfterFillId?: string;
  lastEvaluatedAnchorMs?: number;
  lastTrendFilter?: boolean | null;
  /** BUG-0911 — open time of the candle `lastTrendFilter` was read from. */
  trendAnchorMs?: number;
  /** BUG-0911 — the last pass could not read the filter, so nothing opened. */
  trendUnread?: boolean;
  stopReason?: GridStopReason;
  /** Durable slot indices known to hold un-closed opening fills (survives 500-fill eviction). */
  openSlots?: number[];
  /**
   * BUG-0896 — the last price move that reached a line with no order on it,
   * so the line last touched stays empty (the one-level gap). A fill of the
   * grid's own also touches a line; whichever came later counts. "Later" is
   * decided by order, not by clock (a venue's clock and this device's differ):
   * `afterFillId` is the newest own fill when the touch was recorded, and the
   * touch counts only while that is still the newest one.
   */
  lastTouch?: { price: string; direction: "up" | "down" | "start"; afterFillId?: string };
  /**
   * FEAT-0851 — the close this run anchored a relative range on. Written at the
   * start and read on every reload, so the ladder is rebuilt from the same prices.
   */
  rangeAnchor?: string;
  /**
   * FEAT-0871 — the live price a neutral run started at. Its nearest line is
   * the buffer line (ADR-0027 point 14); stored so every reload splits the
   * ladder into the same long and short levels.
   */
  startPrice?: string;
  /**
   * FEAT-0872 — how many steps this run has trailed (ADR-0027 point 15).
   * Stored so a reload rebuilds the shifted ladder instead of the start one.
   */
  trailShifts?: number;
  /** FEAT-0872 — the close that last moved (or held) the window; a replay of it does not move again. */
  lastTrailAnchorMs?: number;
  /**
   * FEAT-0874 — the strategy hash whose liquidation risk the trader accepted
   * when arming (no price stop, or unknown tiers). A triggered start of that
   * exact strategy may take the risk; any edit asks again.
   */
  liquidationRiskAcceptedHash?: string;
  /** FEAT-0874 — the risks accepted with that hash; a triggered start with another asks again. */
  liquidationRisksAccepted?: string[];
  /** FEAT-0851 — why a triggered start was refused (a runtime reason code). */
  startRefusedReason?: string;
  /**
   * BUG-1034 — why the last placement pass (or the triggered start) placed not
   * every order it wanted. Gone after a pass with nothing refused.
   */
  placementRefused?: GridPlacementRefusal;
  /** BUG-1034 — the last pass held levels back: for the price to move, or for want of one. */
  openingsWait?: "price" | "no-price";
  /**
   * ADR-0031 decision 3 — the exchange account (FEAT-0333 id) a live grid is
   * bound to, written when the trader confirms its start or arms it, never
   * when a trigger fires. Beside the document, so the hash does not move.
   */
  liveAccountId?: string;
  /**
   * FEAT-0904 — the venue's funding per position of this live run, as last
   * read. Present (even empty) when the run has been tracked since its start.
   */
  funding?: GridFundingMap;
  /** FEAT-0904 — when that run ended; absent, no figure is finalised after it. */
  endedAt?: number;
  /**
   * FEAT-0851 — when the grid began waiting. Only a candle that closes after
   * this may fire the trigger, so a backfilled close cannot start the run.
   */
  armedAt?: number;
}

const VALID_STATUSES = new Set<GridLifecycleStatus>([
  "armed",
  "waiting",
  "active",
  "paused",
  "stopping",
  "closed",
]);

export class GridStoreUnreadableError extends Error {
  public readonly translationKey = "dashboard.alerts.panel.storeUnreadable";
  constructor(cause?: unknown) {
    super(`grid store is not readable${cause ? `: ${String(cause)}` : ""}`);
    this.name = "GridStoreUnreadableError";
  }
}

const listeners = new Set<() => void>();

/** Subscribe to writes on either the grid document store or runtime state ledger. */
export function subscribeGridStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitGridStoreChange(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (e) {
      logger.error("alerts", "[GridStore] Listener threw on change", e);
    }
  }
}

/** Read all stored grid documents. Throws `GridStoreUnreadableError` on corrupt data. */
export function readGrids(): GridDocument[] {
  const raw = readStorageRaw(GRIDS_STORAGE_KEY);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new GridStoreUnreadableError(e);
  }
  if (!Array.isArray(parsed)) {
    throw new GridStoreUnreadableError("stored value is not an array");
  }
  const normalized: GridDocument[] = [];
  for (const item of parsed) {
    if (
      item === null ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof (item as Record<string, unknown>).id !== "string" ||
      typeof (item as Record<string, unknown>).symbol !== "string"
    ) {
      throw new GridStoreUnreadableError("corrupt grid document entry");
    }
    const grid = item as GridDocument;
    normalized.push({
      ...grid,
      symbol: stripLegacyVenueSuffix(grid.symbol.trim().toUpperCase()),
    });
  }
  return normalized;
}

export function getGrid(gridId: string): GridDocument | undefined {
  return readGrids().find((g) => g.id === gridId);
}

/**
 * Validate `document` through the Rust core and persist its canonical form.
 * Upserts by `id`. Throws if the store is unreadable or validation fails.
 */
export function saveGrid(document: GridDocument): GridDocument[] {
  const canonical = ruleSchema.validateGrid(document);
  const existing = readGrids();
  const next = existing.some((g) => g.id === canonical.id)
    ? existing.map((g) => (g.id === canonical.id ? canonical : g))
    : [...existing, canonical];
  writeStorageRaw(GRIDS_STORAGE_KEY, JSON.stringify(next));
  emitGridStoreChange();
  return next;
}

/** Remove a grid document and its runtime ledger entry by id. */
export function deleteGrid(gridId: string): boolean {
  const existing = readGrids();
  const next = existing.filter((g) => g.id !== gridId);
  if (next.length === existing.length) return false;
  writeStorageRaw(GRIDS_STORAGE_KEY, JSON.stringify(next));
  clearGridStateEntry(gridId);
  emitGridStoreChange();
  return true;
}

function isPositiveDecimal(text: string): boolean {
  try {
    return new Decimal(text).gt(0);
  } catch {
    return false;
  }
}

function normalizeRuntimeRecord(raw: unknown): GridRuntimeRecord | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const status = obj.status;
  if (typeof status !== "string" || !VALID_STATUSES.has(status as GridLifecycleStatus)) {
    return undefined;
  }
  const record: GridRuntimeRecord = { status: status as GridLifecycleStatus };
  if (typeof obj.startedAt === "number" && Number.isFinite(obj.startedAt)) {
    record.startedAt = obj.startedAt;
  }
  if (typeof obj.startedAfterFillId === "string" && obj.startedAfterFillId.length > 0) {
    record.startedAfterFillId = obj.startedAfterFillId;
  }
  if (
    typeof obj.lastEvaluatedAnchorMs === "number" &&
    Number.isFinite(obj.lastEvaluatedAnchorMs)
  ) {
    record.lastEvaluatedAnchorMs = obj.lastEvaluatedAnchorMs;
  }
  if (typeof obj.lastTrendFilter === "boolean" || obj.lastTrendFilter === null) {
    record.lastTrendFilter = obj.lastTrendFilter;
  }
  if (typeof obj.trendAnchorMs === "number" && Number.isFinite(obj.trendAnchorMs)) {
    record.trendAnchorMs = obj.trendAnchorMs;
  }
  if (obj.trendUnread === true) record.trendUnread = true;
  if (
    obj.stopReason === "manual" ||
    obj.stopReason === "stop_out" ||
    obj.stopReason === "price_stop" ||
    obj.stopReason === "start_refused" ||
    obj.stopReason === "position_mismatch"
  ) {
    record.stopReason = obj.stopReason;
  }
  if (typeof obj.rangeAnchor === "string" && isPositiveDecimal(obj.rangeAnchor)) {
    record.rangeAnchor = obj.rangeAnchor;
  }
  const touch = obj.lastTouch as Record<string, unknown> | null | undefined;
  if (
    touch !== null &&
    typeof touch === "object" &&
    typeof touch.price === "string" &&
    isPositiveDecimal(touch.price) &&
    (touch.direction === "up" || touch.direction === "down" || touch.direction === "start") &&
    (touch.afterFillId === undefined || typeof touch.afterFillId === "string")
  ) {
    record.lastTouch = {
      price: touch.price,
      direction: touch.direction,
      ...(touch.afterFillId !== undefined ? { afterFillId: touch.afterFillId } : {}),
    };
  }
  if (typeof obj.startPrice === "string" && isPositiveDecimal(obj.startPrice)) {
    record.startPrice = obj.startPrice;
  }
  if (
    typeof obj.trailShifts === "number" &&
    Number.isInteger(obj.trailShifts) &&
    obj.trailShifts > 0 &&
    // No document trails further (the core caps max_shifts); a larger count
    // is a corrupt record, and building it would stall every reconcile.
    obj.trailShifts <= GRID_MAX_TRAIL_SHIFTS
  ) {
    record.trailShifts = obj.trailShifts;
  }
  if (typeof obj.lastTrailAnchorMs === "number" && Number.isFinite(obj.lastTrailAnchorMs)) {
    record.lastTrailAnchorMs = obj.lastTrailAnchorMs;
  }
  if (
    typeof obj.liquidationRiskAcceptedHash === "string" &&
    /^[0-9a-f]{64}$/.test(obj.liquidationRiskAcceptedHash)
  ) {
    record.liquidationRiskAcceptedHash = obj.liquidationRiskAcceptedHash;
  }
  if (Array.isArray(obj.liquidationRisksAccepted)) {
    record.liquidationRisksAccepted = [
      ...new Set(
        obj.liquidationRisksAccepted.filter(
          (risk): risk is string => risk === "no-price-stop" || risk === "tiers-unknown",
        ),
      ),
    ];
  }
  if (typeof obj.endedAt === "number" && Number.isFinite(obj.endedAt)) {
    record.endedAt = obj.endedAt;
  }
  if (typeof obj.armedAt === "number" && Number.isFinite(obj.armedAt)) {
    record.armedAt = obj.armedAt;
  }
  if (typeof obj.startRefusedReason === "string" && obj.startRefusedReason.length > 0) {
    record.startRefusedReason = obj.startRefusedReason;
  }
  const placementRefused = readPlacementRefusal(obj.placementRefused);
  if (placementRefused !== undefined) record.placementRefused = placementRefused;
  if (obj.openingsWait === "price" || obj.openingsWait === "no-price") {
    record.openingsWait = obj.openingsWait;
  }
  if (typeof obj.liveAccountId === "string" && obj.liveAccountId.length > 0) {
    record.liveAccountId = obj.liveAccountId;
  }
  if (Array.isArray(obj.openSlots)) {
    const clean = [
      ...new Set(
        obj.openSlots.filter(
          // FEAT-0872: a short grid trailing down opens slots below index 0.
          (idx): idx is number => typeof idx === "number" && Number.isInteger(idx),
        ),
      ),
    ].sort((a, b) => a - b);
    record.openSlots = clean;
  }
  // FEAT-0904: survives a reload; dropped, the run would read as untracked.
  const funding = readGridFunding(obj.funding);
  if (funding !== undefined) record.funding = funding;
  return record;
}

export function readGridStates(): Record<string, GridRuntimeRecord> {
  const raw = readStorageRaw(GRID_STATE_STORAGE_KEY);
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new GridStoreUnreadableError(e);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GridStoreUnreadableError("runtime state blob is not an object");
  }
  const result: Record<string, GridRuntimeRecord> = {};
  for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
    const normalized = normalizeRuntimeRecord(entry);
    if (normalized !== undefined) result[id] = normalized;
  }
  return result;
}

/** Both stored grid blobs, parsed; see {@link readGridStoreSnapshot}. */
export interface GridStoreSnapshot {
  readonly gridsRaw: string | null;
  readonly statesRaw: string | null;
  readonly grids: readonly GridDocument[];
  readonly states: Readonly<Record<string, GridRuntimeRecord>>;
}

/**
 * The stored grids and runtime records, reusing `previous` while neither
 * stored blob changed. For read-only callers that ask on every order: the
 * returned values are shared and must not be mutated.
 */
export function readGridStoreSnapshot(previous: GridStoreSnapshot | null): GridStoreSnapshot {
  const gridsRaw = readStorageRaw(GRIDS_STORAGE_KEY);
  const statesRaw = readStorageRaw(GRID_STATE_STORAGE_KEY);
  if (previous !== null && previous.gridsRaw === gridsRaw && previous.statesRaw === statesRaw) {
    return previous;
  }
  return { gridsRaw, statesRaw, grids: readGrids(), states: readGridStates() };
}

export function readGridState(gridId: string): GridRuntimeRecord | undefined {
  return readGridStates()[gridId];
}

export function writeGridState(gridId: string, record: GridRuntimeRecord): void {
  const states = readGridStates();
  states[gridId] = stampEnd(states[gridId], record);
  writeStorageRaw(GRID_STATE_STORAGE_KEY, JSON.stringify(states));
  emitGridStoreChange();
}

/**
 * FEAT-0904 — when a live run (one tracking funding) ended: a position history
 * row changed after it is not the run's. Set on the change to `closed`, kept
 * while the run is stopping or closed, dropped once it runs or is armed again.
 */
function stampEnd(previous: GridRuntimeRecord | undefined, next: GridRuntimeRecord): GridRuntimeRecord {
  if (next.status !== "closed" && next.status !== "stopping") {
    const { endedAt: _stale, ...rest } = next;
    return rest;
  }
  const endedAt = next.endedAt ?? previous?.endedAt;
  if (endedAt !== undefined) return { ...next, endedAt };
  // An end not recorded when it happened is never made up later.
  if (next.status === "stopping" || previous?.status === "closed" || next.funding === undefined) return next;
  return { ...next, endedAt: Date.now() };
}

export function patchGridState(
  gridId: string,
  patch: Partial<GridRuntimeRecord>,
): GridRuntimeRecord {
  const current = readGridState(gridId) ?? { status: "armed" as const };
  const next: GridRuntimeRecord = { ...current, ...patch };
  writeGridState(gridId, next);
  return next;
}

function clearGridStateEntry(gridId: string): boolean {
  const states = readGridStates();
  if (!(gridId in states)) return false;
  delete states[gridId];
  writeStorageRaw(GRID_STATE_STORAGE_KEY, JSON.stringify(states));
  return true;
}

export function clearGridState(gridId: string): void {
  if (clearGridStateEntry(gridId)) {
    emitGridStoreChange();
  }
}
