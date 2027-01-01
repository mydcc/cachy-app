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
 * FEAT-0846 — save a bot edited in the inspector.
 *
 * The inspector edits the whole bot: signal ①, notify ② and trade ③. Most
 * saves replace the stored bot under its own id, exactly as the desk's bot
 * editor does — conflict-checked against the document as it was opened, and
 * validated as a whole before the write.
 *
 * One save does not: a **signal** edit on a bot that still holds a position
 * or a resting order (owner decision 2026-11-30). The open position was
 * entered on the old signal and is managed by the old bot's exits; rewriting
 * that bot would leave the position under a strategy it was never entered
 * on, and every log line about it pointing at a hash the document no longer
 * has. The save then writes a **derived version** instead — a new id, the
 * old bot's content hash in `provenance.derived_from_hash`, disarmed — and
 * leaves the old bot exactly as it was, still managing what it holds. That
 * is ADR-0020 decision 1 applied to an edit: identity follows content.
 *
 * "Signal" is measured by the core, not by comparing fields here: the stored
 * bot is hashed as it is and with the edited signal laid over it. Key order
 * or a rebuilt condition object cannot make an unchanged signal look changed.
 */

import { ruleSchema } from "../../lib/rules/ruleSchema";
import type { OrderIntent, RuleDocument } from "../../lib/rules/types";
import { armRule, readRuleStore } from "./armRule";
import { TRADE_LAYER_KEYS, type BotTradeLayer } from "./botTradeLayer";
import { freeRuleId } from "./ruleIdentity";

/** The bot this save was for is no longer stored (deleted in another tab). */
export class BotNotFoundError extends Error {
  /** Its own key: "changed in another tab" would send the trader to reload a
   * bot that no longer exists. */
  public readonly translationKey = "settings.automation.botGone";
  constructor(botId: string) {
    super(`no stored bot has id ${botId}`);
    this.name = "BotNotFoundError";
  }
}

/** The fields section ① owns: what the rule watches, and when. */
const SIGNAL_KEYS = [
  "symbol",
  "trigger_timeframe",
  "evaluation_mode",
  "conditions",
  "veto",
] as const satisfies readonly (keyof RuleDocument)[];

export interface BotEdit {
  /** The stored bot exactly as it was when the inspector opened it. */
  snapshot: RuleDocument;
  /** The inspector's draft, as the core accepted it: ① and ② as edited. */
  edited: RuleDocument;
  /** Section ③'s order. */
  order: OrderIntent;
  /** Section ③'s layer. Absent keys are removed, except `frequency`, which
   * section ② owns as well — see `applyTradeLayer`. */
  layer: BotTradeLayer;
  /** Whether the bot holds a position or a resting order, or the book that
   * would say so cannot be read. Unknown counts as exposed. */
  exposed: boolean;
}

export interface BotSave {
  /** The document now stored: the bot itself, or its derived version. */
  bot: RuleDocument;
  /** True when the save wrote a new version beside the old bot. */
  derived: boolean;
  rules: RuleDocument[];
}

/** `document` with its signal keys replaced by `from`'s; a key absent on
 * `from` is absent in the result, never present-and-undefined. */
function withSignalOf(document: RuleDocument, from: RuleDocument): RuleDocument {
  const next = { ...document } as unknown as Record<string, unknown>;
  const source = from as unknown as Record<string, unknown>;
  for (const key of SIGNAL_KEYS) {
    if (source[key] === undefined) delete next[key];
    else next[key] = source[key];
  }
  return next as unknown as RuleDocument;
}

/**
 * Lay section ③ over `document`. The form's word is the whole word — an
 * absent field removes the key, as in the desk's editor — with one
 * exception: `frequency` is also section ②'s. The layer carries it only when
 * a firing policy decides it; otherwise the notify choice on screen stands.
 */
function applyTradeLayer(document: RuleDocument, layer: BotTradeLayer): RuleDocument {
  const fields = { ...document } as unknown as Record<string, unknown>;
  for (const key of TRADE_LAYER_KEYS) {
    const value = layer[key];
    if (value !== undefined) fields[key] = value;
    else if (key !== "frequency") delete fields[key];
  }
  return fields as unknown as RuleDocument;
}

/**
 * Save the inspector's bot. Throws `BotNotFoundError` when the bot is gone,
 * `RuleConflictError` when it changed since it was opened,
 * `RuleRefusedError` when the core refuses the result (nothing is written),
 * and `RuleStoreUnreadableError` when the store cannot be read.
 */
export function saveBotEdit(
  { snapshot, edited, order, layer, exposed }: BotEdit,
  createdAtMs: number = Date.now(),
): BotSave {
  const rules = readRuleStore();
  const current = rules.find((rule) => rule.id === snapshot.id);
  if (!current) throw new BotNotFoundError(snapshot.id);

  // BUG-0978: the form has no reduce-only field, so the stored flag stays.
  // Dropping it would turn a bot that may only close into one that opens.
  const reduceOnly = current.action.order?.reduce_only;

  // The edited draft, under the stored bot's identity, state and level: the
  // inspector edits what the rule does, never whether it is armed, whose
  // lineage it has, or how far it may act (ADR-0020 decision 4).
  const updated = applyTradeLayer(
    {
      ...edited,
      id: current.id,
      enabled: current.enabled,
      provenance: current.provenance,
      action: {
        ...current.action,
        order: reduceOnly === undefined ? order : { ...order, reduce_only: reduceOnly },
      },
    },
    layer,
  );

  const signalChanged =
    ruleSchema.contentHash(withSignalOf(current, updated)) !==
    ruleSchema.contentHash(current);

  if (exposed && signalChanged) {
    // An expiry that has already passed described the window of the document
    // being versioned, not the one being written: carrying it over would store
    // a version that is dead before it is armed. A window still open stands.
    const versioned: RuleDocument = { ...updated };
    if (versioned.valid_until_ms !== undefined && versioned.valid_until_ms <= createdAtMs) {
      delete versioned.valid_until_ms;
    }
    const derived = ruleSchema.validate({
      ...versioned,
      id: freeRuleId(new Set(rules.map((rule) => rule.id))),
      // A new strategy is armed by the trader, as any new bot is.
      enabled: false,
      // The lineage rides along; only what this save decides is replaced. A
      // derived version of a model's bot is still a model's bot.
      provenance: {
        ...current.provenance,
        created_at_ms: createdAtMs,
        derived_from_hash: ruleSchema.contentHash(current),
      },
    });
    return { bot: derived, derived: true, rules: armRule(derived) };
  }

  const validated = ruleSchema.validate(updated);
  return { bot: validated, derived: false, rules: armRule(validated, snapshot) };
}
