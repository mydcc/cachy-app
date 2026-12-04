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
 * FEAT-0820 — the translation key for a refused grid action.
 *
 * The runtime answers with machine codes (`slot-conflict:…`, `invalid-state:…`)
 * and the wrappers with `internal-error`. Showing those raw tells the trader
 * nothing and hides the cause, so each one maps to a sentence. Anything not
 * listed falls back to one generic sentence; the code itself stays in the log.
 */
import type { TranslationKey } from "../../locales/schema";
export function gridRefusalKey(reason: string): TranslationKey {
  if (reason === "grid-not-found") return "botsList.grid.refusal.notFound";
  if (reason === "grid-changed") return "botsList.grid.refusal.changed";
  if (reason === "insufficient-balance") return "botsList.grid.refusal.balance";
  if (reason === "paper-trading-off") return "botsList.grid.refusal.paperOff";
  if (reason.startsWith("slot-conflict:")) return "botsList.grid.refusal.slotConflict";
  if (reason.startsWith("invalid-state:")) return "botsList.grid.refusal.state";
  if (reason === "internal-error") return "botsList.grid.refusal.internal";
  if (reason === "range-anchor-unavailable") return "botsList.grid.refusal.rangeAnchor";
  if (reason === "price-unavailable") return "botsList.grid.refusal.priceUnavailable";
  if (reason === "liquidation-before-stop") return "botsList.grid.refusal.liquidationBeforeStop";
  if (reason === "leverage-above-limit") return "botsList.grid.refusal.leverageAboveLimit";
  if (reason === "leverage-required") return "botsList.grid.refusal.leverageRequired";
  if (reason.startsWith("liquidation-unconfirmed:")) return "botsList.grid.refusal.liquidationUnconfirmed";
  return "botsList.grid.refusal.generic";
}

/**
 * FEAT-0874 — the risks a `liquidation-unconfirmed:<risks>` refusal names, as
 * the keys that explain each; `null` for any other reason. The trader may
 * accept them by name and start anyway.
 */
export function liquidationRiskKeys(reason: string): TranslationKey[] | null {
  const prefix = "liquidation-unconfirmed:";
  if (!reason.startsWith(prefix)) return null;
  return reason
    .slice(prefix.length)
    .split(",")
    .map((risk) =>
      risk === "no-price-stop"
        ? "settings.automation.grid.liquidationRiskNoPriceStop"
        : "settings.automation.grid.liquidationRiskTiersUnknown",
    );
}
