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
import { ORDER_UNCONFIRMED, type GridPlacementRefusal } from "../../services/alertEngine/gridPlacementRefusal";
import { translateRefusal } from "../../services/orderGate";

/** BUG-1034 — why a pass placed nothing, or what the runtime could not do. */
const PLACEMENT_KEYS: Readonly<Record<string, TranslationKey>> = {
  "reconcile-pending": "botsList.grid.refusal.reconcilePending",
  "venue-stop-missing": "botsList.grid.refusal.venueStopMissing",
  "venue-position-reduced": "botsList.grid.refusal.venuePositionReduced",
  "venue-exit-unexplained": "botsList.grid.refusal.venueExitUnexplained",
  "executing-account-changed": "botsList.grid.refusal.accountChanged",
  "exposure-remaining": "botsList.grid.refusal.exposureRemaining",
  "account-still-exists": "botsList.grid.refusal.accountStillExists",
  "level-not-supported": "botsList.grid.refusal.levelNotSupported",
  "not-configured": "botsList.grid.refusal.notReady",
  "range-unresolved": "botsList.grid.refusal.rangeUnresolved",
  "range-anchor-missing": "botsList.grid.refusal.rangeUnresolved",
  "range-missing": "botsList.grid.refusal.rangeUnresolved",
  "start-price-missing": "botsList.grid.refusal.rangeUnresolved",
  "reconcile-validation-failed": "botsList.grid.refusal.invalidGrid",
  "resume-validation-failed": "botsList.grid.refusal.invalidGrid",
  "resume-failed": "botsList.grid.refusal.internal",
  "start-order-refused": "botsList.grid.refusal.internal",
  "invalid-range": "botsList.grid.refusal.ladderInvalidRange",
  "levels-collapse": "botsList.grid.refusal.ladderLevelsCollapse",
  "slot-below-step": "botsList.grid.refusal.ladderSlotBelowStep",
  "invalid-input": "botsList.grid.refusal.ladderInvalidInput",
  // The paper book's sentence names the position; a stored refusal has no name.
  "settings.automation.orderRefusedPositionOpen": "botsList.grid.refusal.positionAlreadyOpen",
  "tradeErrors.positionNotFound": "botsList.grid.refusal.positionNotFound",
  "reconcile-order-refused": "botsList.grid.refusal.internal",
};

export function gridRefusalKey(reason: string, live = false): TranslationKey {
  // BUG-0910: a live grid's failure is never about the paper book.
  if (live) {
    if (reason === "paper-trading-off") return "botsList.grid.refusal.liveNotExecuting";
    if (reason === "book-unreadable") return "botsList.grid.refusal.liveBookUnreadable";
    if (reason === "close-refused" || reason === "position-remaining") {
      return "botsList.grid.refusal.liveCloseIncomplete";
    }
    if (reason === ORDER_UNCONFIRMED) return "botsList.grid.refusal.orderUnconfirmed";
  }
  if (reason === ORDER_UNCONFIRMED) return "botsList.grid.refusal.internal";
  if (Object.hasOwn(PLACEMENT_KEYS, reason)) return PLACEMENT_KEYS[reason];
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

export type GridTranslate = (
  key: TranslationKey,
  options?: { values?: Record<string, string> },
) => string;

/** The order gate's key for a kill switch that is on. */
export const KILL_SWITCH_REFUSAL = "orderGate.killSwitch";

/**
 * BUG-1034 — the sentence for a refused grid action. An order the gate or the
 * exchange refused says so in their words, with the values they named; a
 * sentence that is missing, or misses a value, gives way to the generic one.
 */
export function gridRefusalText(
  t: GridTranslate,
  { reason, refusal }: { reason: string; refusal?: GridPlacementRefusal },
  live = false,
): string {
  if (live && refusal?.detail !== undefined) {
    return t("botsList.grid.refusal.orderUnconfirmedDetail", { values: { detail: refusal.detail } });
  }
  const code = refusal?.reason ?? reason;
  const key = gridRefusalKey(code, live);
  if (key !== "botsList.grid.refusal.generic" || !/^[a-zA-Z]\w*(\.\w+)+$/.test(code)) return t(key);
  const said = translateRefusal({ messageKey: code, values: refusal?.values ?? {} }, (name, options) =>
    t(name as TranslationKey, options),
  );
  return said === "" || said === code || /\{\w+\}/.test(said) ? t(key) : said;
}

/**
 * BUG-1034 — why a running grid places no order, in the order that matters.
 * `held` says that another hint on the row (trend filter, missing leverage)
 * already explains it; `pending` that an action on the grid is still under way.
 */
export function gridPlacementHints(
  t: GridTranslate,
  grid: {
    status: string;
    live: boolean;
    record: { placementRefused?: GridPlacementRefusal; openingsWait?: "price" | "no-price" } | undefined;
    resting: number;
    killSwitch: boolean;
    held: boolean;
    pending: boolean;
  },
): string[] {
  const active = grid.status === "active";
  if (!active && grid.status !== "paused") return [];
  const hints: string[] = [];
  const refused = grid.record?.placementRefused;
  const byKillSwitch = refused?.reason === KILL_SWITCH_REFUSAL;
  // It blocks openings only, and a paused grid opens nothing anyway.
  if (active && grid.killSwitch) hints.push(t("botsList.grid.killSwitchOn"));
  else if (active && byKillSwitch) hints.push(t("botsList.grid.killSwitchWasOn"));
  if (refused !== undefined && !byKillSwitch) {
    hints.push(
      t("botsList.grid.placementFailed", {
        values: { reason: gridRefusalText(t, { reason: refused.reason, refusal: refused }, grid.live) },
      }),
    );
  }
  if (hints.length > 0 || !active || grid.resting > 0 || grid.held || grid.pending) return hints;
  if (grid.record?.openingsWait === "price") return [t("botsList.grid.waitsForPrice")];
  if (grid.record?.openingsWait === "no-price") return [t("botsList.grid.waitsNoPrice")];
  return [t(grid.live ? "botsList.grid.noOrdersUnexplained" : "botsList.grid.noOrdersUnexplainedPaper")];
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
