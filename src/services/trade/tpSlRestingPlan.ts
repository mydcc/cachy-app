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

function readLeg(row: Record<string, unknown>, prefix: "tp" | "sl"): RestingTpSlLeg | undefined {
    const raw = readLegFields(row, prefix);
    const price = positive(raw.price);
    if (price === undefined) return undefined;
    const orderPrice = positive(raw.orderPrice);
    const qty = positive(raw.qty);
    return {
        price,
        ...(raw.stopType === "LAST_PRICE" || raw.stopType === "MARK_PRICE"
            ? { stopType: raw.stopType }
            : {}),
        ...(raw.orderType === "LIMIT" || raw.orderType === "MARKET"
            ? { orderType: raw.orderType }
            : {}),
        ...(orderPrice !== undefined ? { orderPrice } : {}),
        ...(qty !== undefined ? { qty } : {}),
    };
}

function text(value: unknown): string {
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const rowId = (row: Record<string, unknown>): string => text(row.id) || text(row.orderId);

const isPositionWide = (row: Record<string, unknown>): boolean => {
    const legs = [readLeg(row, "tp"), readLeg(row, "sl")].filter((leg) => leg !== undefined);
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

    const takeProfit = readLeg(row, "tp");
    const stopLoss = readLeg(row, "sl");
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
