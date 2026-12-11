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
 * BUG-0858: Bitget reports `live` / `partially_filled` / `filled` / `canceled`
 * on the `orders` channel (`07_websocket_private.md`, mismatch table 2) and on
 * its order reads (`04_trade.md`, BUG-0860), while the account store speaks the canonical uppercase vocabulary and closes an
 * order only on `FILLED` / `CANCELED` / `PART_FILLED_CANCELED`. Translating
 * here keeps the store on one vocabulary; a verbatim pass-through left every
 * terminal Bitget order in the open-orders book. An undocumented value is
 * uppercased so it still lands in the store's casing, and an absent one stays
 * absent — `status: "new"` in the committed V1 snapshot
 * (`__fixtures__/bitget/order.json`) is carried by that fallback.
 *
 * `cancelled` is not documented for this channel; the venue spells it that way
 * on its plan-order surfaces. Accepting it costs one table row and means a
 * frame shaped like those cannot reintroduce the bug.
 */
const BITGET_ORDER_STATUS: Readonly<Record<string, string>> = {
  live: "NEW",
  partially_filled: "PART_FILLED",
  filled: "FILLED",
  canceled: "CANCELED",
  cancelled: "CANCELED",
};

export function normalizeBitgetOrderStatus(status: string | undefined): string | undefined {
  if (!status) return status;
  const lower = status.toLowerCase();
  return BITGET_ORDER_STATUS[lower] ?? status.toUpperCase();
}
