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
 * Turning a Bitunix TP/SL row into the plans the rest of the app expects —
 * BUG-0292.
 *
 * ## The mismatch this exists to close
 *
 * `TpSlOrder` models **one leg**: it has a single `planType` and a single
 * `triggerPrice`. Bitunix returns **one row carrying both legs** — `tpPrice`
 * and `slPrice` together, each with its own stop type, order type and
 * quantity (`06_tp_sl.md` §Get Pending TP/SL Order). The row carries neither
 * `planType` nor `triggerPrice`.
 *
 * Nothing bridged the two. `fetchTpSlOrders` passed the raw rows through, and
 * `tpSlState.planTypeOf` read a `planType` that was never there, so
 * `plansFor()` skipped every plan and answered *no stop* for positions that
 * had one.
 *
 * ## Why the leg id is formed the way it is
 *
 * `tpSlState.updateFromWs` already splits the WebSocket push into legs and
 * names them `${orderId}-tp` / `${orderId}-sl`. This function uses the same
 * shape deliberately: a live push must *update* the row a fetch created, and
 * two different id schemes would leave the list holding both — one stale, one
 * live, indistinguishable on screen.
 *
 * That relies on the row's `id` and the WS push's `orderId` being the same
 * identifier under two names. The documented shapes agree (both are the TP/SL
 * order id, and the create endpoints return it as `orderId`), but this has not
 * been confirmed against a live account; if it turns out false, the symptom is
 * a duplicated plan rather than a wrong price.
 */

import type { Decimal } from "decimal.js";
import type { TpSlOrder } from "./tradeService";

/**
 * Inverse of the leg-id scheme described above (BUG-0384): recovers the venue
 * row id from a leg id by stripping the `${baseId}-tp` / `${baseId}-sl`
 * suffix this app added.
 *
 * Needed when `tpSlState.plansFor()` holds no plan to read `sourceOrderId`
 * from — the row was pruned, is not hydrated yet, vanished mid-drag, or came
 * over the WebSocket (which does not carry `sourceOrderId`) — so a chart drag
 * must not hand the venue an id it has never seen.
 *
 * Only a **numeric** base is stripped. Bitunix order ids are numeric
 * (`docs/bitunix-api/06_tp_sl.md`) while the `-tp` / `-sl` suffix is not, so
 * this can never truncate a real venue id that merely looks leg-shaped: a
 * non-numeric base, a missing suffix, or the other leg's suffix all return
 * the id unchanged. That also leaves the generic non-Bitunix path, which
 * never split its rows, untouched.
 *
 * It rests on the same assumption the scheme itself does (see the file
 * header): a leg id's base is the venue order id the row was split from.
 * That is what the API documents, but it has not been confirmed against a
 * live account (BUG-0386) — if it proves false, this fallback would address
 * the wrong row rather than a non-existent one. The numeric-base guard above
 * bounds the damage but does not remove that unconfirmed case.
 */
export function stripLegSuffix(orderId: string, leg: "tp" | "sl"): string {
    const match = /^(\d+)-(tp|sl)$/.exec(orderId);
    return match && match[2] === leg ? match[1] : orderId;
}

/**
 * Branded venue order id produced by `resolveTpSlOrderId` (FEAT-0987).
 *
 * Prevents UI callers from passing unresolved synthetic leg keys
 * (`<baseId>-tp` / `<baseId>-sl`) into TP/SL modify transports.
 */
export type VenueOrderId = string & { readonly __brand: "VenueOrderId" };

/**
 * Brands a validated venue order id (FEAT-0987).
 *
 * Strictly for validated resolver internals and unit/component test fixtures
 * (`*.test.ts`). UI components under `src/components/` must never call
 * `asVenueOrderId` directly — obtain a `VenueOrderId` from `resolveTpSlOrderId`.
 */
export function asVenueOrderId(id: string): VenueOrderId {
    return id as VenueOrderId;
}

/** Which branch produced the venue order id for a TP/SL update (BUG-0969 / FEAT-0987). */
export type TpSlOrderIdResolutionSource = "storedRow" | "stripLegSuffix" | "passthrough";

