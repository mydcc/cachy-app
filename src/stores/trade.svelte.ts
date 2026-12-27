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

import { browser } from "$app/env";
import { untrack } from "svelte";
import { CONSTANTS } from "../lib/constants";
import { normalizeSymbol } from "../utils/symbolUtils";
import { debounce } from "../utils/utils";
import { Decimal } from "decimal.js";
import { safeJsonParse } from "../utils/safeJson";
import { z } from "zod";
import type { CurrentTradeData } from "./types";
import { safeLocalStorage } from "../utils/storageWrapper";
import { normalizeTradeDirection } from "../lib/tradeDirection";
import { get } from "svelte/store";
import { _, i18nReady } from "../locales/i18n";
import { toastService } from "../services/toastService.svelte";
import {
  emptySymbolInputs,
  enteredInputs,
  symbolKey,
  type ClearedInput,
  type SymbolBoundInputs,
} from "../lib/symbolInputs";

// Re-using types might require importing AppState or redefining what we need
// Ideally we import AppState, but let's define the shape here for clarity/independence or import if needed.
// For now, I will mirror the structure.

export interface TradeTarget {
  price: string | null;
  percent: string | null;
  isLocked: boolean;
}

export interface TradeStateSnapshot {
  tradeType: string;
  accountSize: string;
  riskPercentage: string;
  entryPrice: string | null;
  stopLossPrice: string | null;
  leverage: string | null;
  fees: string | null;
  symbol: string;
  atrValue: string | null;
  atrMultiplier: string | null;
  useAtrSl: boolean;
  atrMode: "auto" | "manual";
  atrTimeframe: string;
  analysisTimeframe: string;
  tradeNotes: string;
  tags: string[];
  targets: TradeTarget[];
  isPositionSizeLocked: boolean;
  lockedPositionSize: Decimal | null;
  isRiskAmountLocked: boolean;
  riskAmount: string | null;
  journalSearchQuery: string;
  journalFilterStatus: string;
  currentTradeData: CurrentTradeData | null;
  remoteLeverage: Decimal | undefined;
  /**
   * When the exchange last confirmed leverage/margin mode, epoch ms.
   * FEAT-0011's gate refuses an opening order whose account state is older
   * than its freshness window, so this is what makes an `open` verifiable
   * rather than permanently stale.
   */
  remoteAccountStateAt: number | undefined;
  remoteMarginMode: string | undefined;
  /**
   * FEAT-0253: the account's *effective* maker/taker rates, as PERCENTAGES,
   * derived from its own fills (`fee / (price × qty)` grouped by `roleType`).
   * `undefined` means no fill of that role has been seen — never zero, which
   * would size positions as if trading were free.
   */
  remoteMakerFee: Decimal | undefined;
  remoteTakerFee: Decimal | undefined;
  /** How many fills backed each derived rate — shown as its provenance. */
  remoteFeeSamples: { maker?: number; taker?: number };
  /**
   * Which venue's fills those rates came from. Without it, switching the
   * active exchange would keep showing the previous venue's rates under a
   * "from broker" badge — a rate *this* broker never charged, presented as if
   * it had. The provenance rule is the point of the feature, so the source is
   * carried with the number rather than assumed.
   */
  remoteFeeExchange: string | undefined;
  feeMode: "maker_taker" | "flat";
  /**
   * FEAT-0253: which order type the entry leg will be placed as, so the
   * calculator can charge it the matching rate (`limit` → maker, everything
   * else → taker). Structurally `OrderEntryType`, spelled out rather than
   * imported so this store keeps no dependency on the exchange layer.
   * Transient and defaulting to `market`: after a reload the conservative,
   * expensive assumption is the one in force.
   */
  entryOrderType: "market" | "limit" | "trigger";
  /**
   * FEAT-0253: the resolved per-leg rates, as PERCENTAGES. `GeneralInputs`
   * writes them the same way it mirrors `fees` — it is the component that
   * knows which role each leg pays — and `calculatorService` passes them into
   * `TradeValues`. Both fall back to `fees` when undefined, so nothing that
   * predates the split changes behaviour.
   */
  entryFees: Decimal | undefined;
  exitFees: Decimal | undefined;
}

