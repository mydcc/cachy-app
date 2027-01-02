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
 * Order Management System (OMS)
 * Orchestrates order state across providers and syncs with UI.
 */

import { Decimal } from "decimal.js";
import type { OMSOrder, OMSPosition, OMSPositionPush, OMSPositionPushOutcome } from "./omsTypes";
import { logger } from "./logger";

/**
 * Notified when an order reaches a status it did not have before — FEAT-0025.
 *
 * Optional by design: unregistered means nothing is announced, and the OMS
 * behaves exactly as it did before. `notificationService` is the intended
 * consumer, wired up at startup.
 */
export type OrderTransitionObserver = (order: OMSOrder) => void;

let transitionObserver: OrderTransitionObserver | null = null;

export function registerOrderTransitionObserver(fn: OrderTransitionObserver | null): void {
    transitionObserver = fn;
}

/**
 * Further listeners beside the notification slot. A live grid reads its fills
 * here: sharing the one slot meant whichever registered last silenced the
 * other, and a grid's teardown switched the notifications off too.
 */
const transitionSubscribers = new Set<OrderTransitionObserver>();

/** Adds a listener; the returned function removes exactly that listener. */
export function subscribeOrderTransitions(fn: OrderTransitionObserver): () => void {
    transitionSubscribers.add(fn);
    return () => {
        transitionSubscribers.delete(fn);
    };
}

const positionPushSubscribers = new Set<(outcome: OMSPositionPushOutcome) => void>();

/**
 * BUG-1037 — told after each position push, so whoever needs the whole
 * position (a live grid's stop) can read the venue at once. The returned
 * function removes exactly that listener.
 */
export function subscribePositionPushes(fn: (outcome: OMSPositionPushOutcome) => void): () => void {
    positionPushSubscribers.add(fn);
    return () => {
        positionPushSubscribers.delete(fn);
    };
}

class OrderManagementSystem {
    private orders = new Map<string, OMSOrder>();
    private positions = new Map<string, OMSPosition>();
    /** Every symbol that held a position since the last reset, closed ones included (BUG-1017). */
    private sessionPositionSymbols = new Set<string>();
    private readonly MAX_ORDERS = 2000;
    // `pruneOrders` protects the newest `PRESERVE_LATEST` (20) entries and only
    // ever evicts outside that window, so it can make room only while this cap
    // stays above that constant. Lower `MAX_ORDERS` to 20 or below and an
    // insert at capacity silently overshoots instead.
    private readonly MAX_POSITIONS = 50;
    private watchdogInterval: ReturnType<typeof setInterval> | null = null;

    constructor() {
        // Watchdog: Clean up optimistic orders that are stuck (Ghost Orders)
        // Runs every 5 seconds, removes orders older than 30 seconds
        if (typeof window !== "undefined") {
            this.watchdogInterval = setInterval(() => {
                this.removeOrphanedOptimistic(30000);
            }, 5000);
        }
    }

    public destroy() {
        if (this.watchdogInterval) {
            clearInterval(this.watchdogInterval);
            this.watchdogInterval = null;
        }
    }

    public reset() {
        this.orders.clear();
        this.positions.clear();
        this.sessionPositionSymbols.clear();
        logger.log("market", "[OMS] State Reset");
    }

    public updateOrder(order: OMSOrder) {
        const previous = this.orders.get(order.id);

        this.insertOrder(order);
        logger.log("market", `[OMS] Order Updated: ${order.id} (${order.status})`);

        /*
         * FEAT-0025. Reported as a *transition*, not a state: a venue repeats
         * a terminal status across a REST poll and a WebSocket push, and an
         * observer told about the state would announce the same fill twice.
         * Comparing against the previous status makes the repeat invisible
         * here rather than relying on the observer to deduplicate — though
         * `notificationService` does that too, since two updates can also
         * arrive for an order this store had already evicted.
         *
         * A registered observer rather than a direct call, so this store keeps
         * knowing nothing about notifications — the same seam `orderGate` uses
         * for its audit recorder.
         */
        if (previous?.status !== order.status) {
            this.announceTransition(order);
        } else if (!previous.filledAmount.eq(order.filledAmount)) {
            // FEAT-0879 review #2: a partial fill keeps the status "pending",
            // but a live grid books every growing fill. The notification slot
            // still hears only status changes, so it does not chime per part.
            this.announceTransition(order, false);
        }
    }

