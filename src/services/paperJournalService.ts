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
 * Paper trades in the journal — FEAT-0327.
 *
 * A simulated trade you cannot review afterwards has taught you nothing, and
 * reviewing is most of what paper trading is for. So a position opening writes
 * an `Open` entry immediately and closing completes it, rather than waiting
 * for a history poll the way the live path does — the simulator knows every
 * fill exactly, at the moment it happens, which is more than the live path can
 * say for itself.
 *
 * Reconciliation, not a change feed. Every pass reads the book and makes the
 * journal agree with it: a position with no linked entry gets one, a link
 * whose position is gone gets completed. That makes a missed notification, an
 * interrupted reload or a half-written pass self-correcting, where a cursor
 * over the fill list would drift silently and write the same trade twice.
 *
 * Class A on both sides (ADR-0001). Nothing here leaves the device.
 */

import { Decimal } from "decimal.js";
import { gridEntryPrice, gridOwnedAmount } from "../lib/gridPositionShare";
import { paperState, type PaperFill, type PaperPosition } from "../stores/paperTrading.svelte";
import { journalStorageService } from "./journalStorageService";
import { journalState } from "../stores/journal.svelte";
import { logger } from "./logger";
import type { JournalEntry } from "../stores/types";
import { generateId } from "../utils/utils";

interface FillTotals {
    openQty: Decimal;
    openNotional: Decimal;
    entryFee: Decimal;
    closeQty: Decimal;
    closeNotional: Decimal;
    exitFee: Decimal;
    /** Σ realised PnL over the closing fills, each already net of its own fee. */
    closeRealized: Decimal;
    lastCloseAt: number;
    /** FEAT-0812 — what caused the *last* close: the verdict belongs to it. */
    lastCloseBy?: "plan";
}

function sumFills(
    positionId: string,
    filter?: { origin: "bot" | "manual"; botId?: string },
): FillTotals {
    const totals: FillTotals = {
        openQty: new Decimal(0),
        openNotional: new Decimal(0),
        entryFee: new Decimal(0),
        closeQty: new Decimal(0),
        closeNotional: new Decimal(0),
        exitFee: new Decimal(0),
        closeRealized: new Decimal(0),
        lastCloseAt: 0,
        lastCloseBy: undefined,
    };

    for (const fill of paperState.fills as readonly PaperFill[]) {
        if (fill.positionId !== positionId) continue;
        const share = splitBotShare(fill, filter);
        if (share === null) continue;
        const { qty, fee, realizedPnl } = share;
        const price = new Decimal(fill.price);
        if (fill.tradeSide === "OPEN") {
            totals.openQty = totals.openQty.plus(qty);
            totals.openNotional = totals.openNotional.plus(price.times(qty));
            totals.entryFee = totals.entryFee.plus(fee);
        } else {
            totals.closeQty = totals.closeQty.plus(qty);
            totals.closeNotional = totals.closeNotional.plus(price.times(qty));
            totals.exitFee = totals.exitFee.plus(fee);
            totals.closeRealized = totals.closeRealized.plus(realizedPnl);
            // FEAT-0812 — the latest close wins, and a tie goes to the fill
            // recorded later: what ended the trade is the last thing that
            // happened to it, not the first.
            if (fill.createdAt >= totals.lastCloseAt) {
                totals.lastCloseAt = fill.createdAt;
                totals.lastCloseBy = fill.exitBy;
            }
        }
    }

    // Fallback to metadata if entry fee was evicted (500-fill cap). The entry fill
    // can be evicted while the position is still open, stranding the journal link.
    if (totals.entryFee.eq(0) && totals.openQty.eq(0)) {
        const meta = paperState.getPositionMetadata(positionId);
        if (meta) {
            totals.entryFee = new Decimal(meta.entryFee);
        }
    }

    return totals;
}

interface FillShare {
    qty: Decimal;
    fee: Decimal;
    realizedPnl: Decimal;
}

/**
 * The part of one fill that belongs to the share a filter asks for, or null
 * when none does. A close nobody attributed to the bot can still have taken
 * part of the bot's share (BUG-0865): that part goes to the bot, the rest to
 * the manual share.
 */