export type TpSlOrderIdResolution =
    | { ok: true; orderId: VenueOrderId; source: TpSlOrderIdResolutionSource }
    | {
          ok: false;
          reason:
              | "unresolvable-synthetic-leg-id"
              | "empty-order-id"
              | "non-numeric-live-order-id";
      };

export interface ResolveTpSlOrderIdOptions {
    /**
     * When true (live Bitunix), every resolved venue order id must be strictly
     * numeric (`/^\d+$/`). Refuses stale paper ids (`paper-tpsl-3`) or
     * non-numeric passthroughs across mode/account switches.
     */
    requireNumeric?: boolean;
}

/** Backwards-compatible alias for `ResolveTpSlOrderIdOptions`. */
export type ResolveTpSlDragOrderIdOptions = ResolveTpSlOrderIdOptions;

const SYNTHETIC_LEG_SUFFIX_RE = /-(tp|sl)$/i;
const NUMERIC_ORDER_ID_RE = /^\d+$/;

/**
 * Resolves the venue row id for a TP/SL update (BUG-0969 / BUG-0983 / FEAT-0987).
 *
 * Resolution order:
 * 1. `storedSourceOrderId` from the exact matching store row (`source: "storedRow"`),
 *    refused if it itself still carries a synthetic `-tp`/`-sl` suffix
 *    (case-insensitive).
 * 2. Numeric-base stripping via `stripLegSuffix` when the store row is missing
 *    or lacks `sourceOrderId` (`source: "stripLegSuffix"`).
 * 3. Refuse locally if the remaining id still ends in `-tp` / `-sl`
 *    (case-insensitive) — a synthetic leg id whose base could not be recovered
 *    (non-numeric base, suffix-only id, or wrong-leg suffix) must never be
 *    forwarded to a venue that resolves orders by id alone.
 * 4. Otherwise pass through a plain non-leg venue id (`source: "passthrough"`),
 *    e.g. generic non-Bitunix providers that never split rows into leg ids.
 * 5. When `options.requireNumeric` is enabled (live Bitunix), verify the
 *    resolved id matches `/^\d+$/` regardless of branch, refusing stale paper
 *    or non-numeric ids fail-closed.
 */
export function resolveTpSlOrderId(
    orderId: string,
    leg: "tp" | "sl",
    storedSourceOrderId?: string,
    options?: ResolveTpSlOrderIdOptions,
): TpSlOrderIdResolution {
    const requireNumeric = options?.requireNumeric === true;
    const validateResolved = (
        id: string,
        source: TpSlOrderIdResolutionSource,
    ): TpSlOrderIdResolution => {
        if (SYNTHETIC_LEG_SUFFIX_RE.test(id)) {
            return { ok: false, reason: "unresolvable-synthetic-leg-id" };
        }
        if (requireNumeric && !NUMERIC_ORDER_ID_RE.test(id)) {
            return { ok: false, reason: "non-numeric-live-order-id" };
        }
        return { ok: true, orderId: asVenueOrderId(id), source };
    };

    const stored = typeof storedSourceOrderId === "string" ? storedSourceOrderId.trim() : "";
    if (stored.length > 0) {
        return validateResolved(stored, "storedRow");
    }

    const trimmed = typeof orderId === "string" ? orderId.trim() : "";
    if (trimmed.length === 0) {
        return { ok: false, reason: "empty-order-id" };
    }

    const stripped = stripLegSuffix(trimmed, leg);
    if (stripped !== trimmed) {
        return validateResolved(stripped, "stripLegSuffix");
    }

    if (SYNTHETIC_LEG_SUFFIX_RE.test(trimmed)) {
        return { ok: false, reason: "unresolvable-synthetic-leg-id" };
    }

    return validateResolved(trimmed, "passthrough");
}

/** Backwards-compatible alias for `resolveTpSlOrderId` (FEAT-0987). */
export const resolveTpSlDragOrderId = resolveTpSlOrderId;

