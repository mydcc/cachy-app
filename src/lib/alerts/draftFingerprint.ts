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
 * FEAT-0844 — what a draft *says*, independent of which document it is.
 *
 * The Trade section may only promote the stored alert when the draft on
 * screen is that alert: promotion reads the store, not the form, so an
 * unsaved edit would silently not reach the bot. Two drafts with the same
 * fingerprint describe the same alert.
 *
 * Compared raw against raw, never against the stored copy: the core
 * canonicalises a document when it is armed, so the stored rule and the draft
 * that produced it need not be byte-equal. The store records the draft's own
 * fingerprint at the moment it matched the store (loaded, or just armed).
 *
 * Left out: `id` and `provenance`, which a new draft's arm press replaces
 * (`continueAfterArm`) without changing what the rule says, and `enabled`,
 * which pressing Arm always sets. Keys are sorted because an edited draft
 * need not keep the stored copy's insertion order.
 */

import type { RuleDocument } from "../rules/types";

export function draftFingerprint(draft: RuleDocument): string {
  const said: Record<string, unknown> = { ...(draft as unknown as Record<string, unknown>) };
  delete said.id;
  delete said.provenance;
  delete said.enabled;
  return JSON.stringify(sortKeys(said));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}
