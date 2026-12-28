/*
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

/** Size and timing of the order details panel. The one place to change them. */
export const ORDER_POPOVER = {
  width: 320,
  /** Assumed for placement; a taller panel scrolls inside the viewport. */
  height: 400,
  edgePadding: 10,
  /** How long the pointer may be away before an unpinned panel closes. */
  closeDelayMs: 200,
} as const;
