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
 * FEAT-0879 — every refusal of a live grid's start, arming or resume names
 * its own sentence in both languages, never the generic one.
 */

import { describe, expect, it } from "vitest";

import de from "../../locales/locales/de.json";
import en from "../../locales/locales/en.json";
import { gridRefusalKey, gridTrendHintKey } from "./gridRefusalKey";
import source from "./gridRefusalKey.ts?raw";

function lookup(bundle: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>(
    (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
    bundle,
  );
}

const LIVE_REASONS: Record<string, string> = {
  "live-runtime-missing": "botsList.grid.refusal.liveRuntimeMissing",
  account_unavailable: "botsList.grid.refusal.accountUnavailable",
  "live-venue-unsupported": "botsList.grid.refusal.liveVenueUnsupported",
  "live-open-on-start-unsupported": "botsList.grid.refusal.liveOpenOnStartUnsupported",
  "live-confirmation-per-order": "botsList.grid.refusal.liveConfirmationPerOrder",
  "position-mismatch": "botsList.grid.refusal.positionMismatch",
  "grid-below-min-quantity": "botsList.grid.refusal.gridBelowMinQuantity",
  "min-quantity-unknown": "botsList.grid.refusal.minQuantityUnknown",
  "symbol-steps-unknown": "botsList.grid.refusal.symbolStepsUnknown",
  "live-venue-settings-unknown": "botsList.grid.refusal.liveVenueSettingsUnknown",
  "live-margin-not-isolated": "botsList.grid.refusal.liveMarginNotIsolated",
  "live-leverage-mismatch": "botsList.grid.refusal.liveLeverageMismatch",
  "live-hedge-mode-required": "botsList.grid.refusal.liveHedgeModeRequired",
  "live-not-ready:live-grids-off": "botsList.grid.refusal.liveGridsOff",
  "live-not-ready:limit-unset:maxLeverage": "botsList.grid.refusal.liveLimitUnset.maxLeverage",
  "live-not-ready:limit-unset:maxDailyLossUsdt": "botsList.grid.refusal.liveLimitUnset.maxDailyLossUsdt",
  "live-not-ready:limit-unset:autoEngageDailyLossUsdt":
    "botsList.grid.refusal.liveLimitUnset.autoEngageDailyLossUsdt",
  "live-not-ready:limit-unset:maxLiveGridBudgetUsdt":
    "botsList.grid.refusal.liveLimitUnset.maxLiveGridBudgetUsdt",
  "live-not-ready:limit-unset:maxLiveGridsTotalBudgetUsdt":
    "botsList.grid.refusal.liveLimitUnset.maxLiveGridsTotalBudgetUsdt",
  "live-not-ready:limit-unset:something-new": "botsList.grid.refusal.liveLimitUnset.other",
  "live-not-ready:budget-above-grid-limit": "botsList.grid.refusal.liveBudgetAboveLimit",
  "live-not-ready:budget-above-total-limit": "botsList.grid.refusal.liveBudgetAboveLimit",
  "live-not-ready:leverage-above-limit": "botsList.grid.refusal.liveLeverageAboveLimit",
  // Stage 3b: a stop whose cancels the venue refused closes nothing.
  "cancel-failed": "botsList.grid.refusal.cancelFailed",
  // A slot the trader holds by hand is not "another bot", and a book the
  // venue has not answered for says nothing about who holds the slot.
  "slot-conflict:manual-position": "botsList.grid.refusal.slotConflictManualPosition",
  "slot-conflict:manual-order": "botsList.grid.refusal.slotConflictManualOrder",
  "slot-conflict:unreadable": "botsList.grid.refusal.slotConflictUnreadable",
  "slot-conflict:other-grid": "botsList.grid.refusal.slotConflict",
  "slot-conflict:bot-position": "botsList.grid.refusal.slotConflict",
};

describe("gridRefusalKey — live grid refusals (FEAT-0879)", () => {
  it.each(["state-unreadable", "start-failed"])("sends %s to the log sentence, not the generic one", (reason) => {
    expect(gridRefusalKey(reason)).toBe("botsList.grid.refusal.internal");
  });

  it("lists every live reason the mapping switches on", () => {
    const cases = [...source.matchAll(/case "([^"]+)":/g)].map((m) => m[1]);
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.filter((reason) => !(reason in LIVE_REASONS))).toEqual([]);
  });

  it.each(Object.entries(LIVE_REASONS))("names %s in both languages", (reason, key) => {
    expect(gridRefusalKey(reason)).toBe(key);
    expect(lookup(en, key), `en: ${key}`).toEqual(expect.any(String));
    expect(lookup(de, key), `de: ${key}`).toEqual(expect.any(String));
  });
});

describe("BUG-0889 — a grid with an unreadable fill", () => {
  it("names the cause and the way out", () => {
    expect(gridRefusalKey("fills-unreadable")).toBe("botsList.grid.refusal.fillsUnreadable");
  });
});

describe("BUG-0910 — a live grid's failure never reads as the paper book", () => {
  it.each([
    ["paper-trading-off", "botsList.grid.refusal.liveNotExecuting"],
    ["book-unreadable", "botsList.grid.refusal.liveBookUnreadable"],
    ["close-refused", "botsList.grid.refusal.liveCloseIncomplete"],
    ["position-remaining", "botsList.grid.refusal.liveCloseIncomplete"],
  ])("%s", (reason, key) => {
    expect(gridRefusalKey(reason, true)).toBe(key);
  });
});

describe("gridTrendHintKey (BUG-0911)", () => {
  it.each([
    ["no filter", false, { lastTrendFilter: false }, "active", null],
    ["blocked", true, { lastTrendFilter: false }, "paused", "botsList.grid.trendBlocked"],
    ["unread", true, { lastTrendFilter: true, trendUnread: true }, "active", "botsList.grid.trendUnread"],
    ["passing", true, { lastTrendFilter: true }, "active", null],
    ["closed", true, { lastTrendFilter: false }, "closed", null],
  ])("%s", (_name, hasFilter, record, status, key) => {
    expect(gridTrendHintKey(hasFilter, record, status)).toBe(key);
  });
});

