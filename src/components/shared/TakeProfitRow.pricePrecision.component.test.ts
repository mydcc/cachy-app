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

/*
 * BUG-0953 — the TP input follows the symbol's price precision (the mask
 * refuses extra typed digits) and the spin controls move by one venue tick.
 * Both are wiring, so they need a mounted component.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import TakeProfitRow from "./TakeProfitRow.svelte";
import { tradeState, INITIAL_TRADE_STATE } from "../../stores/trade.svelte";
import { marketState, type TradingPairInfo } from "../../stores/market.svelte";
import { settingsState } from "../../stores/settings.svelte";

vi.mock("../../services/app", () => ({
  app: { adjustTpPercentages: vi.fn() },
}));

let host: HTMLElement;
let component: ReturnType<typeof mount> | undefined;

function meta(quotePrecision: number | undefined): TradingPairInfo {
  return {
    symbol: "BTCUSDT",
    venue: "bitunix",
    basePrecision: 4,
    quotePrecision,
  } as TradingPairInfo;
}

function mountRow() {
  component = mount(TakeProfitRow, {
    target: host,
    props: {
      index: 0,
      price: "51000.12",
      percent: "100",
      isLocked: false,
    },
  }) as never;
  flushSync();
}

const priceInput = () => host.querySelector("#tp-price-0") as HTMLInputElement;

function keydown(key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  priceInput().dispatchEvent(event);
  return event;
}

beforeEach(() => {
  marketState.reset();
  settingsState.apiProvider = "bitunix";
  tradeState.set({ ...INITIAL_TRADE_STATE, symbol: "BTCUSDT" });
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  if (component) unmount(component);
  component = undefined;
  host.remove();
  marketState.reset();
});

describe("BUG-0953 — TP price input follows the symbol precision", () => {
  it("refuses a digit past the venue's precision", () => {
    marketState.setSymbolMeta("BTCUSDT", meta(2));
    mountRow();

    priceInput().value = "51000.12";
    priceInput().setSelectionRange(8, 8);

    expect(keydown("3").defaultPrevented).toBe(true);
  });

  it("accepts that digit when the symbol has more precision", () => {
    marketState.setSymbolMeta("BTCUSDT", meta(5));
    mountRow();

    priceInput().value = "51000.1234";
    priceInput().setSelectionRange(10, 10);

    expect(keydown("5").defaultPrevented).toBe(false);
  });

  it("steps the spin control by one venue tick", () => {
    marketState.setSymbolMeta("BTCUSDT", meta(2));
    mountRow();

    const up = host.querySelector(".spin-btn.up") as HTMLElement;
    up.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    // A coarse 0.5 step would land on 51000.62, which the mask would refuse.
    expect(priceInput().value).toBe("51000.13");
  });
});
