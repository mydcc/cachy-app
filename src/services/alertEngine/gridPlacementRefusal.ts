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
 * BUG-1034 — why a grid's order was not placed, in the shape the trader's
 * sentence is built from. The raw message goes to the log only.
 *
 * Read by its shape, not by class: the grid store reads this module and must
 * stay out of the import cycle the order gate sits in.
 */

import {
  extractEntryErrorDetail,
  isGenericVenueErrorText,
  sanitizeErrorText,
} from "../../utils/errorUtils";

export interface GridPlacementRefusal {
  /** A runtime reason code, or the translation key of the order gate's sentence. */
  reason: string;
  /** The field the order gate refused over. */
  field?: string;
  /** What that sentence names, such as the limit and the actual value. */
  values?: Record<string, string>;
  /** The venue's own words, on one line and without secrets. */
  detail?: string;
}

/** The order was sent or tried, and nothing confirmed it. */
export const ORDER_UNCONFIRMED = "order-unconfirmed";

const TRANSLATION_KEY = /^[a-z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+$/;
const REASON_CODE = /^[a-z][a-zA-Z0-9]*(?:[-_:,][a-zA-Z0-9]+)+$/;
/** Long enough to be a key, a signature or an id. A stored text must not hold one. */
const KEY_LIKE = /[\w-]{24,}/;

function textValues(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function property(e: unknown, name: string): unknown {
  return typeof e === "object" && e !== null ? (e as Record<string, unknown>)[name] : undefined;
}

/** Never throws: it runs where a pass catches one order's failure and goes on. */
export function placementRefusalOf(e: unknown): GridPlacementRefusal {
  try {
    return readRefusal(e);
  } catch {
    return { reason: ORDER_UNCONFIRMED };
  }
}

function readRefusal(e: unknown): GridPlacementRefusal {
  const gate = property(e, "refusal");
  const messageKey = property(gate, "messageKey");
  if (typeof messageKey === "string" && messageKey.length > 0) {
    return {
      reason: messageKey,
      field: String(property(gate, "field")),
      values: textValues(property(gate, "values")) ?? {},
    };
  }
  if (e === undefined || e === null) return { reason: ORDER_UNCONFIRMED };

  const text = extractEntryErrorDetail(e);
  if (isGenericVenueErrorText(text)) return { reason: ORDER_UNCONFIRMED };
  if (TRANSLATION_KEY.test(text)) {
    const values = textValues(property(e, "values"));
    return values === undefined ? { reason: text } : { reason: text, values };
  }
  // What the venue wrote is quoted, also where it looks like one of our codes.
  const fromVenue = property(e, "rawMessage") !== undefined;
  if (!fromVenue && REASON_CODE.test(text)) return { reason: text };
  if (KEY_LIKE.test(text)) return { reason: ORDER_UNCONFIRMED };
  return { reason: ORDER_UNCONFIRMED, detail: sanitizeErrorText(text) };
}

/** A refused rule, with the field its sentence names. */
export function ruleRefusalOf(e: {
  translationKey: string;
  refusals?: ReadonlyArray<{ field: string }>;
}): { reason: string; refusal?: GridPlacementRefusal } {
  const reason = e.translationKey;
  const field = e.refusals?.[0]?.field;
  return field === undefined ? { reason } : { reason, refusal: { reason, values: { field } } };
}

/** A stored refusal, or `undefined` when it names no reason. */
export function readPlacementRefusal(raw: unknown): GridPlacementRefusal | undefined {
  const reason = property(raw, "reason");
  if (typeof reason !== "string" || reason.length === 0) return undefined;
  const field = property(raw, "field");
  const values = textValues(property(raw, "values"));
  const detail = property(raw, "detail");
  return {
    reason,
    ...(typeof field === "string" ? { field } : {}),
    ...(values !== undefined ? { values } : {}),
    ...(typeof detail === "string" ? { detail } : {}),
  };
}
