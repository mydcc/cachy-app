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
 * Single-close lane — extracted from tradeService.ts (FEAT-0342).
 *
 * One method, verbatim: partial or full close against a re-read position,
 * with the BUG-0062/0063 side contract shared via `buildCloseOrderFields`
 * (imported from ./flashClose, never duplicated) and the FEAT-0256
 * full-vs-partial distinction deciding whether the step-size rule applies.
 * Everything it needs from the owner arrives as a port; translation and
 * toasts are the owner's job, exactly as in ./accountSettings.
 */

import { Decimal } from "decimal.js";
import { logger } from "../logger";
import { TRADE_ERRORS } from "./tradeErrors";
import { buildCloseOrderFields, resolveClosePositionModeFresh } from "./closeOrderFields";
import type { PartialIntent } from "./payloadCodec";
import type { BotAttribution } from "../orderGate";
import type { TradingPairInfo } from "../../stores/market/types";
import type { OMSPosition } from "../omsTypes";
import type { TpSlVenue } from "./tpSlService";
import type { SessionPin } from "./dispatchSession";

export interface ClosePositionParams {
    symbol: string;
    positionSide: "long" | "short";
    amount?: Decimal;
    forceFullClose?: boolean;
    /**
     * A bot-owned close stamps its intent, so the provenance refusals apply to it
     * (paper-only at the gate and at transmit, BUG-0494). Without it a stop that
     * races a paper toggle would reach the live account as an ordinary manual close.
     */
    origin?: "bot";
    attribution?: BotAttribution;
    /**
     * FEAT-0879 — a live grid names its stop-out's close, so the fill that
     * comes back is booked to the grid. A manual close carries none.
     */
    clientId?: string;
}

export interface ClosePositionPorts {
    /** Pins the account, venue and mode this close starts under (BUG-1007). */
    pinSession(): SessionPin;
    /** Fresh position or undefined; throws when the read itself fails. */
    ensurePositionFreshness(
        symbol: string,
        positionSide: "long" | "short",
    ): Promise<OMSPosition | undefined>;
    /** The order gate. Every write goes through it — there is no other path. */
    gatedRequest: <T>(intent: PartialIntent) => Promise<T>;
    /** UTA close fields; the position's margin mode wins over the account sync. */
    bitgetUtaCloseFields(positionSide: "long" | "short", marginMode?: string): {
        side: "BUY" | "SELL";
        posSide?: "LONG" | "SHORT";
        reduceOnly: boolean;
        marginMode?: string;
    };
    /** The venue the UI is configured for; decides the intent envelope. */
    activeVenue(): TpSlVenue;
    /**
     * The account's position mode as last read (`ONE_WAY`/`HEDGE`, any case),
     * or undefined. BUG-1001: a Bitunix close is shaped by it.
     */
    accountPositionMode(): string | undefined;
    /**
     * One read of the account's position mode, run once before a close is
     * refused for an unknown or contradictory mode (BUG-1001). Never throws.
     */
    refreshAccountPositionMode(): Promise<void>;
    /** Instrument metadata for the size guards, best-effort (owner-side). */
    lookupSymbolMeta(symbol: string): TradingPairInfo | undefined;
    /** Duck-event fan-out for a closed trade (owner-side effects). */
    notifyTradeResult(kind: "trade_win" | "trade_loss", pnl: Decimal): void;
}

export function createClosePositionService(ports: ClosePositionPorts) {
    async function closePosition(params: ClosePositionParams) {
        const { symbol, positionSide, amount, forceFullClose } = params;

        // Taken before the first await: everything read below belongs to it.
        const assertSameSession = ports.pinSession();

        // 1. Get fresh position
        const position = await ports.ensurePositionFreshness(symbol, positionSide);

        if (!position) {
            throw new Error(TRADE_ERRORS.POSITION_NOT_FOUND);
        }

        // The gate's `displayed.side` names the position (BUY = long); the
        // payload's own side depends on venue and mode (BUG-1001).
        const positionDirection = positionSide === "long" ? "BUY" : "SELL";
        const positionId = position.positionId;

        // Use explicit amount or full position amount
        // If explicit amount is provided, use it.
        if (!amount && !forceFullClose) {
             logger.error("market", `[ClosePosition] No amount specified and forceFullClose is false. Aborting close for ${symbol} ${positionSide}`);
             throw new Error("apiErrors.invalidAmount");
        }

        const qty = amount ? amount.toString() : position.amount.toString();

        // A close that names the full amount explicitly is still a full close.
        // `!amount` alone got this wrong for every caller that passes the size
        // it read off the position — which is what the positions panel does —
        // and the distinction now decides whether the gate applies its step-size
        // rule (FEAT-0256). Declaring a full close as partial would refuse an
        // exit from a position whose size is not a whole multiple of the current
        // step, i.e. lock the trader in.
        const closesEverything = !amount || amount.eq(position.amount);

        // Metadata is best-effort for the step size; the minimum is a
        // precondition for a partial close. A partial whose instrument
        // metadata never loaded states no minimum, and the gate refuses it
        // rather than approving an unmeasurable size (BUG-0509, BUG-0501).
        // Full closes stay exempt — a position under the minimum must still
        // be closable.
        const meta = ports.lookupSymbolMeta(symbol);
        const stepSize =
            meta?.basePrecision !== undefined
                ? new Decimal(10).pow(-meta.basePrecision)
                : undefined;

        logger.log("market", `[ClosePosition] Closing ${symbol} ${positionSide} (${qty})`);

        // Resolved before the request is built: an unknown or contradictory
        // mode refuses the close here, with nothing sent (BUG-1001).
        const venue = ports.activeVenue();
        const closeFields =
            venue === "bitget"
                ? {
                      tradeSide: "CLOSE" as const,
                      positionId,
                      // BUG-0597: UTA names the side it closes (transactional
                      // direction + posSide, or reduce-only in one-way).
                      ...ports.bitgetUtaCloseFields(
                          positionSide,
                          position.marginModeKnown ? position.marginMode : undefined,
                      ),
                  }
                : buildCloseOrderFields(
                      positionSide,
                      positionId,
                      await resolveClosePositionModeFresh(
                          position.positionMode,
                          () => ports.accountPositionMode(),
                          () => ports.refreshAccountPositionMode(),
                      ),
                  );

        // BUG-1007: no await follows before the gate reads the account, so a
        // switch during the reads above is refused here and cannot recur.
        assertSameSession();

        const pnlVal = position.unrealizedPnl ?? new Decimal(0);
        ports.notifyTradeResult(pnlVal.isNegative() ? "trade_loss" : "trade_win", pnlVal);

        return ports.gatedRequest({
            kind: "reduce",
            endpoint: "/api/orders",
            origin: params.origin,
            attribution: params.attribution,
            payload: {
                type: "place-order",
                symbol,
                orderType: "MARKET",
                qty,
                ...(params.clientId !== undefined ? { clientId: params.clientId } : {}),
                ...closeFields,
            },
            displayed: {
                symbol,
                side: positionDirection,
                // The ceiling comes from the position re-read above, not from
                // the caller's `amount` — comparing the caller's number
                // against itself would prove nothing.
                positionAmount: position.amount,
                fullClose: closesEverything,
                stepSize,
                minTradeVolume: meta?.minTradeVolume ?? undefined,
                positionId,
            },
        });
    }
    return { closePosition };
}
