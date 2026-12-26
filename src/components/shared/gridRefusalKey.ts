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
import type { GridLiquidationRisk } from "../../lib/calculators/gridLiquidationGate";
export function gridRefusalKey(reason: string, live = false): TranslationKey {
  // BUG-0910: a live grid's failure is never about the paper book.
  if (live) {
    if (reason === "paper-trading-off") return "botsList.grid.refusal.liveNotExecuting";
    if (reason === "book-unreadable") return "botsList.grid.refusal.liveBookUnreadable";
    if (reason === "close-refused" || reason === "position-remaining") {
      return "botsList.grid.refusal.liveCloseIncomplete";
    }
  }
  if (reason === "stopless-close:unread") return "botsList.grid.refusal.stoplessUnread";
  if (reason === "stopless-close:gone") return "botsList.grid.refusal.stoplessGone";
  if (reason === "stopless-close:stop-rests") return "botsList.grid.refusal.stoplessStopRests";
  if (reason === "grid-not-found") return "botsList.grid.refusal.notFound";
  if (reason === "grid-changed") return "botsList.grid.refusal.changed";
  // A store that cannot be read says nothing about the grid; "the details are
  // in the log" is the honest sentence for both.
  if (reason === "state-unreadable" || reason === "start-failed") {
    return "botsList.grid.refusal.internal";
  }
  if (reason === "insufficient-balance") return "botsList.grid.refusal.balance";
  if (reason === "paper-trading-off") return "botsList.grid.refusal.paperOff";
  if (reason === "fills-unjournalled") return "botsList.grid.refusal.fillsUnjournalled";
  if (reason === "cancel-failed") return "botsList.grid.refusal.cancelFailed";
  if (reason === "leftover-cancel-failed") return "botsList.grid.refusal.leftoverCancelFailed";
  if (reason === "fills-unreadable") return "botsList.grid.refusal.fillsUnreadable";
  if (reason === "slot-conflict:manual-position") return "botsList.grid.refusal.slotConflictManualPosition";
  if (reason === "slot-conflict:manual-order") return "botsList.grid.refusal.slotConflictManualOrder";
  if (reason === "slot-conflict:unreadable") return "botsList.grid.refusal.slotConflictUnreadable";
  if (reason.startsWith("slot-conflict:")) return "botsList.grid.refusal.slotConflict";
  if (reason.startsWith("invalid-state:")) return "botsList.grid.refusal.state";
  if (reason === "internal-error") return "botsList.grid.refusal.internal";
  if (reason === "range-anchor-unavailable") return "botsList.grid.refusal.rangeAnchor";
  if (reason === "price-unavailable") return "botsList.grid.refusal.priceUnavailable";
  if (reason === "spacing-below-fee") return "botsList.grid.refusal.spacingBelowFee";
  if (reason === "liquidation-before-stop") return "botsList.grid.refusal.liquidationBeforeStop";
  if (reason === "leverage-above-limit") return "botsList.grid.refusal.leverageAboveLimit";
  if (reason === "leverage-required") return "botsList.grid.refusal.leverageRequired";
  if (reason === "botsList.grid.refusal.stalePlacement") return "botsList.grid.refusal.stalePlacement";
  if (reason.startsWith("liquidation-unconfirmed:")) return "botsList.grid.refusal.liquidationUnconfirmed";
  return liveGridRefusalKey(reason) ?? "botsList.grid.refusal.generic";
}

