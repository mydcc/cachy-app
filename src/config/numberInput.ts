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
 * BUG-1028 — how every number field reads keyboard and clipboard input. The one
 * place to change it; `guardNumberFields` in `utils/inputUtils.ts` applies it.
 * The behaviour follows the Bitunix order form.
 */
export const NUMBER_INPUT = {
  /** What a typed comma is written as. */
  typedCommaBecomes: ".",
  /** Single keys a number field takes; anything else typed is ignored. */
  typedKeys: /^[0-9.,]$/,
  /** Further keys for a field marked `data-signed`. */
  signKeys: /^[-−]$/,
  /** Shown when pasted or dropped text with a comma is refused. */
  pastedCommaMessage: "common.pastedCommaRefused",
} as const;
