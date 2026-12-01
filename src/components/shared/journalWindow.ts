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

/**
 * Opens the journal window from outside the store that requests it.
 *
 * Keeping the `import("./JournalContent.svelte")` edge out of
 * `stores/ui.svelte.ts` breaks the last `stores -> components` uphill lazy
 * dependency so the journal component tree stays outside the import-graph
 * dependency cycle (`scripts/arch-cycles.mjs`). `+layout.svelte` registers
 * `openJournalWindow` once at module scope, mirroring `settingsWindow.ts`.
 *
 * The component stays a dynamic import so the journal tree does not ride into
 * the initial bundle.
 */

import { get } from "svelte/store";
import { _ } from "../../locales/i18n";
import { windowManager } from "../../lib/windows/WindowManager.svelte";
import { ModalWindow } from "../../lib/windows/implementations/ModalWindow.svelte";

export async function openJournalWindow(): Promise<void> {
  const { default: JournalContent } = await import("./JournalContent.svelte");
  // Never open larger than the viewport; the window is responsive and
  // will maximize below the mobile breakpoint, but between that and the
  // default 1200px a narrow laptop would otherwise clip the window.
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1200;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
  windowManager.toggle("journal", () => {
    return new ModalWindow(JournalContent, get(_)("journal.windowTitle"), {
      id: "journal",
      windowType: "journal",
      width: Math.min(1200, viewportWidth),
      height: Math.min(800, viewportHeight),
      allowFontSize: false,
      allowMinimize: true,
      allowMaximize: true,
    });
  });
}