const LOCAL_STORAGE_KEY = CONSTANTS.LOCAL_STORAGE_TRADE_KEY;

export interface SymbolRefreshInput {
  symbol: string;
  provider?: "bitunix" | "bitget" | string;
  /** Fresh entry price to adopt; when omitted (or an empty string) the current one is kept. */
  entryPrice?: string | null;
}

export interface SymbolRefreshReport {
  ok: boolean;
  symbol: string;
  /**
   * Stop-strategy fields this refresh deliberately left untouched — the
   * BUG-0556 contract. A refresh loads market context; it never changes
   * the risk model. Changing the stop strategy is an explicit user choice
   * (`toggleAtrInputs`, `setAtrMode`, the bound controls, a preset load).
   * On a change of symbol only the choices stay; the stop price and the ATR
   * value belonged to the old symbol (BUG-1016).
   */
  preserved: Array<
    "useAtrSl" | "atrMode" | "stopLossPrice" | "atrValue" | "atrMultiplier"
  >;
  /** What the trader has to enter again; empty for the same symbol. */
  cleared: ClearedInput[];
  reason?: string;
}

const STOP_STRATEGY_FIELDS: SymbolRefreshReport["preserved"] = [
  "useAtrSl",
  "atrMode",
  "stopLossPrice",
  "atrValue",
  "atrMultiplier",
];

/** The part of the stop strategy that is a choice, not a price. */
const STOP_CHOICE_FIELDS: SymbolRefreshReport["preserved"] = [
  "useAtrSl",
  "atrMode",
  "atrMultiplier",
];

// State is string-only, but persisted state written by earlier versions may
// still hold native numbers. Normalize them here instead of rejecting them —
// a rejected parse resets the whole trade state and destroys the user's notes,
// tags and targets along with it.
const legacyNumericString = z
  .union([z.string(), z.number().finite()])
  .transform((val) => String(val));

// Define Zod Schema for TradeTarget
const TradeTargetSchema = z.object({
  price: legacyNumericString.nullable(),
  percent: legacyNumericString.nullable(),
  isLocked: z.boolean(),
});

const stringSchema = legacyNumericString
  .refine(
    (val) => val === "" || /^-?\d*\.?\d*$/.test(val),
    "Must be a valid number"
  )
  .nullable();

// Required string schema (not nullable) for accountSize/riskPercentage which have defaults
const requiredStringSchema = legacyNumericString;

// Define Zod Schema for TradeState
const TradeStateSchema = z.object({
  tradeType: z.string().transform(normalizeTradeDirection),
  accountSize: requiredStringSchema,
  riskPercentage: requiredStringSchema,
  entryPrice: stringSchema,
  stopLossPrice: stringSchema,
  leverage: stringSchema,
  fees: stringSchema,
  symbol: z.string(),
  atrValue: stringSchema,
  atrMultiplier: stringSchema,
  useAtrSl: z.boolean(),
  atrMode: z.enum(["auto", "manual"]).catch("auto"),
  atrTimeframe: z.string(),
  analysisTimeframe: z.string().optional().default("1h"),
  tradeNotes: z.string(),
  tags: z.array(z.string()).max(50).optional().default([]),
  targets: z.array(TradeTargetSchema).max(20).optional(),
  isPositionSizeLocked: z.boolean(),
  lockedPositionSize: z.union([z.string(), z.number(), z.null()]).transform(val => {
    if (val === null) return null;
    return new Decimal(val);
  }).nullable(),
  isRiskAmountLocked: z.boolean(),
  riskAmount: stringSchema,
  journalSearchQuery: z.string().optional().default(""),
  journalFilterStatus: z.string().optional().default("all"),
});

