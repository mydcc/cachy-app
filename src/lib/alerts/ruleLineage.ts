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
 * FEAT-0847 — where a bot came from, and what came from an alarm.
 *
 * A derived rule records the content hash of the document it was derived
 * from (`provenance.derived_from_hash`, ADR-0020 decision 1: identity follows
 * content). Resolving that hash against the stored rules names the origin: an
 * alarm promoted into a bot, or a bot of which this is a later version.
 *
 * Hashes are content, not ids, so an origin edited after the derivation no
 * longer matches; the line then keeps the short hash rather than guessing.
 * The hash also ignores `id`, so a duplicated rule carries the same hash as
 * its source — two candidates name neither, and the line keeps the hash.
 *
 * Pure: the hash function is passed in, so the module neither loads the core
 * nor touches storage. A rule the hash function refuses is left out of the
 * index — one malformed document costs its own lineage, never the list's.
 */

import { isRuleRefusedError } from "../rules/ruleSchema";
import type { RuleDocument } from "../rules/types";

/** How many hex characters an unresolved origin shows. */
export const SHORT_HASH_LENGTH = 12;

export type LineageOrigin =
  | { kind: "alarm" | "bot"; id: string; name: string | null }
  | { kind: "unknown"; shortHash: string };

export interface RuleLineage {
  /** The origin a rule names, or null when it was not derived. */
  originOf(rule: RuleDocument): LineageOrigin | null;
  /** The stored bots derived from this rule as it stands now. */
  derivedBotsOf(ruleId: string): readonly RuleDocument[];
}

function nameOf(rule: RuleDocument): string | null {
  return typeof rule.name === "string" ? rule.name.trim() || null : null;
}

/**
 * BUG-0838 — the legacy hash of every rule whose hash moved when decimals were
 * normalised, mapped to its current hash. A rule the core refuses, or whose
 * hash did not move, has no entry. Any other failure is thrown: an empty set
 * would quietly split every padded strategy in two again.
 */
export function legacyHashAliases(
  rules: readonly RuleDocument[],
  hashOf: (rule: RuleDocument) => string,
  legacyHashOf: (rule: RuleDocument) => string,
): Map<string, string> {
  return aliasesOf(rules, hashesOf(rules, hashOf), legacyHashOf);
}

/**
 * Each rule's current hash by id. A rule that cannot be hashed — refused, or
 * the core not loaded yet — has none and is left out of the lineage (FEAT-0847).
 */
function hashesOf(
  rules: readonly RuleDocument[],
  hashOf: (rule: RuleDocument) => string,
): Map<string, string> {
  const hashById = new Map<string, string>();
  for (const rule of rules) {
    try {
      hashById.set(rule.id, hashOf(rule));
    } catch {
      continue; // an unhashable rule names no origin and has no children
    }
  }
  return hashById;
}

function aliasesOf(
  rules: readonly RuleDocument[],
  hashById: ReadonlyMap<string, string>,
  legacyHashOf: (rule: RuleDocument) => string,
): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const rule of rules) {
    const current = hashById.get(rule.id);
    if (current === undefined) continue;
    const legacy = refusedAsNull(() => legacyHashOf(rule));
    if (legacy !== null && legacy !== current) aliases.set(legacy, current);
  }
  return aliases;
}

/**
 * The legacy hash of a rule the current hash accepted: only a refusal is
 * expected, so anything else (a missing core export) is thrown.
 */
function refusedAsNull(hash: () => string): string | null {
  try {
    return hash();
  } catch (e) {
    if (isRuleRefusedError(e)) return null;
    throw e;
  }
}

export function buildRuleLineage(
  rules: readonly RuleDocument[],
  hashOf: (rule: RuleDocument) => string,
  isBot: (rule: RuleDocument) => boolean,
  /** BUG-0838 — the hash a rule was recorded under before normalisation. */
  legacyHashOf?: (rule: RuleDocument) => string,
): RuleLineage {
  const hashById = hashesOf(rules, hashOf);
  const aliases = legacyHashOf
    ? aliasesOf(rules, hashById, legacyHashOf)
    : new Map<string, string>();
  const currentOf = (hash: string): string => aliases.get(hash) ?? hash;
  const byHash = new Map<string, RuleDocument[]>();
  for (const rule of rules) {
    const hash = hashById.get(rule.id);
    if (hash !== undefined) byHash.set(hash, [...(byHash.get(hash) ?? []), rule]);
  }

  /**
   * Only a rule that is alone at this hash can be named. A duplicate shares it
   * (the hash ignores `id`), and picking one would attribute the bot to
   * whichever happened to be stored last — unless the recorded hash is a
   * legacy one, which only one spelling had.
   */
  const parentOf = (recorded: string): RuleDocument | null => {
    const candidates = byHash.get(currentOf(recorded)) ?? [];
    if (candidates.length === 1) return candidates[0];
    if (!aliases.has(recorded) || !legacyHashOf) return null;
    const spelled = candidates.filter((c) => refusedAsNull(() => legacyHashOf(c)) === recorded);
    return spelled.length === 1 ? spelled[0] : null;
  };

  const childrenByHash = new Map<string, RuleDocument[]>();
  for (const rule of rules) {
    const recorded = rule.provenance?.derived_from_hash;
    if (!recorded || !isBot(rule)) continue;
    const parent = currentOf(recorded);
    const children = childrenByHash.get(parent) ?? [];
    childrenByHash.set(parent, [...children, rule]);
  }

  return {
    originOf(rule) {
      const hash = rule.provenance?.derived_from_hash;
      if (!hash) return null;
      const parent = parentOf(hash);
      if (!parent || parent.id === rule.id) {
        return { kind: "unknown", shortHash: hash.slice(0, SHORT_HASH_LENGTH) };
      }
      return { kind: isBot(parent) ? "bot" : "alarm", id: parent.id, name: nameOf(parent) };
    },
    derivedBotsOf(ruleId) {
      const hash = hashById.get(ruleId);
      if (!hash) return [];
      return (childrenByHash.get(hash) ?? []).filter((child) => child.id !== ruleId);
    },
  };
}
