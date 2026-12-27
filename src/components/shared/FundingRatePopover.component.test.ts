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
import { fundingRateService, type FundingRateHistoryData } from "../../services/fundingRateService.svelte";
import { i18nReady, setLocale } from "../../locales/i18n";

const rate = new Decimal("0.00007684");
const history = (over: Partial<FundingRateHistoryData> = {}): FundingRateHistoryData => ({
  items: [1, 2].map((fundingTime) => ({ fundingRate: rate, fundingTime })),
  avg7d: rate,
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

  const open = (data: FundingRateHistoryData) => {
    fundingRateService.historyState = { SOLUSDT: data };
    component = mount(FundingRatePopover, { target: host, props: { symbol: "SOLUSDT", currentFundingRate: rate } });
    host.querySelector(".funding-popover-container")!.dispatchEvent(new MouseEvent("mouseenter"));
    flushSync();
    return host.querySelector('[role="tooltip"]')!.textContent!;
  };

  beforeEach(async () => {
    await i18nReady;
    setLocale("en");
    vi.spyOn(fundingRateService, "fetchHistory").mockResolvedValue(history());
    host = document.body.appendChild(document.createElement("div"));
  });
  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    host.remove();
    fundingRateService.historyState = {};
    setLocale("en");
    vi.restoreAllMocks();
  });

  it("shows the average on the scale of the current rate", () => {
    const text = open(history());
    expect(text.match(/0\.0077%/g)).toHaveLength(2);
    expect(text).toContain("7D Average");
    expect(text).toContain("7d ago");
  });

  it("names the days it covers where they are fewer than 7", () => {
    const text = open(history({ coveredDays: 2.5 }));
    expect(text).toContain("2.5D Average");
    expect(text).toContain("2.5d ago");
  });

  it("shows no average without a settlement", () => {
    const text = open(history({ items: [], avg7d: null, coveredDays: 0 }));
    expect(text.match(/%/g)).toHaveLength(1);
    expect(text).not.toContain("Average");
  });
});