export const INITIAL_TRADE_STATE = {
  tradeType: CONSTANTS.TRADE_TYPE_LONG,
  accountSize: "1000",
  riskPercentage: "1",
  entryPrice: null as string | null,
  stopLossPrice: null as string | null,
  leverage: CONSTANTS.DEFAULT_LEVERAGE, // String in constants?
  fees: CONSTANTS.DEFAULT_FEES,
  symbol: "BTCUSDT",
  atrValue: null as string | null,
  atrMultiplier: "1.2",
  useAtrSl: true,
  atrMode: "auto" as "auto" | "manual",
  atrTimeframe: "5m",
  analysisTimeframe: "1h",
  tradeNotes: "",
  tags: [] as string[],
  targets: [{ price: null, percent: "100", isLocked: false }] as TradeTarget[],
  isPositionSizeLocked: false,
  lockedPositionSize: null as Decimal | null,
  isRiskAmountLocked: false,
  riskAmount: null as string | null,
  journalSearchQuery: "",
  journalFilterStatus: "all",
  // Transient / Remote data placeholders
  currentTradeData: null as CurrentTradeData | null,
  remoteLeverage: undefined as Decimal | undefined,
  remoteAccountStateAt: undefined as number | undefined,
  remoteMarginMode: undefined as string | undefined,
  remoteMakerFee: undefined as Decimal | undefined,
  remoteTakerFee: undefined as Decimal | undefined,
  remoteFeeSamples: {} as { maker?: number; taker?: number },
  remoteFeeExchange: undefined as string | undefined,
  feeMode: "maker_taker" as "maker_taker" | "flat",
  entryOrderType: "market" as "market" | "limit" | "trigger",
  entryFees: undefined as Decimal | undefined,
  exitFees: undefined as Decimal | undefined,
};

class TradeManager {
  tradeType = $state<string>(INITIAL_TRADE_STATE.tradeType);
  accountSize = $state<string>(INITIAL_TRADE_STATE.accountSize);
  riskPercentage = $state<string>(INITIAL_TRADE_STATE.riskPercentage);
  entryPrice = $state<string | null>(INITIAL_TRADE_STATE.entryPrice);
  stopLossPrice = $state<string | null>(INITIAL_TRADE_STATE.stopLossPrice);
  leverage = $state<string | null>(INITIAL_TRADE_STATE.leverage);
  fees = $state<string | null>(INITIAL_TRADE_STATE.fees);
  private activeSymbol = $state<string>(INITIAL_TRADE_STATE.symbol);
  /**
   * The symbol the values in the form were entered for. Differs from `symbol`
   * only while the symbol field is empty: the values then wait for the next
   * symbol to decide whether they still apply.
   */
  private inputsSymbol = INITIAL_TRADE_STATE.symbol;
  /** What a change of symbol removed and the trader has to enter again. */
  clearedInputs = $state<ClearedInput[]>([]);
  atrValue = $state<string | null>(INITIAL_TRADE_STATE.atrValue);
  atrMultiplier = $state<string | null>(INITIAL_TRADE_STATE.atrMultiplier);
  useAtrSl = $state<boolean>(INITIAL_TRADE_STATE.useAtrSl);
  atrMode = $state<"auto" | "manual">(INITIAL_TRADE_STATE.atrMode);
  atrTimeframe = $state<string>(INITIAL_TRADE_STATE.atrTimeframe);
  analysisTimeframe = $state<string>(INITIAL_TRADE_STATE.analysisTimeframe);
  tradeNotes = $state<string>(INITIAL_TRADE_STATE.tradeNotes);
  tags = $state<string[]>(INITIAL_TRADE_STATE.tags);
  targets = $state<TradeTarget[]>(INITIAL_TRADE_STATE.targets);
  isPositionSizeLocked = $state<boolean>(INITIAL_TRADE_STATE.isPositionSizeLocked);
  lockedPositionSize = $state<Decimal | null>(INITIAL_TRADE_STATE.lockedPositionSize);
  isRiskAmountLocked = $state<boolean>(INITIAL_TRADE_STATE.isRiskAmountLocked);
  riskAmount = $state<string | null>(INITIAL_TRADE_STATE.riskAmount);
  journalSearchQuery = $state<string>(INITIAL_TRADE_STATE.journalSearchQuery);
  journalFilterStatus = $state<string>(INITIAL_TRADE_STATE.journalFilterStatus);

