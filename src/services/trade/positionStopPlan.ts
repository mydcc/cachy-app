/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * BUG-1039 — what the venue holds on one position, and whether its stop
 * protects at least as well as the one a live grid wants (ADR-0031 decision 5).
 *
 * Pure: it reads rows and answers, or throws a refusal. A plan that cannot be
 * told apart from another, or carries a leg that could not be repeated as it
 * is, refuses: writing over it could widen a stop or drop a take-profit.
 */

import { Decimal } from "decimal.js";
import {
    hasLevel,
    needsSize,
    readLeg,
    rowPositionId,
    rowScope,
    TPSL_MODIFY_REFUSALS,
    TpSlModifyRefusedError,
    type RestingTpSlLeg,
    type TpSlStopType,
} from "./tpSlRestingPlan";

export interface PositionStopPlan {
    /** The stop of the plan that covers the whole position. */
    stop?: { price: Decimal; stopType?: TpSlStopType };
    /** The take-profit of that plan, exactly as read. */
    takeProfit?: RestingTpSlLeg;
    /** Prices of stops that cover a part: no protection for the position. */
    partialStops: Decimal[];
}

/**
 * - `own`: the stop the grid wants rests.
 * - `kept`: a closer one on the mark price; it protects.
 * - `kept-last`: a closer one on the last price; it stays, nothing new opens.
 * - `unjudged`: a closer one, but no mark price to say whether it was passed.
 * - `passed`: the mark price is beyond it; the position may be closing.
 * - `insufficient`: none, or one further away than the grid's.
 */
export type StopVerdict = "own" | "kept" | "kept-last" | "unjudged" | "passed" | "insufficient";

const isRow = (row: unknown): row is Record<string, unknown> => row !== null && typeof row === "object";

export function pendingTpSlRows(json: unknown): Record<string, unknown>[] {
    const rows = Array.isArray(json) ? json : (json as { rows?: unknown } | null | undefined)?.rows;
    // A row that cannot be read may be the stop that is looked for.
    if (!Array.isArray(rows) || !rows.every(isRow)) {
        throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.READ_FAILED);
    }
    return rows;
}

/** The size of one open position, or undefined when it is not listed or not readable. */
export function openPositionSize(
    positions: readonly { positionId?: string; size?: string }[],
    positionId: string,
): Decimal | undefined {
    const raw = positions.find((position) => position.positionId === positionId)?.size;
    if (raw === undefined) return undefined;
    try {
        const size = new Decimal(raw).abs();
        return size.isFinite() && size.gt(0) ? size : undefined;
    } catch {
        return undefined;
    }
}

/** Whether any row could be a stop on this position, however little of it is readable. */
export function namesStop(rows: readonly unknown[], positionId: string): boolean {
    return rows.filter(isRow).some(
        (row) => ["", positionId].includes(rowPositionId(row)) && readLeg(row, "sl") !== undefined,
    );
}

/**
 * `positionSize` settles the rows that cannot be read without it; the caller
 * reads it when `needsPositionSize` says so (BUG-1040).
 */
export function readPositionStopPlan(
    json: unknown,
    positionId: string,
    positionSize?: Decimal,
): PositionStopPlan {
    const refuse = (reason: keyof typeof TPSL_MODIFY_REFUSALS): never => {
        throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS[reason]);
    };
    // A row that names no position may be this one's: it must not go unnoticed.
    const rows = pendingTpSlRows(json).filter((row) => ["", positionId].includes(rowPositionId(row)));
    if (rows.some((row) => rowPositionId(row) === "" && (readLeg(row, "sl") || readLeg(row, "tp")))) {
        return refuse("PLAN_AMBIGUOUS");
    }
    const plans = rows.filter(hasLevel).map((row) => ({ row, scope: rowScope(row, positionSize) }));
    const unclear = plans.find(({ scope }) => scope === "unclear");
    if (unclear) {
        const garbled = [readLeg(unclear.row, "tp"), readLeg(unclear.row, "sl")].some((leg) => leg?.unreadable);
        return refuse(garbled ? "LEG_UNREADABLE" : "SCOPE_UNCLEAR");
    }
    const whole = plans.filter(({ scope }) => scope === "position").map(({ row }) => row);
    // The venue documents at most one such plan per position.
    if (whole.length > 1) return refuse("PLAN_AMBIGUOUS");
    // "No position plan" lets the caller place one, which replaces whatever
    // plan there is. A row with both levels at one quantity may still be it:
    // whether its quantity follows a position that grew is not documented.
    if (whole.length === 0 && plans.some(({ row }) => needsSize(row))) return refuse("SCOPE_UNCLEAR");
    const partialStops = plans
        .filter(({ scope }) => scope === "partial")
        .flatMap(({ row }) => readLeg(row, "sl")?.leg.price ?? []);
    if (whole.length === 0) return { partialStops };

    const stop = readLeg(whole[0], "sl");
    const takeProfit = readLeg(whole[0], "tp");
    // The position endpoint takes a price and a trigger type and closes at
    // market. A leg it could not repeat as it is must not be rewritten.
    const unrepeatable = (read: typeof takeProfit) =>
        read !== undefined && (read.unreadable || read.leg.orderType === "LIMIT");
    if (unrepeatable(stop) || unrepeatable(takeProfit) || (takeProfit && !takeProfit.leg.stopType)) {
        return refuse("LEG_UNREADABLE");
    }
    return {
        ...(stop
            ? { stop: { price: stop.leg.price, ...(stop.leg.stopType ? { stopType: stop.leg.stopType } : {}) } }
            : {}),
        ...(takeProfit ? { takeProfit: takeProfit.leg } : {}),
        partialStops,
    };
}

/** Whether `a` stops the position no later than `b`. */
export function atLeastAsTight(side: "long" | "short", a: Decimal, b: Decimal): boolean {
    return side === "long" ? a.gte(b) : a.lte(b);
}

export function judgeStop(
    plan: PositionStopPlan,
    ask: {
        side: "long" | "short";
        /** Where the grid wants its stop, as the venue would hold it. */
        want: Decimal;
        /** The price the grid itself last sent for this position, if any. */
        own?: Decimal;
        mark: Decimal | null;
    },
): StopVerdict {
    const { side, want, own, mark } = ask;
    if (plan.stop === undefined) {
        // The venue names no scope. A stop at the very price the grid sent is
        // its own, whatever the row's quantities say it covers.
        return own?.eq(want) && plan.partialStops.some((price) => price.eq(want)) ? "own" : "insufficient";
    }
    const { price, stopType } = plan.stop;
    const onMark = stopType === "MARK_PRICE";
    if (price.eq(want) && (onMark || stopType === undefined)) return "own";
    // The grid's own stop follows the grid, in both directions.
    if (own?.eq(price) && !price.eq(want) && onMark) return "insufficient";
    if (!atLeastAsTight(side, price, want)) return "insufficient";
    if (mark === null) return "unjudged";
    if (side === "long" ? price.gte(mark) : price.lte(mark)) return "passed";
    return onMark ? "kept" : "kept-last";
}
