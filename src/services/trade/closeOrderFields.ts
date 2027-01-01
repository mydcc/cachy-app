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
 * Bitunix `place-order` close fields and the position mode they depend on
 * (BUG-1001). Pure, shared by the dialog close, the flash-close fallback and
 * the grid close leg.
 */

import { OrderRefusedError } from "../orderGate";
import { TRADE_ERRORS } from "./tradeErrors";

/** Bitunix position mode as the close payload names it to the gate and route. */
export type BitunixPositionMode = "ONE_WAY" | "HEDGE";

export function readPositionMode(raw: string | undefined): BitunixPositionMode | undefined {
    const upper = (raw ?? "").trim().toUpperCase();
    if (upper === "ONE_WAY") return "ONE_WAY";
    if (upper === "HEDGE") return "HEDGE";
    return undefined;
}

/**
 * The refusal for a close whose mode cannot be settled. An `OrderRefusedError`
 * on purpose: it names a close that was never sent, so the dialog and the
 * toast render the translated sentence (`formatDisplayMessage`) and the grid
 * wrappers classify it as "not sent" instead of "may have reached the venue".
 */
function modeRefusal(reason: "missing" | "mismatch"): OrderRefusedError {
    return new OrderRefusedError({
        field: "positionMode",
        reason,
        messageKey: TRADE_ERRORS.POSITION_MODE_UNKNOWN,
        values: {},
    });
}

/**
 * The position mode a Bitunix close is built for (BUG-1001).
 *
 * The close shape depends on it, and the wrong shape increases the position
 * instead of reducing it, so it is never guessed: the position's own mode and
 * the account's mode are read, each may be absent, and a close goes out only
 * when at least one is known and none disagrees. Unknown or contradictory
 * throws `TRADE_ERRORS.POSITION_MODE_UNKNOWN` before anything is sent.
 */
export function resolveClosePositionMode(
    positionMode: string | undefined,
    accountMode: string | undefined,
): BitunixPositionMode {
    const fromPosition = readPositionMode(positionMode);
    const fromAccount = readPositionMode(accountMode);
    if (fromPosition && fromAccount && fromPosition !== fromAccount) {
        throw modeRefusal("mismatch");
    }
    const mode = fromPosition ?? fromAccount;
    if (!mode) throw modeRefusal("missing");
    return mode;
}

/**
 * `resolveClosePositionMode` with one bounded recovery read before refusing.
 *
 * A refusal here can lock a trader into a position, and the usual cause is a
 * stale or never-read account mode, not a real contradiction. So the account
 * mode is re-read once and the pair re-resolved; only a mode that is still
 * unknown or contradictory after a fresh read refuses. The refresh port is
 * expected to swallow its own errors (a failed read changes nothing), and a
 * throwing one is treated the same way: the second resolve then refuses on
 * whatever is known.
 */
export async function resolveClosePositionModeFresh(
    positionMode: string | undefined,
    accountMode: () => string | undefined,
    refreshAccountMode: () => Promise<void>,
): Promise<BitunixPositionMode> {
    try {
        return resolveClosePositionMode(positionMode, accountMode());
    } catch (first) {
        if (!(first instanceof OrderRefusedError)) throw first;
        try {
            await refreshAccountMode();
        } catch {
            // Fall through: the re-resolve below decides on what is known.
        }
        return resolveClosePositionMode(positionMode, accountMode());
    }
}

/**
 * Bitunix `place-order` close fields, by position mode (BUG-1001). Pure —
 * shared by the dialog close, the flash-close fallback and the grid close leg.
 *
 * - **ONE_WAY:** the order runs against the position (SELL closes a long)
 *   with `reduceOnly: true`. Bitunix ignores `tradeSide` in one-way mode:
 *   the documented same-side shape (BUY + `tradeSide: "CLOSE"`) with
 *   `reduceOnly: false` bought 1.5 SOL onto a 3 SOL long live on 2026-12-18,
 *   and with `reduceOnly: true` it is refused with 30019 (BUG-0971).
 *   `reduceOnly: true` is what makes the venue refuse rather than increase.
 * - **HEDGE:** the documented shape (`docs/bitunix-api/07_trade.md:32`):
 *   the position's own side + `tradeSide: "CLOSE"` + `positionId`,
 *   `reduceOnly: false`.
 *
 * Both keep `tradeSide: "CLOSE"` and `positionId`: without them Bitunix
 * answers 500 "must not be null" (BUG-0063). `positionMode` travels with the
 * Cachy payload so the gate and the route can check the shape against the
 * mode; the wire body never carries it.
 */
export function buildCloseOrderFields(
    positionSide: "long" | "short",
    positionId: string | undefined,
    positionMode: BitunixPositionMode,
): {
    side: "BUY" | "SELL";
    tradeSide: "CLOSE";
    positionId?: string;
    reduceOnly: boolean;
    positionMode: BitunixPositionMode;
} {
    const positionDirection = positionSide === "long" ? "BUY" : "SELL";
    if (positionMode === "ONE_WAY") {
        return {
            side: positionDirection === "BUY" ? "SELL" : "BUY",
            tradeSide: "CLOSE",
            positionId,
            reduceOnly: true,
            positionMode,
        };
    }
    return {
        side: positionDirection,
        tradeSide: "CLOSE",
        positionId,
        reduceOnly: false,
        positionMode,
    };
}