  // Transient
  /**
   * Holds current active trade data fetched from API/WS.
   * Can be used to sync UI with real position state.
   */
  currentTradeData = $state<CurrentTradeData | null>(INITIAL_TRADE_STATE.currentTradeData);
  remoteLeverage = $state<Decimal | undefined>(INITIAL_TRADE_STATE.remoteLeverage);
  remoteAccountStateAt = $state<number | undefined>(
    INITIAL_TRADE_STATE.remoteAccountStateAt,
  );
  remoteMarginMode = $state(INITIAL_TRADE_STATE.remoteMarginMode);
  remoteMakerFee = $state<Decimal | undefined>(INITIAL_TRADE_STATE.remoteMakerFee);
  remoteTakerFee = $state<Decimal | undefined>(INITIAL_TRADE_STATE.remoteTakerFee);
  remoteFeeSamples = $state<{ maker?: number; taker?: number }>({
    ...INITIAL_TRADE_STATE.remoteFeeSamples,
  });
  remoteFeeExchange = $state<string | undefined>(
    INITIAL_TRADE_STATE.remoteFeeExchange,
  );
  feeMode = $state(INITIAL_TRADE_STATE.feeMode);
  entryOrderType = $state<"market" | "limit" | "trigger">(
    INITIAL_TRADE_STATE.entryOrderType,
  );
  entryFees = $state<Decimal | undefined>(INITIAL_TRADE_STATE.entryFees);
  exitFees = $state<Decimal | undefined>(INITIAL_TRADE_STATE.exitFees);
  // Number in the browser, Timeout under Node — ReturnType covers both.
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * BUG-0962: a draft that could not be written must be announced once, not on
   * every debounce tick. The store keeps the last state in memory either way;
   * there is nothing to retry into a full quota.
   */
  private draftSaveFailureSurfaced = false;

  get symbol(): string {
    return this.activeSymbol;
  }

  /**
   * BUG-1016: an accessor, so no way of changing the symbol can skip the
   * clearing — not `update`, not a `bind:`, not a plain assignment.
   */
  set symbol(next: string) {
    this.activeSymbol = next;
    if (!this.isOtherSymbol(next)) return;
    this.inputsSymbol = next;
    // Typing a symbol passes through others ("LIN" on the way to "LINK"), so
    // what is already missing stays in the notice.
    const removed = enteredInputs(this);
    const missing = this.clearedInputs.filter((field) => !removed.includes(field));
    Object.assign(this, emptySymbolInputs(this));
    this.clearedInputs = [...missing, ...removed];
  }

  /** Whether `next` names another contract than the values in the form. */
  private isOtherSymbol(next: string | undefined): next is string {
    const key = symbolKey(next);
    return key !== "" && key !== symbolKey(this.inputsSymbol);
  }

  constructor() {
    if (browser) {
      this.load();

      // Auto-save effect
      $effect.root(() => {
        $effect(() => {
          // Explicitly track dependencies by reading snapshot
          const snap = this.getSnapshot();
          this.saveDebounced(snap);

          // Debounced update for in-memory listeners (UI sync, etc.)
          untrack(() => {
            if (this.notifyTimer) clearTimeout(this.notifyTimer);
            this.notifyTimer = setTimeout(() => {
              this.notifyListeners(snap);
            }, 50);
          });
        });
      });
    }
  }

