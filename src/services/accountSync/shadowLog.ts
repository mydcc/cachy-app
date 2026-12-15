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

/*
 * FEAT-0967 — the shadow evidence, kept on this device only.
 *
 * It holds what the promotion criteria in FEAT-0967 are judged on: conclusive
 * reconciliations and divergences per input, account switches, private
 * stream reconnects, active days, and every order that ADR-0037 would have
 * refused. Account data is Class A (ADR-0001), so this goes to localStorage
 * and nowhere else — not to the logger, which is the path a crash report
 * would take.
 */

import type { InputFailure, SyncInput } from "./syncCondition";
import { logger } from "../logger";

export const SHADOW_STORAGE_KEY = "cachy_account_sync_shadow_v1";
/** Bounded so a week of evidence cannot fill localStorage. */
export const SHADOW_RING_SIZE = 200;
const DAYS_KEPT = 60;
/** Counters are written at most this often; events shortly after they happen. */
const PERSIST_INTERVAL_MS = 15_000;
/**
 * A write is never made inside the call that notes something: the gate's
 * observer runs ahead of every order, and a `JSON.stringify` plus a
 * synchronous storage write does not belong there. Notes inside this window
 * share one write; `flush()` (page hide, stop) writes at once.
 */
const PERSIST_DEFER_MS = 500;
/** Distinct reasons kept per input; a venue cannot grow the record by inventing new ones. */
const REASONS_KEPT = 40;

export type CycleOutcome = "agree" | "diverge" | "inconclusive";

export interface DivergenceRecord {
    at: number;
    input: SyncInput;
    /** What disagreed, as counts and ids — never prices or sizes in a log line elsewhere. */
    detail: string;
}

export interface WouldRefuseRecord {
    at: number;
    kind: string;
    origin: string;
    symbol?: string;
    /** The gate refused it anyway, for its own reasons. */
    gateRefused: boolean;
    failures: InputFailure[];
}

interface DayStats {
    cycles: number;
    divergences: number;
    intents: number;
    activity: number;
}

/**
 * A ring of records and what the ring cannot say on its own: how many were
 * ever noted, how many a human has gone through, how many fell out of the
 * ring before that. The promotion criteria "every divergence explained" and
 * "every would-refuse reviewed" are judged on these, never on what is left.
 */
interface Reviewed {
    total: number;
    reviewed: number;
    /** Evicted from the ring while not yet reviewed: gone for good, still owed. */
    lost: number;
}