function splitBotShare(
    fill: PaperFill,
    filter?: { origin: "bot" | "manual"; botId?: string },
): FillShare | null {
    const whole: FillShare = {
        qty: new Decimal(fill.qty),
        fee: new Decimal(fill.fee),
        realizedPnl: new Decimal(fill.realizedPnl),
    };
    if (filter === undefined) return whole;
    if (fill.origin === "bot") {
        return filter.origin === "bot" && fill.botId === filter.botId ? whole : null;
    }
    const botPart: FillShare | null =
        fill.tradeSide === "CLOSE" && fill.botShareQty !== undefined
            ? {
                  qty: new Decimal(fill.botShareQty),
                  fee: new Decimal(fill.botShareFee ?? 0),
                  realizedPnl: new Decimal(fill.botShareRealizedPnl ?? 0),
              }
            : null;
    if (filter.origin === "bot") return botPart;
    if (botPart === null) return whole;
    const rest: FillShare = {
        qty: whole.qty.minus(botPart.qty),
        fee: whole.fee.minus(botPart.fee),
        realizedPnl: whole.realizedPnl.minus(botPart.realizedPnl),
    };
    return rest.qty.gt(0) ? rest : null;
}

/** Fills belonging to the share an entry describes, by the entry's own attribution. */
function totalsForEntry(positionId: string, entry: JournalEntry): FillTotals {
    if (entry.origin === "bot" && entry.botId) {
        return sumFills(positionId, { origin: "bot", botId: entry.botId });
    }
    if (entry.origin === "manual") return sumFills(positionId, { origin: "manual" });
    return sumFills(positionId);
}

/** Fills belonging to the share represented by the current position. */
function totalsForPosition(position: PaperPosition): FillTotals {
    if (position.origin === "bot" && position.botId) {
        return sumFills(position.positionId, { origin: "bot", botId: position.botId });
    }
    if (position.origin === "manual") {
        return sumFills(position.positionId, { origin: "manual" });
    }
    return sumFills(position.positionId);
}

/** The stop the position was taken with, from the plan resting against it. */
function plannedStop(position: PaperPosition): Decimal | null {
    const plan = paperState.orders.find(
        (o) => o.positionId === position.positionId && o.planType === "SL",
    );
    const price = plan?.triggerPrice;
    return price === undefined ? null : new Decimal(price);
}

/** The target the position was taken with, if one was attached. */
function plannedTarget(position: PaperPosition): Decimal | null {
    const plan = paperState.orders.find(
        (o) => o.positionId === position.positionId && o.planType === "TP",
    );
    const price = plan?.triggerPrice;
    return price === undefined ? null : new Decimal(price);
}

/**
 * What the trade risked: the distance to the stop over the size held.
 *
 * Zero when no stop was attached — an unknown risk reported as a number would
 * make every R multiple downstream a fiction, and zero is the value the R
 * calculation already treats as "not computable".
 */
function riskOf(position: PaperPosition, stop: Decimal | null): Decimal {
    if (stop === null || stop.lte(0)) return new Decimal(0);
    const entry = position.origin === "bot" ? gridEntryPrice(position) : new Decimal(position.entryPrice);
    const amount = position.origin === "bot" ? gridOwnedAmount(position) : new Decimal(position.amount);
    return entry.minus(stop).abs().times(amount);
}

class PaperJournalService {
    /**
     * Makes the journal agree with the simulated book.
     *
     * Cheap enough to call after every book change: it touches the journal
     * only when a position appeared, materially changed, or went away. Price
     * movement alone changes nothing here — rewriting an open entry on every
     * tick would serialise the whole journal to `localStorage` once a second
     * for an unrealised number the panel already shows live.
     */
    /** Positions whose entry a running restore refused, as last seen. */
    private owedOpenings = new Map<string, PaperPosition>();

