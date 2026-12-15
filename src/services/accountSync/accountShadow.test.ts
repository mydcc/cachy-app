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

import { describe, it, expect, beforeEach } from "vitest";
import type { OrderGateVerdict, OrderIntent } from "../orderGate";
import { AccountShadow, describeDifference, laneRevision, type Entry, type ListRead } from "./accountShadow";
import { ShadowLog } from "./shadowLog";
import { ACCOUNT_SYNC_MAX_AGE_MS, type ReadStamp } from "./syncCondition";

const APPROVED: OrderGateVerdict = { approved: true, refusal: null, checked: [] };

function intent(kind: OrderIntent["kind"], extra: Partial<OrderIntent["displayed"]> = {}): OrderIntent {
    return {
        kind,
        endpoint: "/api/orders",
        payload: {},
        displayed: { provider: "bitunix", accountFingerprint: "fp", paperMode: false, symbol: "BTCUSDT", ...extra },
    };
}

type Lane = "positions" | "openOrders";

class Harness {
    epoch = { seq: 1 };
    clock = 1_000_000;
    lanes: Record<Lane, { entries: Entry[]; revision: number }> = {
        positions: { entries: [], revision: 1 },
        openOrders: { entries: [], revision: 1 },
    };
    venue: Record<Lane, () => Promise<ListRead>> = {
        positions: async () => ({ ok: true, complete: true, entries: this.lanes.positions.entries }),
        openOrders: async () => ({ ok: true, complete: true, entries: this.lanes.openOrders.entries }),
    };

    /** A live write to the store lane, as a push or a panel read makes it. */
    write(lane: Lane, entries: Entry[]) {
        this.lanes[lane] = { entries, revision: this.lanes[lane].revision + 1 };
    }
    balance: ReadStamp | null = null;
    log = new ShadowLog(null, () => this.clock);
    shadow = new AccountShadow({
        epoch: this.epoch,
        log: this.log,
        now: () => this.clock,
        readVenue: {
            positions: () => this.venue.positions(),
            openOrders: () => this.venue.openOrders(),
        },
        readStore: {
            positions: () => this.lanes.positions,
            openOrders: () => this.lanes.openOrders,
        },
        balanceStamp: () => this.balance,
    });

    async confirmAll() {
        this.balance = { at: this.clock, epoch: this.epoch.seq };
        await this.shadow.reconcile("positions");
        await this.shadow.reconcile("openOrders");
    }
}

let h: Harness;

beforeEach(() => {
    h = new Harness();
});

describe("AccountShadow — would-refuse under ADR-0037", () => {
    it("records nothing for an open when every input is confirmed and current", async () => {
        await h.confirmAll();
        expect(h.shadow.observe(intent("open"), APPROVED)).toEqual([]);
        expect(h.log.records().wouldRefuse).toEqual([]);
    });

    it("after a switch, an open would be refused naming every input from the previous epoch", async () => {
        await h.confirmAll();
        h.clock += 2_000;
        h.epoch.seq = 2;

        const failures = h.shadow.observe(intent("open"), APPROVED);

        expect(failures).toEqual([
            { input: "balance", state: "previousEpoch", ageMs: 2_000 },
            { input: "positions", state: "previousEpoch", ageMs: 2_000 },
            { input: "openOrders", state: "previousEpoch", ageMs: 2_000 },
        ]);
        expect(h.log.records().wouldRefuse[0]).toMatchObject({ kind: "open", gateRefused: false, failures });
    });

    it("names a stale input and its age once it is older than 15 s", async () => {
        await h.confirmAll();
        h.clock += ACCOUNT_SYNC_MAX_AGE_MS + 1;

        const failures = h.shadow.observe(intent("add"), APPROVED);

        expect(failures).toContainEqual({ input: "positions", state: "stale", ageMs: ACCOUNT_SYNC_MAX_AGE_MS + 1 });
    });

    it("never records a close, a cancel or a paper order", () => {
        expect(h.shadow.observe(intent("reduce"), APPROVED)).toEqual([]);
        expect(h.shadow.observe(intent("cancel"), APPROVED)).toEqual([]);
        expect(h.shadow.observe(intent("open", { paperMode: true }), APPROVED)).toEqual([]);
        expect(h.log.records().wouldRefuse).toEqual([]);
    });

    it("after a settled switch the earlier epoch's stamps still name their age", async () => {
        await h.confirmAll();
        h.clock += 2_000;
        h.epoch.seq = 2;
        h.shadow.resetForEpoch(); // what the lifecycle does once the switch has settled

        const failures = h.shadow.observe(intent("open"), APPROVED);

        expect(failures).toContainEqual({ input: "positions", state: "previousEpoch", ageMs: 2_000 });
        expect(failures).toContainEqual({ input: "openOrders", state: "previousEpoch", ageMs: 2_000 });
    });

    it("a reset under the same epoch withdraws a stamp that would still look current", async () => {
        await h.confirmAll();
        h.shadow.resetForEpoch();

        const failures = h.shadow.observe(intent("open"), APPROVED);

        expect(failures).toContainEqual({ input: "positions", state: "absent" });
        expect(failures).toContainEqual({ input: "openOrders", state: "absent" });
    });

    it("names why a cycle was inconclusive, so a silent failure shows in the report", async () => {
        h.venue.positions = async () => ({ ok: false, reason: "http 401" });
        await h.shadow.reconcile("positions");
        h.lanes.openOrders = { entries: [], revision: 0 };
        await h.shadow.reconcile("openOrders");
        const moved: Entry = { id: "p1", shape: "long|1" };
        h.venue.positions = async () => {
            h.write("positions", [moved]);
            return { ok: true, complete: true, entries: [moved] };
        };
        await h.shadow.reconcile("positions");

        expect(h.log.report().inconclusiveReasons).toEqual({
            "positions:http 401": 1,
            "openOrders:store untouched": 1,
            "positions:store changed during read": 1,
        });
    });

    it("leaves Bitget to FEAT-0968", () => {
        expect(h.shadow.observe(intent("open", { provider: "bitget" }), APPROVED)).toEqual([]);
    });

    it("counts a modify as unclassified instead of guessing its direction", () => {
        h.shadow.observe(intent("modify"), APPROVED);
        expect(h.log.report().unclassifiedIntents).toBe(1);
        expect(h.log.records().wouldRefuse).toEqual([]);
    });

    it("records the gate's own refusal alongside, without changing it", () => {
        const refused: OrderGateVerdict = {
            approved: false,
            refusal: { field: "accountSize", reason: "stale", messageKey: "orderGate.liveBalanceUnconfirmed", values: {} },
            checked: [],
        };
        h.shadow.observe(intent("open"), refused);
        expect(h.log.records().wouldRefuse[0]?.gateRefused).toBe(true);
    });
});

