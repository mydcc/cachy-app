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
 * Window-session port for the window controllers in
 * `src/lib/windows/implementations/`.
 *
 * A controller has to persist a change to a serialized field (BUG-0711: a
 * chart's timeframe) and to close itself from its context menu. Both live on
 * the `windowManager` singleton, and importing it from an implementation makes
 * the manager and that implementation reach each other — the `lib` cycle
 * `scripts/arch-cycles.mjs` freezes. The manager registers itself here
 * instead, the same composition-root shape as `storePort.ts`
 * (`registerWindowStorePort`) and `registerSettingsWindowOpener`.
 *
 * The registered closures reach the singleton's methods at call time, not at
 * registration time, so a test that spies on `windowManager` still sees the
 * calls.
 */

export interface WindowSessionPort {
  /** Debounced persist of the window session after a serialized field changed. */
  requestSessionSave(): void;
  /** Remove a window by id. */
  close(id: string): void;
}

let registered: WindowSessionPort | null = null;

/** Composition-root wiring; `WindowManager.svelte.ts` calls this at module load. */
export function registerWindowSessionPort(port: WindowSessionPort): void {
  registered = port;
}

/**
 * The registered port. Throws instead of returning a no-op: a window that
 * silently failed to persist its state would look like a data bug, and the
 * message names the import that is missing.
 */
export function windowSessionPort(): WindowSessionPort {
  if (!registered) {
    throw new Error(
      "Window session port is not registered; WindowManager.svelte.ts registers it at module load",
    );
  }
  return registered;
}