    constructor() {
        // BUG-1081: a save can be kept out by another tab's write, or never
        // happen because the tab closed. The book remembers the verdict.
        journalStorageService.onKeptOut(() => this.settleBotVerdicts());
        void journalState.ready.then(() => this.settleBotVerdicts());
        // A successful restore reloads the page; only a failed one leaves work.
        journalStorageService.onRestoreEnded((replaced) => {
            if (replaced) {
                paperState.clearBotExits();
                this.owedOpenings.clear();
            } else {
                this.reconcile();
            }
        });
    }

    public reconcile(): void {
        if (!paperState.enabled) return;
        try {
            // A position closed meanwhile would otherwise never be journaled.
            for (const [positionId, position] of [...this.owedOpenings]) {
                // A book reset meanwhile leaves nothing to report.
                const inBook =
                    paperState.positions.some((p) => p.positionId === positionId) ||
                    paperState.fills.some((f) => f.positionId === positionId);
                if (inBook && paperState.journalLink(positionId) === undefined) this.createEntry(position);
                else this.owedOpenings.delete(positionId);
            }
            this.settleBotVerdicts();
            this.completeBotShareEntries();
            this.openEntries();
            this.completeClosedEntries();
        } catch (e) {
            // A journal that cannot be written must not take the simulated
            // book down with it. The book is the record; this is the report.
            logger.warn("market", "[Paper] Journal reconciliation failed", e);
        }
    }

    /**
     * Records that a bot's own exit lane closed this position — FEAT-0812.
     *
     * Called by the exit lane after the close actually went through, never on
     * an attempt: a refused close leaves the position open, and a verdict
     * written for it would label the trader's later manual close as the bot's.
     *
     * Addressed by `tradeId`, not by the journal link, because the link is
     * cleared the moment the entry completes and the close lane resolves
     * after that. Both orders converge on the same answer: completion writes
     * "manual" unless a verdict is already there, and this overwrites that
     * when the report arrives late.
     */
    public recordBotExit(positionId: string): void {
        // The newest match, not the first. `resetBook` used to rewind the id
        // counter while the journal kept its entries, so a book stored before
        // that fix can hold an older entry carrying this very `tradeId` — and
        // the first match would move the verdict onto a trade this bot never
        // touched, leaving the one it did close reading as manual
        // (Devin review). Entries are appended, so the last match is the live
        // one.
        const entry = this.newestBotEntry(positionId);
        if (entry === undefined) {
            // Not readable yet: owed until the journal can answer.
            if (journalState.isRestoring || journalState.hydrationState !== "ready") {
                paperState.oweBotExit(positionId);
            } else {
                paperState.settleOwedBotExit(positionId);
            }
            return;
        }
        paperState.markBotExit(String(entry.id));
        paperState.settleOwedBotExit(positionId);
        this.applyBotVerdicts();
    }

    private settleBotVerdicts(): void {
        for (const positionId of [...paperState.owedBotExits]) this.recordBotExit(positionId);
        this.applyBotVerdicts();
    }

    /**
     * By entry id: a reset book reuses position ids, never entry ids. A mark is
     * dropped once the verdict is stored, so a later change to it stays.
     */
    private applyBotVerdicts(): void {
        const marked = new Set(paperState.botExitEntries);
        if (marked.size === 0) return;
        const written: string[] = [];
        for (const entry of journalState.entries) {
            const id = String(entry.id);
            if (!marked.has(id)) continue;
            // Refused during a restore: the mark stays for the next pass.
            if (entry.exitOrigin === "bot" || journalState.updateEntry({ ...entry, exitOrigin: "bot" })) {
                written.push(id);
            } else {
                logger.warn("market", "[Paper] Bot exit verdict not written yet");
            }
        }
        if (written.length === 0) return;
        void journalState.flush().then((stored) => {
            if (!stored) return;
            // Read again: another tab's version may have been read in meanwhile.
            paperState.unmarkBotExits(
                written.filter((id) =>
                    journalState.entries.some((e) => String(e.id) === id && e.exitOrigin === "bot"),
                ),
            );
        });
    }

