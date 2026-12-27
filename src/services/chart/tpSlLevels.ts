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

/*
 * BUG-1058 / BUG-1059 — which position a resting TP/SL level belongs to, how
 * much of it the level closes, and which level fires first. Shared by the
 * chart lines and the position card, so the two cannot disagree.
 */

import { Decimal } from "decimal.js";

import { planSideMatchesEntry } from "../tpslNormalize";
import type { TpSlOrder } from "../trade/tradeParams";

export type LevelKind = "takeProfit" | "stopLoss";
export type TriggerType = "MARK_PRICE" | "LAST_PRICE";

export interface LevelPosition {
    positionId?: string;
    side: "long" | "short";
}

export function levelKindOf(order: TpSlOrder): LevelKind | null {
    const raw = String(order.planType ?? "").toUpperCase();
    if (raw.includes("PROFIT")) return "takeProfit";
    if (raw.includes("LOSS")) return "stopLoss";
    return null;
}

function positive(raw: unknown): Decimal | null {
    if (raw === undefined || raw === null || raw === "") return null;
    try {
        const value = new Decimal(String(raw));
        return value.isFinite() && value.gt(0) ? value : null;
    } catch {
        return null;
    }
}

export function triggerOf(order: TpSlOrder): Decimal | null {
    return positive(order.triggerPrice);
}

/**
 * The position of the symbol a level belongs to. A level that names its
 * position belongs to that one or to none; a level that names none, or a
 * single position that carries no id, can only be matched where the symbol has
 * one position.
 */
export function ownerOf<P extends LevelPosition>(order: TpSlOrder, positions: readonly P[]): P | undefined {
    const only = positions.length === 1 ? positions[0] : undefined;
    const owner = order.positionId
        ? (positions.find((p) => String(p.positionId) === String(order.positionId)) ??
          (only && !only.positionId ? only : undefined))
        : only;
    if (!owner) return undefined;
    return planSideMatchesEntry(order.side, owner.side === "short" ? "SELL" : "BUY") ? owner : undefined;
}

/**
 * The amount a level closes, or null when that is unknown: a level without a
 * quantity means the whole position, unless the other level of the same venue
 * row names one.
 */
export function levelQuantity(order: TpSlOrder, orders: readonly TpSlOrder[], size: Decimal): Decimal | null {
    const own = positive(order.qty);
    if (own) return Decimal.min(own, size);
    const row = order.sourceOrderId;
    const otherNamesOne =
        !!row && orders.some((o) => o !== order && o.sourceOrderId === row && triggerOf(o) && positive(o.qty));
    return otherNamesOne ? null : size;
}

/**
 * The level that fires first, each measured against the price of its own
 * trigger type. One level needs no comparison. With several, null when any of
 * them cannot be measured.
 */
export function firstToFire(
    levels: readonly TpSlOrder[],
    kind: LevelKind,
    side: "long" | "short",
    priceFor: (type: TriggerType) => Decimal | null,
): TpSlOrder | null {
    if (levels.length === 1) return levels[0];
    // A long's stop and a short's take-profit sit below the price.
    const below = (side === "long") === (kind === "stopLoss");
    let first: TpSlOrder | null = null;
    let nearest: Decimal | null = null;
    for (const level of levels) {
        const trigger = triggerOf(level);
        const type = level.workingType;
        if (!trigger || (type !== "MARK_PRICE" && type !== "LAST_PRICE")) return null;
        const price = priceFor(type);
        if (!price) return null;
        // Zero or less: the price is at or past the trigger.
        const gap = below ? price.minus(trigger) : trigger.minus(price);
        if (!nearest || gap.lt(nearest)) {
            nearest = gap;
            first = level;
        }
    }
    return first;
}
