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

import { describe, it, expect } from "vitest";
import { SHADOW_RING_SIZE, SHADOW_STORAGE_KEY, ShadowLog } from "./shadowLog";
import { evaluateSyncCondition, classifyIntent, ACCOUNT_SYNC_MAX_AGE_MS } from "./syncCondition";

function memoryStore() {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => void map.set(k, v),
        removeItem: (k: string) => void map.delete(k),
    };
}

const DAY = 24 * 60 * 60 * 1000;

describe("ShadowLog", () => {
    it("counts a reconnect only when a resume follows a teardown", () => {
        const log = new ShadowLog(null);
        log.noteStreamGap("resume"); // first login of the page
        log.noteStreamGap("teardown");
        log.noteStreamGap("teardown");
        log.noteStreamGap("resume");
        expect(log.report().reconnects).toBe(1);
    });

    it("keeps the evidence across a reload", () => {
        const store = memoryStore();
        const first = new ShadowLog(store);
        first.noteSwitch();
        first.noteCycle("positions", "diverge", "only venue [p1]");

        const second = new ShadowLog(store);
        expect(second.report().switches).toBe(1);
        expect(second.records().divergences[0]?.detail).toBe("only venue [p1]");
    });

    it("bounds the records it keeps", () => {
        const log = new ShadowLog(null);
        for (let i = 0; i < SHADOW_RING_SIZE + 5; i++) log.noteCycle("openOrders", "diverge", String(i));
        const { divergences } = log.records();
        expect(divergences).toHaveLength(SHADOW_RING_SIZE);
        expect(divergences[0]?.detail).toBe("5");
    });

    it("starts over on an unreadable record instead of half-trusting it", () => {
        const store = memoryStore();
        store.map.set(SHADOW_STORAGE_KEY, "{not json");
        expect(new ShadowLog(store).report().switches).toBe(0);
    });

    it("judges the FEAT-0967 promotion criteria from events, not time", () => {
        let now = Date.UTC(2026, 11, 1, 12);
        const log = new ShadowLog(null, () => now);
        for (let day = 0; day < 3; day++) {
            log.noteCycle("positions", "agree");
            log.noteIntent(null);
            now += DAY;
        }
        for (let i = 0; i < 10; i++) log.noteSwitch();
        for (let i = 0; i < 5; i++) {
            log.noteStreamGap("teardown");
            log.noteStreamGap("resume");
        }
        log.noteActivity();

        expect(log.report().criteriaMet).toEqual({
            activeTradingDays: true,
            switches: true,
            reconnects: true,
            activity: true,
            divergenceRate: true,
        });

        log.noteCycle("balance", "diverge");
        expect(log.report().criteriaMet.divergenceRate).toBe(false);
    });

    it("does not count a day without an order intent as a trading day", () => {
        const log = new ShadowLog(null);
        log.noteCycle("positions", "agree");
        expect(log.report().activeTradingDays).toBe(0);
    });

    it("takes a valid but incomplete record field by field instead of throwing later", () => {
        const store = memoryStore();
        store.map.set(SHADOW_STORAGE_KEY, JSON.stringify({ v: 1, switches: 4, cycles: { balance: { agree: 2 } } }));
        const log = new ShadowLog(store);

        expect(() => {
            log.noteCycle("positions", "diverge", "x");
            log.noteIntent(null);
        }).not.toThrow();
        expect(log.report().switches).toBe(4);
        expect(log.report().cycles.balance).toEqual({ agree: 2, diverge: 0, inconclusive: 0 });
    });

    it("does not pair a teardown before a switch with a login after it", () => {
        const log = new ShadowLog(null);
        log.noteStreamGap("teardown");
        log.noteSwitch();
        log.noteStreamGap("resume");
        expect(log.report().reconnects).toBe(0);
    });

    it("clear drops the stored record", () => {
        const store = memoryStore();
        const log = new ShadowLog(store);
        log.noteSwitch();
        log.clear();
        expect(store.map.has(SHADOW_STORAGE_KEY)).toBe(false);
        expect(log.report().switches).toBe(0);
    });
});

describe("evaluateSyncCondition", () => {
    const now = 100_000;
    const ok = { stamp: { at: now, epoch: 3 }, divergent: false };

    it("accepts exactly 15 s and refuses one millisecond more", () => {
        const at = now - ACCOUNT_SYNC_MAX_AGE_MS;
        expect(evaluateSyncCondition({ balance: { stamp: { at, epoch: 3 }, divergent: false }, positions: ok, openOrders: ok }, 3, now)).toEqual([]);
        expect(
            evaluateSyncCondition({ balance: { stamp: { at: at - 1, epoch: 3 }, divergent: false }, positions: ok, openOrders: ok }, 3, now),
        ).toEqual([{ input: "balance", state: "stale", ageMs: ACCOUNT_SYNC_MAX_AGE_MS + 1 }]);
    });

    it("reports an input that was never read as absent", () => {
        expect(evaluateSyncCondition({ balance: ok, positions: { stamp: null, divergent: false }, openOrders: ok }, 3, now)).toEqual([
            { input: "positions", state: "absent" },
        ]);
    });
});

describe("classifyIntent", () => {
    it("follows ADR-0037 rule 1 for the kinds the intent alone decides", () => {
        expect(classifyIntent({ kind: "open" })).toBe("increasing");
        expect(classifyIntent({ kind: "add" })).toBe("increasing");
        expect(classifyIntent({ kind: "grid" })).toBe("increasing");
        expect(classifyIntent({ kind: "reduce" })).toBe("reducing");
        expect(classifyIntent({ kind: "cancel" })).toBe("reducing");
        expect(classifyIntent({ kind: "modify" })).toBe("unclassified");
        expect(classifyIntent({ kind: "bulk" })).toBe("unclassified");
    });
});