    private announceTransition(order: OMSOrder, includeNotifications = true): void {
        const listeners =
            transitionObserver && includeNotifications
                ? [transitionObserver, ...transitionSubscribers]
                : [...transitionSubscribers];
        for (const listener of listeners) {
            try {
                listener(order);
            } catch (e) {
                // An observer must never break order bookkeeping, nor keep
                // the next one from hearing about it.
                logger.warn("market", "[OMS] Transition observer threw", e);
            }
        }
    }

    /**
     * Ring Buffer Logic, shared by every write into `orders`. At capacity, a
     * NEW id makes space by evicting the oldest entry; new orders are never
     * rejected. Both entry points go through here — when the check lived in
     * `updateOrder` alone, an optimistic add pushed the map past `MAX_ORDERS`
     * and it never came back down (BUG-0859).
     */
    private insertOrder(order: OMSOrder) {
        if (!this.orders.has(order.id) && this.orders.size >= this.MAX_ORDERS) {
            this.pruneOrders(true); // Force prune one item
        }
        this.orders.set(order.id, order);
    }

    public addOptimisticOrder(order: OMSOrder) {
        order._isOptimistic = true;
        this.insertOrder(order);
        logger.log("market", `[OMS] Optimistic Order Added: ${order.id}`);
    }

    public removeOrphanedOptimistic(thresholdMs: number) {
        const now = Date.now();
        for (const [id, order] of this.orders) {
            if (order._isOptimistic && (now - order.timestamp) > thresholdMs) {
                this.orders.delete(id);
                logger.warn("market", `[OMS] Removed orphaned optimistic order: ${id}`);
            }
        }
    }

    private pruneOrders(forceOne = false) {
        const PRESERVE_LATEST = 20;

        // 1. Safe Prune: Remove oldest finalized orders
        for (const [id, order] of this.orders) {
            if (this.orders.size <= this.MAX_ORDERS && !forceOne) break;
            if (["filled", "cancelled", "rejected", "expired"].includes(order.status)) {
                this.orders.delete(id);
                if (forceOne) return;
            }
        }

        // 2. Force Prune: Evict oldest order outside PRESERVE_LATEST protection window.
        // Strategy: Always keep the most recently inserted PRESERVE_LATEST orders.
        // Only delete older ones, never delete a just-inserted order.
        if (this.orders.size > this.MAX_ORDERS || forceOne) {
            const allOrderEntries = Array.from(this.orders.entries());
            // Entries beyond PRESERVE_LATEST (oldest ones) are candidates for deletion
            const oldersOutsideBuffer = allOrderEntries.slice(
              0,
              Math.max(0, allOrderEntries.length - PRESERVE_LATEST),
            );

            if (oldersOutsideBuffer.length > 0) {
                // Find the oldest order outside the protection window
                const oldestOutsideBuffer = oldersOutsideBuffer[0];
                if (oldestOutsideBuffer) {
                    const [id] = oldestOutsideBuffer;
                    this.orders.delete(id);
                    logger.warn(
                      "market",
                      `[OMS] Ring Buffer Eviction: Removed order ${id} (outside PRESERVE_LATEST)`,
                    );
                    if (forceOne) return;
                }
            }
            // If all remaining orders are in PRESERVE_LATEST, skip force prune
            // (better to keep them than to evict a just-inserted order)
        }
    }

