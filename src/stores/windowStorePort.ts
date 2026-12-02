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
 * The store-side implementation of `WindowStorePort`, registered once from
 * `src/routes/+layout.svelte`.
 *
 * Everything here is Class A device state (ADR-0001): settings, trade, AI
 * history, notes. Global Chat is Class B and is deliberately absent — it is
 * bound separately by `src/stores/chatTranscriptPort.ts`, which only the lazily
 * loaded chat mount pulls in. Putting it here would put `chat.svelte` and the
 * SpacetimeDB bindings on every route's critical path.
 *
 * Passing the store objects themselves — not copies — keeps the window
 * controllers reactive: a getter that reads `port.settings.sidePanelMode` still
 * tracks the store's `$state`.
 */

import type { WindowStorePort } from "../lib/windows/storePort";
import { settingsState } from "./settings.svelte";
import { tradeState } from "./trade.svelte";
import { aiState } from "./ai.svelte";
import { notesState } from "./notes.svelte";

export const windowStorePort: WindowStorePort = {
  settings: settingsState,
  trade: tradeState,
  ai: aiState,
  notes: notesState,
};
