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
 * FEAT-0022 step 5 — the direction the marker tests cannot see.
 *
 * Those tests prove that every index entry has a block and every block has an
 * entry. They say nothing about a control that has neither: a field added to a
 * tab without a `data-setting-id` around it is silently unsearchable, and the
 * marker tests stay green.
 *
 * The rule: every control sits inside an indexed `[data-setting-id]` block. A
 * block may be a single field or a card/section that owns several controls —
 * that is the feature's granularity model (an indicator's parameters belong to
 * the indicator, a confirmation row's columns belong to the row). A control
 * that is deliberately not a setting ("add provider", a sub-tab pill, a test
 * button belonging to one card) is an exception with a reason, listed next to
 * the view that renders it.
 */

import { expect } from "vitest";

export interface ControlException {
  /**
   * CSS selector. A selector naming one control excepts that control; a
   * selector naming a wrapper excepts its subtree, which only fits a block the
   * feature deliberately does not index (a gated panel). Keep it narrow.
   */
  selector: string;
  /** Why this control is not a setting and carries no index entry. */
  reason: string;
}

/** What counts as a control. Hidden inputs are not, and are skipped. */
const CONTROL_SELECTOR = [
  "input:not([type='hidden'])",
  "select",
  "textarea",
  "button",
  "summary",
  "[role='button']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='slider']",
  "[contenteditable='true']",
].join(", ");

function describeElement(el: Element): string {
  const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  const attrs = ["type", "id", "name", "aria-label", "title"]
    .map((name) => {
      const value = el.getAttribute(name);
      return value ? `${name}="${value}"` : null;
    })
    .filter((part): part is string => part !== null)
    .join(" ");
  return `<${el.tagName.toLowerCase()}${attrs ? ` ${attrs}` : ""}>${text ? ` ${text}` : ""}`;
}

/** Every control in the view, including the root when the root is one. */
function controlsIn(root: ParentNode): Element[] {
  const found = [...root.querySelectorAll<Element>(CONTROL_SELECTOR)];
  if (root instanceof Element && root.matches(CONTROL_SELECTOR)) found.unshift(root);
  return found;
}

function isExcepted(
  control: Element,
  root: ParentNode,
  exceptions: ControlException[],
): boolean {
  return exceptions.some((exception) => {
    if (control.matches(exception.selector)) return true;
    const ancestor = control.closest(exception.selector);
    if (!ancestor) return false;
    // A wrapper only excepts inside this view; `closest` itself walks up to
    // the document, where a stray match (`body`, the test host) would be an
    // escape for everything.
    const container = root as unknown as Node;
    return typeof container.contains === "function" && container.contains(ancestor);
  });
}

/**
 * Every control in `root` that is neither inside an indexed block nor covered
 * by an exception, as readable descriptors. Empty means the view is complete.
 */
export function unindexedControls(
  root: ParentNode,
  exceptions: ControlException[] = [],
): string[] {
  return controlsIn(root)
    .filter((control) => !control.closest("[data-setting-id]"))
    .filter((control) => !isExcepted(control, root, exceptions))
    .map(describeElement);
}

/**
 * Fails when the view has a control without an index anchor, and also when the
 * view rendered no control at all — an empty scan would otherwise pass without
 * checking anything. The message names the view and every offender, so the fix
 * (a marker plus an index entry, or a justified exception) is visible from the
 * failure alone.
 */
export function expectEveryControlIndexed(
  root: ParentNode,
  view: string,
  exceptions: ControlException[] = [],
): void {
  expect(
    controlsIn(root).length,
    `no controls rendered in ${view}: the completeness guard would pass without checking anything`,
  ).toBeGreaterThan(0);
  const offenders = unindexedControls(root, exceptions);
  expect(offenders, `controls without an index anchor in ${view}:\n${offenders.join("\n")}`).toEqual(
    [],
  );
}
