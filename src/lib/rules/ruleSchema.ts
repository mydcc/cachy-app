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

/**
 * The TypeScript door to the rule schema.
 *
 * Every question here is answered by the Rust core in `technicals-wasm`, never
 * re-decided locally. What this file adds is loading, error shape and honesty
 * about the loaded state.
 *
 * **Why every call throws when the core is not loaded.** The sibling alert
 * service guards each method with `if (!this.instance) return;`, and because
 * nothing ever calls its loader, every alert evaluation in the shipped build
 * silently does nothing. A validator that silently returns on an unloaded core
 * would be worse still: the caller would read "no refusals" as "valid" and arm a
 * rule nothing had checked. So the failure is loud, and `isReady()` exists for
 * callers that want to ask before committing.
 */

import type {
  GridDocument,
  DecimalString,
  GridEvaluationVerdict,
  GridResolvedRange,
  RuleDocument,
  Refused,
  RuleRefusal,
  ConsequenceLevel,
  EvaluationContext,
  ExitAnswer,
  OrderIntent,
  OwnedPositionContext,
  Verdict,
} from "./types";

/** The functions `technicals-wasm/src/rule/exports.rs` puts on the module. */
interface RuleWasmExports {
  rule_schema_version(): number;
  rule_validate(documentJson: string): string;
  rule_content_hash(documentJson: string): string;
  rule_legacy_content_hash(documentJson: string): string;
  rule_authorise(documentJson: string, requestedLevel: string): void;
  rule_warmup_candles(documentJson: string): number;
  rule_timeframes(documentJson: string): string[];
  rule_from_alert_json(alertJson: string, timeframe: string, createdAtMs: number): string;
  rule_promote(
    documentJson: string,
    newId: string,
    orderJson: string,
    createdAtMs: number,
  ): string;
  rule_evaluate(documentJson: string, ctxJson: string): string;
  rule_evaluate_exits(documentJson: string, ctxJson: string, positionJson: string): string;
  grid_validate(documentJson: string): string;
  grid_content_hash(documentJson: string): string;
  grid_warmup_candles(documentJson: string): number;
  grid_timeframes(documentJson: string): string[];
  grid_mark_timeframes(documentJson: string): string[];
  grid_evaluate(documentJson: string, ctxJson: string, runAnchor?: string | null): string;
  grid_resolve_range(documentJson: string, anchor: string): string;
  default: (wasmBinaryPath: string) => Promise<unknown>;
}

/**
 * A refusal from the core, in the shape the rest of the app already handles.
 *
 * Mirrors `ExchangeUnsupportedError`: `message` is developer English that is
 * never shown to a trader, and `translationKey` is the user-facing channel that
 * `getDisplayMessage` renders. `refusals` carries the full list, because the
 * core reports every problem in one pass so a caller can repair a document
 * without one round trip per mistake.
 */
export class RuleRefusedError extends Error {
  public readonly refusals: RuleRefusal[];
  public readonly translationKey: string;

  constructor(refusals: RuleRefusal[]) {
    const detail =
      refusals.map((r) => `${r.code} at \`${r.field}\`: ${r.detail}`).join("; ") ||
      "rule refused without a stated reason"; // i18n-ignore: developer-facing Error.message, never shown to a trader — see class doc
    super(detail);
    this.name = "RuleRefusedError";
    this.refusals = refusals;
    // The first refusal drives the headline; the rest stay available on
    // `refusals` for a UI that wants to annotate every offending field.
    this.translationKey = refusals[0]?.i18n_key ?? "rules.refusal.unknownField";
  }
}

export function isRuleRefusedError(e: unknown): e is RuleRefusedError {
  return e instanceof RuleRefusedError;
}

/** Raised when the core has not been loaded. Never confused with a refusal. */
export class RuleCoreUnavailableError extends Error {
  public readonly translationKey = "rules.coreUnavailable";
  constructor(cause?: unknown) {
    super(`rule schema core is not loaded${cause ? `: ${String(cause)}` : ""}`);
    this.name = "RuleCoreUnavailableError";
  }
}

/**
 * A thrown `JsValue` from the core is the serialised `Refused` struct. Anything
 * else is a genuine failure and is not dressed up as a refusal — mislabelling a
 * crash as "your rule is invalid" would send a trader hunting a bug in their
 * strategy.
 */