    public updatePosition(position: OMSPosition) {
        // Enforce freshness timestamp
        if (!position.lastUpdated) {
            position.lastUpdated = Date.now();
        }
        const key = position.symbol + ":" + position.side;
        this.sessionPositionSymbols.add(position.symbol);
        const existing = this.positions.get(key);
        // Bitunix's WS position channel doesn't repeat positionId/positionMode
        // on every push (e.g. a PnL-only UPDATE) — mapToOMSPosition() then maps
        // them to undefined, and since this used to be a blind overwrite, that
        // wiped an already-known positionId moments before a close, resetting
        // `lastUpdated` in the process so ensurePositionFreshness() saw the
        // corrupted entry as "fresh" and never refetched it. Bitunix's
        // place_order requires positionId unconditionally to close (BUG-0063),
        // so losing it here reproduces the same "must not be null" rejection
        // even after that fix (BUG-0064). Falling back to the previous value
        // mirrors accountState.updatePositionFromWs's existing merge pattern.
        const merged: OMSPosition = {
            ...position,
            positionId: position.positionId ?? existing?.positionId,
            positionMode: position.positionMode ?? existing?.positionMode,
            // FEAT-0904: a push without it keeps it, but never across positions.
            funding:
                position.funding ??
                (position.positionId === undefined || position.positionId === existing?.positionId
                    ? existing?.funding
                    : undefined),
        };
        // A push that reports no amount is the venue saying the position is
        // gone (its position channel sends qty 0 on a close, a TP/SL trigger
        // or a liquidation). Storing it would leave a flat position that still
        // carries the old id: the live grid would take it for its own, watch
        // for an exit that never comes, and try to close a position that no
        // longer exists.
        if (merged.amount.isZero()) {
            if (this.positions.delete(key)) {
                logger.log("market", `[OMS] Position Removed: ${position.symbol} ${position.side}`);
            }
            return;
        }
        this.positions.set(key, merged);
        logger.log("market", `[OMS] Position Updated: ${position.symbol} ${position.side}`);

        if (this.positions.size > this.MAX_POSITIONS) {
            // Prune positions with 0 amount (closed)
            for (const [key, pos] of this.positions) {
                if (this.positions.size <= this.MAX_POSITIONS) break;
                if (pos.amount.isZero()) {
                    this.positions.delete(key);
                }
            }
        }
    }

