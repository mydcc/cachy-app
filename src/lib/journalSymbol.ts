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

import { symbolKey } from "./symbolInputs";

/**
 * How the journal writes a symbol: a USDT or USDC perpetual with ".P"
 * (FEAT-1077). Display only — storage, sync and the venue keep the bare pair,
 * so never feed the result back into any of them.
 */
export function journalSymbol(symbol: string | null | undefined): string {
  if (!symbol) return "";
  // symbolKey knows the ":USDT" settle suffix only.
  const key = symbolKey(symbol.replace(/:USDC$/i, ""));
  // The quote has to be in the text: "BTC" is not turned into a contract.
  return /USD[TC]/i.test(symbol) && /^[A-Z0-9]+USD[TC]$/.test(key)
    ? `${key}.P`
    : symbol;
}