    private newestBotEntry(positionId: string): JournalEntry | undefined {
        const entries = journalState.entries;
        for (let i = entries.length - 1; i >= 0; i--) {
            if (entries[i].tradeId === positionId && entries[i].origin === "bot") return entries[i];
        }
        return undefined;
    }

    /** Creates or refreshes the entry following each open position. */
    private openEntries(): void {
        if (journalState.hydrationState !== "ready") return;
        for (const position of paperState.positions) {
            const linked = paperState.journalLink(position.positionId);
            if (linked === undefined) {
                this.createEntry(position);
                continue;
            }
            const existing = journalState.entries.find((e) => e.id === linked);
            if (existing === undefined) {
                // The user deleted it. That is their record to delete, so the
                // link goes rather than the entry coming back.
                paperState.clearJournalLink(position.positionId);
                continue;
            }
            this.refreshOpenEntry(existing, position);
        }
    }

    private createEntry(position: PaperPosition): void {
        // Booked already, by another tab (BUG-1081): link it, never book twice.
        // The open time too: an old book reused position ids.
        const openedAt = new Date(position.openedAt).toISOString();
        // Closed by hand counts as booked. An entry this service completed
        // carries a closing fill's time, and a remainder gets its own entry.
        const closedAt = new Set(
            paperState.fills
                .filter((f) => f.positionId === position.positionId && f.tradeSide === "CLOSE")
                .map((f) => new Date(f.createdAt).toISOString()),
        );
        const booked = journalState.entries.find(
            (e) =>
                e.isPaper === true &&
                (e.status === "Open" || e.exitDate === undefined || !closedAt.has(e.exitDate)) &&
                e.tradeId === position.positionId &&
                e.entryDate === openedAt &&
                e.botId === position.botId,
        );
        if (booked !== undefined) {
            paperState.setJournalLink(position.positionId, String(booked.id));
            this.owedOpenings.delete(position.positionId);
            return;
        }
        const stop = plannedStop(position);
        const target = plannedTarget(position);
        const totals = totalsForPosition(position);
        const risk = riskOf(position, stop);
        const shareAmount = position.origin === "bot" ? gridOwnedAmount(position) : new Decimal(position.amount);
        const shareEntry = position.origin === "bot" ? gridEntryPrice(position) : new Decimal(position.entryPrice);
        const accountSize = new Decimal(
            position.accountSizeAtEntry ?? paperState.balance.toString(),
        );

        const entry: JournalEntry = {
            id: generateId(),
            // Traceable back to the simulated position it describes, the way
            // a synced live entry carries the venue's position id.
            tradeId: position.positionId,
            date: new Date(position.openedAt).toISOString(),
            entryDate: new Date(position.openedAt).toISOString(),
            symbol: position.symbol,
            tradeType: position.side,
            status: "Open",
            accountSize,
            riskPercentage: accountSize.gt(0)
                ? risk.div(accountSize).times(100)
                : new Decimal(0),
            leverage: new Decimal(position.leverage),
            fees: totals.entryFee,
            entryPrice: shareEntry,
            stopLossPrice: stop ?? new Decimal(0),
            totalRR: new Decimal(0),
            totalNetProfit: new Decimal(0),
            riskAmount: risk,
            totalFees: totals.entryFee,
            entryFee: totals.entryFee,
            entryFeeType: "taker",
            maxPotentialProfit:
                target !== null
                    ? target.minus(shareEntry).abs().times(shareAmount)
                    : new Decimal(0),
            notes: "",
            targets:
                target !== null
                    ? [{ price: target, percent: new Decimal(100), isLocked: false }]
                    : [],
            calculatedTpDetails: [],
            positionSize: shareAmount,
            // FEAT-0806 — attribution copied once from the position, as a
            // recorded fact: the entry owns its copy, so a rule deleted later
            // never erases the track record, and an entry written before
            // this change stays unattributed ("manual or unknown").
            ...(position.origin !== undefined || position.botId !== undefined
                ? {
                      origin: position.origin,
                      botId: position.botId,
                      ruleId: position.ruleId,
                      strategyHash: position.strategyHash,
                  }
                : {}),
            isManual: false,
            isPaper: true,
            tags: [],
        };

        // `addEntry` refuses when the user has asked not to journal simulated
        // fills. No link is stored then, so the close writes nothing either —
        // the setting drops the trade at the door rather than leaving a half
        // record behind.
        if (journalState.addEntry(entry)) {
            paperState.setJournalLink(position.positionId, String(entry.id));
            this.owedOpenings.delete(position.positionId);
        } else if (journalState.isRestoring) {
            this.owedOpenings.set(position.positionId, position);
        } else {
            this.owedOpenings.delete(position.positionId);
        }
    }

