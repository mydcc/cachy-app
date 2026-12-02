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
  Copyright (C) 2026 MYDCT
  Assistant Window Implementation
*/

import { WindowBase } from "../WindowBase.svelte";
import { chatTranscriptPort, windowStorePort } from "../storePort";

export class AssistantWindow extends WindowBase {
    constructor(title = "Assistant") {
        super({
            title,
            windowType: "assistant"
        });
    }

    override get title() {
        const mode = windowStorePort().settings.sidePanelMode;
        const labels: Record<string, string> = {
            ai: "AI Assistant",
            notes: "Quick Notes",
            chat: "Global Chat"
        };
        return labels[mode] || "Assistant";
    }

    override set title(value: string) {
        // Den Titel des Assistant-Fensters lassen wir nur über den Modus steuern.
        // Falls die Basisklasse versucht den Titel zu setzen, ignorieren wir dies hier.
    }

    /** Resolved lazily by `WindowFrame.svelte` via `windowViewLoaders.ts`. */
    get component() {
        return null;
    }

    // --- INTERACTIVE HOOKS ---

    onHeaderTitleClick() {
        this.cycleMode();
    }

    onHeaderExport() {
        this.exportChat();
    }

    onHeaderDelete() {
        this.clearHistory();
    }

    cycleMode() {
        const modes: ("ai" | "notes" | "chat")[] = ["ai", "notes", "chat"];
        const currentIdx = modes.indexOf(windowStorePort().settings.sidePanelMode);
        const nextIdx = (currentIdx + 1) % modes.length;
        windowStorePort().settings.sidePanelMode = modes[nextIdx];
    }

    exportChat() {
        const port = windowStorePort();
        const chat = chatTranscriptPort();
        let content: string;
        const mode = port.settings.sidePanelMode;
        if (mode === "ai") {
            content = port.ai.messages
                .map(m => `${m.role === "user" ? "YOU" : "AI"} (${new Date(m.timestamp).toLocaleString()}):\n${m.content}\n`)
                .join("\n---\n\n");
        } else if (mode === "notes") {
            content = port.notes.messages
                .map(m => `${new Date(m.timestamp).toLocaleString()}:\n${m.text}\n`)
                .join("\n---\n\n");
        } else if (!chat) {
            // Global Chat is Class B and its module only loads with the chat
            // pane; exporting an empty file would claim an empty transcript.
            content =
                "# Global Chat is not loaded in this view, so its transcript is not part of this export.\n";
        } else {
            // BUG-0787: the store renders only the newest window, so the export
            // must not pass a truncated transcript off as the whole record.
            content =
                "# Only the most recent messages are included in this export.\n\n" +
                chat.messages
                    .map(m => `${m.senderId === "me" ? "YOU" : "USER"} (${new Date(m.timestamp).toLocaleString()}):\n${m.text}\n`)
                    .join("\n---\n\n");
        }

        const blob = new Blob([content], { type: "text/plain" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cachy-assistant-export-${new Date().toISOString().slice(0, 10)}.txt`;
        a.click();
        URL.revokeObjectURL(url);
    }

    clearHistory() {
        const mode = windowStorePort().settings.sidePanelMode;
        // Use svelte-i18n $_ directly if possible, or fallback
        const msg = "Clear history?";

        if (windowStorePort().settings.aiConfirmClear) {
            if (confirm(msg)) {
                this._doClear(mode);
            }
        } else {
            this._doClear(mode);
        }
    }

    private _doClear(mode: string) {
        const port = windowStorePort();
        if (mode === "ai") port.ai.clearHistory();
        else if (mode === "notes") port.notes.clearNotes();
        // A missing chat port means the chat pane never mounted, so there is no
        // chat history in this view to clear.
        else chatTranscriptPort()?.clearHistory();
    }
}
