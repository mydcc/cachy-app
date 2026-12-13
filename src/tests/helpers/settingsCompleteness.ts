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
 * tab without a `data-setting-id` around it is silently unsearchable, and both
 * existing tests stay green.
 *
 * The rule is the one the feature states: every control sits inside an indexed
 * `[data-setting-id]` block. A control that is deliberately not a setting
 * ("add provider", a sub-tab pill, a test button belonging to one card) is an
 * exception with a reason, listed next to the view that renders it — never a
 * silent pass.
 */

import { expect } from "vitest";

export interface ControlException {
  /**
   * CSS selector, matched against the control itself or an ancestor below the
   * view root. Keep it narrow: `button[data-action="add-provider"]` pins one
   * control, `button` would switch the rule off.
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

/**
 * Every control in `root` that is neither inside an indexed block nor covered
 * by an exception, as readable descriptors. Empty means the view is complete.
 */
export function unindexedControls(
  root: HTMLElement,
  exceptions: ControlException[] = [],
): string[] {
  const offenders: string[] = [];
  for (const control of root.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)) {
    if (control.closest("[data-setting-id]")) continue;
    const excepted = exceptions.some(
      (exception) =>
        control.matches(exception.selector) || control.closest(exception.selector) !== null,
    );
    if (excepted) continue;
    offenders.push(describeElement(control));
  }
  return offenders;
}

/**
 * Fails when the view has a control without an index anchor. The message names
 * the view and every offender, so the fix (a marker plus an index entry, or a
 * justified exception) is visible from the failure alone.
 */
export function expectEveryControlIndexed(
  root: HTMLElement,
  view: string,
  exceptions: ControlException[] = [],
): void {
  const offenders = unindexedControls(root, exceptions);
  expect(offenders, `controls without an index anchor in ${view}:\n${offenders.join("\n")}`).toEqual(
    [],
  );
}