  private load() {
    try {
      const stored = safeLocalStorage.getItem(LOCAL_STORAGE_KEY);
      if (stored) {
        const parsed = safeJsonParse(stored);

        // Use Zod for validation and cleaning
        const result = TradeStateSchema.safeParse(parsed);

        if (result.success) {
          const data = result.data;
          this.tradeType = data.tradeType;
          this.accountSize = data.accountSize;
          this.riskPercentage = data.riskPercentage;
          this.entryPrice = data.entryPrice;
          this.stopLossPrice = data.stopLossPrice;
          this.leverage = data.leverage;
          this.fees = data.fees;
          // BUG-0599 — canonicalize on the way in. This snapshot is Class A
          // data on the user's device and may have been written before the V1
          // `_UMCBL` suffix stopped being produced, in which case `data.symbol`
          // is `BTCUSDT_UMCBL` while every `normalizeSymbol` call from here on
          // yields `BTCUSDT`. Restoring it raw would leave the resumed symbol
          // unfindable in every store keyed by the canonical form. The empty
          // provider is honest rather than a placeholder: no venue context is
          // available here (the snapshot does not carry one, and pulling in
          // settingsState would invert the store dependency), and since
          // BUG-0599 normalization is venue-independent anyway.
          // Not through the accessor: the draft's values belong to its own
          // symbol, so restoring it must clear nothing (BUG-1016). An empty
          // symbol leaves their origin unknown, so the next one clears them.
          this.activeSymbol = normalizeSymbol(data.symbol, "");
          this.inputsSymbol = this.activeSymbol;
          this.atrValue = data.atrValue;
          this.atrMultiplier = data.atrMultiplier;
          this.useAtrSl = data.useAtrSl;
          this.atrMode = data.atrMode;
          this.atrTimeframe = data.atrTimeframe;
          this.analysisTimeframe = data.analysisTimeframe;
          this.tradeNotes = data.tradeNotes;
          // Security Hardening: Cap tags to 50
          this.tags = (data.tags || []).slice(0, 50);
          this.journalSearchQuery = data.journalSearchQuery;
          this.journalFilterStatus = data.journalFilterStatus;

          // Handle Decimal/Special fields
          this.isPositionSizeLocked = data.isPositionSizeLocked;
          this.lockedPositionSize = data.lockedPositionSize;
          this.isRiskAmountLocked = data.isRiskAmountLocked;
          this.riskAmount = data.riskAmount;

          // Logic for targets
          const hasAnyPrice = data.targets?.some(
            (t: TradeTarget) => {
              if (t.price === null) return false;
              try {
                return !new Decimal(t.price).isZero();
              } catch {
                return false;
              }
            },
          );
          if (!data.targets || data.targets.length === 0 || !hasAnyPrice) {
            this.targets = structuredClone(INITIAL_TRADE_STATE.targets);
          } else {
            // Security Hardening: Cap targets to 20
            this.targets = data.targets.slice(0, 20);
          }

        } else {
          if (import.meta.env.DEV) {
            console.warn("Trade state validation failed, using defaults", result.error);
          }
          this.resetToDefaults();
        }

      } else {
        this.resetToDefaults();
      }
    } catch (e) {
      if (import.meta.env.DEV) {
        console.error("Failed to load trade state", e);
      }
      this.resetToDefaults();
    }
  }

  private resetToDefaults() {
    // Bulk reset to initial state
    this.tradeType = INITIAL_TRADE_STATE.tradeType;
    this.accountSize = INITIAL_TRADE_STATE.accountSize;
    this.riskPercentage = INITIAL_TRADE_STATE.riskPercentage;
    this.entryPrice = INITIAL_TRADE_STATE.entryPrice;
    this.stopLossPrice = INITIAL_TRADE_STATE.stopLossPrice;
    this.leverage = INITIAL_TRADE_STATE.leverage;
    this.fees = INITIAL_TRADE_STATE.fees;
    this.activeSymbol = INITIAL_TRADE_STATE.symbol;
    this.inputsSymbol = INITIAL_TRADE_STATE.symbol;
    this.atrValue = INITIAL_TRADE_STATE.atrValue;
    this.atrMultiplier = INITIAL_TRADE_STATE.atrMultiplier;
    this.useAtrSl = INITIAL_TRADE_STATE.useAtrSl;
    this.atrMode = INITIAL_TRADE_STATE.atrMode;
    this.atrTimeframe = INITIAL_TRADE_STATE.atrTimeframe;
    this.tradeNotes = INITIAL_TRADE_STATE.tradeNotes;
    this.tags = [...INITIAL_TRADE_STATE.tags];
    this.targets = structuredClone(INITIAL_TRADE_STATE.targets);
    this.isPositionSizeLocked = INITIAL_TRADE_STATE.isPositionSizeLocked;
    this.lockedPositionSize = INITIAL_TRADE_STATE.lockedPositionSize;
    this.isRiskAmountLocked = INITIAL_TRADE_STATE.isRiskAmountLocked;
    this.riskAmount = INITIAL_TRADE_STATE.riskAmount;
  }

