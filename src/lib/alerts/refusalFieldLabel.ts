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
 * FEAT-0981 — the field a refusal names, in the words the form uses.
 *
 * The core reports a document path (`conditions.of[1].right`), which a trader
 * cannot map to a control. This turns it into "Condition 2 · comparison
 * value", numbered as the condition tree numbers its rows. A path it does not
 * know comes back unchanged: an odd label beats a hidden refusal (BUG-0382).
 */

import type { TranslationKey } from "../../locales/schema";
import type { RuleRefusal } from "../rules/types";

type Translate = (
  key: TranslationKey,
  options?: { values?: Record<string, string | number> },
) => string;

const K = "dashboard.alerts.refusalField";

/** Top-level and action fields, matched on the path without indices. */
const FIELD_KEYS: Record<string, TranslationKey> = {
  name: "dashboard.alerts.manageList.colName",
  symbol: "dashboard.alerts.panel.symbol",
  trigger_timeframe: "dashboard.alerts.panel.timeframe",
  evaluation_mode: "dashboard.alerts.panel.evaluationMode",
  expires_at_ms: "dashboard.alerts.panel.lifecycle.validUntil",
  action: `${K}.action` as TranslationKey,
  "action.consequence_level": `${K}.consequence` as TranslationKey,
  "action.order": `${K}.order` as TranslationKey,
  "action.order.side": "settings.automation.side",
  "action.order.size": "settings.automation.size",
  "action.order.size_basis": "settings.automation.sizeBasis",
  "action.order.stop": "settings.automation.stopDistance",
  "action.order.stop.distance": "settings.automation.stopDistance",
  take_profit: `${K}.takeProfit` as TranslationKey,
  "take_profit.distance": `${K}.takeProfit` as TranslationKey,
  firing_policy: `${K}.firingPolicy` as TranslationKey,
  trailing: `${K}.trailing` as TranslationKey,
  max_positions: "settings.automation.editor.maxPositions",
  max_entries_per_day: "settings.automation.editor.maxEntriesPerDay",
  max_risk_per_position: "settings.automation.editor.maxRiskPerPosition",
};

/** The part of one condition a refusal points at. */
const LEAF_KEYS: Record<string, TranslationKey> = {
  left: `${K}.left` as TranslationKey,
  right: `${K}.right` as TranslationKey,
  timeframe: "dashboard.alerts.panel.timeframe",
  lookback: "dashboard.alerts.price.lookbackLabel",
  params: `${K}.params` as TranslationKey,
};

const isIndex = (segment: string): boolean => /^\d+$/.test(segment);

/** `a.of[1].b` and `a.of.1.b` both become `["a", "of", "1", "b"]`. */
function segments(path: string): string[] {
  return path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
}

/** The row number the condition tree shows: "2", or "3.1" inside a group. */
function conditionIndex(parts: readonly string[]): { index: string; rest: string[] } {
  const numbers: number[] = [];
  let i = 1;
  while (i < parts.length) {
    if (parts[i] === "of" && isIndex(parts[i + 1] ?? "")) {
      numbers.push(Number(parts[i + 1]) + 1);
      i += 2;
    } else if (isIndex(parts[i])) {
      numbers.push(Number(parts[i]) + 1);
      i += 1;
    } else {
      break;
    }
  }
  return { index: numbers.join("."), rest: parts.slice(i) };
}

function conditionLabel(parts: readonly string[], t: Translate): string {
  const veto = parts[0] === "veto";
  const { index, rest } = conditionIndex(parts);
  const base =
    index === ""
      ? t(veto ? "dashboard.alerts.veto.title" : (`${K}.conditions` as TranslationKey))
      : t(
          veto ? (`${K}.vetoCondition` as TranslationKey) : "dashboard.alerts.combo.rowLabel",
          { values: { index } },
        );
  // The innermost part the form has a word for: `left.lookback` is the lookback.
  const leaf = [...rest].reverse().find((part) => Object.hasOwn(LEAF_KEYS, part));
  return leaf === undefined ? base : `${base} · ${t(LEAF_KEYS[leaf])}`;
}

/** A refusal's message, with `{field}` spelled as the form spells it. */
export function refusalText(
  refusal: Pick<RuleRefusal, "field" | "i18n_key">,
  t: Translate,
): string {
  return t(refusal.i18n_key as TranslationKey, {
    values: { field: refusalFieldLabel(refusal.field, t) },
  });
}

export function refusalFieldLabel(path: string, t: Translate): string {
  const parts = segments(path);
  if (parts.length === 0) return path;
  if (parts[0] === "conditions" || parts[0] === "veto") return conditionLabel(parts, t);

  if (parts[0] === "exits") {
    const index = isIndex(parts[1] ?? "") ? String(Number(parts[1]) + 1) : "";
    const label = t(`${K}.exit` as TranslationKey, { values: { index } }).trim();
    const part = parts[2] === "when" ? `${K}.exitWhen` : parts[2] === "fraction" ? `${K}.exitFraction` : null;
    return part ? `${label} · ${t(part as TranslationKey)}` : label;
  }

  // The longest known prefix: `action.order.stop.basis` reads as the stop.
  const named = parts.filter((part) => !isIndex(part));
  for (let end = named.length; end > 0; end--) {
    const name = named.slice(0, end).join(".");
    if (Object.hasOwn(FIELD_KEYS, name)) return t(FIELD_KEYS[name]);
  }
  return path;
}
