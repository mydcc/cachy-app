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
 * Store port for the window controllers in `src/lib/windows/`.
 *
 * `ChartWindow` and `AssistantWindow` are window controllers: they own chrome
 * behaviour but their content is state that belongs to the store layer. Reading
 * `settingsState`/`tradeState`/`aiState` directly from here would be a
 * `lib -> stores` value import — the uphill direction `scripts/arch-cycles.mjs`
 * freezes — so they ask this port instead.
 *
 * Same shape as the other composition-root ports in this repo
 * (`registerSettingsWindowOpener`, `registerStorageErrorHandler`,
 * `setOfflineNotifier`): the layout registers the implementation once at
 * startup, `src/stores/windowStorePort.ts` is that implementation, and the
 * `lib` side only knows the interface.
 *
 * Global Chat is deliberately *not* part of that port. It is the one Class B
 * feature (ADR-0001/ADR-0003), so the module that binds it must stay behind the
 * lazy chat mount — binding it here would put `chat.svelte` and the SpacetimeDB
 * bindings on every route's critical path. `AssistantView.svelte` registers
 * `ChatTranscriptPort` while it is mounted; the assistant window treats an
 * absent transcript as "the chat pane is not loaded", which is exactly true.
 */

/** The three panes the assistant window cycles through. */
export type SidePanelMode = "ai" | "notes" | "chat";

export interface WindowStorePort {
  settings: {
    /** Read and written: the header title and the mode cycle follow it. */
    sidePanelMode: SidePanelMode;
    /** Whether "clear history" asks for confirmation first. */
    aiConfirmClear: boolean;
    /** The chart header's timeframe buttons. */
    favoriteTimeframes: string[];
  };
  trade: {
    /** A chart-header title click makes that symbol the active one. */
    setSymbol(symbol: string): void;
  };
  ai: {
    messages: ReadonlyArray<{
      role: string;
      timestamp: number;
      content: string;
    }>;
    clearHistory(): void;
  };
  notes: {
    messages: ReadonlyArray<{ timestamp: number; text: string }>;
    clearNotes(): void;
  };
}

/**
 * The Global Chat transcript, registered by `AssistantView.svelte` while that
 * pane is mounted. Absent until the chat UI loads — see the note above.
 */
export interface ChatTranscriptPort {
  messages: ReadonlyArray<{
    senderId?: string;
    timestamp: number;
    text: string;
  }>;
  clearHistory(): void;
}

let registered: WindowStorePort | null = null;
let chatTranscript: ChatTranscriptPort | null = null;

/** Composition-root wiring; called once from the app layout. */
export function registerWindowStorePort(port: WindowStorePort): void {
  registered = port;
}

/**
 * The registered port. Throws instead of returning a default: a window that
 * silently rendered with no favourites or no transcript would look like a data
 * bug, and the message names the one call that is missing.
 */
export function windowStorePort(): WindowStorePort {
  if (!registered) {
    throw new Error(
      "Window store port is not registered; call registerWindowStorePort() at the composition root",
    );
  }
  return registered;
}

/**
 * Binds the chat transcript, or clears it on unmount. Called by the chat mount,
 * never by the composition root: Global Chat is optional and default-off.
 */
export function registerChatTranscriptPort(
  port: ChatTranscriptPort | null,
): void {
  chatTranscript = port;
}

/** The chat transcript, or `null` while the chat pane has not been mounted. */
export function chatTranscriptPort(): ChatTranscriptPort | null {
  return chatTranscript;
}
