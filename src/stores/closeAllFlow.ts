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

/*
 * The shared close-all flow (BUG-0513, variant c).
 *
 * Two buttons reach the same operation — the positions panel and the panic
 * spot next to the kill switch in the risk settings — so the confirm-and-run
 * sequence lives here once instead of in both components. The sequence:
 *
 * 1. Read the facts (count, total notional) from the same store the panel
 *    renders, not re-derived per caller.
 * 2. Always ask. Close-all is deliberately absent from the
 *    confirmation-policy catalogue: a settings toggle for it would offer a
 *    way to unguard a bulk close by accident, so the dialog is
 *    unconditional and states what is about to happen.
 * 3. Run through the adapter (`activeExchange().trading`), never past it —
 *    FEAT-0016 keeps components off exchange-specific services.
 * 4. A second invocation while one runs is refused here. The gate's
 *    in-flight guard (BUG-0507) would catch a duplicate single request, but
 *    a Bitget flatten is a loop of closes, not one request, so the flow
 *    guards itself.
 *
 * Failures are reported by `tradeService.closeAllPositions` itself (failed
 * vs. leftover vs. unverified toasts); this resolves null on every
 * non-success path and never toasts twice.
 */

import { groupThousands } from "../lib/i18n/formatDecimal";
import { get } from "svelte/store";
import { Decimal } from "decimal.js";
import { _ } from "../locales/i18n";
import type { TranslationKey } from "../locales/schema";
import { modalState } from "./modal.svelte";
import { accountState } from "./account.svelte";
import { uiState } from "./ui.svelte";
import { tpSlState } from "./tpsl.svelte";
import { activeExchange } from "../services/exchange";
import { logger } from "../services/logger";
import { activeAccountLabel } from "./settings/activeAccount";

function t(key: string, values?: Record<string, string>): string {
    return get(_)(key as TranslationKey, values ? { values } : undefined);
}

let running = false;

export interface CloseAllOutcome {
    /** Positions counted in the confirmation the trader agreed to. */
    confirmed: number;
}

function confirmMessage(
    positions: typeof accountState.positions,
    scopedSymbol: string | undefined,
): string {
    const account = t("common.accountLine", { account: activeAccountLabel() }) + "<br><br>";
    if (!scopedSymbol && positions.length === 0) {
        return account + t("trade.closeAllConfirmVerifyMessage");
    }
    // Client-computed Σ size × price. A Decimal is always truthy, including
    // the structural Decimal(0) "no data" default, so the mark is only used
    // when it is actually positive — otherwise the dialog would understate
    // notional with zero-priced legs.
    let notional = new Decimal(0);
    let atEntry = 0;
    for (const p of positions) {
        const marked = p.markPrice && p.markPrice.gt(0);
        if (!marked) atEntry++;
        notional = notional.plus(p.size.mul(marked ? p.markPrice! : p.entryPrice));
    }
    const values = { count: String(positions.length), notional: groupThousands(notional.toFixed(2)) };
    const body = scopedSymbol
        ? t("trade.closeAllConfirmMessage", values)
        : t("trade.closeAllConfirmAccountWideMessage", values);
    // BUG-1018 — say which price the figure stands on.
    const basis =
        atEntry > 0
            ? t("trade.closeAllNotionalAtEntry", { count: String(atEntry) })
            : t("trade.closeAllNotionalAtMark");
    return account + body + "<br><br>" + basis;
}

/**
 * Confirms with count and total notional, then flattens every open position
 * (optionally scoped to one symbol). Resolves null when there is nothing to
 * close, the trader cancels, another flatten is running, or the run fails.
 */
