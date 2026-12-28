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

import Decimal from "decimal.js";
import type { TranslationKey } from "../locales/schema";

export interface OrderOutcome {
  /** True for a status of FILLED with nothing missing: the row needs no words. */
  complete: boolean;
  /** Null when the venue's own word is all there is to show. */
  labelKey: TranslationKey | null;
  venueStatus: string;
  /** Ended without any fill, as far as the venue said. */
  notExecuted: boolean;
  /** Null when the venue sent no readable figure. */
  filled: Decimal | null;
  amount: Decimal | null;
}

function quantity(value: string | null | undefined): Decimal | null {
  if (value === undefined || value === null || value.trim() === "") return null;
  try {
    const figure = new Decimal(value);
    return figure.isFinite() ? figure : null;
  } catch {
    return null;
  }
}

const KEY = "dashboard.orderHistory.status";

/**
 * BUG-1063 — what became of an order, from the venue's status and quantities.
 * An unreadable quantity is never taken for zero: an order is only called
 * unexecuted when the venue said nothing of it filled.
 */
export function orderOutcome(order: {
  status: string;
  filled: string;
  amount: string;
}): OrderOutcome {
  const venueStatus = (order.status ?? "").trim();
  const filled = quantity(order.filled);
  const amount = quantity(order.amount);
  const partly = filled?.gt(0) === true;
  const none = filled?.isZero() === true;
  const base = { venueStatus, filled, amount, complete: false, notExecuted: false };

  switch (venueStatus.toUpperCase()) {
    case "FILLED":
      return {
        ...base,
        labelKey: `${KEY}.filled`,
        complete: filled === null || amount === null || filled.gte(amount),
      };
    case "CANCELED":
    case "CANCELLED":
      return {
        ...base,
        labelKey: partly ? `${KEY}.partCancelled` : `${KEY}.cancelled`,
        notExecuted: none,
      };
    case "PART_FILLED_CANCELED":
      return { ...base, labelKey: `${KEY}.partCancelled` };
    case "EXPIRED":
      return {
        ...base,
        labelKey: partly ? `${KEY}.partExpired` : `${KEY}.expired`,
        notExecuted: none,
      };
    case "REJECTED":
      return { ...base, labelKey: `${KEY}.rejected`, notExecuted: none };
    case "PART_FILLED":
      return { ...base, labelKey: `${KEY}.partFilled` };
    case "NEW":
    case "INIT":
      return { ...base, labelKey: `${KEY}.open` };
    case "":
    case "UNKNOWN":
      return { ...base, labelKey: `${KEY}.unknown` };
    default:
      return { ...base, labelKey: null };
  }
}

/**
 * True only when the venue said that nothing filled. An unread quantity keeps
 * the row in sight, so that "hide unfilled" cannot hide an execution.
 */
export function isKnownUnfilled(order: { filled: string }): boolean {
  return quantity(order.filled)?.isZero() === true;
}