/** FEAT-0879 — the sentence for a live grid's refusal (ADR-0031), or `null`. */
function liveGridRefusalKey(reason: string): TranslationKey | null {
  switch (reason) {
    case "live-runtime-missing":
      return "botsList.grid.refusal.liveRuntimeMissing";
    case "account_unavailable":
      return "botsList.grid.refusal.accountUnavailable";
    case "live-venue-unsupported":
      return "botsList.grid.refusal.liveVenueUnsupported";
    case "live-open-on-start-unsupported":
      return "botsList.grid.refusal.liveOpenOnStartUnsupported";
    case "live-confirmation-per-order":
      return "botsList.grid.refusal.liveConfirmationPerOrder";
    case "position-mismatch":
      return "botsList.grid.refusal.positionMismatch";
    case "grid-below-min-quantity":
      return "botsList.grid.refusal.gridBelowMinQuantity";
    case "min-quantity-unknown":
      return "botsList.grid.refusal.minQuantityUnknown";
    case "symbol-steps-unknown":
      return "botsList.grid.refusal.symbolStepsUnknown";
    case "live-venue-settings-unknown":
      return "botsList.grid.refusal.liveVenueSettingsUnknown";
    case "live-margin-not-isolated":
      return "botsList.grid.refusal.liveMarginNotIsolated";
    case "live-leverage-mismatch":
      return "botsList.grid.refusal.liveLeverageMismatch";
    case "live-hedge-mode-required":
      return "botsList.grid.refusal.liveHedgeModeRequired";
    case "live-not-ready:live-grids-off":
      return "botsList.grid.refusal.liveGridsOff";
    case "live-not-ready:budget-above-grid-limit":
    case "live-not-ready:budget-above-total-limit":
      return "botsList.grid.refusal.liveBudgetAboveLimit";
    case "live-not-ready:leverage-above-limit":
      return "botsList.grid.refusal.liveLeverageAboveLimit";
  }
  if (reason.startsWith("live-not-ready:limit-unset:")) {
    const limit = reason.slice("live-not-ready:limit-unset:".length);
    const known: Record<string, string> = {
      maxLeverage: "maxLeverage",
      maxDailyLossUsdt: "maxDailyLossUsdt",
      autoEngageDailyLossUsdt: "autoEngageDailyLossUsdt",
      maxLiveGridBudgetUsdt: "maxLiveGridBudgetUsdt",
      maxLiveGridsTotalBudgetUsdt: "maxLiveGridsTotalBudgetUsdt",
    };
    const suffix = known[limit] ?? "other";
    return `botsList.grid.refusal.liveLimitUnset.${suffix}` as TranslationKey;
  }
  return null;
}

/**
 * FEAT-0874 — the risks a `liquidation-unconfirmed:<risks>` refusal names, as
 * the keys that explain each; `null` for any other reason. The trader may
 * accept them by name and start anyway.
 */
export function liquidationRiskKeys(reason: string): TranslationKey[] | null {
  return (
    liquidationRisks(reason)?.map((risk) =>
      risk === "no-price-stop"
        ? "settings.automation.grid.liquidationRiskNoPriceStop"
        : "settings.automation.grid.liquidationRiskTiersUnknown",
    ) ?? null
  );
}

/**
 * FEAT-0876 — the risks a `liquidation-unconfirmed:<risks>` refusal names;
 * `null` for any other reason. A confirmation sends exactly these back, so it
 * covers what the trader was shown and nothing that appeared since.
 */
export function liquidationRisks(reason: string): GridLiquidationRisk[] | null {
  const prefix = "liquidation-unconfirmed:";
  if (!reason.startsWith(prefix)) return null;
  return reason
    .slice(prefix.length)
    .split(",")
    .map((risk): GridLiquidationRisk => (risk === "no-price-stop" ? "no-price-stop" : "tiers-unknown"));
}

/**
 * FEAT-0876 — a refused start or resume the trader may still confirm: what it
 * named, and the action and state it was refused in. The offer stands only
 * while the grid is still in that state.
 */
export interface GridRiskOffer<Status extends string = string> {
  keys: TranslationKey[];
  risks: GridLiquidationRisk[];
  action: "start" | "resume";
  status: Status;
}

/** FEAT-0876 — the offer a refusal makes, or `null` when it names no risk to accept. */
export function gridRiskOffer<Status extends string>(
  reason: string,
  action: "start" | "resume",
  status: Status,
): GridRiskOffer<Status> | null {
  const risks = liquidationRisks(reason);
  const keys = liquidationRiskKeys(reason);
  if (risks === null || keys === null) return null;
  return { keys, risks, action, status };
}

/** BUG-0911 — why a grid's trend filter holds back new entries, if it does. */
export function gridTrendHintKey(
  hasFilter: boolean,
  record: { lastTrendFilter?: boolean | null; trendUnread?: boolean } | undefined,
  status: string,
): TranslationKey | null {
  if (!hasFilter || (status !== "active" && status !== "paused")) return null;
  if (status === "active" && record?.trendUnread === true) return "botsList.grid.trendUnread";
  return record?.lastTrendFilter === false ? "botsList.grid.trendBlocked" : null;
}
