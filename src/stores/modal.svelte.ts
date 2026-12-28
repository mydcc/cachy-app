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

/*
 * Copyright (C) 2026 MYDCT
 */

import { browser } from "$app/env";
import { windowManager } from "../lib/windows/WindowManager.svelte";
import { DialogWindow } from "../lib/windows/implementations/DialogWindow.svelte";
import { SymbolPickerWindow } from "../lib/windows/implementations/SymbolPickerWindow.svelte";

class ModalManager {
  /**
   * Opens a promise dialog. `title` and `message` are **copy, not i18n keys**
   * (BUG-0761): the title is rendered as text and the message as sanitized
   * HTML, so `<br>` is allowed. Translating here would double-translate the
   * copy every caller already passes. The strings are frozen at open time —
   * a locale switch while the dialog is open does not re-render them.
   *
   * BUG-1023 — `message` may be a function instead. It is then re-run whenever
   * the state it reads changes, so a dialog that states facts about the book
   * keeps stating the current ones until it is answered. The sentence
   * about frozen strings holds for plain strings only.
   */
  show(
    title: string,
    message: string | (() => string),
    type: "alert" | "confirm" | "prompt" | "symbolPicker",
    defaultValue: string = "",
    extraClasses: string = "",
  ): Promise<boolean | string> {
    return new Promise((resolve) => {
      if (!browser) {
        console.warn("Modal cannot be shown in SSR environment.");
        resolve(false);
        return;
      }

      if (type === 'symbolPicker') {
          const win = new SymbolPickerWindow(resolve);
          windowManager.open(win);
      } else {
          // BUG-0422: never stack a second dialog. WindowManager dedupes by
          // id/type and drops the newcomer, so without this check the new
          // promise would hang forever with no window to answer it. A
          // duplicate confirm reads as a cancel.
          if (windowManager.windows.some((w) => w.windowType === "dialog")) {
              resolve(false);
              return;
          }
          let stopUpdates: (() => void) | undefined;
          const win = new DialogWindow(
              title,
              typeof message === "function" ? message() : message,
              type as 'alert' | 'confirm' | 'prompt',
              defaultValue,
              (value) => {
                  stopUpdates?.();
                  resolve(value);
              },
              extraClasses
          );
          windowManager.open(win);
          if (typeof message === "function") {
              stopUpdates = $effect.root(() => {
                  $effect(() => {
                      win.message = message();
                  });
              });
          }
      }
    });
  }

}

export const modalState = new ModalManager();
