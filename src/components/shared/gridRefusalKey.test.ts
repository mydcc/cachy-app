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
import { gridPlacementHints, gridRefusalKey, gridRefusalText, gridTrendHintKey } from "./gridRefusalKey";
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


/** As svelte-i18n: an unknown key comes back as it is, a missing value stays a placeholder. */
const translator =
  (bundle: unknown) =>
  (key: string, options?: { values?: Record<string, string> }): string => {
    const text = lookup(bundle, key);
    if (typeof text !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce((said, [name, value]) => said.replaceAll(`{${name}}`, value), text);
  };

describe("gridRefusalText (BUG-1034)", () => {
  const generic = [en.botsList.grid.refusal.generic, de.botsList.grid.refusal.generic];

  it.each([
    "order-unconfirmed",
    "reconcile-pending",
    "venue-stop-missing",
    "venue-position-reduced",
    "venue-exit-unexplained",
    "executing-account-changed",
    "exposure-remaining",
    "account-still-exists",
    "level-not-supported",
    "not-configured",
    "range-unresolved",
    "range-anchor-missing",
    "range-missing",
    "start-price-missing",
    "reconcile-validation-failed",
    "resume-validation-failed",
    "resume-failed",
    "start-order-refused",
    "reconcile-order-refused",
    "invalid-range",
    "levels-collapse",
    "slot-below-step",
    "invalid-input",
    "settings.automation.orderRefusedPositionOpen",
    "tradeErrors.positionNotFound",
  ])("names %s in both languages", (reason) => {
    for (const live of [true, false]) {
      const said = [en, de].map((bundle) => gridRefusalText(translator(bundle), { reason }, live));
      expect(said[0]).not.toBe(said[1]);
      for (const text of said) {
        expect(text).toContain(" ");
        expect(generic).not.toContain(text);
      }
    }
  });

  it.each([
    ["exposure-remaining", "exposureRemaining"],
    ["level-not-supported", "levelNotSupported"],
    ["invalid-range", "ladderInvalidRange"],
    ["levels-collapse", "ladderLevelsCollapse"],
    ["slot-below-step", "ladderSlotBelowStep"],
    ["invalid-input", "ladderInvalidInput"],
    ["settings.automation.orderRefusedPositionOpen", "positionAlreadyOpen"],
    ["tradeErrors.positionNotFound", "positionNotFound"],
  ])("gives %s its own sentence", (reason, key) => {
    expect(gridRefusalKey(reason)).toBe(`botsList.grid.refusal.${key}`);
  });

  it("names the field a refused rule's sentence asks for", () => {
    const refusal = { reason: "rules.refusal.invalidDecimal", values: { field: "range.upper" } };
    expect(gridRefusalText(translator(en), { reason: refusal.reason, refusal }, true)).toContain("range.upper");
  });

  const riskLimit = {
    reason: "orderGate.riskLimit",
    field: "maxPositionSize",
    values: { field: "maxPositionSize", limit: "100", actual: "250" },
  };

  it("says the gate's refusal with its values, not the raw message", () => {
    const said = gridRefusalText(translator(en), { reason: "Order refused: raw", refusal: riskLimit }, true);
    expect(said).toBe(
      `Order refused: ${en.orderGate.fields.maxPositionSize} exceeds the configured limit (limit 100, this order 250). The order was not sent.`,
    );
  });

  it("quotes the exchange for a live grid only", () => {
    const failure = { reason: "raw", refusal: { reason: "order-unconfirmed", detail: "Insufficient balance" } };
    expect(gridRefusalText(translator(en), failure, true)).toContain("“Insufficient balance”");
    expect(gridRefusalText(translator(en), failure)).toBe(en.botsList.grid.refusal.internal);
  });

  it.each([
    ["an unknown key", { reason: "rules.no.such.key" }],
    ["a missing value", { reason: "orderGate.riskLimit", values: { limit: "1" } }],
  ])("falls back to the generic sentence for %s", (_name, refusal) => {
    expect(gridRefusalText(translator(en), { reason: "raw", refusal }, true)).toBe(en.botsList.grid.refusal.generic);
  });
});

describe("gridPlacementHints (BUG-1034)", () => {
  const text = en.botsList.grid;
  const KILLED = { reason: "orderGate.killSwitch", field: "killSwitch", values: {} };
  const hints = (over: Partial<Parameters<typeof gridPlacementHints>[1]>) =>
    gridPlacementHints(translator(en), {
      status: "active",
      live: true,
      record: {},
      resting: 0,
      killSwitch: false,
      held: false,
      pending: false,
      ...over,
    });
  const stopMissing = { placementRefused: { reason: "venue-stop-missing" } };
  const failed = text.placementFailed.replace("{reason}", text.refusal.venueStopMissing);

  it.each<[string, Parameters<typeof hints>[0], string[]]>([
    ["nothing rests for no known reason", {}, [text.noOrdersUnexplained]],
    ["nothing rests on a paper grid", { live: false }, [text.noOrdersUnexplainedPaper]],
    ["the levels wait for the price", { record: { openingsWait: "price" } }, [text.waitsForPrice]],
    ["there is no price", { record: { openingsWait: "no-price" } }, [text.waitsNoPrice]],
    ["orders rest", { resting: 2, record: { openingsWait: "price" } }, []],
    ["another hint explains it", { held: true }, []],
    ["an action is under way", { pending: true }, []],
    ["the last placement failed", { record: stopMissing }, [failed]],
    ["a placement failed beside resting orders", { resting: 2, record: stopMissing }, [failed]],
    ["a placement failed on a paused grid", { status: "paused", record: stopMissing }, [failed]],
    ["the kill switch is on", { killSwitch: true, resting: 2 }, [text.killSwitchOn]],
    ["the kill switch refused and is on", { killSwitch: true, record: { placementRefused: KILLED } }, [text.killSwitchOn]],
    ["the kill switch refused and is released", { record: { placementRefused: KILLED } }, [text.killSwitchWasOn]],
    ["the kill switch is on beside another failure", { killSwitch: true, record: stopMissing }, [text.killSwitchOn, failed]],
    ["the grid is paused", { status: "paused", killSwitch: true, record: { placementRefused: KILLED } }, []],
    ["the grid is closed", { status: "closed", killSwitch: true, record: stopMissing }, []],
    ["the grid waits for its trigger", { status: "waiting", killSwitch: true }, []],
  ])("%s", (_name, over, expected) => {
    expect(hints(over)).toEqual(expected);
  });
});