describe("AccountShadow — reconciliation", () => {
    const pos: Entry = { id: "p1", shape: "long|0.5" };

    it("a divergence marks the input unconfirmed until the next agreement", async () => {
        await h.confirmAll();
        h.venue.positions = async () => ({ ok: true, complete: true, entries: [pos] });

        await h.shadow.reconcile("positions");
        expect(h.shadow.observe(intent("open"), APPROVED)).toContainEqual(
            expect.objectContaining({ input: "positions", state: "divergent" }),
        );
        expect(h.log.records().divergences[0]?.detail).toContain("only venue [p1]");

        h.write("positions", [pos]);
        await h.shadow.reconcile("positions");
        expect(h.shadow.observe(intent("open"), APPROVED)).toEqual([]);
    });

    it("a divergence seen before any agreement is reported as divergent, not absent", async () => {
        h.balance = { at: h.clock, epoch: 1 };
        await h.shadow.reconcile("openOrders");
        h.venue.positions = async () => ({ ok: true, complete: true, entries: [pos] });
        await h.shadow.reconcile("positions");

        expect(h.shadow.observe(intent("open"), APPROVED)).toEqual([{ input: "positions", state: "divergent" }]);
    });

    it("an untouched store lane is no claim: inconclusive, neither agree nor diverge", async () => {
        h.lanes.positions = { entries: [], revision: 0 };
        h.venue.positions = async () => ({ ok: true, complete: true, entries: [pos] });
        await h.shadow.reconcile("positions");

        expect(h.shadow.condition().positions).toEqual({ stamp: null, divergent: false });
        expect(h.log.report().cycles.positions).toEqual({ agree: 0, diverge: 0, inconclusive: 1 });
    });

    it("an older agreeing answer cannot clear a newer divergence", async () => {
        let releaseOld!: (r: ListRead) => void;
        h.venue.positions = () => new Promise<ListRead>((resolve) => (releaseOld = resolve));
        const older = h.shadow.reconcile("positions");
        h.venue.positions = async () => ({ ok: true, complete: true, entries: [pos] });
        await h.shadow.reconcile("positions");
        releaseOld({ ok: true, complete: true, entries: [] });
        await older;

        expect(h.shadow.condition().positions).toEqual({ stamp: null, divergent: true });
        expect(h.log.report().cycles.positions).toEqual({ agree: 0, diverge: 1, inconclusive: 0 });
    });

    it("a read issued before a reset is dropped even under the same epoch", async () => {
        h.venue.positions = async () => {
            h.shadow.resetForEpoch(); // keys edited mid-read
            return { ok: true, complete: true, entries: [] };
        };
        await h.shadow.reconcile("positions");

        expect(h.shadow.condition().positions).toEqual({ stamp: null, divergent: false });
        expect(h.log.report().cycles.positions).toEqual({ agree: 0, diverge: 0, inconclusive: 0 });
    });

    it("an empty list from a failed read confirms nothing", async () => {
        h.venue.positions = async () => ({ ok: false });
        await h.shadow.reconcile("positions");
        expect(h.shadow.condition().positions.stamp).toBeNull();
        expect(h.log.report().cycles.positions).toEqual({ agree: 0, diverge: 0, inconclusive: 1 });
    });

    it("a read that throws is inconclusive, not a divergence", async () => {
        h.venue.positions = async () => {
            throw new Error("offline");
        };
        await h.shadow.reconcile("positions");
        expect(h.shadow.condition().positions).toEqual({ stamp: null, divergent: false });
    });

    it("a full page of orders cannot prove there is no second one", async () => {
        h.venue.openOrders = async () => ({ ok: true, complete: false, entries: [{ id: "o1", shape: "x" }] });
        await h.shadow.reconcile("openOrders");
        expect(h.shadow.condition().openOrders).toEqual({ stamp: null, divergent: false });
        expect(h.log.report().cycles.openOrders).toEqual({ agree: 0, diverge: 0, inconclusive: 1 });
    });

    it("a store write during the read makes the cycle inconclusive", async () => {
        h.venue.positions = async () => {
            h.write("positions", [pos]); // a push lands mid-read
            return { ok: true, complete: true, entries: [pos] };
        };
        await h.shadow.reconcile("positions");
        expect(h.shadow.condition().positions).toEqual({ stamp: null, divergent: false });
    });

    it("an answer that lands after a switch is dropped", async () => {
        h.venue.positions = async () => {
            h.epoch.seq = 2;
            return { ok: true, complete: true, entries: [] };
        };
        await h.shadow.reconcile("positions");
        expect(h.shadow.condition().positions).toEqual({ stamp: null, divergent: false });
        expect(h.log.report().cycles.positions).toEqual({ agree: 0, diverge: 0, inconclusive: 0 });
    });

    it("stamps the moment the read was issued, not when it returned", async () => {
        const issuedAt = h.clock;
        h.venue.positions = async () => {
            h.clock += 3_000;
            return { ok: true, complete: true, entries: [] };
        };
        await h.shadow.reconcile("positions");
        expect(h.shadow.condition().positions.stamp).toEqual({ at: issuedAt, epoch: 1 });
    });

    it("resetForEpoch withdraws every confirmation and divergence", async () => {
        await h.confirmAll();
        h.shadow.noteBalance("diverge");
        h.shadow.resetForEpoch();
        const c = h.shadow.condition();
        expect(c.positions.stamp).toBeNull();
        expect(c.openOrders.stamp).toBeNull();
        expect(c.balance.divergent).toBe(false);
    });

    it("a balance divergence holds until the balance owner agrees again", async () => {
        await h.confirmAll();
        h.shadow.noteBalance("diverge", "available differs");
        expect(h.shadow.observe(intent("open"), APPROVED)).toContainEqual(
            expect.objectContaining({ input: "balance", state: "divergent" }),
        );
        h.shadow.noteBalance("inconclusive");
        expect(h.shadow.condition().balance.divergent).toBe(true);
        h.shadow.noteBalance("agree");
        expect(h.shadow.observe(intent("open"), APPROVED)).toEqual([]);
    });

    it("counts a changed set between two agreeing reads as activity", async () => {
        await h.shadow.reconcile("positions");
        h.write("positions", [pos]);
        await h.shadow.reconcile("positions");
        expect(h.log.report().activityDays).toBe(1);
    });

    it("an approved order alone is not activity", () => {
        h.shadow.observe(intent("open"), APPROVED);
        expect(h.log.report().activityDays).toBe(0);
    });
});

describe("describeDifference", () => {
    it("names ids only, never the shapes", () => {
        const text = describeDifference(
            [{ id: "a", shape: "long|1" }, { id: "b", shape: "long|2" }],
            [{ id: "b", shape: "long|3" }, { id: "c", shape: "short|1" }],
        );
        expect(text).toBe("store 2, venue 2; only venue [c]; only store [a]; changed [b]");
        expect(text).not.toContain("long|");
    });
});

describe("laneRevision", () => {
    const a: Entry = { id: "a", shape: "long|1" };
    const b: Entry = { id: "b", shape: "short|2" };

    it("follows the compared content, not the order or the number of writes", () => {
        expect(laneRevision([a, b])).toBe(laneRevision([b, a]));
        expect(laneRevision([a, { ...b, shape: "short|3" }])).not.toBe(laneRevision([a, b]));
    });

    it("is never 0, which means untouched", () => {
        expect(laneRevision([])).not.toBe(0);
    });
});
