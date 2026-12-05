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
import { leaveGridAccount, removeGridAccount } from "../../services/alertEngine/gridBookBus";
import { logger } from "../../services/logger";
import { toastService } from "../../services/toastService.svelte";

let leaving = $state(false);

/** Controls that switch or remove an account are disabled while one is being left. */
export const accountLeave = {
  get busy() {
    return leaving;
  },
};

/**
 * Every UI action that leaves the executing account goes through here
 * (ADR-0031 decision 12): live openings are withdrawn first, and what could
 * not be withdrawn is said. Answers whether `change` ran.
 */
export async function leaveLiveAccount(change: () => void): Promise<boolean> {
  if (leaving) return false;
  leaving = true;
  try {
    const { failed, refused } = await leaveGridAccount(change);
    if (refused) {
      toastService.error(get(_)("botsList.grid.leaveElsewhere"));
      return false;
    }
    if (failed > 0) {
      toastService.error(get(_)("botsList.grid.leaveCancelFailed", { values: { count: failed } }));
    }
    return true;
  } catch (e) {
    logger.error("alerts", "[LiveGrid] The account could not be left", e);
    toastService.error(get(_)("botsList.grid.leaveFailed"));
    return false;
  } finally {
    leaving = false;
  }
}

/** Removing an account destroys its keys: refused while a live grid runs on it. */
export async function removeLiveAccount(accountId: string, remove: () => void): Promise<void> {
  try {
    if (!(await removeGridAccount(accountId, remove))) {
      toastService.error(get(_)("botsList.grid.removeHeld"));
    }
  } catch (e) {
    logger.error("alerts", "[LiveGrid] The account could not be removed", e);
    toastService.error(get(_)("botsList.grid.leaveFailed"));
  }
}