    /**
     * Keeps an open entry current with adds and partial closes.
     *
     * Guarded on the numbers that describe the trade, not on the clock: a
     * position whose size, basis and realised total are unchanged has nothing
     * new to say, whatever the price did.
     *
     * Risk is frozen at entry: after a partial close, riskAmount stays the same
     * even though position size decreased. This prevents the denominator from
     * shrinking incorrectly and inflating the R-multiple on the remainder.
     */
    private refreshOpenEntry(existing: JournalEntry, position: PaperPosition): void {
        const totals = totalsForPosition(position);
        const stop = plannedStop(position) ?? existing.stopLossPrice;
        const size = position.origin === "bot" ? gridOwnedAmount(position) : new Decimal(position.amount);
        const entryPrice = position.origin === "bot" ? gridEntryPrice(position) : new Decimal(position.entryPrice);
        const realized = totals.closeRealized;

        const unchanged =
            existing.positionSize?.eq(size) === true &&
            existing.entryPrice?.eq(entryPrice) === true &&
            existing.totalFees.eq(totals.entryFee.plus(totals.exitFee)) &&
            (existing.realizedPnl ?? new Decimal(0)).eq(realized) &&
            existing.stopLossPrice.eq(stop);
        if (unchanged) return;

        // Risk frozen at entry: use the stored amount if available, else fall back to
        // existing riskAmount (from journal) or calculate if this is the first refresh.
        let risk = new Decimal(position.riskAmountAtEntry ?? existing.riskAmount ?? 0);
        if (risk.eq(0) && stop.gt(0)) {
            // No frozen risk yet (stop wasn't known at open, or first refresh after stop was added).
            // Calculate it once; future partials will use this frozen value.
            risk = riskOf(position, stop);
            // Store the frozen risk back to the position so it stays frozen on subsequent refreshes.
            const updatedPositions = paperState.positions.map((p) =>
                p.positionId === position.positionId
                    ? { ...p, riskAmountAtEntry: risk.toString() }
                    : p,
            );
            paperState.setPositions(updatedPositions);
        }

        journalState.updateEntry({
            ...existing,
            entryPrice,
            positionSize: size,
            stopLossPrice: stop,
            riskAmount: risk,
            riskPercentage: existing.accountSize.gt(0)
                ? risk.div(existing.accountSize).times(100)
                : new Decimal(0),
            leverage: new Decimal(position.leverage),
            entryFee: totals.entryFee,
            exitFee: totals.exitFee,
            fees: totals.entryFee,
            totalFees: totals.entryFee.plus(totals.exitFee),
            realizedPnl: realized,
        });
    }

    /**
     * A bot-only close can finish the bot's trade while a permitted manual
     * remainder keeps the same paper position alive. Complete the bot entry
     * from bot-attributed fills; openEntries then creates a fresh manual entry.
     */
    private completeBotShareEntries(): void {
        const openByPosition = new Map(
            paperState.positions.map((position) => [position.positionId, position]),
        );
        for (const fill of paperState.fills) {
            if (fill.tradeSide !== "CLOSE" || fill.origin !== "bot" || !fill.botId) continue;
            const position = openByPosition.get(fill.positionId);
            const owned = position
                ? position.origin === "bot" &&
                  position.botId === fill.botId &&
                  (position.gridOwnedAmount
                      ? new Decimal(position.gridOwnedAmount).gt(0)
                      : new Decimal(position.amount).gt(0))
                : false;
            if (owned) continue;

            let entry: JournalEntry | undefined;
            for (let i = journalState.entries.length - 1; i >= 0; i--) {
                const candidate = journalState.entries[i];
                if (
                    candidate.tradeId === fill.positionId &&
                    candidate.origin === "bot" &&
                    candidate.status === "Open"
                ) {
                    entry = candidate;
                    break;
                }
            }
            if (entry === undefined) continue;
            this.completeEntry(
                fill.positionId,
                String(entry.id),
                sumFills(fill.positionId, { origin: "bot", botId: fill.botId }),
            );
        }
    }

