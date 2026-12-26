/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * The TP/SL row a modify addresses, as the venue holds it right now (BUG-1003).
 *
 * A modify used to be built from what the caller knew: one leg's new price.
 * That is not enough to build a documented request. `tpsl/modify_order` wants
 * at least one of `tpQty`/`slQty`, and a position-wide plan, which names no
 * quantity, has its own endpoint addressed by `positionId`
 * (`docs/bitunix-api/06_tp_sl.md`). Both facts live on the row.
 *
 * Pure: it reads rows and answers, or throws a refusal. Nothing is guessed. A
 * row that is gone, lost the edited leg, or cannot be addressed unambiguously
 * refuses, which leaves the resting protection exactly as it was.
 */

import { Decimal } from "decimal.js";
import { readLegFields } from "../tpslNormalize";
import type { TranslationKey } from "../../locales/schema";

export type TpSlStopType = "LAST_PRICE" | "MARK_PRICE";

export interface RestingTpSlLeg {
    price: Decimal;
    stopType?: TpSlStopType;
    orderType?: "LIMIT" | "MARKET";
    orderPrice?: Decimal;
    qty?: Decimal;
}

interface RestingLegs {
    takeProfit?: RestingTpSlLeg;
    stopLoss?: RestingTpSlLeg;
}

export type RestingTpSlPlan =
    | (RestingLegs & { scope: "position"; positionId: string })
    | (RestingLegs & { scope: "partial" });

export const TPSL_MODIFY_REFUSALS = {
    /** The row, or the leg being edited, no longer rests at the venue. */
    PLAN_GONE: "tradeErrors.tpSlPlanGone",
    /** A position-wide plan that names no position, or several that could be meant. */
    PLAN_AMBIGUOUS: "tradeErrors.tpSlPlanAmbiguous",
    /** A quantity was typed for a plan that always covers the whole position. */
    QTY_ON_POSITION_PLAN: "tradeErrors.tpSlQtyOnPositionPlan",
    /** A leg would travel without the quantity the venue needs to read it. */
    QTY_MISSING: "tradeErrors.tpSlQtyMissing",
    /** The edited leg rests as a limit order; its limit price cannot follow the trigger. */
    LIMIT_LEG: "tradeErrors.tpSlLimitLeg",
    /** The typed quantity is not a number above zero. */
    QTY_INVALID: "tradeErrors.tpSlQtyInvalid",
    /** A leg names a trigger or order type this client does not know. */
    LEG_UNREADABLE: "tradeErrors.tpSlLegUnreadable",
    /** The plans could not be read in time, or not completely. */
    READ_FAILED: "tradeErrors.tpSlReadFailed",
} as const satisfies Record<string, TranslationKey>;

/** A modify refused before anything was sent. Names its own reason. */
export class TpSlModifyRefusedError extends Error {
    constructor(readonly messageKey: TranslationKey) {
        super(messageKey);
        this.name = "TpSlModifyRefusedError";
    }

    formatDisplayMessage(t: (key: TranslationKey) => string): string {
        return t(this.messageKey);
    }
}

/** A positive decimal, or undefined. Zero means "not set" for prices and sizes. */
function positive(raw: string | undefined): Decimal | undefined {
    if (raw === undefined) return undefined;
    try {
        const value = new Decimal(raw);
        return value.isFinite() && value.gt(0) ? value : undefined;
    } catch {
        return undefined;
    }
}

/** Whether a field is there but is no number; zero and blank mean "not set". */
function garbled(raw: string | undefined): boolean {
    if (raw === undefined || raw.trim() === "") return false;
    try {
        return !new Decimal(raw).isZero() && positive(raw) === undefined;
    } catch {
        return true;
    }
}

/**
 * One leg of a row. `unreadable` is set when the venue named a trigger or
 * order type this client does not know: dropping it would let the venue's
 * default (market) apply to the leg, so the caller refuses instead. So is a
 * quantity that is no number: read as none, the leg would pass for one that
 * covers the whole position (BUG-1039).
 *
 * A limit price with no order type is read as a limit leg. The venue's own
 * default is market, but a row that carries a limit price was not placed as
 * one.
 */