/**
 * Whether a plan's side can belong to an entry of the given venue side.
 *
 * Excludes only on vocabulary this codebase writes ("BUY"/"SELL",
 * "LONG"/"SHORT"); anything else is unknown and passes. Shared by the
 * placement confirmation (orderPlacementService) and the resting-stop read
 * (tpsl store) so the two cannot drift — review on PR #3551.
 */
export function planSideMatchesEntry(planSide: unknown, entrySide: "BUY" | "SELL"): boolean {
    if (typeof planSide !== "string") return true;
    const s = planSide.toUpperCase();
    if (s === "BUY" || s === "SELL") return s === entrySide;
    if (s.includes("LONG")) return entrySide === "BUY";
    if (s.includes("SHORT")) return entrySide === "SELL";
    return true;
}

/** One leg's worth of fields, as they are named on the wire. */
export interface LegFields {
    /** The trigger price (`tpPrice`/`slPrice`), not the order price. */
    price?: string;
    stopType?: string;
    orderType?: string;
    orderPrice?: string;
    qty?: string;
}

/**
 * Reads one leg's prefixed fields off a row or a WebSocket frame.
 *
 * Shared with `tpsl.svelte.ts` so the push path and the fetch path agree on
 * what "present" means: `undefined`, `null` and the empty string are absent,
 * while `"0"` is a value the venue sends deliberately.
 */
export function readLegFields(row: Record<string, unknown>, prefix: "tp" | "sl"): LegFields {
    const str = (key: string): string | undefined => {
        const value = row[key];
        // The channel is forwarded verbatim and this is the only runtime
        // boundary: a boolean or an object must read as absent, not as
        // "true"/"[object Object]" stored in a price field.
        if (typeof value === "string") return value === "" ? undefined : value;
        if (typeof value === "number") return String(value);
        return undefined;
    };
    return {
        price: str(`${prefix}Price`),
        stopType: str(`${prefix}StopType`),
        orderType: str(`${prefix}OrderType`),
        orderPrice: str(`${prefix}OrderPrice`),
        qty: str(`${prefix}Qty`),
    };
}

/**
 * Splits one Bitunix TP/SL row into one `TpSlOrder` per leg it actually
 * carries — two for a row with both, one for a row with only a stop, and none
 * for a row with neither.
 *
 * A row already shaped as a single leg (one carrying `planType`, as the
 * generic non-Bitunix path and the WS split produce) is returned unchanged.
 * That keeps this safe to apply to a mixed list and keeps it idempotent, which
 * matters because a normalised list can be re-normalised by a later refetch
 * path without anyone noticing.
 */
