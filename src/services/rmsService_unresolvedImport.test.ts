import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./omsService", () => ({ omsService: { getPositions: () => [] } }));
vi.mock("../stores/journal.svelte", () => ({
    journalState: { allStoredEntries: () => [] },
}));

import { rmsService } from "./rmsService";
import { importUnresolved } from "../stores/importUnresolved.svelte";

const now = Date.parse("2026-02-02T12:00:00.000Z");
const row = (exitAt?: string) => ({
    key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false, exitAt,
});

describe("daily loss with unresolved import rows (FEAT-1079)", () => {
    beforeEach(() => localStorage.clear());

    it("is unmeasurable while a row may have closed today", () => {
        importUnresolved.add([row()]);
        expect(rmsService.assessDailyLoss(now)).toMatchObject({ complete: false, cause: "unresolved-import" });
    });

    it("is measurable when the row closed before today", () => {
        importUnresolved.add([row("2026-02-01T09:00:00.000Z")]);
        expect(rmsService.assessDailyLoss(now)).toMatchObject({ complete: true, cause: null });
    });
});
