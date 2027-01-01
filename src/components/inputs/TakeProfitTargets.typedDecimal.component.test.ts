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
 * BUG-1071 — the typed percent must survive the redistribution over the other
 * targets, which rewrites the store on every key.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import TakeProfitTargets from "./TakeProfitTargets.svelte";
import { guardNumberFields } from "../../utils/inputUtils";
import { tradeState, INITIAL_TRADE_STATE } from "../../stores/trade.svelte";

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
    node.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  }
}

beforeEach(() => {
  tradeState.set({
    ...INITIAL_TRADE_STATE,
    targets: [
      { price: null, percent: "50", isLocked: false },
      { price: null, percent: "50", isLocked: false },
    ],
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  removeGuard = guardNumberFields(document, () => {});
  component = mount(TakeProfitTargets, {
    target: host,
    props: {
      get targets() {
        return tradeState.targets;
      },
      set targets(value) {
        tradeState.targets = value;
      },
    },
  }) as never;
  flushSync();
});

afterEach(() => {
  if (component) unmount(component);
  component = undefined;
  removeGuard();
  host.remove();
});

const percent = (i: number) => host.querySelector(`#tp-percent-${i}`) as HTMLInputElement;

describe("BUG-1071 — a typed percent with two targets", () => {
  it.each([
    ["10,5", "10.5", "89.5"],
    ["33,33", "33.33", "66.67"],
  ])("keeps %j and hands the rest to the other target", (typed, kept, rest) => {
    percent(0).setSelectionRange(0, percent(0).value.length);
    typeKeys(percent(0), typed);

    expect(percent(0).value).toBe(kept);
    expect(percent(1).value).toBe(rest);
    expect(tradeState.targets.map((t) => t.percent)).toEqual([kept, rest]);
  });
});
