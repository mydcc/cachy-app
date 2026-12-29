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

/** The unresolved import rows (FEAT-1079) for the UI: follows every write, also other tabs'. */
import { CONSTANTS } from "../lib/constants";
import {
  addUnresolved,
  clearUnresolved,
  onUnresolvedChange,
  readUnresolved,
  removeUnresolved,
  unresolvedBlocksDay,
} from "../lib/importUnresolvedRows";

export { mayCloseOn, type CsvRowFacts as UnresolvedRow } from "../lib/importUnresolvedRows";

class ImportUnresolvedState {
  private version = $state(0);

  constructor() {
    onUnresolvedChange(() => this.version++);
    if (typeof window !== "undefined") {
      window.addEventListener("storage", (event) => {
        if (event.key === CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY || event.key === null) this.version++;
      });
    }
  }

  get list() {
    void this.version;
    return readUnresolved();
  }

  blocksDay = unresolvedBlocksDay;
  add = addUnresolved;
  remove = removeUnresolved;
  clear = clearUnresolved;
}

export const importUnresolved = new ImportUnresolvedState();
