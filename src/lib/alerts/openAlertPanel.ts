/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * FEAT-0395 — the one way an entry point outside the panel opens it.
 *
 * Seed first, then open. A caller that got that order the other way round
 * would have its draft blanked by the shell's own mount, and the failure would
 * look like "the chart sometimes forgets the price" rather than like an
 * ordering bug. One function, so there is one order and it is right.
 *
 * Class A throughout (ADR-0001): a draft rule is strategy and never leaves the
 * device — this only moves it between two stores in the same tab.
 */

import {
  alertPanelState,
  type AlertPanelSeed,
  type LoadForEditOutcome,
} from "../../stores/alertPanel.svelte";
import { tick } from "svelte";
import { uiState } from "../../stores/ui.svelte";
import { windowManager } from "../windows/WindowManager.svelte";
import { ENTRY_POINTS } from "../navigation/entry-points";
import { openEntry } from "../navigation/open-entry";

/**
 * Opens the alert composer with the seeded draft filled in.
 *
 * Arms nothing: the panel still shows the plain-language sentence and still
 * requires the trader to press its own arm button (ADR-0012 decision 5).
 */
export function openAlertPanelWith(seed: AlertPanelSeed): void {
  alertPanelState.seed(seed);
  uiState.toggleAlertsModal(true);
}

/**
 * FEAT-0843 — open a stored rule in the composer.
 *
 * The desk's list loads the rule and must then *show* it: before this, the
 * list loaded the draft into a composer that was usually closed, so "Edit"
 * changed nothing on screen. Load first, then open, for the reason
 * `openAlertPanelWith` gives; nothing opens when the load did not succeed, so
 * the caller's toast is the only thing that appears.
 */
export function openAlertPanelForEdit(ruleId: string): LoadForEditOutcome {
  const outcome = alertPanelState.loadForEdit(ruleId);
  if (outcome === "loaded") {
    uiState.toggleAlertsModal(true);
    surfaceOpenComposer();
  }
  return outcome;
}

/**
 * A composer that is already open takes the loaded draft in place, and the
 * visibility flag is already set: minimized or behind the desk, it would stay
 * out of sight and "Edit" would read as a dead click.
 */
function surfaceOpenComposer(): void {
  const composer = windowManager.windows.find(
    (candidate) => candidate.windowType === "alertpanel",
  );
  if (!composer) return;
  if (composer.isMinimized) composer.restore();
  windowManager.bringToFront(composer.id);
  void tick().then(() => document.getElementById("alert-inspector-body")?.focus());
}

/**
 * FEAT-0843 — open the Automation desk, where a bot is made from an alert.
 *
 * Through the rail's own entry, so the composer opens the desk exactly the
 * way the bell does (and clears its unread badge the same way) instead of
 * keeping a second opener that could drift from it.
 */
export function openAutomationDesk(): void {
  const entry = ENTRY_POINTS.find((candidate) => candidate.id === "alerts");
  if (!entry) throw new Error("the Automation desk has no registered entry point");
  openEntry(entry);
}
