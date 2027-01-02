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
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * The single construction point for venue-signed request bodies (FEAT-0405
 * AC4, ADR-0013).
 *
 * Both signers — the server's `generateBitunixSignature` /
 * `generateBitgetSignature` and the browser's `signBitunixRequest` /
 * `signBitgetRequest` — treat a string body as the bytes to sign, verbatim.
 * Handing them this function's output rather than an object is what makes the
 * client and the server sign the *same* bytes: there is one serialisation, not
 * two that must be kept in step.
 *
 * The alternative — letting each side `JSON.stringify` its own object — fails
 * silently. Property order, `undefined` handling and number formatting all
 * differ between the two paths, and the first symptom is a venue rejection in
 * the middle of a trade, not a type error.
 *
 * Browser-safe, like the two builders it dispatches to.
 */
import type { AccountSettingsPayload } from "../../types/accountSettingsSchemas";
import type { OrderRequestPayload } from "../../types/orderSchemas";
import {
  buildBitgetCancelAllBody,
  buildBitgetCancelOrderBody,
  buildBitgetClosePositionPayload,
  buildBitgetModifyOrderBody,
  buildBitgetOrderPayload,
  buildBitgetPlaceOrderBody,
} from "./bitgetBodies";
import {
  buildBitunixAccountSettingBody,
  buildBitunixCancelAllBody,
  buildBitunixCancelOrderBody,
  buildBitunixCloseAllPositionsBody,
  buildBitunixFlashCloseBody,
  buildBitunixModifyOrderBody,
  buildBitunixOrderPayload,
  buildBitunixPlaceOrderBody,
} from "./bitunixBodies";
import { ORDER_ERRORS, requirePositiveApiNum, type ExchangeError } from "./orderErrors";
import type { Venue } from "./restSigningPlan";

/**
 * Serialises the request one venue call will carry.
 *
 * Throws rather than returning `null` for a venue/action pair that has no
 * body: the three actions `/api/orders` reaches Bitunix with as a signed GET —
 * `pending`, `history`, `order-detail` — are signed over their query, and a
 * caller that arrives here with one of them has picked the wrong shape.
 *
 * The write actions arrive here as bodies, as they did before the cutover. The
 * four Bitunix ones — `cancel-order` (`trade/cancel_orders`), `cancel-all`
 * (`cancel_all_orders`), `close-all-positions` (`close_all_position`) and
 * `flash-close-position` (`flash_close_position`), all documented as `POST` with
 * the parameters in the body in `docs/bitunix-api/07_trade.md` — are built by
 * `bitunixBodies` and reach Bitunix verbatim. Bitget wires only
 * `place-order`/`close-position` and `cancel-order`, so the remaining three are
 * a venue boundary on that side and throw `VALIDATION_ERROR`.
 */
export function buildVenueBody(
  venue: Venue,
  payload: OrderRequestPayload | AccountSettingsPayload,
): string {
  return JSON.stringify(venueBody(venue, payload));
}

function venueBody(
  venue: Venue,
  payload: OrderRequestPayload | AccountSettingsPayload,
): Record<string, unknown> {
  switch (payload.type) {
    case "place-order":
      return venue === "bitunix"
        ? buildBitunixPlaceOrderBody(buildBitunixOrderPayload(payload))
        : buildBitgetPlaceOrderBody(buildBitgetOrderPayload(payload));

    case "close-position": {
      if (venue === "bitunix") {
        // BUG-0979: Bitunix `close-position` is retired — active close lanes use
        // `place-order` (`tradeSide: "CLOSE"`, `positionId`, `reduceOnly` by mode)
        // or `flash-close-position`. Fail closed before signing so the dead
        // action can never emit `reduceOnly: true` without `tradeSide`.
        const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
        error.code = "VALIDATION_ERROR";
        error.status = 400;
        error.details =
          "Bitunix close-position action is unsupported; use place-order with tradeSide=CLOSE or flash-close-position";
        throw error;
      }
      const safeAmount = requirePositiveApiNum(payload.amount, ORDER_ERRORS.INVALID_AMOUNT);
      // UTA hedge closes name their side: without `posSide` this body would
      // open instead of close, so the route refuses it rather than the venue.
      // (One-way closes travel as `place-order` + `reduceOnly`, not here.)
      if (!payload.posSide) throw new Error(ORDER_ERRORS.VALIDATION_ERROR);
      return buildBitgetPlaceOrderBody(
        buildBitgetClosePositionPayload({
          symbol: payload.symbol,
          side: payload.side,
          amount: safeAmount,
          marginCoin: payload.marginCoin,
          posSide: payload.posSide,
          marginMode: payload.marginMode,
        }),
      );
    }

    case "modify-order":
      // BUG-0597 Phase E: UTA modify is transcribed (`15_uta_writes.md`) —
      // orderId and/or clientOid, symbol, category, qty and/or price.
      // Bitunix keeps its own builder; the branches do not share fields.
      // `clientId` is Cachy's name for the venue's `clientOid`.
      if (venue !== "bitunix") {
        // Every protection-ish field travels, so the builder — not the call
        // site — decides what is refused. Dropping one here would be the
        // silent loss the refusal exists to prevent.
        return buildBitgetModifyOrderBody({
          orderId: payload.orderId,
          clientOid: payload.clientId,
          symbol: payload.symbol,
          qty: payload.qty,
          price: payload.price,
          tpPrice: payload.tpPrice,
          tpStopType: payload.tpStopType,
          tpOrderType: payload.tpOrderType,
          tpOrderPrice: payload.tpOrderPrice,
          slPrice: payload.slPrice,
          slStopType: payload.slStopType,
          slOrderType: payload.slOrderType,
          slOrderPrice: payload.slOrderPrice,
        });
      }
      return buildBitunixModifyOrderBody(payload);

    case "cancel-order":
      // Bitunix serves the cancel as a body-signed POST (`trade/cancel_orders`
      // with `{ symbol, orderList }` — `docs/bitunix-api/07_trade.md`, the live
      // `cancelBitunixOrder`, and `orders_cancel_path.test.ts` all agree).
      return venue === "bitunix"
        ? buildBitunixCancelOrderBody(payload)
        : buildBitgetCancelOrderBody(payload);

    case "cancel-all":
      // BUG-1118: Bitget serves this from `cancel-symbol-order` (category +
      // symbol). `close-all-positions` and `flash-close-position` stay
      // Bitunix-only below — Bitget closes through place-order instead.
      if (venue === "bitget") return buildBitgetCancelAllBody(payload);
      return buildBitunixCancelAllBody(payload);

    case "close-all-positions":
    case "flash-close-position":
      // Bitunix serves both from a body-signed POST. Bitget wires neither,
      // and its path table has no row either, so the signer refuses a Bitget
      // envelope for these before the route is reached — this throw is the
      // backstop, not the message.
      if (venue !== "bitunix") throw new Error(ORDER_ERRORS.VALIDATION_ERROR);
      if (payload.type === "close-all-positions") {
        return buildBitunixCloseAllPositionsBody(payload);
      }
      return buildBitunixFlashCloseBody(payload);

    case "change-leverage":
    case "change-margin-mode":
    case "change-position-mode":
    case "adjust-position-margin":
      // Bitget implements none of the family (see `executeAccountSetting`).
      if (venue !== "bitunix") throw new Error(ORDER_ERRORS.VALIDATION_ERROR);
      return buildBitunixAccountSettingBody(payload);

    default:
      throw new Error(ORDER_ERRORS.VALIDATION_ERROR);
  }
}
