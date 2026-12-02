/**
 * @vitest-environment happy-dom
 */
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

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { AssistantWindow } from "./AssistantWindow.svelte";
import {
    registerChatTranscriptPort,
    registerWindowStorePort,
    type ChatTranscriptPort,
    type WindowStorePort,
    type SidePanelMode,
} from "../storePort";

function makePort(mode: SidePanelMode = "ai") {
    const settings = {
        sidePanelMode: mode,
        aiConfirmClear: false,
        favoriteTimeframes: ["5m", "1h"],
    };
    const ai = {
        messages: [{ role: "user", timestamp: 0, content: "ai message" }],
        clearHistory: vi.fn(),
    };
    const notes = {
        messages: [{ timestamp: 0, text: "note message" }],
        clearNotes: vi.fn(),
    };
    const port: WindowStorePort = {
        settings,
        trade: { setSymbol: vi.fn() },
        ai,
        notes,
    };
    return { port, settings, ai, notes };
}

function makeChat(): ChatTranscriptPort & { clearHistory: ReturnType<typeof vi.fn> } {
    return {
        messages: [{ senderId: "me", timestamp: 0, text: "chat message" }],
        clearHistory: vi.fn(),
    };
}

/** Captures the text handed to the download Blob. */
async function captureExport(win: AssistantWindow): Promise<string> {
    const blobs: Blob[] = [];
    const OriginalBlob = globalThis.Blob;
    vi.stubGlobal("Blob", class extends OriginalBlob {
        constructor(parts: BlobPart[], options?: BlobPropertyBag) {
            super(parts, options);
            blobs.push(this);
        }
    });
    vi.stubGlobal("URL", {
        createObjectURL: vi.fn(() => "blob:mock"),
        revokeObjectURL: vi.fn(),
    });
    const click = vi.fn();
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
        const el = realCreate(tag);
        if (tag === "a") el.click = click;
        return el;
    });

    win.exportChat();
    const text = blobs.length > 0 ? await blobs[0].text() : "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    return text;
}

describe("AssistantWindow store port", () => {
    beforeEach(() => {
        registerChatTranscriptPort(null);
    });

    afterEach(() => {
        registerChatTranscriptPort(null);
        vi.restoreAllMocks();
    });

    it("throws when the composition root has not registered the port", () => {
        // No `registerWindowStorePort` in this file: the module-level slot is
        // empty, which is the state a missing layout call would leave behind.
        const win = new AssistantWindow();
        expect(() => win.title).toThrow(/not registered/);
    });

    it("takes its title from the registered side panel mode", () => {
        const { port } = makePort("notes");
        registerWindowStorePort(port);

        expect(new AssistantWindow().title).toBe("Quick Notes");
    });

    it("cycles ai -> notes -> chat -> ai on the registered settings", () => {
        const { port, settings } = makePort("ai");
        registerWindowStorePort(port);

        const win = new AssistantWindow();
        win.cycleMode();
        expect(settings.sidePanelMode).toBe("notes");
        win.cycleMode();
        expect(settings.sidePanelMode).toBe("chat");
        win.cycleMode();
        expect(settings.sidePanelMode).toBe("ai");
    });

    it("exports the AI transcript of the active pane", async () => {
        const { port } = makePort("ai");
        registerWindowStorePort(port);

        expect(await captureExport(new AssistantWindow())).toContain(
            "ai message",
        );
    });

    it("exports the chat transcript once the chat pane registered it", async () => {
        const { port } = makePort("chat");
        registerWindowStorePort(port);
        registerChatTranscriptPort(makeChat());

        expect(await captureExport(new AssistantWindow())).toContain(
            "chat message",
        );
    });

    it("says the chat transcript is unavailable when the chat pane never mounted", async () => {
        const { port } = makePort("chat");
        registerWindowStorePort(port);

        // Class B: the chat module is only loaded by the chat mount, so an
        // export without it must say so instead of claiming an empty history.
        const text = await captureExport(new AssistantWindow());
        expect(text).toContain("not loaded");
        expect(text).not.toContain("chat message");
    });

    it("clears through the pane that is active", () => {
        const { port, ai, notes } = makePort("ai");
        registerWindowStorePort(port);

        new AssistantWindow().onHeaderDelete();
        expect(ai.clearHistory).toHaveBeenCalledTimes(1);
        expect(notes.clearNotes).not.toHaveBeenCalled();

        port.settings.sidePanelMode = "notes";
        new AssistantWindow().onHeaderDelete();
        expect(notes.clearNotes).toHaveBeenCalledTimes(1);
    });

    it("clears the chat history through the lazily registered transcript port", () => {
        const { port } = makePort("chat");
        registerWindowStorePort(port);
        const chat = makeChat();
        registerChatTranscriptPort(chat);

        new AssistantWindow().onHeaderDelete();
        expect(chat.clearHistory).toHaveBeenCalledTimes(1);
    });
});
