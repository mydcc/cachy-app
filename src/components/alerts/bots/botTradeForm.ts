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
 * FEAT-0845 — the trade layer as a form: what the trader typed for a bot's
 * order, exits, target, firing policy and limits, checked and turned into
 * document fields.
 *
 * Two hosts fill it in — the desk's bot editor and the composer's section ③ —
 * and both must refuse the same things the same way. Fields are named here
 * without any host's DOM prefix; each host maps `TradeField` to its own ids.
 *
 * Money stays text: sizes, distances and caps are handed to the core as the
 * decimal strings the trader typed (ADR-0021). The only numbers produced here
 * are the two counts, which the core stores as unsigned integers.
 */

import type {
  ExitRule,
  OrderIntent,
  RuleDocument,
  SizeBasis,
  TriggerFrequency,
} from "../../../lib/rules/types";
import type { TranslationKey } from "../../../locales/schema";
import type { BotTradeLayer } from "../../../services/alertEngine/botTradeLayer";
import type { BotFiringState } from "./botEditorTypes";
import { frequencyFor } from "./botFrequency";

export interface BotTradeForm {
  side: "buy" | "sell";
  sizeBasis: SizeBasis;
  size: string;
  stopDistance: string;
  /** Take-profit distance as typed; "" means none. */
  target: string;
  /** `undefined` means no exits, which the document writes as absence. */
  exits: ExitRule[] | undefined;
  firing: BotFiringState;
}

/** A field the trader can see, named without any host's DOM prefix. */
export type TradeField =
  | "size"
  | "stop"
  | "take-profit"
  | "maxPositions"
  | "maxEntriesPerDay"
  | "maxRiskPerPosition"
  | "budgetCap"
  | "entry-trigger"
  | `exit-${number}-fraction`
  | `exit-${number}-value`;

export interface TradeViolation {
  key: TranslationKey;
  field: TradeField;
}

export interface TradeViolationOptions {
  /**
   * True only when the host edits a document that was stored without a stop:
   * such a bot must stay saveable without the trader inventing one. Never set
   * for a new bot, and never when the form *had* a stop — clearing a stop is
   * not something an edit may do.
   */
  stopOptional?: boolean;
}

/** A count the core stores as an unsigned integer. */
const WHOLE_NUMBER = /^\d+$/;

/**
 * A decimal the core's parser (`rust_decimal`) accepts, written out here
 * because that is the only thing this check exists to reproduce: a size the
 * parser rejects fails while parsing the order, so the refusal names
 * `action.order` and no field the trader can find.
 *
 * The parser is more tolerant than a first guess suggests — it takes `.5`,
 * `1.`, `+5` and normalises them to `0.5`, `1`, `5` — so this must accept
 * them too. It does not take exponents, separators or surrounding spaces.
 *
 * Everything else the core *checks* (a size of `0`, one larger than the
 * account) it refuses with the field named, so those are left to it.
 */
const PLAIN_DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/**
 * The first thing the form itself must refuse, in the order the trader reads
 * the fields, or `null`.
 *
 * Each of these is something the core refuses without a field it can name, or
 * something that would be silently coerced before the core saw it:
 *
 * - no stop: a bot never enters without one;
 * - a size that is not a plain decimal (empty, `1,5`, `abc`);
 * - an exit compared against an empty constant;
 * - a partial exit without a fraction;
 * - a count that is not a whole number — `Number("abc")` is `NaN`, which
 *   `JSON.stringify` writes as `null`, which the core reads as *absent*: a
 *   typed limit would vanish rather than be refused.
 */
export function tradeFormViolation(
  form: BotTradeForm,
  options: TradeViolationOptions = {},
): TradeViolation | null {
  if (!form.stopDistance.trim() && !options.stopOptional) {
    return { key: "settings.automation.stopRequired", field: "stop" };
  }
  if (!PLAIN_DECIMAL.test(form.size.trim())) {
    return { key: "settings.automation.editor.sizeDecimal", field: "size" };
  }
  const exits = form.exits ?? [];
  for (const [i, exit] of exits.entries()) {
    if (exit.when.kind !== "compare") continue;
    const right = exit.when.right;
    if (right.kind === "constant" && !right.value.trim()) {
      return { key: "settings.automation.editor.valueRequired", field: `exit-${i}-value` };
    }
  }
  for (const [i, exit] of exits.entries()) {
    if (exit.close === "partial" && !(exit.fraction ?? "").trim()) {
      return { key: "settings.automation.editor.fractionRequired", field: `exit-${i}-fraction` };
    }
  }
  const counts: [string, TradeField][] = [
    [form.firing.maxPositions, "maxPositions"],
    [form.firing.maxEntriesPerDay, "maxEntriesPerDay"],
  ];
  for (const [raw, field] of counts) {
    const typed = raw.trim();
    if (typed !== "" && !WHOLE_NUMBER.test(typed)) {
      return { key: "settings.automation.editor.countWholeNumber", field };
    }
  }
  return null;
}

