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

import { get } from "svelte/store";

import { _ } from "../../locales/i18n";
import { leaveGridAccount } from "../../services/alertEngine/gridBookBus";
import { toastService } from "../../services/toastService.svelte";

/**
 * Every UI action that leaves the executing account goes through here
 * (ADR-0031 decision 12): live openings are withdrawn first, and what could
 * not be withdrawn is said.
 */
export async function leaveLiveAccount(change: () => void): Promise<void> {
  const { failed } = await leaveGridAccount(change);
  if (failed > 0) {
    toastService.error(get(_)("botsList.grid.leaveCancelFailed", { values: { count: failed } }));
  }
}