function toRefusedError(thrown: unknown): Error {
  const candidate = thrown as Partial<Refused> | undefined;
  if (candidate && Array.isArray(candidate.refusals)) {
    return new RuleRefusedError(candidate.refusals as RuleRefusal[]);
  }
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

export type RuleWasmLoader = () => Promise<RuleWasmExports>;

const defaultLoader: RuleWasmLoader = async () => {
  const wasmJsPath = "/wasm/technicals_wasm.js";
  const mod = (await import(/* @vite-ignore */ wasmJsPath)) as RuleWasmExports;
  await mod.default("/wasm/technicals_wasm_bg.wasm");
  return mod;
};

class RuleSchemaService {
  private core: RuleWasmExports | null = null;
  private loading: Promise<void> | null = null;
  private loader: RuleWasmLoader = defaultLoader;

  /** Swap the loader. Exists for tests; production never calls it. */
  setLoader(loader: RuleWasmLoader) {
    this.loader = loader;
    this.core = null;
    this.loading = null;
  }

  async load(): Promise<void> {
    if (this.core) return;
    if (this.loading) return this.loading;

    this.loading = (async () => {
      try {
        this.core = await this.loader();
        // No logging here: `lib` is a domain layer and must not reach up into
        // `services/logger`. The caller that triggered `load()` reports the
        // outcome — see the cutover block in `stores/alerts.svelte.ts`.
      } catch (err) {
        // Clear the latch so a later attempt can retry rather than being stuck
        // on one transient failure for the life of the tab.
        this.loading = null;
        throw new RuleCoreUnavailableError(err);
      }
    })();

    return this.loading;
  }

  /**
   * Whether the core can answer. Monotonic: `false` until `load()` succeeds,
   * `true` for the rest of the session.
   *
   * Monotonic as an implementation fact, no longer as a safety requirement.
   * The FEAT-0387 cutover decides *coverage* (which alerts leave the legacy
   * engine) and *arming* (whether the rule loop notifies at all) from this
   * one read, and used to decide the second only once, at startup: a
   * `true → false` transition would then have pushed every alert back to the
   * legacy engine while the loop stayed armed and notifying — both engines
   * serving one alert. FEAT-0406 closed that: `initAlertEngine()` re-decides
   * both halves from a single read on every tick, and disarms the loop in the
   * same step it hands the alerts back. Making the core reloadable — clearing
   * `core` here — is now a question about this file alone.
   */
  isReady(): boolean {
    return this.core !== null;
  }

  private require(): RuleWasmExports {
    if (!this.core) throw new RuleCoreUnavailableError();
    return this.core;
  }

  /** The schema version this build authors and reads. */
  schemaVersion(): number {
    return this.require().rule_schema_version();
  }

  /**
   * Validate a document and return its canonical form.
   *
   * Store what comes back, not what went in: the core normalises timeframes on
   * the way out (`240m` becomes `4h`). A decimal keeps the scale it was written
   * with (`30.00`); the hash normalises it instead (BUG-0838).
   */
  validate(document: RuleDocument): RuleDocument {
    const core = this.require();
    try {
      return JSON.parse(core.rule_validate(JSON.stringify(document))) as RuleDocument;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * FEAT-0819 — validate a grid document and return its canonical form.
   *
   * Store what comes back: the core normalises prices and the budget, so
   * `40000` and `40000.0` are one stored value and one strategy identity.
   */
  validateGrid(document: GridDocument): GridDocument {
    const core = this.require();
    try {
      return JSON.parse(core.grid_validate(JSON.stringify(document))) as GridDocument;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** FEAT-0819 — the content hash identifying a grid strategy. */
  gridContentHash(document: GridDocument): string {
    const core = this.require();
    try {
      return core.grid_content_hash(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** FEAT-0819 — candles of `evaluation_timeframe` history needed by the grid. */
  gridWarmupCandles(document: GridDocument): number {
    const core = this.require();
    try {
      return core.grid_warmup_candles(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** FEAT-0819 — every timeframe the grid reads, evaluation timeframe first. */
  gridTimeframes(document: GridDocument): string[] {
    const core = this.require();
    try {
      return core.grid_timeframes(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** FEAT-0819 — every timeframe the grid reads from the mark-price series. */
  gridMarkTimeframes(document: GridDocument): string[] {
    const core = this.require();
    try {
      return core.grid_mark_timeframes(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * FEAT-0819 — evaluate a grid's `trend_filter` and `stop_out` conditions, and
   * (FEAT-0851) its `start_trigger`. `runAnchor` is the close a running relative
   * grid anchored on, so the core can read the stop its range carries.
   */
  evaluateGrid(
    document: GridDocument,
    ctx: EvaluationContext,
    runAnchor?: DecimalString,
  ): GridEvaluationVerdict {
    const core = this.require();
    try {
      return JSON.parse(
        core.grid_evaluate(JSON.stringify(document), JSON.stringify(ctx), runAnchor ?? null),
      ) as GridEvaluationVerdict;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * FEAT-0851 — the grid's range in prices for a run anchored on `anchor`
   * (ADR-0027 point 12). An absolute grid returns its own prices.
   */
  resolveGridRange(document: GridDocument, anchor: DecimalString): GridResolvedRange {
    const core = this.require();
    try {
      return JSON.parse(
        core.grid_resolve_range(JSON.stringify(document), anchor),
      ) as GridResolvedRange;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** The content hash identifying this strategy in a journal or decision log. */
  contentHash(document: RuleDocument): string {
    const core = this.require();
    try {
      return core.rule_content_hash(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * BUG-0838 — the hash this strategy was recorded under before decimals were
   * normalised; equal to `contentHash` unless it carries a decimal like `30.00`.
   */
  legacyContentHash(document: RuleDocument): string {
    const core = this.require();
    try {
      return core.rule_legacy_content_hash(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * Throw unless the document authorises `level`.
   *
   * The check an executor makes before doing anything. A `notify` rule asked to
   * send is refused here, naming `action.consequence_level`.
   */
  authorise(document: RuleDocument, level: ConsequenceLevel): void {
    const core = this.require();
    try {
      core.rule_authorise(JSON.stringify(document), level);
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** Candles of trigger history needed before the rule can produce a verdict. */
  warmupCandles(document: RuleDocument): number {
    const core = this.require();
    try {
      return core.rule_warmup_candles(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /** Every timeframe the document reads, canonical spellings, trigger first. */
  timeframes(document: RuleDocument): string[] {
    const core = this.require();
    try {
      return core.rule_timeframes(JSON.stringify(document));
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * Express a shipped FEAT-0027 alert as a rule document.
   *
   * Goes through the core so the conversion is the one the differential tests in
   * `rule/legacy.rs` cover, rather than a second one written here.
   */
  fromAlert(alert: unknown, timeframe: string, createdAtMs: number): RuleDocument {
    const core = this.require();
    try {
      return JSON.parse(
        core.rule_from_alert_json(JSON.stringify(alert), timeframe, createdAtMs),
      ) as RuleDocument;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * Derive a bot from an alert: a **new** document at `simulate` proposing
   * `order`, recording the alert's content hash in its provenance — FEAT-0396.
   *
   * Only the bot comes back. The alert is not returned because it is not
   * changed — the core takes it by reference and the promotion never raises a
   * level in place — and handing back a copy would invite a caller to store the
   * copy and believe it had saved something.
   *
   * The order intent is a separate argument rather than a field written into
   * the document first, because a `notify` document carrying an order intent is
   * refused before it could ever be promoted. Promotion is the moment that
   * intent becomes legal, so it enters here.
   *
   * The bot comes back disarmed. Arming it is a separate act, and the caller
   * has to make it.
   */
  promote(
    alert: RuleDocument,
    newId: string,
    order: OrderIntent,
    createdAtMs: number,
  ): RuleDocument {
    const core = this.require();
    try {
      return JSON.parse(
        core.rule_promote(
          JSON.stringify(alert),
          newId,
          JSON.stringify(order),
          createdAtMs,
        ),
      ) as RuleDocument;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * Evaluate `document` at the last closed candle of its trigger timeframe,
   * against the market/account snapshot in `ctx`.
   *
   * Pure and stateless on the core side: the same document and context always
   * produce the same verdict. Nothing here decides *when* to call this — that
   * is `ruleEvaluationGate.ts`'s job, so a rule is asked at most once per close.
   */
  evaluate(document: RuleDocument, ctx: EvaluationContext): Verdict {
    const core = this.require();
    try {
      return JSON.parse(core.rule_evaluate(JSON.stringify(document), JSON.stringify(ctx))) as Verdict;
    } catch (e) {
      throw toRefusedError(e);
    }
  }

  /**
   * FEAT-0810 — evaluate `document.exits` and `document.take_profit` at the
   * last closed candle of the trigger timeframe, against one owned position.
   *
   * The same purity as `evaluate`, over the same condition language. The
   * lifecycle is deliberately absent: frequency gates announcements and
   * entries, and an exit's own bound is the caller's
   * `(rule, anchor, position)` action ledger, which this call knows nothing
   * about — and must not, because state is the caller's to own.
   */
  evaluateExits(
    document: RuleDocument,
    ctx: EvaluationContext,
    position: OwnedPositionContext,
  ): ExitAnswer[] {
    const core = this.require();
    try {
      return JSON.parse(
        core.rule_evaluate_exits(
          JSON.stringify(document),
          JSON.stringify(ctx),
          JSON.stringify(position),
        ),
      ) as ExitAnswer[];
    } catch (e) {
      throw toRefusedError(e);
    }
  }
}

export const ruleSchema = new RuleSchemaService();
