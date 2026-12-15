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
/** Counters are written at most this often; events are written at once. */
const PERSIST_INTERVAL_MS = 15_000;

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

interface ShadowData {
    v: 1;
    since: number;
    days: Record<string, DayStats>;
    switches: number;
    reconnects: number;
    unclassifiedIntents: number;
    cycles: Record<SyncInput, Record<CycleOutcome, number>>;
    divergences: DivergenceRecord[];
    wouldRefuse: WouldRefuseRecord[];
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
        divergences: [],
        wouldRefuse: [],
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
    if (Array.isArray(parsed.divergences)) base.divergences = parsed.divergences.filter(isRecord) as unknown as DivergenceRecord[];
    if (Array.isArray(parsed.wouldRefuse)) base.wouldRefuse = parsed.wouldRefuse.filter(isRecord) as unknown as WouldRefuseRecord[];
    return base;
}

function dayKey(at: number): string {
    const d = new Date(at);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pushBounded<T>(list: T[], item: T): void {
    list.push(item);
    if (list.length > SHADOW_RING_SIZE) list.splice(0, list.length - SHADOW_RING_SIZE);
}

export interface ShadowReport {
    since: string;
    activeTradingDays: number;
    switches: number;
    reconnects: number;
    activitySessions: number;
    conclusiveCycles: number;
    divergences: number;
    divergenceRate: number;
    cycles: ShadowData["cycles"];
    unclassifiedIntents: number;
    /** FEAT-0967 promotion criteria; review of every record is still a human's job. */
    criteriaMet: {
        activeTradingDays: boolean;
        switches: boolean;
        reconnects: boolean;
        activity: boolean;
        divergenceRate: boolean;
    };
    recentDivergences: DivergenceRecord[];
    recentWouldRefuse: WouldRefuseRecord[];
}

export class ShadowLog {
    private data: ShadowData;
    private lastPersist = 0;
    private teardownPending = false;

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

    private persist(force: boolean): void {
        const now = this.now();
        if (!force && now - this.lastPersist < PERSIST_INTERVAL_MS) return; // audit: safe — epoch-ms age
        this.lastPersist = now;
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
        if (outcome === "inconclusive") return this.persist(false);
        const day = this.today();
        day.cycles += 1;
        if (outcome === "diverge") {
            day.divergences += 1;
            pushBounded(this.data.divergences, { at: this.now(), input, detail });
            return this.persist(true);
        }
        this.persist(false);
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
        if (record) pushBounded(this.data.wouldRefuse, record);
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
        const activitySessions = days.filter((d) => d.activity > 0).length;
        const divergenceRate = conclusive === 0 ? 0 : totals.diverge / conclusive;
        return {
            since: new Date(this.data.since).toISOString(),
            activeTradingDays,
            switches: this.data.switches,
            reconnects: this.data.reconnects,
            activitySessions,
            conclusiveCycles: conclusive,
            divergences: totals.diverge,
            divergenceRate,
            cycles: this.data.cycles,
            unclassifiedIntents: this.data.unclassifiedIntents,
            criteriaMet: {
                activeTradingDays: activeTradingDays >= 3,
                switches: this.data.switches >= 10,
                reconnects: this.data.reconnects >= 5,
                activity: activitySessions >= 1,
                divergenceRate: conclusive > 0 && divergenceRate < 0.001,
            },
            recentDivergences: this.data.divergences.slice(-20),
            recentWouldRefuse: this.data.wouldRefuse.slice(-20),
        };
    }

    /** Full records, for the review FEAT-0967 requires of every entry. */
    records(): { divergences: DivergenceRecord[]; wouldRefuse: WouldRefuseRecord[] } {
        return { divergences: [...this.data.divergences], wouldRefuse: [...this.data.wouldRefuse] };
    }

    clear(): void {
        this.data = fresh(this.now());
        this.teardownPending = false;
        try {
            this.store?.removeItem(SHADOW_STORAGE_KEY);
        } catch {
            // Nothing stored, nothing to clear.
        }
    }

    flush(): void {
        this.persist(true);
    }
}
