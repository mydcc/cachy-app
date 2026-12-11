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
  type LoadGridOutcome,
} from "../alertPanel.svelte";
import { uiState } from "../ui.svelte";
import { windowManager } from "../../lib/windows/WindowManager.svelte";

/**
 * Opens the alert composer with the seeded draft filled in.
 *
 * Arms nothing: the panel still shows the plain-language sentence and still
 * requires the trader to press its own arm button (ADR-0012 decision 5).
 */
export function openAlertPanelWith(seed: AlertPanelSeed): void {
  alertPanelState.seed(seed);
  // FEAT-0848: the composer takes the draft, so the desk's pane — if it was
  // showing one — unmounts instead of becoming a second writer.
  alertPanelState.takeComposerHost();
  uiState.toggleAlertsModal(true);
}

/**
 * `openAlertPanelWith` for an entry point that can be pressed over a draft the
 * trader is still editing: the discard question comes first (BUG-0935).
 *
 * Pass a builder when the seed depends on the market: the question can stay up
 * long enough for the price to move.
 */
export async function startNewInComposer(
  seed: AlertPanelSeed | (() => AlertPanelSeed),
): Promise<"started" | "kept"> {
  if (wouldLoseDraft() && !(await alertPanelState.confirmDiscard())) return "kept";
  openAlertPanelWith(typeof seed === "function" ? seed() : seed);
  return "started";
}

/**
 * FEAT-0848 — show a stored rule in the desk's inspector instead of the
 * composer.
 *
 * The desk is the other host of the same `AlertPanelView`, so this loads the
 * draft exactly as `loadForEdit` does and then hands the host over. The
 * composer window is closed when it was open: it would otherwise display the
 * draft the desk just loaded, which is the two-writers shape this item exists
 * to rule out.
 */
export async function showAlertInDesk(
  ruleId: string,
): Promise<LoadForEditOutcome | "kept"> {
  // Pressing the row that is already open must not reload over its edits.
  if (isOpenWithEdits(ruleId)) return "loaded";
  if (wouldLoseDraft() && !(await alertPanelState.confirmDiscard())) return "kept";
  const outcome = alertPanelState.loadForEdit(ruleId);
  if (outcome !== "loaded") return outcome;
  alertPanelState.takeDeskHost();
  dismissComposerWindow();
  return outcome;
}

/** FEAT-0848 — the grid counterpart of `showAlertInDesk`. */
export async function showGridInDesk(
  gridId: string,
): Promise<LoadGridOutcome | "kept"> {
  if (isOpenWithEdits(gridId)) return "loaded";
  if (wouldLoseDraft() && !(await alertPanelState.confirmDiscard())) return "kept";
  const outcome = alertPanelState.loadGridForEdit(gridId);
  if (outcome !== "loaded") return outcome;
  alertPanelState.takeDeskHost();
  dismissComposerWindow();
  return outcome;
}

/**
 * FEAT-0842 — open a blank draft in the desk's inspector.
 *
 * This replaced the desk's own bot create form: a bot is a signal with a
 * trade layer, so it starts where every signal starts and is made on ③.
 */
export async function startNewInDesk(symbol: string): Promise<"started" | "kept"> {
  if (wouldLoseDraft() && !(await alertPanelState.confirmDiscard())) return "kept";
  alertPanelState.startSignal(symbol);
  alertPanelState.takeDeskHost();
  dismissComposerWindow();
  return "started";
}

/**
 * FEAT-0853 — open an empty grid in the desk's inspector, on `symbol`.
 *
 * The grid counterpart of `startNewInDesk`: the desk keeps no grid form of its
 * own, and an unsaved draft is replaced only after the discard question.
 */
export async function startGridInDesk(symbol: string): Promise<"started" | "kept"> {
  if (wouldLoseDraft() && !(await alertPanelState.confirmDiscard())) return "kept";
  alertPanelState.startGrid(symbol);
  alertPanelState.takeDeskHost();
  alertPanelState.requestDeskFocus();
  dismissComposerWindow();
  return "started";
}

function isOpenWithEdits(id: string): boolean {
  return (
    alertPanelState.host === "desk" &&
    alertPanelState.openId === id &&
    alertPanelState.hasUnsavedDraft
  );
}

/** Only a draft somebody can see counts: a closed composer's is dropped anyway. */
function wouldLoseDraft(): boolean {
  const visible =
    alertPanelState.host === "desk" ||
    windowManager.windows.some((w) => w.windowType === "alertpanel");
  return visible && alertPanelState.hasUnsavedDraft;
}

/**
 * Closes the composer window when it is open. `AlertPanelWindow.destroy()`
 * fires the layout's `onClose`, so the modal flag and the component follow —
 * one close path, the same one the window's own X uses.
 */
function dismissComposerWindow(): void {
  const composer = windowManager.windows.find(
    (candidate) => candidate.windowType === "alertpanel",
  );
  if (composer) windowManager.close(composer.id);
}