interface ShadowData {
    v: 1;
    since: number;
    days: Record<string, DayStats>;
    switches: number;
    reconnects: number;
    unclassifiedIntents: number;
    cycles: Record<SyncInput, Record<CycleOutcome, number>>;
    /** Why cycles were inconclusive, by `input:reason`. */
    inconclusiveReasons: Record<string, number>;
    divergences: DivergenceRecord[];
    wouldRefuse: WouldRefuseRecord[];
    divergenceReview: Reviewed;
    wouldRefuseReview: Reviewed;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function emptyCycles(): Record<CycleOutcome, number> {
    return { agree: 0, diverge: 0, inconclusive: 0 };
}

function fresh(now: number): ShadowData {
    return {
        v: 1,
        since: now,
        days: {},
        switches: 0,
        reconnects: 0,
        unclassifiedIntents: 0,
        cycles: { balance: emptyCycles(), positions: emptyCycles(), openOrders: emptyCycles() },
        inconclusiveReasons: {},
        divergences: [],
        wouldRefuse: [],
        divergenceReview: { total: 0, reviewed: 0, lost: 0 },
        wouldRefuseReview: { total: 0, reviewed: 0, lost: 0 },
    };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * A stored record is taken field by field over a fresh one: a truncated or
 * foreign `{"v":1}` must not make every later note throw — inside the gate
 * observer that would surface on every order verification.
 */
function normalize(parsed: unknown, now: number): ShadowData {
    const base = fresh(now);
    if (!isRecord(parsed) || parsed.v !== 1) return base;
    if (typeof parsed.since === "number") base.since = parsed.since;
    base.switches = count(parsed.switches);
    base.reconnects = count(parsed.reconnects);
    base.unclassifiedIntents = count(parsed.unclassifiedIntents);
    if (isRecord(parsed.days)) {
        for (const [key, day] of Object.entries(parsed.days)) {
            if (!isRecord(day)) continue;
            base.days[key] = {
                cycles: count(day.cycles),
                divergences: count(day.divergences),
                intents: count(day.intents),
                activity: count(day.activity),
            };
        }
    }
    if (isRecord(parsed.cycles)) {
        for (const input of Object.keys(base.cycles) as SyncInput[]) {
            const c = parsed.cycles[input];
            if (isRecord(c)) {
                base.cycles[input] = { agree: count(c.agree), diverge: count(c.diverge), inconclusive: count(c.inconclusive) };
            }
        }
    }
    if (isRecord(parsed.inconclusiveReasons)) {
        for (const [key, n] of Object.entries(parsed.inconclusiveReasons).slice(0, REASONS_KEPT * 3)) {
            const c = count(n);
            if (c > 0) base.inconclusiveReasons[key] = c;
        }
    }
    if (Array.isArray(parsed.divergences)) base.divergences = parsed.divergences.filter(isRecord) as unknown as DivergenceRecord[];
    if (Array.isArray(parsed.wouldRefuse)) base.wouldRefuse = parsed.wouldRefuse.filter(isRecord) as unknown as WouldRefuseRecord[];
    base.divergenceReview = normalizeReview(parsed.divergenceReview, base.divergences.length);
    base.wouldRefuseReview = normalizeReview(parsed.wouldRefuseReview, base.wouldRefuse.length);
    return base;
}

/**
 * A record from before the counts existed has its ring as its only total.
 * Whatever is stored is clamped so that reviewed + lost never exceeds total.
 */
function normalizeReview(raw: unknown, ringLength: number): Reviewed {
    const r = isRecord(raw) ? raw : {};
    const total = Math.max(count(r.total), ringLength);
    const reviewed = Math.min(count(r.reviewed), total);
    const lost = Math.min(count(r.lost), total - reviewed);
    return { total, reviewed, lost };
}

function dayKey(at: number): string {
    const d = new Date(at);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Appends to a ring; an evicted record that nobody reviewed is counted as lost. */
function pushReviewed<T>(list: T[], item: T, review: Reviewed): void {
    review.total += 1;
    list.push(item);
    while (list.length > SHADOW_RING_SIZE) {
        list.shift();
        // The evicted record's number: the ring now ends at `total`.
        const evictedNumber = review.total - list.length;
        if (evictedNumber > review.reviewed) review.lost += 1;
    }
}

export interface ShadowReport {
    since: string;
    activeTradingDays: number;
    switches: number;
    reconnects: number;
    /**
     * Days on which a position or resting order appeared, went or changed
     * between two agreeing reads. A proxy for "a session with orders/fills":
     * it cannot tell an order of this app from one placed elsewhere.
     */
    activityDays: number;
    conclusiveCycles: number;
    divergences: number;
    divergenceRate: number;
    cycles: ShadowData["cycles"];
    unclassifiedIntents: number;
    /** Why cycles were inconclusive, by `input:reason` — a silent failure shows here. */
    inconclusiveReasons: Record<string, number>;
    /**
     * Records not yet marked reviewed (`markReviewed()`), and those that fell
     * out of the ring before they were: those can no longer be read, so the
     * criteria stay unmet until `clear()` starts a new window.
     */
    unreviewed: { divergences: number; wouldRefuse: number; lost: number };
    /**
     * FEAT-0967 promotion criteria. `reviewed` is the human one — "every
     * divergence explained, every would-refuse reviewed" — and is met only
     * when `markReviewed()` was called after reading every record.
     */
    criteriaMet: {
        activeTradingDays: boolean;
        switches: boolean;
        reconnects: boolean;
        activity: boolean;
        divergenceRate: boolean;
        reviewed: boolean;
    };
    recentDivergences: DivergenceRecord[];
    recentWouldRefuse: WouldRefuseRecord[];
}

export class ShadowLog {
    private data: ShadowData;
    private lastPersist = 0;
    private teardownPending = false;
    private timer: ReturnType<typeof setTimeout> | null = null;
    /** The last divergence detail noted per input, so a repeat does not force a write. */
    private lastDivergence: Partial<Record<SyncInput, string>> = {};

    constructor(
        private readonly store: Store | null,
        private readonly now: () => number = Date.now,
    ) {
        this.data = this.load();
    }

    private load(): ShadowData {
        try {
            const raw = this.store?.getItem(SHADOW_STORAGE_KEY);
            if (raw) return normalize(JSON.parse(raw), this.now());
        } catch {
            // Unreadable evidence is started over rather than half-trusted.
        }
        return fresh(this.now());
    }

    /** Asks for a write soon; never writes inside the caller. */
    private persist(force: boolean): void {
        if (!this.store || this.timer !== null) return;
        if (!force && this.now() - this.lastPersist < PERSIST_INTERVAL_MS) return; // audit: safe — epoch-ms age
        this.timer = setTimeout(() => {
            this.timer = null;
            this.write();
        }, PERSIST_DEFER_MS);
    }

    private write(): void {
        this.lastPersist = this.now();
        const days = Object.keys(this.data.days).sort();
        for (const old of days.slice(0, Math.max(0, days.length - DAYS_KEPT))) delete this.data.days[old];
        try {
            this.store?.setItem(SHADOW_STORAGE_KEY, JSON.stringify(this.data));
        } catch (error) {
            // A full localStorage loses evidence, never an order; the
            // in-memory record still answers `report()` for this tab. The
            // error carries no account data, the record stays here.
            logger.warn("general", "[AccountSyncShadow] could not store the shadow record", error instanceof Error ? error : undefined);
        }
    }

    private today(): DayStats {
        const key = dayKey(this.now());
        return (this.data.days[key] ??= { cycles: 0, divergences: 0, intents: 0, activity: 0 });
    }

    noteCycle(input: SyncInput, outcome: CycleOutcome, detail = ""): void {
        this.data.cycles[input][outcome] += 1;
        if (outcome === "inconclusive") {
            this.noteReason(input, detail);
            return this.persist(false);
        }
        const day = this.today();
        day.cycles += 1;
        if (outcome === "diverge") {
            day.divergences += 1;
            pushReviewed(this.data.divergences, { at: this.now(), input, detail }, this.data.divergenceReview);
            // A divergence that persists is written at the normal pace; a new one at once.
            const repeated = this.lastDivergence[input] === detail;
            this.lastDivergence[input] = detail;
            return this.persist(!repeated);
        }
        delete this.lastDivergence[input];
        this.persist(false);
    }

    private noteReason(input: SyncInput, reason: string): void {
        const key = `${input}:${(reason || "unspecified").slice(0, 60)}`;
        const known = this.data.inconclusiveReasons;
        if (!(key in known) && Object.keys(known).length >= REASONS_KEPT * 3) return;
        known[key] = (known[key] ?? 0) + 1;
    }

    /** A position or resting order appeared or went away between two reads. */
    noteActivity(): void {
        this.today().activity += 1;
        this.persist(false);
    }

    noteSwitch(): void {
        // A teardown under the previous account does not pair with a login under this one.
        this.teardownPending = false;
        this.data.switches += 1;
        this.persist(true);
    }

    /** A teardown followed by a resume is one reconnect cycle. */
    noteStreamGap(phase: "teardown" | "resume"): void {
        if (phase === "teardown") {
            this.teardownPending = true;
            return;
        }
        if (!this.teardownPending) return;
        this.teardownPending = false;
        this.data.reconnects += 1;
        this.persist(true);
    }

    noteIntent(record: WouldRefuseRecord | null, unclassified = false): void {
        this.today().intents += 1;
        if (unclassified) this.data.unclassifiedIntents += 1;
        if (record) pushReviewed(this.data.wouldRefuse, record, this.data.wouldRefuseReview);
        this.persist(record !== null);
    }

    report(): ShadowReport {
        const totals = Object.values(this.data.cycles).reduce(
            (sum, c) => ({ agree: sum.agree + c.agree, diverge: sum.diverge + c.diverge }),
            { agree: 0, diverge: 0 },
        );
        const conclusive = totals.agree + totals.diverge;
        const days = Object.values(this.data.days);
        const activeTradingDays = days.filter((d) => d.cycles > 0 && d.intents > 0).length;
        const activityDays = days.filter((d) => d.activity > 0).length;
        const { divergenceReview: dr, wouldRefuseReview: wr } = this.data;
        const unreviewed = {
            divergences: dr.total - dr.reviewed,
            wouldRefuse: wr.total - wr.reviewed,
            lost: dr.lost + wr.lost,
        };
        const divergenceRate = conclusive === 0 ? 0 : totals.diverge / conclusive;
        return {
            since: new Date(this.data.since).toISOString(),
            activeTradingDays,
            switches: this.data.switches,
            reconnects: this.data.reconnects,
            activityDays,
            conclusiveCycles: conclusive,
            divergences: totals.diverge,
            divergenceRate,
            cycles: this.data.cycles,
            unclassifiedIntents: this.data.unclassifiedIntents,
            inconclusiveReasons: { ...this.data.inconclusiveReasons },
            unreviewed,
            criteriaMet: {
                activeTradingDays: activeTradingDays >= 3,
                switches: this.data.switches >= 10,
                reconnects: this.data.reconnects >= 5,
                activity: activityDays >= 1,
                divergenceRate: conclusive > 0 && divergenceRate < 0.001,
                reviewed: unreviewed.divergences === 0 && unreviewed.wouldRefuse === 0,
            },
            recentDivergences: this.data.divergences.slice(-20),
            recentWouldRefuse: this.data.wouldRefuse.slice(-20),
        };
    }

    /** Full records, for the review FEAT-0967 requires of every entry. */
    records(): { divergences: DivergenceRecord[]; wouldRefuse: WouldRefuseRecord[] } {
        return { divergences: [...this.data.divergences], wouldRefuse: [...this.data.wouldRefuse] };
    }

    /**
     * The human step of the promotion criteria: call it after reading every
     * record in `records()` and explaining each divergence. Records that were
     * evicted before this call stay owed (`unreviewed.lost`).
     */
    markReviewed(): void {
        const { divergenceReview: dr, wouldRefuseReview: wr } = this.data;
        dr.reviewed = dr.total - dr.lost;
        wr.reviewed = wr.total - wr.lost;
        this.persist(true);
    }

    clear(): void {
        this.data = fresh(this.now());
        this.teardownPending = false;
        this.lastDivergence = {};
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        try {
            this.store?.removeItem(SHADOW_STORAGE_KEY);
        } catch {
            // Nothing stored, nothing to clear.
        }
    }

    flush(): void {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        if (this.store) this.write();
    }
}
