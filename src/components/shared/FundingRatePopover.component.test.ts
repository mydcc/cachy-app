// @vitest-environment happy-dom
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import FundingRatePopover from "./FundingRatePopover.svelte";
import { get } from "svelte/store";
import { locale as svelteLocale } from "svelte-i18n";
import { fundingRateService, type FundingRateHistoryData } from "../../services/fundingRateService.svelte";
import { _, i18nReady, setLocale, updateEffectiveLocale } from "../../locales/i18n";

const rate = new Decimal("0.00007684");
const average = new Decimal("0.00012345");
async function useLocale(value: "en" | "de") {
  setLocale(value);
  await updateEffectiveLocale(false);
  await vi.waitFor(() => expect(get(svelteLocale)).toBe(value));
}
const history = (over: Partial<FundingRateHistoryData> = {}): FundingRateHistoryData => ({
  items: [1, 2].map((fundingTime) => ({ fundingRate: rate, fundingTime })),
  avg7d: average,
  perDay: rate.times(3),
  coveredDays: 7,
  minRate: rate,
  maxRate: rate,
  fetchedAt: 0,
  isLoading: false,
  error: null,
  ...over,
});

describe("FundingRatePopover (BUG-1042)", () => {
  let host: HTMLElement;
  let component: ReturnType<typeof mount> | undefined;

  const open = (data: FundingRateHistoryData, props: { fundingInterval?: number } = {}) => {
    fundingRateService.historyState = { SOLUSDT: data };
    component = mount(FundingRatePopover, { target: host, props: { symbol: "SOLUSDT", currentFundingRate: rate, ...props } });
    host.querySelector(".funding-popover-container")!.dispatchEvent(new MouseEvent("mouseenter"));
    flushSync();
    return host.querySelector('[role="tooltip"]')!.textContent!;
  };

  beforeEach(async () => {
    await i18nReady;
    await useLocale("en");
    vi.spyOn(fundingRateService, "fetchHistory").mockResolvedValue(history());
    host = document.body.appendChild(document.createElement("div"));
  });
  afterEach(async () => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
    fundingRateService.historyState = {};
    await useLocale("en");
    vi.restoreAllMocks();
  });

  it("shows the average on the scale of the current rate", () => {
    const text = open(history());
    expect(text.match(/0\.0\d+%/g)).toEqual(["0.0077%", "0.0123%"]);
    expect(text).toContain("7D Average");
    expect(text).toContain("7d ago");
  });

  it("names the days it covers where they are fewer than 7", () => {
    const text = open(history({ coveredDays: 2.5 }));
    expect(text).toContain("2.5D Average");
    expect(text).toContain("2.5d ago");
  });

  it("writes English-format numbers in the German UI", async () => {
    await useLocale("de");
    const text = open(history({ coveredDays: 2.5 }));
    expect(text.match(/0\.0\d+%/g)).toEqual(["0.0077%", "0.0123%"]);
    expect(text).toContain("2.5T-Durchschnitt");
    expect(text).toContain("vor 2.5T");
  });

  it("tells assistive technology that it is open and what it says", () => {
    const text = open(history());
    const trigger = host.querySelector(".funding-popover-container")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(trigger.getAttribute("aria-describedby")!)!.textContent).toBe(text);
    trigger.dispatchEvent(new MouseEvent("mouseleave"));
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.hasAttribute("aria-describedby")).toBe(false);
  });

  it("shows no average without a settlement", () => {
    const text = open(history({ items: [], avg7d: null, coveredDays: 0 }));
    expect(text.match(/%/g)).toHaveLength(1);
    expect(text).not.toContain("Average");
  });

  it.each([
    ["en", 1, "the last day)", "(from only 1 day of rates)"],
    ["en", 0.1, "the last 0.1 days)", "(from only 0.1 days of rates)"],
    ["en", 7, "the last 7 days)", "(from only 7 days of rates)"],
    ["de", 1, "des letzten Tages)", "(aus nur 1 Tag)"],
    ["de", 0.1, "der letzten 0.1 Tage)", "(aus nur 0.1 Tagen)"],
    ["de", 2.5, "der letzten 2.5 Tage)", "(aus nur 2.5 Tagen)"],
  ] as const)("the texts of the estimate name the days: %s, %d", async (language, days, tooltip, hint) => {
    await useLocale(language);
    const t = get(_);
    expect(t("dashboard.tradeSetupInputs.holdingCost24hTooltip", { values: { days } })).toContain(tooltip);
    expect(t("dashboard.tradeSetupInputs.holdingCost24hShortHistory", { values: { days } })).toBe(hint);
  });

  it("does not claim an interval that is not known", () => {
    expect(open(history())).toContain("Interval: -");
    unmount(component!);
    expect(open(history(), { fundingInterval: 4 })).toContain("Interval: 4h");
  });
});
