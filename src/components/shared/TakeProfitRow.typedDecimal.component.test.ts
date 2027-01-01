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
 * BUG-1071 — a typed "10,5" must arrive as 10.5 in every TP field. The percent
 * field dropped the separator and held 105.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import TakeProfitRow from "./TakeProfitRow.svelte";
import { guardNumberFields } from "../../utils/inputUtils";
import { tradeState, INITIAL_TRADE_STATE } from "../../stores/trade.svelte";

vi.mock("../../services/app", () => ({
  app: { adjustTpPercentages: vi.fn() },
}));

let host: HTMLElement;
let component: ReturnType<typeof mount> | undefined;
let removeGuard: () => void;

/** What a browser does for one key: keydown, beforeinput, then the edit. */
function typeKeys(node: HTMLInputElement, keys: string) {
  for (const key of keys) {
    const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    node.dispatchEvent(down);
    if (down.defaultPrevented) continue;
    const before = new InputEvent("beforeinput", {
      data: key,
      inputType: "insertText",
      bubbles: true,
      cancelable: true,
    });
    node.dispatchEvent(before);
    if (before.defaultPrevented) continue;
    node.setRangeText(key, node.selectionStart ?? 0, node.selectionEnd ?? 0, "end");
    node.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    flushSync();
  }
}

beforeEach(() => {
  tradeState.set({
    ...INITIAL_TRADE_STATE,
    symbol: "BTCUSDT",
    targets: [{ price: null, percent: null, isLocked: false }],
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  removeGuard = guardNumberFields(document, () => {});
  component = mount(TakeProfitRow, {
    target: host,
    props: { index: 0, price: null, percent: null, isLocked: false },
  }) as never;
  flushSync();
});

afterEach(() => {
  if (component) unmount(component);
  component = undefined;
  removeGuard();
  host.remove();
});

const input = (id: string) => host.querySelector(id) as HTMLInputElement;

describe.each([
  ["#tp-price-0", "price"],
  ["#tp-percent-0", "percent"],
] as const)("BUG-1071 — %s", (id, key) => {
  it.each(["10,5", "10.5"])("reads a typed %j as 10.5", (typed) => {
    typeKeys(input(id), typed);

    expect(input(id).value).toBe("10.5");
    expect(tradeState.targets[0][key]).toBe("10.5");
  });

  it("takes a new separator over a selected number that had one", () => {
    typeKeys(input(id), "10.5");
    input(id).setSelectionRange(0, 4);
    typeKeys(input(id), ",5");

    // BUG-1072 — the first digit brings the leading zero.
    expect(input(id).value).toBe("0.5");
  });
});
