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
 * The Global Chat transcript, handed to `AssistantWindow` for its export and
 * clear actions.
 *
 * Class B (ADR-0001/ADR-0003): optional, default off, and the only feature that
 * talks to SpacetimeDB. This module therefore stays out of the eager graph — it
 * is imported by `AssistantView.svelte`, which registers the port while the chat
 * pane is mounted and unregisters it on destroy. Binding `chatState` from the
 * layout instead would load the chat manager and its SpacetimeDB connection on
 * every route, including the SEO pages.
 */

import type { ChatTranscriptPort } from "../lib/windows/storePort";
import { chatState } from "./chat.svelte";

export const chatTranscriptPort: ChatTranscriptPort = {
  // A getter, not a snapshot: `exportChat()` runs on a click and must see the
  // messages as they are then, not as they were when this module loaded.
  get messages() {
    return chatState.messages;
  },
  clearHistory() {
    chatState.clearHistory();
  },
};
