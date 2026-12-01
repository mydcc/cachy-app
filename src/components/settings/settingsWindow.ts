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
 * FEAT-0848 — opens the settings window, from outside the store that asks for
 * it.
 *
 * The opener used to live in `stores/ui.svelte.ts`, whose `import()` of
 * `SettingsContent.svelte` pulled the whole settings component tree into the
 * alert/store dependency component the import-graph ratchet freezes (43
 * modules, `arch-baseline-guard`). The store now calls a registered function
 * instead, and this module — imported by the layout, which nothing else
 * imports — is where the window is actually made.
 *
 * The component stays a dynamic import: the settings tree must not ride into
 * the initial bundle.
 */

import { get } from "svelte/store";
import { _ } from "../../locales/i18n";
import { windowManager } from "../../lib/windows/WindowManager.svelte";
import { ModalWindow } from "../../lib/windows/implementations/ModalWindow.svelte";

export async function openSettingsWindow(): Promise<void> {
  const { default: SettingsContent } = await import("./SettingsContent.svelte");
  windowManager.toggle("settings", () => {
    return new ModalWindow(SettingsContent, get(_)("settings.title"), {
      id: "settings",
      windowType: "settings",
      width: 1024,
      height: 720,
    });
  });
}
