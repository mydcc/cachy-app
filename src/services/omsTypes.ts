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
 * Copyright (C) 2026 MYDCT
 *
 * OMS Types
 */

import type { Decimal } from "decimal.js";

export type OMSOrderStatus = "pending" | "filled" | "cancelled" | "rejected" | "expired";
export type OMSOrderSide = "buy" | "sell";

export interface OMSOrder {
    id: string;
    clientOrderId?: string;
    symbol: string;
    side: OMSOrderSide;
    type: "limit" | "market";
    status: OMSOrderStatus;
    price: Decimal;
    amount: Decimal;
    filledAmount: Decimal;
    avgPrice?: Decimal;
    /** The venue's deducted trading fee for this order so far, in quote. */
    fee?: Decimal;
    timestamp: number;
    /** When the venue last changed the order (a fill's time), epoch ms. */
    updatedAt?: number;
    _isOptimistic?: boolean;
    _isUnconfirmed?: boolean; // Risk management: Order state unknown (Two Generals)
}

/**
 * One push of the venue's position channel (BUG-1037). A field the push does
 * not name, or names unreadably, is `undefined`: unknown, never zero.
 */
export interface OMSPositionPush {
    symbol: string;
    /** The `CLOSE` event: the position is gone, whatever size it still names. */
    closed: boolean;
    side?: "long" | "short";
    amount?: Decimal;
    entryPrice?: Decimal;
    unrealizedPnl?: Decimal;
    leverage?: Decimal;
    marginMode?: "cross" | "isolated";
    /** BUG-1117: true only when a venue frame/read actually named the mode. */
    marginModeKnown?: boolean;
    liquidationPrice?: Decimal;
    margin?: Decimal;
    markPrice?: Decimal;
    funding?: Decimal;
    positionId?: string;
    positionMode?: "one_way" | "hedge";
}

/** What a position push did to the OMS. */
export interface OMSPositionPushOutcome {
    symbol: string;
    /** A position appeared, went or changed its size. */
    changed: boolean;
    /** The push left something open that only a venue read answers. */
    needsRead: boolean;
}

export interface OMSPosition {
    symbol: string;
    side: "long" | "short";
    amount: Decimal;
    entryPrice: Decimal;
    unrealizedPnl: Decimal;
    leverage: Decimal;
    marginMode: "cross" | "isolated";
    /**
     * BUG-1117: whether `marginMode` was venue-reported or the OMS default.
     * An order acts on the mode only when this is true; the display default
     * must never become a wire value by omission.
     */
    marginModeKnown?: boolean;
    liquidationPrice?: Decimal;
    margin?: Decimal; // Hardening: Ensure margin is optional but typed
    markPrice?: Decimal; // Hardening: Ensure markPrice is optional but typed
    size?: Decimal; // Hardening
    lastUpdated?: number; // Freshness check
    /**
     * When a position push last changed this position's size, epoch ms. Unset
     * once a venue read stated it: a read answered shortly after a push may
     * still lag behind it (BUG-1037).
     */
    pushedAt?: number;
    // Bitunix-only, REST snapshot ("Get Pending Positions") — absent for
    // Bitget, and possibly stale relative to a fresh WS position push (the
    // WS position channel never sends marginRate; see account.svelte.ts).
    marginRate?: Decimal;
    // Cumulative realized PnL for the position while it stays open (net of
    // fees and funding, BUG-1014) — live via WS on Bitunix, REST-snapshot-only
    // elsewhere.
    realizedPnl?: Decimal;
    // Cumulative funding the venue booked against this position (Bitunix
    // REST and WS position channel). `realizedPnl` already includes it
    // (BUG-1014).
    funding?: Decimal;
    // Needed to close a position correctly (BUG-0062/BUG-0063): Bitunix's
    // place_order requires both tradeSide="CLOSE" and positionId
    // unconditionally to close a position — see buildCloseOrderFields() in
    // tradeService.ts. positionMode itself is display-only now (Account
    // Summary "Mode: HEDGE/ONE_WAY").
    positionId?: string;
    positionMode?: "one_way" | "hedge";
    /**
     * BUG-0512: true when `markPrice` is not a fresh mark — substitute or
     * stale. Set by the positions panel's resolver; absent means fresh (or
     * unknown for producers that predate the flag). Render a badge, never a
     * silent number.
     */
    priceStale?: boolean;
    /**
     * BUG-0512: true when nothing provably fresh exists AND the trader
     * disabled stale display — the row honestly shows unpriced ("–") instead
     * of any number. `unrealizedPnl` then carries a placeholder that must
     * never render; totals must badge rather than silently absorb it.
     */
    unpriced?: boolean;
    /**
     * FEAT-0824 — when the book opened this position, epoch ms. Present for
     * paper positions (the simulator records it); absent for venue rows, which
     * carry no reliable open time — age sorting puts those last.
     */
    openedAt?: number;
}
