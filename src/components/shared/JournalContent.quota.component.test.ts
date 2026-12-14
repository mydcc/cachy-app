// @vitest-environment jsdom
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

const mockExportToCSV = vi.fn();

vi.mock("../../services/app", () => ({
    app: {
        importFromCSV: vi.fn(),
        deleteTrade: vi.fn(),
        updateTrade: vi.fn(),
        syncBitunixHistory: vi.fn(),
        exportToCSV: (...args: unknown[]) => mockExportToCSV(...args),
        clearJournal: vi.fn(),
    },
}));

import JournalContent from "./JournalContent.svelte";
import DataMaintenance from "../settings/DataMaintenance.svelte";
import { journalStorageService } from "../../services/journalStorageService";
import { uiState } from "../../stores/ui.svelte";
import { journalState } from "../../stores/journal.svelte";

async function waitForQuotaBanner(host: HTMLElement): Promise<Element> {
    return vi.waitFor(() => {
        flushSync();
        const el = host.querySelector('[data-testid="journal-quota-banner"]');
        if (!el) throw new Error("quota banner not rendered yet");
        return el;
    });
}

describe("FEAT-0959 — proactive storage quota warning UI", () => {
    let host: HTMLDivElement;
    let mounted: object | null = null;

    beforeEach(() => {
        localStorage.clear();
        mockExportToCSV.mockReset();
        journalState.entries = [];
        host = document.createElement("div");
        document.body.appendChild(host);
    });

    afterEach(() => {
        if (mounted) {
            unmount(mounted);
            mounted = null;
        }
        host.remove();
        vi.restoreAllMocks();
    });

    it("hides the banner when storage quota is healthy", async () => {
        vi.spyOn(journalStorageService, "getQuotaStatus").mockResolvedValue({
            used: 10 * 1024 * 1024,
            quota: 500 * 1024 * 1024,
            percentUsed: 2,
            localStorageUsed: 1024,
            level: "ok",
        });

        mounted = mount(JournalContent, { target: host }) as object;
        await Promise.resolve();
        await Promise.resolve();
        flushSync();

        expect(host.querySelector('[data-testid="journal-quota-banner"]')).toBeNull();
    });

    it("surfaces a dismissible warning banner at >=80% quota and wires Export CSV", async () => {
        vi.spyOn(journalStorageService, "getQuotaStatus").mockResolvedValue({
            used: 84 * 1024 * 1024,
            quota: 100 * 1024 * 1024,
            percentUsed: 84,
            localStorageUsed: 1024,
            level: "warning",
        });
        const showErrorSpy = vi.spyOn(uiState, "showError");

        mounted = mount(JournalContent, { target: host }) as object;
        const banner = await waitForQuotaBanner(host);
        expect(banner.getAttribute("data-level")).toBe("warning");
        expect(banner.textContent).toContain("84%");
        expect(showErrorSpy).not.toHaveBeenCalled();

        const buttons = [...banner!.querySelectorAll("button")];
        const exportBtn = buttons.find((b) => b.textContent?.includes("CSV"));
        expect(exportBtn).toBeDefined();
        exportBtn!.click();
        expect(mockExportToCSV).toHaveBeenCalledTimes(1);

        const dismissBtn = buttons.find((b) => !b.textContent?.includes("CSV"));
        expect(dismissBtn).toBeDefined();
        dismissBtn!.click();
        flushSync();
        expect(host.querySelector('[data-testid="journal-quota-banner"]')).toBeNull();
    });

    it("surfaces a non-dismissible critical banner and error toast at >=95% quota", async () => {
        vi.spyOn(journalStorageService, "getQuotaStatus").mockResolvedValue({
            used: 97 * 1024 * 1024,
            quota: 100 * 1024 * 1024,
            percentUsed: 97,
            localStorageUsed: 1024,
            level: "critical",
        });
        const showErrorSpy = vi.spyOn(uiState, "showError").mockImplementation(() => {});

        mounted = mount(JournalContent, { target: host }) as object;
        const banner = await waitForQuotaBanner(host);
        expect(banner.getAttribute("data-level")).toBe("critical");
        expect(banner.textContent).toContain("97%");
        expect(showErrorSpy).toHaveBeenCalledWith("storage.quotaExceeded");
        expect(banner?.querySelectorAll("button")).toHaveLength(1);
    });

    it("displays browser & journal storage usage inside DataMaintenance", async () => {
        vi.spyOn(journalStorageService, "getQuotaStatus").mockResolvedValue({
            used: 85 * 1024 * 1024,
            quota: 100 * 1024 * 1024,
            percentUsed: 85,
            localStorageUsed: 2048,
            level: "warning",
        });

        mounted = mount(DataMaintenance, { target: host }) as object;
        const row = await vi.waitFor(() => {
            flushSync();
            const el = host.querySelector('[data-testid="data-maintenance-storage-quota"]');
            if (!el || !el.textContent?.includes("85%")) {
                throw new Error("storage quota row not updated yet");
            }
            return el;
        });
        expect(row.textContent).toContain("85.0 MB / 100.0 MB (85%)");
    });
});
