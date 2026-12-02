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
 * Composition-root port wiring in `+layout.svelte`.
 *
 * `ui.svelte.ts` and `storageWrapper.ts` stay decoupled from component trees and
 * stores via registered ports (`registerSettingsWindowOpener`,
 * `registerJournalWindowOpener`, `registerStorageErrorHandler`) and
 * `src/lib/windows` reads trader state through `registerWindowStorePort`. Without this
 * guard, deleting a registration call in `+layout.svelte` would leave every
 * unit test green (each unit test registers its own stub) while silently
 * breaking journal/settings opening or storage quota errors at runtime.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function readLayout(): string {
  return readFileSync(new URL("./+layout.svelte", import.meta.url), "utf8");
}

describe("+layout composition-root port wiring", () => {
  it("registers window openers, storage error handler and window store port at module scope", () => {
    const source = readLayout();

    expect(source).toContain("registerSettingsWindowOpener(openSettingsWindow);");
    expect(source).toContain("registerJournalWindowOpener(openJournalWindow);");
    expect(source).toContain(
      "registerStorageErrorHandler((message) => uiState.showError(message));",
    );
    expect(source).toContain("registerWindowStorePort(windowStorePort);");
  });
});
