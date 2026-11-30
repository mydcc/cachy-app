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

/**
 * FEAT-0845 — the trade layer of a bot document: what a bot adds to its signal
 * beyond the order. Pure data and one pure function, kept apart from the
 * creation service so the forms that fill it in can use it while that service
 * is replaced in their tests.
 */

import type {
  DecimalString,
  EntryTriggerMode,
  ExitRule,
  FiringPolicy,
  RuleDocument,
  StopDistance,
  TriggerFrequency,
} from "../../lib/rules/types";

/**
 * What a bot adds to its signal beyond the order (FEAT-0845): exits, target,
 * firing policy and limits. Every field is optional-shaped exactly as the
 * document's own is — absent means the default, and absent stays absent.
 */
export interface BotTradeLayer {
  /** Absent means no exits beyond the resting stop (never an empty array). */
  exits?: ExitRule[];
  take_profit?: StopDistance;
  firing_policy?: FiringPolicy;
  /** The announcement gate behind the policy — see `frequencyFor`. Absent
   * means the document's own default (or, on a promotion, the alert's). */
  frequency?: TriggerFrequency;
  max_positions?: number;
  max_entries_per_day?: number;
  max_risk_per_position?: DecimalString;
  budget_cap?: DecimalString;
  entry_trigger?: EntryTriggerMode;
}

/** Every key `BotTradeLayer` owns on the document. */
export const TRADE_LAYER_KEYS = [
  "exits",
  "take_profit",
  "firing_policy",
  "frequency",
  "max_positions",
  "max_entries_per_day",
  "max_risk_per_position",
  "budget_cap",
  "entry_trigger",
] as const satisfies readonly (keyof BotTradeLayer)[];

/**
 * `document` with every field `layer` sets, and nothing else touched. A field
 * the layer leaves `undefined` is not written, so it never appears as an
 * explicit `undefined` and never overrides what the document already carries.
 */
export function withTradeLayer(document: RuleDocument, layer: BotTradeLayer): RuleDocument {
  const next: RuleDocument = { ...document };
  for (const key of TRADE_LAYER_KEYS) {
    const value = layer[key];
    if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
  }
  return next;
}