  private saveDebounced = debounce((snapshot: TradeStateSnapshot) => {
    if (!browser) return;
    try {
      // Partial: several fields are deleted below before persisting (transient/
      // remote data that shouldn't survive a reload); lockedPositionSize is
      // widened to also allow the stringified form it's converted to just after.
      const toSave: Partial<Omit<TradeStateSnapshot, "lockedPositionSize">> & {
        lockedPositionSize?: Decimal | string | null;
      } = { ...snapshot };

      delete toSave.currentTradeData;
      delete toSave.remoteLeverage;
      // Transient like remoteLeverage: a timestamp restored from disk would
      // claim the account state was confirmed in a previous session.
      delete toSave.remoteAccountStateAt;
      delete toSave.remoteMarginMode;
      delete toSave.remoteMakerFee;
      delete toSave.remoteTakerFee;
      // Transient with the rates they describe: a sample count restored from
      // disk would vouch for fills this session never saw.
      delete toSave.remoteFeeSamples;
      delete toSave.remoteFeeExchange;
      delete toSave.entryFees;
      delete toSave.exitFees;
      delete toSave.feeMode;
      // Transient so a reload lands on `market` — the taker assumption, the
      // expensive side. A persisted `limit` would silently resume sizing at
      // the cheaper maker rate for a trade the user has not re-declared.
      delete toSave.entryOrderType;

      // Convert Decimal to string for storage
      if (toSave.lockedPositionSize instanceof Decimal) {
        toSave.lockedPositionSize = toSave.lockedPositionSize.toString();
      }
      // `safeLocalStorage` catches the browser's exception and reports the
      // failure through its return value; a try/catch here only sees JSON
      // errors.
      const saved = safeLocalStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify(toSave),
      );
      if (!saved) this.reportDraftSaveFailure();
    } catch (e) {
      // A serialisation error is not a storage failure. Reporting it here
      // would tell the trader "storage is full" for a bug in the snapshot and
      // spend the session's one warning, so a real quota failure later would
      // stay silent — the exact defect this path exists to fix.
      if (import.meta.env.DEV) {
        console.error("Failed to save trade state", e);
      }
    }
  }, 1000);

  private reportDraftSaveFailure() {
    if (this.draftSaveFailureSurfaced) return;
    this.draftSaveFailureSurfaced = true;
    // Sticky (duration 0): a 5 s toast can vanish unseen while the tab is in
    // the background, and this is the only warning the session gets. Wait for
    // the initial dictionary first, or `$format` would render the key itself
    // during the first second after boot.
    void i18nReady
      .catch(() => undefined)
      .then(() => toastService.error(get(_)("errors.tradeDraftSaveFailed"), 0));
  }

  private save() {
    // Legacy sync save if needed, or alias to immediate execution
    // But for Runes effect we use saveDebounced directly.
    const snap = this.getSnapshot();
    this.saveDebounced(snap);
    this.notifyListeners(snap);
  }

  setSymbol(
    symbol: string,
    provider: "bitunix" | "bitget" | string = "bitunix",
  ): boolean {
    if (!symbol) {
      this.symbol = "";
      return true;
    }
    const normalized = normalizeSymbol(symbol, provider);
    if (!normalized) {
      if (import.meta.env.DEV) {
        console.warn("[tradeState] Invalid symbol:", symbol);
      }
      return false;
    }
    this.symbol = normalized;
    return true;
  }

  /**
   * Apply a market-data refresh for a symbol without touching the stop
   * strategy (BUG-0556).
   *
   * Quote refreshes, favorite picks and dashboard selections all funnel
   * through here so every surface behaves the same: the symbol (normalized)
   * and — when supplied — a fresh entry price are adopted, while `useAtrSl`,
   * `atrMode` and the manual/ATR stop values stay exactly as the user left
   * them. Another symbol clears the values of the old one first (BUG-1016).
   * An invalid symbol changes nothing and reports `ok: false`; the caller
   * surfaces its own fetch error.
   */
  applySymbolRefresh(input: SymbolRefreshInput): SymbolRefreshReport {
    const provider = input.provider ?? "bitunix";
    const normalized = input.symbol
      ? normalizeSymbol(input.symbol, provider)
      : "";
    if (!normalized) {
      return {
        ok: false,
        symbol: input.symbol,
        preserved: [...STOP_STRATEGY_FIELDS],
        cleared: [],
        reason: "invalid-symbol",
      };
    }
    const changed = this.isOtherSymbol(normalized);
    this.symbol = normalized;
    if (
      input.entryPrice !== undefined &&
      input.entryPrice !== null &&
      input.entryPrice !== ""
    ) {
      this.entryPrice = input.entryPrice;
    }
    this.notifyListeners();
    return {
      ok: true,
      symbol: normalized,
      preserved: changed ? [...STOP_CHOICE_FIELDS] : [...STOP_STRATEGY_FIELDS],
      cleared: changed ? [...this.clearedInputs] : [],
    };
  }

  /**
   * Drop the leverage and margin mode fetched from the exchange — FEAT-0026.
   *
   * This is the safety-critical half of clearing on an account switch. The
   * FEAT-0011 gate reads `remoteAccountStateAt` purely as an *age*: it asks
   * "is this recent enough to trust", never "is this the account I am about
   * to sign for". Left alone across a switch, it reads as fresh while the
   * leverage and margin mode beside it came from the account the trader just
   * left — and those are the numbers a position size is checked against.
   *
   * The fees go with them: they are venue *and* account scoped (a VIP tier or
   * a fee rebate belongs to one account), and a stale maker fee silently
   * misprices every subsequent calculation.
   */
  clearRemoteAccountState() {
    this.remoteLeverage = undefined;
    this.remoteAccountStateAt = undefined;
    this.remoteMarginMode = undefined;
    this.remoteMakerFee = undefined;
    this.remoteTakerFee = undefined;
  }

  toggleAtrInputs(enable: boolean) {
    this.useAtrSl = enable;
    if (enable) {
      this.atrMode = "auto";
    }
  }

  // resetAllInputs needs access to resultsState and uiState generally to coordinate.
  // We can define a Reset method here that ONLY resets trade state,
  // and let the Service orchestrate the rest.
  // However, to replace `resetAllInputs` from tradeStore, we need to return to defaults.

  resetInputs(preserveSymbol = true, preserveTradeType = true) {
    const currentSymbol = this.symbol;
    const currentTradeType = this.tradeType;

    // Reset everything to deep copy of initial state to prevent reference issues
    const defaults = structuredClone(INITIAL_TRADE_STATE);
    Object.assign(this, defaults);

    // Restore preserved values
    if (preserveSymbol) {
      this.symbol = currentSymbol;
    }
    if (preserveTradeType) {
      this.tradeType = currentTradeType;
    }

    this.clearedInputs = [];

    // Ensure reactivity for targets array if replaced completely
    // (though Object.assign handles it, explicit re-assignment can help triggers)
    // this.targets = defaults.targets;
  }

  update(fn: (curr: TradeStateSnapshot) => Partial<TradeStateSnapshot>) {
    const snap = this.getSnapshot();
    const next = { ...fn(snap) };
    if (this.isOtherSymbol(next.symbol)) {
      this.symbol = next.symbol;
      // Most callers spread the snapshot, so an unchanged value here is the
      // old symbol's, not one meant for the new symbol (BUG-1016).
      const bound = Object.keys(emptySymbolInputs(snap)) as Array<keyof SymbolBoundInputs>;
      for (const field of bound) {
        if (next[field] === snap[field]) delete next[field];
      }
    }
    Object.assign(this, next);

    // Handle nested Decimal if replaced (lockedPositionSize)
    if (
      next.lockedPositionSize &&
      !(next.lockedPositionSize instanceof Decimal)
    ) {
      try {
        this.lockedPositionSize = new Decimal(next.lockedPositionSize);
      } catch { /* ignore */ }
    }

    // Ensure reactivity for targets array if replaced completely
    // Object.assign handles this, but explicit assignment ensures Runes signal works if Object.assign behavior varies
    if (next.targets && next.targets !== this.targets) {
      // Security Hardening: Cap targets to 20 on update
      this.targets = next.targets.slice(0, 20);
    }

    // Security Hardening: Cap tags on update
    if (next.tags && next.tags !== this.tags) {
      this.tags = next.tags.slice(0, 50);
    }

    this.notifyListeners();
  }

  set(newState: Partial<TradeStateSnapshot>) {
    // The symbol first: what comes with it belongs to it (BUG-1016).
    if (newState.symbol !== undefined) this.symbol = newState.symbol;
    Object.assign(this, newState);

    if (
      newState.lockedPositionSize &&
      !(newState.lockedPositionSize instanceof Decimal)
    ) {
      try {
        this.lockedPositionSize = new Decimal(newState.lockedPositionSize);
      } catch {
        /* ignore */
      }
    }

    // Ensure targets reactivity
    if (newState.targets) {
      this.targets = newState.targets;
    }
  }

  getSnapshot(): TradeStateSnapshot {
    return {
      tradeType: this.tradeType,
      accountSize: this.accountSize,
      riskPercentage: this.riskPercentage,
      entryPrice: this.entryPrice,
      stopLossPrice: this.stopLossPrice,
      leverage: this.leverage,
      fees: this.fees,
      symbol: this.symbol,
      atrValue: this.atrValue,
      atrMultiplier: this.atrMultiplier,
      useAtrSl: this.useAtrSl,
      atrMode: this.atrMode,
      atrTimeframe: this.atrTimeframe,
      analysisTimeframe: this.analysisTimeframe,
      tradeNotes: this.tradeNotes,
      tags: this.tags,
      targets: this.targets,
      isPositionSizeLocked: this.isPositionSizeLocked,
      lockedPositionSize: this.lockedPositionSize,
      isRiskAmountLocked: this.isRiskAmountLocked,
      riskAmount: this.riskAmount,
      journalSearchQuery: this.journalSearchQuery,
      journalFilterStatus: this.journalFilterStatus,
      currentTradeData: this.currentTradeData,
      remoteLeverage: this.remoteLeverage,
      remoteAccountStateAt: this.remoteAccountStateAt,
      remoteMarginMode: this.remoteMarginMode,
      remoteMakerFee: this.remoteMakerFee,
      remoteTakerFee: this.remoteTakerFee,
      remoteFeeSamples: this.remoteFeeSamples,
      remoteFeeExchange: this.remoteFeeExchange,
      feeMode: this.feeMode,
      entryOrderType: this.entryOrderType,
      entryFees: this.entryFees,
      exitFees: this.exitFees,
    };
  }

  // Compatibility
  private listeners = new Set<(value: TradeStateSnapshot) => void>();
  // private notifyTimer: any = null; // Removed debounce for sync updates

  private notifyListeners(snap?: TradeStateSnapshot) {
    // Synchronous notification to prevent race conditions
    const s = snap || this.getSnapshot();
    this.listeners.forEach((fn) => fn(s));
  }

  subscribe(fn: (value: TradeStateSnapshot) => void): () => void {
    fn(this.getSnapshot());
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}

export const tradeState = new TradeManager();
