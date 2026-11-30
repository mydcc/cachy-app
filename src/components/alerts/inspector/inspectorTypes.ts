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

/** FEAT-0843 — shared shapes of the rule inspector's building blocks. */

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
  /** Shown on hover; the label stays the accessible name. */
  title?: string;
}

/**
 * Which rules a section's settings act on (FEAT-0842).
 *
 * `shared` — an alarm and a bot alike; `bot` — only once the rule trades.
 * The chip is the inspector's answer to "does this change my alarm?".
 */
export type SectionScope = "shared" | "bot";
