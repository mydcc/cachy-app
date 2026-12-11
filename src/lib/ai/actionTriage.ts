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
 * The safety chain between a model's proposed actions and the trade form.
 *
 * Every action the model writes passes the same four steps, in this order:
 * shape, tool schema (BUG-0474), permission policy (BUG-0472), and the
 * context check on prices (BUG-0704). A complete entry/stop/first-target
 * setup is also measured for its reward-to-risk ratio.
 *
 * Pure: it decides nothing about confirmation and touches no state.
 * `aiState` logs the result, queues or applies `permitted`, and shows one
 * notice for everything dropped.
 */

import { Decimal } from "decimal.js";
import type { AiAction } from "../../stores/ai.svelte";
import { filterPermittedActions } from "./actionPolicy";
import { validateAiAction, type ValidatedAiAction } from "./actionValidation";
import {
  checkActionPrices,
  type ActionPriceCheck,
  type PriceCheckContext,
} from "./actionContextCheck";

/** Below this reward-to-risk ratio a complete setup is flagged. */
const MIN_REWARD_RISK = 1.5;

export interface ActionTriage {
  /** Entries without an action name: not an object, or `action` not a string. */
  malformedCount: number;
  /** Shaped like an action but rejected by the tool schema (BUG-0474). */
  invalid: AiAction[];
  /** Valid, but switched off by the user or unknown to the catalog (BUG-0472). */
  blocked: ValidatedAiAction[];
  /** Valid, known and allowed: the only actions that may reach the form. */
  permitted: ValidatedAiAction[];
  /** Prices among `permitted` the context cannot vouch for (BUG-0704). */
  priceCheck: ActionPriceCheck;
  /**
   * The reward-to-risk ratio (two decimals) of a permitted entry, stop and
   * first target when it is below 1.5; null when it is not, when the setup is
   * incomplete, or when a value does not parse.
   */
  lowRiskReward: string | null;
}

export function triageAiActions(
  actions: readonly unknown[],
  allowed: readonly string[],
  context: PriceCheckContext | null | undefined,
): ActionTriage {
  // Shield against malformed model output before anything reads a property
  // off it (the regex path casts JSON, so shape is not given).
  const candidateActions = actions.filter(
    (action): action is AiAction =>
      !!action &&
      typeof action === "object" &&
      typeof (action as AiAction).action === "string",
  );
  const malformedCount = actions.length - candidateActions.length;

  // Schema validation (BUG-0474): drop actions whose values do not match the
  // declared tool schema before the lenient parsers (`parseAiValue` maps
  // garbage to Decimal(0)) can see them.
  const validActions: ValidatedAiAction[] = [];
  const invalid: AiAction[] = [];
  for (const candidate of candidateActions) {
    const valid = validateAiAction(candidate);
    if (valid) validActions.push(valid);
    else invalid.push(candidate);
  }

  // Permission policy (BUG-0472): drop actions the catalog never offered, and
  // actions the user switched off, before they can reach `executeAction`.
  const { permitted, blocked } = filterPermittedActions(validActions, allowed);

  // Context check (BUG-0704): a price the model wrote must be a level it could
  // have read from the context it was handed. The verdict is shown in the
  // confirmation block; it never rewrites a value.
  const priceCheck = checkActionPrices(permitted, context);

  return {
    malformedCount,
    invalid,
    blocked,
    permitted,
    priceCheck,
    lowRiskReward: lowRiskReward(permitted),
  };
}

function lowRiskReward(permitted: readonly ValidatedAiAction[]): string | null {
  const entryAction = permitted.find((a) => a.action === "setEntryPrice");
  const slAction = permitted.find((a) => a.action === "setStopLoss");
  const tp1Action = permitted.find((a) => (a.action === "setTakeProfit" && (a.index ?? -1) === 0) || a.action === "addTakeProfit");

  if (entryAction?.value == null || slAction?.value == null || tp1Action?.value == null) {
    return null;
  }
  try {
    const entryD = new Decimal(entryAction.value as string | number);
    const slD = new Decimal(slAction.value as string | number);
    const tp1D = new Decimal(tp1Action.value as string | number);
    const risk = entryD.minus(slD).abs();
    const reward = tp1D.minus(entryD).abs();
    if (!risk.isZero() && reward.div(risk).lt(MIN_REWARD_RISK)) {
      return reward.div(risk).toFixed(2);
    }
  } catch {
    // Parsing failed — no ratio to report. Every price action asks for
    // confirmation anyway (`shouldForceConfirm`), so nothing is applied
    // unseen because of this.
  }
  return null;
}

/**
 * The names the "blocked" notice lists: blocked actions, then invalid ones,
 * then one count label for everything dropped as malformed or invalid. Null
 * when nothing was dropped, so no notice is shown.
 */
export function droppedActionNames(
  triage: Pick<ActionTriage, "blocked" | "invalid" | "malformedCount">,
  droppedCountLabel: (count: number) => string,
): string[] | null {
  const { blocked, invalid, malformedCount } = triage;
  if (blocked.length === 0 && malformedCount === 0 && invalid.length === 0) {
    return null;
  }
  const names = blocked.map((action) => action.action);
  const droppedCount = malformedCount + invalid.length;
  if (invalid.length > 0) {
    names.push(...invalid.map((action) => action.action));
  }
  if (droppedCount > 0) {
    names.push(droppedCountLabel(droppedCount));
  }
  return names;
}
