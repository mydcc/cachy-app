import { beforeEach, describe, expect, it, vi } from "vitest";

const { entries } = vi.hoisted(() => ({ entries: [] as object[] }));

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./omsService", () => ({ omsService: { getPositions: () => [] } }));
vi.mock("../stores/journal.svelte", () => ({
    journalState: { allStoredEntries: () => entries },
}));

import { rmsService } from "./rmsService";
import { importUnresolved } from "../stores/importUnresolved.svelte";

const now = Date.parse("2026-02-02T12:00:00.000Z");
const row = (exitAt?: string) => ({
    key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false, exitAt,
});

describe("daily loss with unresolved import rows (FEAT-1079)", () => {
    beforeEach(() => {
        localStorage.clear();
        entries.length = 0;
    });

    it("names a journal cause before the import rows", () => {
        entries.push({ id: "9", status: "Lost", date: "2026-02-02T10:00:00.000Z", symbol: "BTCUSDT" });
        importUnresolved.add([row()]);
        expect(rmsService.assessDailyLoss(now).cause).toBe("no-amount");
    });

    it("is unmeasurable while a row may have closed today", () => {
        importUnresolved.add([row()]);
        expect(rmsService.assessDailyLoss(now)).toMatchObject({ complete: false, cause: "unresolved-import" });
    });

    it("is measurable when the row closed before today", () => {
        importUnresolved.add([row("2026-02-01T09:00:00.000Z")]);
        expect(rmsService.assessDailyLoss(now)).toMatchObject({ complete: true, cause: null });
    });
});