    /**
     * BUG-1037 — applies a push of the position channel, which states only part
     * of a position. What it leaves out is kept from the position the OMS holds
     * if it is the same one: the same `positionId`, or without an id the same
     * side and size. Nothing is carried over to another position. An unknown
     * entry price is stored as 0, which every reader treats as unknown.
     */
    public applyPositionPush(push: OMSPositionPush): void {
        const candidates = this.getPositions().filter((p) => push.symbol === "" || p.symbol === push.symbol);
        const byId =
            push.positionId === undefined ? undefined : candidates.find((p) => p.positionId === push.positionId);
        const onSide =
            push.side === undefined || push.symbol === "" ? undefined : candidates.find((p) => p.side === push.side);
        const symbol = push.symbol || (byId?.symbol ?? "");

        if (push.closed || push.amount?.isZero()) {
            // A position first heard of by its close still has a history.
            if (symbol) this.sessionPositionSymbols.add(symbol);
            const gone = byId ?? (push.positionId === undefined ? onSide : undefined);
            if (gone !== undefined) this.removePosition(gone.symbol, gone.side);
            // It may have been the one held without an id: no close is sized off that unread.
            else if (onSide !== undefined && onSide.positionId === undefined) this.distrust(onSide);
            // Only an id says for certain which position closed.
            this.announcePush({ symbol, changed: gone !== undefined, needsRead: !byId && candidates.length > 0 });
            return;
        }

        const sameId = byId !== undefined && (push.side === undefined || push.side === byId.side);
        const sameWithoutId =
            push.positionId === undefined && onSide !== undefined && push.amount?.eq(onSide.amount) === true;
        const held = sameId ? byId : sameWithoutId ? onSide : undefined;
        const side = push.side ?? held?.side;
        const amount = push.amount ?? held?.amount;

        const unplaceable = symbol === "" || side === undefined || amount === undefined;
        // Without an id and with another size it may be a different position.
        const ambiguous = held === undefined && push.positionId === undefined && onSide !== undefined;
        if (unplaceable || ambiguous) {
            // Without a symbol it says nothing about any one position.
            if (ambiguous) this.distrust(onSide);
            else if (symbol !== "") candidates.forEach((p) => this.distrust(p));
            this.announcePush({ symbol, changed: false, needsRead: true });
            return;
        }

        const now = Date.now();
        const resized = held === undefined || !amount.eq(held.amount);
        const grew = held === undefined || amount.gt(held.amount);
        const entryPrice = push.entryPrice ?? held?.entryPrice ?? new Decimal(0);
        const next: OMSPosition = {
            ...held,
            symbol,
            side,
            amount,
            size: amount,
            entryPrice,
            unrealizedPnl: push.unrealizedPnl ?? held?.unrealizedPnl ?? new Decimal(0),
            leverage: push.leverage ?? held?.leverage ?? new Decimal(0),
            marginMode: push.marginMode ?? held?.marginMode ?? "cross",
            marginModeKnown: push.marginModeKnown ?? held?.marginModeKnown ?? false,
            liquidationPrice: push.liquidationPrice ?? held?.liquidationPrice,
            margin: push.margin ?? held?.margin,
            markPrice: push.markPrice ?? held?.markPrice,
            funding: push.funding ?? held?.funding,
            positionId: push.positionId ?? held?.positionId,
            positionMode: push.positionMode ?? held?.positionMode,
            // A push without a size proves nothing about the size it leaves.
            lastUpdated: push.amount === undefined ? held?.lastUpdated : now,
            pushedAt: resized ? now : held?.pushedAt,
        };
        // The same id on the other side: the position turned.
        if (byId !== undefined && byId.side !== side) this.positions.delete(`${byId.symbol}:${byId.side}`);
        this.sessionPositionSymbols.add(symbol);
        this.positions.set(`${symbol}:${side}`, next);
        logger.log("market", `[OMS] Position Updated: ${symbol} ${side}`);
        this.announcePush({
            symbol,
            changed: resized,
            // A grown position has a new average entry the push did not name.
            needsRead: push.entryPrice === undefined && (grew || !entryPrice.gt(0)),
        });
    }

    /** The held size is in doubt: every close reads the venue before it uses it. */
    private distrust(position: OMSPosition): void {
        this.positions.set(`${position.symbol}:${position.side}`, { ...position, lastUpdated: 0 });
    }

    private announcePush(outcome: OMSPositionPushOutcome): void {
        for (const subscriber of positionPushSubscribers) {
            try {
                subscriber(outcome);
            } catch (e) {
                logger.error("market", "[OMS] A position push listener failed", e);
            }
        }
    }

    /**
     * Drops one position outright — FEAT-0327.
     *
     * `updatePosition` can only ever add or overwrite, which is right for a
     * venue that pushes what it holds and says nothing about what it no
     * longer holds. A mirrored book is the other case: the paper simulator
     * removes a position the moment its last unit closes, and re-mirroring
     * without this would leave the closed position visible to the FEAT-0011
     * gate, which reads `getPositions()` to verify a close intent.
     */
    public removePosition(symbol: string, side: "long" | "short") {
        const key = symbol + ":" + side;
        if (!this.positions.delete(key)) return;
        logger.log("market", `[OMS] Position Removed: ${symbol} ${side}`);
    }

    public removeOrder(id: string) {
        this.orders.delete(id);
        logger.log("market", `[OMS] Order Removed: ${id}`);
    }

    public getOrder(id: string): OMSOrder | undefined {
        return this.orders.get(id);
    }

    public getAllOrders(): OMSOrder[] {
        return Array.from(this.orders.values());
    }

    public getSessionPositionSymbols(): string[] {
        return Array.from(this.sessionPositionSymbols);
    }

    public getPositions(): OMSPosition[] {
        return Array.from(this.positions.values());
    }
}

export const omsService = new OrderManagementSystem();

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        omsService.destroy();
    });
}
