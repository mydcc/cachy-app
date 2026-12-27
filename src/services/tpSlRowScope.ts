/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * Whether a TP/SL row covers the whole position or a part of it (BUG-1040).
 *
 * No field at the venue says so. Seen on a live account:
 *
 * - A plan set for the position in Bitunix's own window names a quantity for
 *   *both* levels, even for one that is not set. Both equal the position size.
 * - The same plan placed through the API names none.
 * - A partial plan names a quantity only for the level it has.
 *
 * So the kind is read from the row, never from one level. Where the row does
 * not settle it the answer is `unclear`, and a caller that writes sends
 * nothing: taking a position plan for a partial one deletes its stop.
 */

import { Decimal } from "decimal.js";

export type TpSlRowScope = "position" | "partial" | "unclear";

/** The two fields of a level that matter here, as the venue names them. */
export interface TpSlLevelFields {
    price?: string;
    qty?: string;
}

/** Absent, blank and zero all mean "not set"; anything unreadable is `null`. */
function amount(raw: string | undefined): Decimal | null | undefined {
    if (raw === undefined || raw.trim() === "") return undefined;
    try {
        const value = new Decimal(raw);
        if (value.isZero()) return undefined;
        return value.isFinite() && value.gt(0) ? value : null;
    } catch {
        return null;
    }
}

/**
 * Both levels set, with one and the same quantity: a position plan when that
 * is the position's size, otherwise a partial one. Only the size can tell.
 */
export function dependsOnPositionSize(tp: TpSlLevelFields, sl: TpSlLevelFields): boolean {
    const [tpQty, slQty] = [amount(tp.qty), amount(sl.qty)];
    return Boolean(amount(tp.price) && amount(sl.price) && tpQty && slQty && tpQty.eq(slQty));
}

export function tpSlRowScope(
    tp: TpSlLevelFields,
    sl: TpSlLevelFields,
    positionSize?: Decimal,
): TpSlRowScope {
    const [tpQty, slQty] = [amount(tp.qty), amount(sl.qty)];
    const [tpPrice, slPrice] = [amount(tp.price), amount(sl.price)];
    if ([tpQty, slQty, tpPrice, slPrice].includes(null)) return "unclear";
    if (!tpQty && !slQty) return "position";
    // A quantity for a level that is not set: only a position plan has that.
    if ((tpQty && !tpPrice) || (slQty && !slPrice)) return "position";
    if (!dependsOnPositionSize(tp, sl)) return "partial";
    if (positionSize === undefined || !tpQty || tpQty.gt(positionSize)) return "unclear";
    return tpQty.eq(positionSize) ? "position" : "partial";
}
