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
 * The fee rates a live grid is calculated with. The runtime, the editor and the
 * backtest read them here (BUG-0916), so they cannot disagree.
 */

import { Decimal } from "decimal.js";
import { VENUE_DEFAULT_FEE_RATES } from "../lib/constants";
import type { FeeRole } from "../lib/fees/deriveFeeRates";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";

/** Percentages, as the venue and the Settings state them, to the fraction the runtime multiplies by. */
const PERCENT = 100;

/**
 * A rate as a fraction: the venue's own when it has told one, else the trader's
 * Settings rate, else the venue's documented default.
 */
export function liveFeeFraction(
  remotePercent: Decimal | undefined,
  settingsPercent: unknown,
  role: FeeRole = "taker",
): Decimal {
  if (remotePercent !== undefined && remotePercent.isFinite()) return remotePercent.div(PERCENT);
  try {
    const parsed = new Decimal(String(settingsPercent));
    if (parsed.isFinite()) return parsed.div(PERCENT);
  } catch {
    // Unparseable: the documented default below is the answer.
  }
  return new Decimal(VENUE_DEFAULT_FEE_RATES.bitunix[role]).div(PERCENT);
}

/** The live account's rate. Live grids run on Bitunix only. */
export function liveFeeRate(role: FeeRole): Decimal {
  const rates = settingsState.feeRates as Partial<Record<string, Partial<Record<FeeRole, unknown>>>>;
  const remote = role === "maker" ? tradeState.remoteMakerFee : tradeState.remoteTakerFee;
  return liveFeeFraction(remote, rates.bitunix?.[role], role);
}
