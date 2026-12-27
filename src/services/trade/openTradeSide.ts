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
 * Whether a Bitunix open has to name its side (BUG-1041).
 *
 * A hedge account refuses an open without `tradeSide: "OPEN"` (10002). A
 * one-way account takes the order without it, so it stays as it was there.
 */

import { MAX_ACCOUNT_STATE_AGE_MS, OrderRefusedError } from "../orderGate";
import { readPositionMode, type BitunixPositionMode } from "./closeOrderFields";
import { TRADE_ERRORS } from "./tradeErrors";

/**
 * The account's position mode and when a read last confirmed it (epoch ms);
 * `at` is undefined when no read under the current session did.
 */
export interface PositionModeReading {
    mode: string | undefined;
    at: number | undefined;
}

/**
 * The mode, if it is known and as recent as leverage and margin mode have to
 * be. The stamp alone proves nothing: it is also set by an answer without a mode.
 */
function currentMode({ mode, at }: PositionModeReading): BitunixPositionMode | undefined {
    if (at === undefined) return undefined;
    const age = Date.now() - at;
    // A stamp ahead of the clock (the clock was set back) has no known age.
    if (age < 0 || age > MAX_ACCOUNT_STATE_AGE_MS) return undefined;
    return readPositionMode(mode);
}

/**
 * `"OPEN"` on a hedge account, `undefined` on a one-way account. An unknown or
 * outdated mode is read again once; if that does not settle it, the order is
 * refused before anything is sent.
 */
export async function resolveOpenTradeSide(
    reading: () => PositionModeReading,
    refresh: () => Promise<void>,
): Promise<"OPEN" | undefined> {
    let mode = currentMode(reading());
    if (!mode) {
        try {
            await refresh();
        } catch {
            // A failed read changes nothing; the check below then refuses.
        }
        mode = currentMode(reading());
    }
    if (!mode) {
        throw new OrderRefusedError({
            field: "positionMode",
            reason: "missing",
            messageKey: TRADE_ERRORS.POSITION_MODE_UNKNOWN_OPEN,
            values: {},
        });
    }
    return mode === "HEDGE" ? "OPEN" : undefined;
}