/** The order the form describes. */
export function orderOf(form: BotTradeForm): OrderIntent {
  const distance = form.stopDistance.trim();
  return {
    side: form.side,
    size_basis: form.sizeBasis,
    size: form.size.trim(),
    // An empty distance writes no stop at all rather than an empty one: the
    // core reads `""` as a distance it must parse and refuses it. Only a form
    // opened with `stopOptional` can get here empty.
    ...(distance !== "" ? { stop: { basis: "percent_of_entry" as const, distance } } : {}),
  };
}

/**
 * The trade layer the form describes, with only what the trader set.
 *
 * `currentFrequency` is the signal's own announcement gate: a `multi` policy
 * opens it (see `frequencyFor`), anything else leaves it as it is. Call only
 * after `tradeFormViolation` returned `null` — the counts are converted here.
 */
export function tradeLayerOf(
  form: BotTradeForm,
  currentFrequency: TriggerFrequency | undefined,
): BotTradeLayer {
  const target = form.target.trim();
  const maxPositions = form.firing.maxPositions.trim();
  const maxEntriesPerDay = form.firing.maxEntriesPerDay.trim();
  const maxRisk = form.firing.maxRiskPerPosition.trim();
  const budgetCap = form.firing.budgetCap.trim();
  const frequency = frequencyFor(form.firing.policy, currentFrequency);
  return {
    ...(form.exits !== undefined ? { exits: form.exits } : {}),
    ...(target !== "" ? { take_profit: { basis: "percent_of_entry", distance: target } } : {}),
    ...(form.firing.policy !== undefined ? { firing_policy: form.firing.policy } : {}),
    ...(frequency !== undefined ? { frequency } : {}),
    ...(maxPositions !== "" ? { max_positions: Number(maxPositions) } : {}), // audit: safe — a count, not money (core: u32); tradeFormViolation() proved the digits
    ...(maxEntriesPerDay !== "" ? { max_entries_per_day: Number(maxEntriesPerDay) } : {}), // audit: safe — a count, not money (core: u32); tradeFormViolation() proved the digits
    ...(maxRisk !== "" ? { max_risk_per_position: maxRisk } : {}),
    ...(budgetCap !== "" ? { budget_cap: budgetCap } : {}),
    ...(form.firing.entryTrigger !== undefined ? { entry_trigger: form.firing.entryTrigger } : {}),
  };
}

/** The visible field a core refusal names, or `null` when it names none. */
export function tradeFieldOf(corePath: string): TradeField | null {
  if (corePath === "action.order.size") return "size";
  if (corePath.startsWith("action.order.stop")) return "stop";
  const fraction = /^exits\[(\d+)\]\.fraction$/.exec(corePath);
  if (fraction) return `exit-${Number(fraction[1])}-fraction`;
  if (corePath === "take_profit" || corePath.startsWith("take_profit.")) return "take-profit";
  if (corePath === "max_positions") return "maxPositions";
  if (corePath === "max_entries_per_day") return "maxEntriesPerDay";
  if (corePath === "max_risk_per_position") return "maxRiskPerPosition";
  if (corePath === "budget_cap") return "budgetCap";
  if (corePath === "entry_trigger") return "entry-trigger";
  return null;
}

/** A form with nothing typed yet: the defaults both hosts open with. */
export function emptyTradeForm(): BotTradeForm {
  return {
    side: "buy",
    sizeBasis: "percent_of_equity",
    size: "1",
    stopDistance: "",
    target: "",
    exits: undefined,
    firing: {
      policy: undefined,
      maxPositions: "",
      maxEntriesPerDay: "",
      maxRiskPerPosition: "",
      budgetCap: "",
      entryTrigger: undefined,
    },
  };
}

/**
 * FEAT-0846 — the form a stored bot fills in: what its order and trade layer
 * say, as text the fields show. The inverse of `orderOf` and `tradeLayerOf`
 * for every field the form carries; a field the bot leaves absent shows as
 * the empty form shows it.
 */
export function tradeFormOf(bot: RuleDocument): BotTradeForm {
  const empty = emptyTradeForm();
  const order = bot.action.order;
  return {
    side: order?.side ?? empty.side,
    sizeBasis: order?.size_basis ?? empty.sizeBasis,
    size: order?.size ?? empty.size,
    stopDistance: order?.stop?.distance ?? empty.stopDistance,
    target: bot.take_profit?.distance ?? empty.target,
    exits: bot.exits ? structuredClone(bot.exits) : undefined,
    firing: {
      policy: bot.firing_policy,
      maxPositions: bot.max_positions !== undefined ? String(bot.max_positions) : "",
      maxEntriesPerDay:
        bot.max_entries_per_day !== undefined ? String(bot.max_entries_per_day) : "",
      maxRiskPerPosition: bot.max_risk_per_position ?? "",
      budgetCap: bot.budget_cap ?? "",
      entryTrigger: bot.entry_trigger,
    },
  };
}