    /**
     * Completes the entry of every position that has gone away.
     *
     * A link outliving its position is exactly the signal that the trade
     * finished — the simulator removes a position the moment its last unit is
     * closed, and the fills it left behind say at what prices.
     */
    private completeClosedEntries(): void {
        const open = new Set(paperState.positions.map((p) => p.positionId));
        for (const fill of paperState.fills) {
            if (open.has(fill.positionId)) continue;
            const linked = paperState.journalLink(fill.positionId);
            if (linked === undefined) continue;
            this.completeEntry(fill.positionId, linked);
        }
    }

    private completeEntry(
        positionId: string,
        entryId: string,
        given?: FillTotals,
    ): void {
        const existing = journalState.entries.find((e) => e.id === entryId);
        if (existing === undefined) {
            paperState.clearJournalLink(positionId);
            return;
        }
        // BUG-0865 — an entry describes one share of the position; the fills
        // it is completed from are that share's, whoever closed the position.
        const totals = given ?? totalsForEntry(positionId, existing);

        if (totals.closeQty.lte(0)) {
            // Nothing closed, yet the position is gone. Not a state the
            // simulator produces; leaving the entry alone beats writing an
            // exit price derived from no fill at all.
            paperState.clearJournalLink(positionId);
            return;
        }

        const exitPrice = totals.closeNotional.div(totals.closeQty);
        // Each closing fill's realised PnL is already net of its own exit fee;
        // the entry fee was charged separately when the position opened, so it
        // is the one cost still to come off.
        const netProfit = totals.closeRealized.minus(totals.entryFee);
        const risk = existing.riskAmount ?? new Decimal(0);

        // FEAT-0812 — the other end of FEAT-0806's attribution. A bot's trade
        // gets a verdict about its exit; a verdict already recorded by the
        // exit lane stands, and everything else was ended by a human. Only
        // bot-opened entries carry it: "a manual trade was closed manually"
        // is a field that says nothing, and an unattributed entry has no bot
        // whose exit could be judged.
        // A verdict the exit lane already reported stands. Otherwise the
        // closing fills answer it: a plan the position was taken with fired,
        // which for a bot's position is the bot's own stop (FEAT-0812 — the
        // entry lane sends `stopLossPrice` with every bot entry, so reading a
        // fired stop as human intervention dropped exactly the losing trades
        // out of the headline figures). Anything else was a person.
        const exitOrigin: "bot" | "manual" | undefined =
            existing.origin === "bot"
                ? (existing.exitOrigin ??
                      (totals.lastCloseBy === "plan" ? "bot" : "manual"))
                : undefined;

        // Refused during a restore: the link stays, so it is completed later.
        const completed = journalState.updateEntry({
            ...existing,
            ...(exitOrigin !== undefined ? { exitOrigin } : {}),
            status: netProfit.gte(0) ? "Won" : "Lost",
            exitPrice,
            exitDate: new Date(totals.lastCloseAt).toISOString(),
            totalNetProfit: netProfit,
            realizedPnl: netProfit,
            entryFee: totals.entryFee,
            exitFee: totals.exitFee,
            exitFeeType: "taker",
            fees: totals.entryFee.plus(totals.exitFee),
            totalFees: totals.entryFee.plus(totals.exitFee),
            totalRR: risk.gt(0) ? netProfit.div(risk) : new Decimal(0),
            positionSize: totals.closeQty,
        });
        if (completed) {
            paperState.clearJournalLink(positionId);
        }
    }
}

export const paperJournalService = new PaperJournalService();
