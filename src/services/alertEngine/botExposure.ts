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
 * The bots that still hold something in the paper book: a position, or any
 * order of their own. Such a bot has runtime exposure — its exits manage it —
 * so deleting it is refused (desk) and editing its signal writes a derived
 * version instead (FEAT-0846).
 */

interface BookEntry {
  origin?: string;
  botId?: string;
}

export interface BotBook {
  positions: readonly BookEntry[];
  orders: readonly BookEntry[];
}

export function botExposureIds(book: BotBook): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const entry of [...book.positions, ...book.orders]) {
    if (entry.origin === "bot" && entry.botId) ids.add(entry.botId);
  }
  return ids;
}
