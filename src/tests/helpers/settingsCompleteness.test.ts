// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * The completeness helper is the guard for every settings view, so it gets its
 * own fixture-level guard: a broken selector or a matching bug would otherwise
 * turn all five view tests green at once.
 */

import { describe, expect, it } from "vitest";
import {
  expectEveryControlIndexed,
  unindexedControls,
  type ControlException,
} from "./settingsCompleteness";

function view(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

describe("settings completeness helper", () => {
  it("passes a control inside an indexed block", () => {
    const root = view('<div data-setting-id="x"><input type="text" /></div>');
    expect(unindexedControls(root)).toEqual([]);
  });

  it("names a control without an anchor", () => {
    const root = view('<input type="text" id="loose" />');
    expect(unindexedControls(root)).toHaveLength(1);
    expect(unindexedControls(root)[0]).toContain('id="loose"');
  });

  it("covers buttons, summaries, role=button and contenteditable", () => {
    const root = view(
      '<button>x</button><details><summary>y</summary></details><div role="button">z</div><div contenteditable="true">w</div>',
    );
    expect(unindexedControls(root)).toHaveLength(4);
  });

  it("skips hidden inputs", () => {
    const root = view('<input type="hidden" name="token" />');
    expect(unindexedControls(root)).toEqual([]);
  });

  it("honours a single-control exception", () => {
    const root = view('<button id="reset">Reset</button>');
    const exceptions: ControlException[] = [{ selector: "#reset", reason: "test" }];
    expect(unindexedControls(root, exceptions)).toEqual([]);
  });

  it("honours a wrapper exception only inside the view", () => {
    const root = view('<div id="gated"><input type="text" /></div>');
    const exceptions: ControlException[] = [{ selector: "#gated", reason: "gated" }];
    expect(unindexedControls(root, exceptions)).toEqual([]);

    // A selector that only matches outside the view must not except anything.
    const inside = view('<div><input type="text" /></div>');
    expect(unindexedControls(inside, [{ selector: "body", reason: "host" }])).toHaveLength(1);
  });

  it("observes a control passed as the root itself", () => {
    const button = document.createElement("button");
    expect(unindexedControls(button)).toHaveLength(1);
  });

  it("fails a view that rendered no control", () => {
    const empty = view("<p>nothing</p>");
    expect(() => expectEveryControlIndexed(empty, "empty")).toThrowError(/no controls rendered/);
  });

  it("reports the view and the offending control", () => {
    const root = view('<input type="text" id="loose" />');
    expect(() => expectEveryControlIndexed(root, "trading/market")).toThrowError(
      /trading\/market[\s\S]*id="loose"/,
    );
  });
});