export async function confirmAndCloseAllPositions(
    symbol?: string,
    options?: { signal?: AbortSignal },
): Promise<CloseAllOutcome | null> {
    if (running) {
        logger.warn("market", "[CloseAll] Refusing a second close-all while one is running");
        return null;
    }
    if (symbol !== undefined && symbol.trim().length === 0) {
        // Never widen a blank/whitespace symbol to an account-wide flatten;
        // let the service report the localized invalid-symbol failure once.
        try {
            await activeExchange().trading.closeAllPositions(symbol, { signal: options?.signal });
        } catch {
            // Reported by the service.
        }
        return null;
    }
    const scopedSymbol = symbol?.trim();
    const positionsInScope = () =>
        scopedSymbol
            ? accountState.positions.filter((p) => p.symbol === scopedSymbol)
            : accountState.positions;
    // Only early-return on an empty cache when scoped to one symbol. For an
    // account-wide panic flatten, stale/empty cache (WS lag, positions opened
    // directly on the venue) must never block reaching the service's fresh
    // exchange read (BUG-0970).
    if (scopedSymbol && positionsInScope().length === 0) {
        uiState.showToast(t("trade.closeAllEmpty"), "info");
        return null;
    }
    // Set for the dialog already, not just the run: two rapid clicks must
    // not open two confirmations (the modal store dedupes those as cancel,
    // but the refusal belongs here where the race is understood). The
    // finally below clears it on every path including cancel.
    running = true;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
        event.preventDefault();
        event.returnValue = "";
    };
    let unloadGuardAttached = false;
    try {
        const confirmed = await modalState.show(
            t("trade.closeAllConfirmTitle"),
            // BUG-1023 — a function, so that a position closed or opened while
            // the dialog waits changes the figures the trader is reading.
            () => confirmMessage(positionsInScope(), scopedSymbol),
            "confirm",
        );
        if (confirmed !== true) return null;
        const inScope = positionsInScope();

        if (typeof window !== "undefined") {
            window.addEventListener("beforeunload", onBeforeUnload);
            unloadGuardAttached = true;
        }
        let lastAnnouncedKey = "";
        const outcome = await activeExchange().trading.closeAllPositions(scopedSymbol, {
            signal: options?.signal,
            onProgress: ({ completed, total, currentSymbol }) => {
                if (total <= 1 || !currentSymbol || completed >= total) return;
                const key = `${completed}:${currentSymbol}`;
                if (key === lastAnnouncedKey) return;
                lastAnnouncedKey = key;
                uiState.showToast(
                    t("trade.closeAllProgress", {
                        completed: String(completed + 1),
                        total: String(total),
                        symbol: currentSymbol,
                    }),
                    "info",
                );
            },
        });
        const closedCount =
            outcome && typeof outcome === "object" && "closedCount" in outcome && typeof outcome.closedCount === "number"
                ? outcome.closedCount
                : undefined;
        // Same reasoning as a full close: the exchange drops a closed
        // position's plans, and a cached stop on a position that no longer
        // exists is worse than no stop at all.
        tpSlState.invalidate();
        if (
            (inScope.length === 0 && (closedCount === undefined || closedCount === 0)) ||
            (!scopedSymbol && closedCount === 0)
        ) {
            uiState.showToast(t("trade.closeAllEmpty"), "info");
            return null;
        }
        const confirmedCount = inScope.length > 0 ? inScope.length : (closedCount ?? 0);
        // Account-wide close-all reconciles against the live exchange book, so
        // the toast reports the actual closedCount when provided rather than
        // under-reporting stale cached exposure; `confirmed` keeps the
        // confirmation count the trader agreed to.
        const toastCount = !scopedSymbol && closedCount !== undefined ? closedCount : confirmedCount;
        uiState.showToast(t("trade.closeAllSuccess", { count: String(toastCount) }), "success");
        return { confirmed: confirmedCount };
    } catch {
        // Partial runs close some legs before failing: their cached stops
        // would otherwise linger as ghosts. Invalidating drops the still
        // open legs' cached plans too, but those refetch on the next read —
        // correct data at the cost of one reload, which beats a stale stop
        // on a closed position. The service owns failure reporting; this
        // stays quiet beyond the hygiene.
        tpSlState.invalidate();
        return null;
    } finally {
        if (unloadGuardAttached && typeof window !== "undefined") {
            window.removeEventListener("beforeunload", onBeforeUnload);
        }
        running = false;
    }
}