export function readLeg(
    row: Record<string, unknown>,
    prefix: "tp" | "sl",
): { leg: RestingTpSlLeg; unreadable: boolean } | undefined {
    const raw = readLegFields(row, prefix);
    const price = positive(raw.price);
    if (price === undefined) return undefined;
    const orderPrice = positive(raw.orderPrice);
    const qty = positive(raw.qty);
    const stopType = raw.stopType?.trim().toUpperCase();
    const named = raw.orderType?.trim().toUpperCase();
    const knownStop: TpSlStopType | undefined =
        stopType === "LAST_PRICE" || stopType === "MARK_PRICE" ? stopType : undefined;
    const knownOrder: "LIMIT" | "MARKET" | undefined =
        named === "LIMIT" || named === "MARKET" ? named : undefined;
    const orderType = knownOrder ?? (orderPrice !== undefined ? "LIMIT" : undefined);
    return {
        leg: {
            price,
            ...(knownStop !== undefined ? { stopType: knownStop } : {}),
            ...(orderType !== undefined ? { orderType } : {}),
            ...(orderPrice !== undefined ? { orderPrice } : {}),
            ...(qty !== undefined ? { qty } : {}),
        },
        unreadable:
            (stopType !== undefined && knownStop === undefined) ||
            (named !== undefined && knownOrder === undefined) ||
            garbled(raw.qty),
    };
}

function text(value: unknown): string {
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const rowId = (row: Record<string, unknown>): string => text(row.id) || text(row.orderId);

/** The position a row names, or "" when it names none. */
export const rowPositionId = (row: Record<string, unknown>): string => text(row.positionId);

/** No leg names a quantity: the only sign the venue gives of a whole-position plan. */
export const isPositionWide = (row: Record<string, unknown>): boolean => {
    const legs = [readLeg(row, "tp"), readLeg(row, "sl")]
        .filter((read) => read !== undefined)
        .map((read) => read.leg);
    return legs.length > 0 && legs.every((leg) => leg.qty === undefined);
};

/** Finds the row `orderId` names among freshly read pending rows, or refuses. */
export function resolveRestingTpSlPlan(
    rows: readonly unknown[],
    orderId: string,
    edited: "takeProfit" | "stopLoss",
): RestingTpSlPlan {
    const records = rows.filter(
        (row): row is Record<string, unknown> => row !== null && typeof row === "object",
    );
    const row = records.find((candidate) => rowId(candidate) === orderId);
    if (!row) throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.PLAN_GONE);

    const readTp = readLeg(row, "tp");
    const readSl = readLeg(row, "sl");
    // A type the client cannot read is refused for either leg: the one that
    // is repeated unchanged would otherwise fall to the venue's default too.
    if (readTp?.unreadable || readSl?.unreadable) {
        throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.LEG_UNREADABLE);
    }
    const takeProfit = readTp?.leg;
    const stopLoss = readSl?.leg;
    const legs: RestingLegs = {
        ...(takeProfit ? { takeProfit } : {}),
        ...(stopLoss ? { stopLoss } : {}),
    };
    if (legs[edited] === undefined) {
        throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.PLAN_GONE);
    }
    if (!isPositionWide(row)) return { scope: "partial", ...legs };

    /*
     * No quantity means position-wide. The venue sends no field saying so, so
     * the reading is checked against the one rule it does document: a position
     * carries at most one such plan. Two of them, and the position-addressed
     * request below could move the wrong one.
     */
    const positionId = text(row.positionId);
    const twins = records.filter(
        (candidate) => text(candidate.positionId) === positionId && isPositionWide(candidate),
    );
    if (positionId === "" || twins.length !== 1) {
        throw new TpSlModifyRefusedError(TPSL_MODIFY_REFUSALS.PLAN_AMBIGUOUS);
    }
    return { scope: "position", positionId, ...legs };
}