export function normalizeTpSlRow(raw: unknown): TpSlOrder[] {
    if (raw === null || typeof raw !== "object") return [];
    const row = raw as Record<string, unknown>;

    const symbol = row.symbol === undefined ? "" : String(row.symbol);
    if (!symbol) return [];

    // Already one leg — the WS split and the generic provider both produce
    // this shape. Passing it through unchanged is what makes the function
    // idempotent.
    if (row.planType !== undefined && row.planType !== null && row.planType !== "") {
        return [row as unknown as TpSlOrder];
    }

    const baseId =
        row.id !== undefined && row.id !== null && row.id !== ""
            ? String(row.id)
            : row.orderId !== undefined && row.orderId !== null && row.orderId !== ""
              ? String(row.orderId)
              : row.planId !== undefined && row.planId !== null && row.planId !== ""
                ? String(row.planId)
                : "";
    if (!baseId) return [];

    const status = row.status === undefined ? "NEW" : String(row.status);
    const positionId =
        row.positionId === undefined || row.positionId === null
            ? undefined
            : String(row.positionId);
    const ctime = typeof row.ctime === "number" ? row.ctime : undefined;
    const createTime = typeof row.createTime === "number" ? row.createTime : undefined;

    const plans: TpSlOrder[] = [];

    const build = (
        prefix: "tp" | "sl",
        planType: "PROFIT" | "LOSS",
    ): void => {
        const leg = readLegFields(row, prefix);
        // No price, no plan. A row can carry one leg only, and inventing the
        // other would put a stop on screen that the venue does not hold.
        if (leg.price === undefined) return;

        plans.push({
            // Same scheme as `updateFromWs`, so a live push replaces this row
            // rather than appending beside it.
            orderId: `${baseId}-${prefix}`,
            symbol,
            planType,
            triggerPrice: leg.price,
            status,
            ...(leg.qty !== undefined ? { qty: leg.qty } : {}),
            ...(leg.stopType !== undefined ? { workingType: leg.stopType } : {}),
            ...(leg.orderPrice !== undefined ? { price: leg.orderPrice } : {}),
            ...(leg.orderType !== undefined ? { orderType: leg.orderType } : {}),
            ...(positionId !== undefined ? { positionId } : {}),
            ...(ctime !== undefined ? { ctime } : {}),
            ...(createTime !== undefined ? { createTime } : {}),
            // The row this leg came from, so a cancel can still address the
            // plan the venue knows about rather than the leg id invented here.
            sourceOrderId: baseId,
            /*
             * Whether this is the position-wide plan or a partial one.
             *
             * Inferred from the presence of a quantity: a position-wide plan
             * tracks the position's size and names none, a partial plan names
             * the size it covers. This is **inference, not documentation** —
             * the response carries no field saying which kind a row is — so it
             * is recorded as a named guess rather than folded silently into
             * some other flag. A consumer that would place an order on the
             * strength of it should confirm it first; see BUG-0292.
             */
            scopeGuess: leg.qty === undefined ? "position" : "partial",
        } as TpSlOrder);
    };

    build("tp", "PROFIT");
    build("sl", "LOSS");

    return plans;
}

/** Normalises a whole response, dropping rows that carry no usable leg. */
export function normalizeTpSlRows(rows: readonly unknown[]): TpSlOrder[] {
    return rows.flatMap((row) => normalizeTpSlRow(row));
}

let tpSlWsUpdateHandler: ((item: Record<string, unknown>) => void) | null = null;
let restingStopPriceProvider:
    | ((symbol: string, side: "long" | "short", positionId?: string | null) => Decimal | null)
    | null = null;

/**
 * Registers `tpSlState` consumers without importing `stores/tpsl.svelte`
 * into `services/bitunixWs` or `services/tradeService` (breaks the `tpsl ↔ exchange ↔ bitunixWs` cycle).
 */
export function setTpSlWsUpdateHandler(handler: ((item: Record<string, unknown>) => void) | null): void {
    tpSlWsUpdateHandler = handler;
}

export function notifyTpSlWsUpdate(item: Record<string, unknown>): void {
    if (!tpSlWsUpdateHandler) {
        if (typeof window !== "undefined") {
            console.warn("[tpslNormalize] tpSlWsUpdateHandler is not registered; WS TP/SL update dropped");
        }
        return;
    }
    tpSlWsUpdateHandler(item);
}

export function setRestingStopPriceProvider(
    provider: ((symbol: string, side: "long" | "short", positionId?: string | null) => Decimal | null) | null,
): void {
    restingStopPriceProvider = provider;
}

export function getRestingStopPrice(
    symbol: string,
    side: "long" | "short",
    positionId?: string | null,
): Decimal | null {
    if (!restingStopPriceProvider) {
        if (typeof window !== "undefined") {
            console.warn("[tpslNormalize] restingStopPriceProvider is not registered; returning null");
        }
        return null;
    }
    return restingStopPriceProvider(symbol, side, positionId);
}

/**
 * BUG-0941 — some symbols' plans could not be read. Carries what was read, so
 * the caller keeps it, and names the rest, so their absence is never taken for
 * "no plans".
 */
export class TpSlPartialReadError extends Error {
    constructor(
        readonly orders: TpSlOrder[],
        readonly failedSymbols: string[],
    ) {
        super("apiErrors.failedToLoadOrders");
        this.name = "TpSlPartialReadError";
    }
}
