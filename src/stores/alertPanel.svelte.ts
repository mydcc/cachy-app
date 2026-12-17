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
 * FEAT-0389 — the Super-Alert panel's draft state.
 *
 * The shell owns one draft `RuleDocument`; every section of the inspector
 * (FEAT-0843) and every way to start a draft (templates, the AI draft, a seed
 * from the chart) edits that same document rather than keeping a private form
 * model it converts on arm. Two reasons this is a store and not component
 * state:
 *
 * 1. The plain-language sentence and the arm button read the *document*, so
 *    what a trader reads is what the core will be handed — not a projection of
 *    a form that may have drifted from it.
 * 2. The body is code-split (templates and the AI draft mount in place of
 *    the sections), so component-local state would silently discard half a
 *    built rule when the trader looks at a template.
 *
 * Class A (ADR-0001, ADR-0012 decision 6): a draft rule is strategy. It stays
 * in memory on the device and is never sent anywhere — not to telemetry, not
 * to a crash report.
 */

import { get } from "svelte/store";
import { _ } from "../locales/i18n";
import { modalState } from "./modal.svelte";
import { draftFingerprint } from "../lib/alerts/draftFingerprint";
import {
  isRuleRefusedError,
  RuleCoreUnavailableError,
  ruleSchema,
} from "../lib/rules/ruleSchema";
import {
  DEFAULT_RULE_TIMEFRAME,
  type Condition,
  type EvaluationMode,
  type GridDocument,
  type RuleDocument,
  type RuleRefusal,
  type TimeframeString,
} from "../lib/rules/types";
import { templateDocument, type AlertTemplate } from "../lib/alerts/templateLibrary";
import { readRuleStore } from "../services/alertEngine/armRule";
import { readDrawingAnchorLedger } from "../services/alertEngine/drawingAnchors";
import { getGrid } from "../services/alertEngine/gridStore";
import { logger } from "../services/logger";
import { generateId } from "../utils/utils";

/**
 * FEAT-0843 — what the composer shows in place of the rule's sections.
 *
 * `build` is the inspector itself (FEAT-0842): the Signal and Notify
 * sections over the one draft. Templates and the AI draft are ways to *start*
 * a draft, not parts of one, so they take the body over until they hand a
 * document back and return to `build`. A drawing draft is still `build` — the
 * Signal section shows the line instead of the condition list.
 */
export const ALERT_PANEL_MODES = ["build", "templates", "authoring"] as const;

export type AlertPanelMode = (typeof ALERT_PANEL_MODES)[number];

/**
 * FEAT-0848 — which surface mounts the one inspector.
 *
 * The composer and the desk both render `AlertPanelView`; this says which of
 * them is doing it. One value rather than two mounted copies: the draft, the
 * save hook of section ③ and the arm press all live in this store, so a second
 * live copy would be two views writing one document.
 */
export const ALERT_PANEL_HOSTS = ["composer", "desk"] as const;

export type AlertPanelHost = (typeof ALERT_PANEL_HOSTS)[number];

/**
 * A draft handed to the panel from outside it — a right-click on the chart, an
 * action on an indicator card (FEAT-0395), or the bell on a selected drawing
 * (FEAT-0752).
 *
 * `condition` may be `null`: an entry point that knows the symbol but not yet
 * a usable condition still opens the panel on that market, with the condition
 * list empty and the add menu one click away. There is no builder to choose
 * any more (FEAT-0843): every condition kind lands in the same list.
 */
export interface AlertPanelSeed {
  symbol: string;
  condition: Condition | null;
  /** The anchor the condition was built on. Defaults to a fresh draft's. */
  timeframe?: TimeframeString;
  /**
   * FEAT-0752 — the drawing this draft arms, when the seed came from the chart.
   *
   * The drawing itself is not a `Condition`: it is an anchor in the drawing
   * store that the evaluator re-reads every candle. The draft carries a
   * snapshot of its level so the panel has a complete document to render, and
   * the arm press rebuilds the rule from the live drawing.
   */
  drawing?: { id: string; symbol: string };
}

/**
 * What `loadForEdit()` found (FEAT-0542).
 *
 * `bot` means a rule this panel may not edit: a `send` rule, or a bot bound
 * to a drawing. A `simulate` bot loads since FEAT-0846.
 */
export type LoadForEditOutcome = "loaded" | "missing" | "bot" | "unreadable";

/** What `loadGridForEdit` found (FEAT-0850). */
export type LoadGridOutcome = "loaded" | "missing" | "unreadable";

/**
 * The evaluation anchor a fresh draft starts on.
 *
 * Exported because an entry point outside the panel (FEAT-0395) has to name
 * the same anchor in the condition it seeds — two spellings of "the default"
 * is how a condition ends up on a different timeframe than the rule that
 * carries it.
 */
export { DEFAULT_RULE_TIMEFRAME };

/**
 * A blank draft: notify-only, no order attached.
 *
 * `notify` rather than `send` is the safe default and is deliberate — a
 * consequence that submits an order must be something a trader chose, never
 * something they failed to change (ADR-0012 decision 5).
 */
function blankDraft(symbol: string): RuleDocument {
  return {
    schema_version: ruleSchema.isReady() ? ruleSchema.schemaVersion() : 1,
    id: generateId(),
    name: "",
    symbol,
    trigger_timeframe: DEFAULT_RULE_TIMEFRAME,
    conditions: { kind: "group", op: "all", of: [] },
    action: { consequence_level: "notify" },
    enabled: true,
    provenance: { source: "human", created_at_ms: Date.now() },
    // FEAT-0393 lifecycle. `once` is written rather than left to the core's
    // default so the footer has something to render and the draft is a complete
    // document from the first frame. The other three are absent-means-default:
    // no channels means the notification policy decides, and a rule with no
    // expiry and no note simply has neither.
    frequency: "once",
    trigger_methods: [],
  };
}

class AlertPanelStore {
  /**
   * What the body shows (FEAT-0843): the inspector, or one of the two ways to
   * start a draft. Opens on the inspector — the panel is where a rule is
   * *made*, and every condition kind is added from the Signal section.
   */
  mode = $state<AlertPanelMode>("build");

  /**
   * FEAT-0848 — the surface that currently mounts the inspector.
   *
   * "composer" is the Super-Alert window; "desk" is the detail pane beside the
   * automation list. Both render the same `AlertPanelView` over the same
   * draft, so this is the whole guarantee behind "two open inspectors can never
   * write the same draft": there is only ever one host, and each entry point
   * sets it before anything mounts.
   */
  host = $state<AlertPanelHost>("composer");

  /**
   * FEAT-0848 — the stored thing the inspector has open, for the desk to mark
   * the matching row. `null` for a draft that was never stored and for a blank
   * grid.
   */
  get openId(): string | null {
    if (this.gridMode) return this.gridSnapshot?.id ?? null;
    return this.isEditing ? this.draft.id : null;
  }

  /**
   * FEAT-0752 — the drawing the open draft arms, when the chart seeded one.
   *
   * Side state rather than a document field: the rule's condition is an
   * ordinary price compare, and the binding to the line lives in the drawing
   * anchor ledger. The panel needs to know which drawing it is about so it can
   * rebuild the rule at arm time and show the level read-only.
   */
  drawingDraft = $state<{ id: string; symbol: string } | null>(null);

  /**
   * True when the open draft came from a stored rule that was disarmed
   * (FEAT-0542) — in practice, a one-shot rule that has fired.
   *
   * Re-arming must forget that rule's fire state, not just rewrite the
   * document: the core's `once` frequency refuses to announce again while
   * `fired_count` is non-zero, so an "armed" toast over a spent counter is
   * the BUG-0382 shape. The flag is set by `loadForEdit`, consumed by the
   * shell after a successful arm, and cleared by `reset()`.
   */
  rearmedFromDisarmed = $state(false);

  /**
   * True while the draft came from a stored rule (FEAT-0542/0543).
   *
   * The footer is shared by every builder, so its heading has to distinguish
   * the two cases honestly: a fresh draft is a new alert, a loaded one is an
   * alert being edited. `reset()` clears it, and `loadForEdit()` sets it.
   */
  isEditing = $state(false);

  /**
   * FEAT-0844 — the stored alert the draft currently *is*: its id and the
   * draft's fingerprint at the moment the two matched (loaded for editing, or
   * just armed). The Trade section promotes `id` only while the draft still
   * carries that fingerprint; promotion reads the store, so an unsaved edit
   * would otherwise not reach the bot. `null` for a draft never stored.
   */
  storedAs = $state<{ id: string; fingerprint: string } | null>(null);

  /**
   * FEAT-0846 — the stored bot the draft was loaded from, exactly as it was
   * read: the conflict snapshot a save is checked against, as the desk's bot
   * editor checks it. `null` while the draft is not a loaded bot — a fresh
   * draft, an alert, or a bot's draft replaced by a template or a model.
   *
   * Its presence is what makes the inspector a bot inspector: the level
   * badge, section ③'s form and the footer's press all read it.
   *
   * Raw, not deep: the snapshot is only ever replaced, never edited, and a
   * deep `$state` would hand readers a proxy that `structuredClone` refuses
   * (BUG-0928: opening a bot with exits threw while mounting section ③).
   */
  botSnapshot = $state.raw<RuleDocument | null>(null);

  /**
   * FEAT-0846 — the save press while a bot is open, registered by section ③,
   * which owns the trade form the save needs. The footer calls it; `null`
   * while no section is mounted to answer.
   */
  saveBot: (() => boolean) | null = null;

  /** True while the draft is a stored bot being edited (FEAT-0846). */
  get editingBot(): boolean {
    return this.botSnapshot !== null;
  }

  /**
   * FEAT-0850 — the composer shows the grid editor instead of a rule.
   *
   * A grid is not a `RuleDocument`: it has no `draft`, no sections ①–③ and
   * no arm press. The grid editor owns its whole form, so the store only
   * records *that* a grid is open and *which* one.
   */
  gridMode = $state(false);

  /** The stored grid as it was opened, or `null` for a new grid. */
  gridSnapshot = $state<GridDocument | null>(null);

  /** The rule under construction. Every section writes into this one document. */
  draft = $state<RuleDocument>(blankDraft("BTCUSDT"));


  /**
   * What the core refused, from the last `validate()`. Empty means either
   * "accepted" or "not validated yet" — `hasValidated` separates those, so
   * the panel does not open showing an accusatory green tick.
   */
  refusals = $state<RuleRefusal[]>([]);
  hasValidated = $state(false);

  /**
   * True when the core could not be asked at all. Kept apart from
   * `refusals` on purpose: "we could not check your rule" and "your rule is
   * wrong" are different things to tell a trader, and merging them sends
   * them hunting a bug in a strategy that is fine.
   */
  coreUnavailable = $state(false);

  /**
   * True while a builder holds a leaf that does not build yet (FEAT-0813),
   * e.g. a combo price row with no threshold. The draft then carries only the
   * leaves that do build, so it is not the rule on screen: arming stays off
   * until this clears. UI state, never part of the document or its hash.
   */
  incompleteConditions = $state(false);

  /** The same for the veto editor (FEAT-0814): a veto leaf that does not build yet. */
  incompleteVeto = $state(false);

  /**
   * True while a seed from outside the panel is waiting to be honoured.
   *
   * The shell resets the draft on mount, and an entry point necessarily seeds
   * *before* the panel exists — so without this flag the mount would blank
   * exactly the draft the trader just asked for. A boolean rather than an
   * ordering assumption: the panel says "I am opening" and the store answers
   * "then keep what you were given".
   */
  private seedPending = false;

  /**
   * Whether the panel is mounted right now.
   *
   * `seedPending` only means something across a mount: a seed that lands while
   * the panel is already open is applied to the live draft, and leaving the
   * flag set would make the next open resurrect that draft instead of starting
   * blank — with the drawing binding still attached.
   */
  private panelMounted = false;

  /** The draft as last reset, loaded or armed; what "unsaved" is measured against. */
  private pristine = "";

  /** Set by the grid editor's wrapper: its fields are local to that component. */
  gridTouched = $state(false);

  /**
   * FEAT-0853 — bumped whenever a grid form starts or loads, so the editor
   * remounts even when one new grid (`gridSnapshot === null`) replaces another.
   */
  gridRunId = $state(0);

  /**
   * FEAT-0853 — bumped when the desk hands its inspector new work, so a pane
   * that is already open takes focus once; reading it is not a focus request.
   */
  deskFocusRequest = $state(0);

  requestDeskFocus() {
    this.deskFocusRequest += 1;
  }

  /** Whether replacing the draft now would throw away the trader's input. */
  get hasUnsavedDraft(): boolean {
    return this.gridMode ? this.gridTouched : this.serializeDraft() !== this.pristine;
  }

  /** Asks before an unsaved draft is replaced. */
  async confirmDiscard(): Promise<boolean> {
    const translate = get(_);
    const answer = await modalState.show(
      translate("dashboard.alerts.discardDraftTitle"),
      translate("dashboard.alerts.discardDraftMessage"),
      "confirm",
    );
    return answer === true;
  }

  private serializeDraft(): string {
    return JSON.stringify([$state.snapshot(this.draft), $state.snapshot(this.drawingDraft)]);
  }

  /**
   * Opens the panel with a draft an entry point outside it already filled in
   * (FEAT-0395).
   *
   * The seed writes the *document*, plus — since FEAT-0752 — the drawing
   * binding, which is not document content but names the line the rule has to
   * be rebuilt from. That is the whole contract of this store: what the footer
   * sentence reads back and what the core is handed are the same object,
   * whether a trader typed it or clicked it on the chart. The inspector needs
   * no seeding channel of its own — it hydrates from the document it was
   * handed.
   */
  seed({ symbol, condition, timeframe, drawing }: AlertPanelSeed) {
    this.reset(symbol);
    if (timeframe) this.setTimeframe(timeframe);
    this.setSingleCondition(condition);
    this.drawingDraft = drawing ?? null;
    this.mode = "build";
    // A seed has to survive only the mount that follows it. Landing one while
    // the panel is open applies it live; `seedPending` must not stay set, or
    // the next open would keep this draft instead of starting blank.
    this.seedPending = !this.panelMounted;
  }

  /**
   * What the shell calls when it mounts: a fresh draft on `symbol`, unless a
   * seed is waiting — in which case the seed stands and is consumed, so the
   * next open without one starts blank again.
   */
  openFor(symbol: string) {
    this.panelMounted = true;
    if (this.seedPending) {
      this.seedPending = false;
      return;
    }
    // A starter left open at the last close must not greet the next open.
    this.mode = "build";
    this.reset(symbol);
  }

  /**
   * The panel unmounted. The next open starts from a fresh draft.
   *
   * Without this, a seed that arrived while the panel was open would leave
   * `panelMounted` true forever and the store would treat every later seed as
   * "live", even though nothing is on screen to apply it to.
   */
  closePanel() {
    this.panelMounted = false;
  }

  /**
   * FEAT-0848 — the desk mounts the inspector beside its list.
   *
   * Set by the desk's entry points after a successful load, never before: a
   * refused load must leave the pane as it was rather than open an empty one.
   */
  takeDeskHost() {
    this.host = "desk";
    // The pane consumed the loaded draft; the next composer open starts blank.
    // Not cleared in `takeComposerHost()`: a seed is followed by exactly that.
    this.seedPending = false;
  }

  /**
   * FEAT-0848 — the composer is mounting, so the desk's pane gives way.
   *
   * Called from the composer's own mount and from the seeds that open it. The
   * desk renders its pane from this same flag, so the two surfaces cannot show
   * one draft at the same time.
   */
  takeComposerHost() {
    this.host = "composer";
  }

  /**
   * FEAT-0848 — the trader closed the desk's pane, and with it the selection.
   *
   * The draft is dropped rather than kept behind a closed pane: the next open
   * loads the rule again, and a stale loaded draft would let a later press
   * rewrite a rule nobody is looking at.
   */
  closeDeskHost() {
    this.host = "composer";
    // A draft loaded for a pane that is closing must not be resurrected by the
    // next composer mount as if it were a seed (FEAT-0395's `seedPending`).
    this.seedPending = false;
    this.reset(this.draft.symbol);
  }

  /**
   * A new draft was just armed: it is now stored under `draft.id`.
   *
   * The next press must not write over it. The footer still says "New alert"
   * and the store replaces by id, so keeping the id would silently turn a
   * second alarm into an edit of the first, while the success toast confirms
   * it. The values stay, so the next rung of a ladder is one edit away.
   *
   * An edit keeps its id: the footer says "Editing", and pressing Arm again
   * means "save this rule again", not "add another".
   */
  continueAfterArm() {
    // Recorded before a new draft's id moves on: the alert just written is
    // the one the Trade section may turn into a bot until the draft changes.
    this.storedAs = {
      id: this.draft.id,
      fingerprint: draftFingerprint($state.snapshot(this.draft) as RuleDocument),
    };
    if (!this.isEditing) {
      this.draft.id = generateId();
      this.draft.provenance = { ...this.draft.provenance, created_at_ms: Date.now() };
      this.rearmedFromDisarmed = false;
    }
    this.pristine = this.serializeDraft();
  }

  /** Starts a fresh draft, e.g. when the panel opens on a new symbol. */
  reset(symbol: string) {
    this.draft = blankDraft(symbol);
    this.drawingDraft = null;
    this.rearmedFromDisarmed = false;
    this.isEditing = false;
    this.storedAs = null;
    this.botSnapshot = null;
    this.gridMode = false;
    this.gridSnapshot = null;
    this.refusals = [];
    this.hasValidated = false;
    this.coreUnavailable = false;
    this.incompleteConditions = false;
    this.incompleteVeto = false;
    this.gridTouched = false;
    this.pristine = this.serializeDraft();
  }

  /**
   * FEAT-0842 — an empty signal draft in build mode, the start of a new alarm
   * or of a bot made from it on the trade layer.
   */
  startSignal(symbol: string) {
    this.reset(symbol);
    this.mode = "build";
  }

  /**
   * FEAT-0850 — an empty grid editor, on the market the composer is on, or on
   * `symbol` when the desk names the one it shows (FEAT-0853).
   */
  startGrid(symbol: string = this.draft.symbol) {
    this.reset(symbol);
    this.gridMode = true;
    this.gridRunId += 1;
    this.mode = "build";
  }

  /**
   * FEAT-0850 — open a stored grid in the composer.
   *
   * Loads only; whether it may be *saved* is decided at the save, against
   * the store and the book as they are then (`saveGridEdit`). A grid started
   * between opening and saving is refused there, not here.
   */
  loadGridForEdit(gridId: string): LoadGridOutcome {
    let grid: GridDocument | undefined;
    try {
      grid = getGrid(gridId);
    } catch (e) {
      logger.error("alerts", "stored grids could not be read for editing", e);
      return "unreadable";
    }
    if (!grid) return "missing";
    this.reset(grid.symbol);
    this.gridMode = true;
    this.gridSnapshot = structuredClone(grid);
    this.isEditing = true;
    this.mode = "build";
    this.gridRunId += 1;
    // A load for a composer that is about to mount survives that mount. A grid
    // the desk's own pane reopens after a save is no seed for it.
    this.seedPending = this.host !== "desk" && !this.panelMounted;
    return "loaded";
  }

  /**
   * Replace the draft's conditions with the single one a *seed* produced.
   *
   * Only for paths that own the whole draft: an entry point outside the panel
   * (FEAT-0395) seeds straight after `reset()`, so there is nothing else in the
   * group to lose. The condition list never calls this — it would throw away
   * the trader's other conditions (BUG-0443); it writes the whole group
   * through `setConditionGroup()`.
   *
   * Wrapped in an `all` group rather than assigned to `conditions` directly:
   * the shape stays the one the condition list (FEAT-0030) extends, so moving
   * from one condition to several is adding a member rather than rewriting
   * the tree.
   */
  setSingleCondition(condition: Condition | null) {
    this.draft.conditions = {
      kind: "group",
      op: "all",
      of: condition ? [condition] : [],
    };
  }

  /**
   * Replace the draft's conditions with the several a combo builder produced
   * (FEAT-0030).
   *
   * Takes the whole group rather than a list plus an operator so that the one
   * shape the document uses stays the one the builder hands over. A builder
   * with no usable rows passes `null`, which empties the group for the same
   * reason `setSingleCondition` does: an armed rule that can never fire is
   * worse than a disabled arm button.
   */
  setConditionGroup(group: Condition | null) {
    this.draft.conditions =
      group && group.kind === "group" ? group : { kind: "group", op: "all", of: [] };
  }

  /**
   * Set or remove the draft's veto (FEAT-0814).
   *
   * Removing deletes the key rather than writing `undefined` or an empty
   * group: a document without a veto must keep exactly the hash it had
   * before the field was ever touched, and an empty group is a veto that
   * can never hold -- a different document under the same sentence.
   */
  setVeto(veto: Condition | null) {
    if (veto === null) {
      delete this.draft.veto;
      return;
    }
    this.draft.veto = veto;
  }

  /**
   * Replace the draft with a template and open it in the inspector for
   * editing (FEAT-0391).
   *
   * Starts from a fresh draft on the current symbol, so nothing from the rule
   * the trader abandoned -- a veto, a note, an expiry -- rides along into what
   * reads as the template. The inspector rather than arming: a template is a
   * starting point, and the trader sees every value before it can fire.
   *
   * `name` is the template's name in the trader's language. Not hashed, so
   * two traders loading the same template in German and English still hold
   * the same strategy.
   */
  loadTemplate(template: AlertTemplate, name: string) {
    this.reset(this.draft.symbol);
    this.draft = templateDocument(
      template,
      $state.snapshot(this.draft) as RuleDocument,
      name,
    );
    this.mode = "build";
  }

  /**
   * Loads the stored rule `ruleId` into the draft (FEAT-0542).
   *
   * `id` is kept, so arming writes the same rule back — `armRule` replaces by
   * id — rather than leaving a duplicate beside it. The draft also carries the
   * stored `provenance`; the drawing arm path keeps it too (FEAT-0542).
   *
   * Every condition opens in the one condition list (FEAT-0843). A shape it
   * cannot represent — a `none` join, a third level, more than sixteen
   * leaves — locks the list read-only instead of rewriting it, and the Notify
   * section still edits the lifecycle either way.
   *
   * A drawing-bound rule has no editable condition. Its binding lives in the
   * anchor ledger, so it opens on the line with `drawingDraft` set,
   * exactly as the chart's bell does. When that ledger cannot be read,
   * editing is refused: the rule might be drawing-bound, and showing it as a
   * fixed price alert would let a trader edit a threshold the evaluator
   * overwrites from the line.
   *
   * Called from the desk's list (FEAT-0848: opening the rule in the pane
   * beside it). The caller hands the host over with `takeDeskHost()`, and the
   * pane renders this store directly, so it needs no seed. A load for a
   * composer that is about to mount is still seeded (BUG-0878).
   *
   * Returns what it found so the list can say why nothing opened.
   */
  loadForEdit(ruleId: string): LoadForEditOutcome {
    let stored: RuleDocument[];
    try {
      stored = readRuleStore();
    } catch (e) {
      logger.error("alerts", "stored rules could not be read for editing", e);
      return "unreadable";
    }

    const rule = stored.find((candidate) => candidate?.id === ruleId);
    if (!rule) return "missing";
    // `notify` is an alert and `simulate` a bot (FEAT-0846); both are this
    // panel's. `send` is not: no surface writes it yet, and editing it here
    // would put a live order intent behind a paper bot's controls.
    const level = rule.action?.consequence_level;
    const isBotRule = level === "simulate";
    if (level !== undefined && level !== "notify" && !isBotRule) return "bot";
    // A bot without an order is not one the trade section can show; the
    // desk's editor refuses the same shape.
    if (isBotRule && !rule.action.order) return "bot";

    const anchors = readDrawingAnchorLedger();
    if (!anchors.present) return "unreadable";
    const anchor = anchors.ledger[ruleId];
    // A drawing binds an alert's level to a line. A bot is never made from
    // one (FEAT-0844 refuses it), so a bot with a ledger entry is a shape
    // this panel cannot honestly show.
    if (isBotRule && anchor) return "bot";

    const draft = structuredClone(rule);

    // `alarmRows` tolerates a malformed entry so the trader can see and delete
    // it. Loading one into the shell would dereference `conditions.kind` in a
    // `$derived` and take the panel down; refuse before touching any state.
    const conditions = draft.conditions as { kind?: unknown } | null | undefined;
    if (
      !conditions ||
      typeof conditions !== "object" ||
      typeof conditions.kind !== "string"
    ) {
      return "unreadable";
    }

    // A migrated legacy alert may predate `action`. A draft without one
    // cannot be validated by the core, and `notify` is what such a rule was.
    if (!draft.action) {
      draft.action = { consequence_level: "notify" };
    }
    // A one-shot rule is disarmed when it fires (`enabled: false`); a
    // repeating rule stays enabled. The draft sets `true` in either case,
    // because pressing Arm means armed — carrying `false` would write a rule
    // nothing evaluates. A bot is saved, not armed: arming it stays the
    // desk's own act, so its stored state rides through.
    if (!isBotRule) draft.enabled = true;
    // A drawing rule is rebuilt on the line's market; keep the header on the
    // ledger's symbol so a drifted document cannot show another market.
    if (anchor) draft.symbol = anchor.symbol;

    this.draft = draft;
    this.drawingDraft = anchor
      ? { id: anchor.drawingId, symbol: anchor.symbol }
      : null;
    // Only a stored `false` means the firing path disarmed it. An absent
    // `enabled` is the legacy default and not evidence of a spent rule.
    this.rearmedFromDisarmed = !isBotRule && rule.enabled === false;
    this.isEditing = true;
    this.botSnapshot = isBotRule ? structuredClone(rule) : null;
    this.gridMode = false;
    this.gridSnapshot = null;
    this.storedAs = { id: draft.id, fingerprint: draftFingerprint(draft) };
    this.refusals = [];
    this.hasValidated = false;
    this.coreUnavailable = false;
    this.incompleteConditions = false;
    this.incompleteVeto = false;
    this.mode = "build";
    // As `loadGridForEdit`: a rule the desk's own pane reopens after a save is
    // no seed for the composer (BUG-0878).
    this.seedPending = this.host !== "desk" && !this.panelMounted;
    this.pristine = this.serializeDraft();
    return "loaded";
  }

  /**
   * FEAT-0817 — adopt a model's draft into the panel.
   *
   * A *replacement* of the draft object, not a set of field writes, and that
   * is the whole of it. The footer keys `VetoSection` on the draft object
   * precisely so that a draft arriving from outside is read instead of being
   * written over by the section's old form, and `loadForEdit` and
   * `applyTemplate` replace the object for the same reason. Writing `veto` in
   * place here would leave that form stale, and the trader's next edit to the
   * trigger timeframe would flush the stale form back over the model's veto.
   * Keeping the replacement inside the store is what stops the next caller
   * from making that mistake again.
   *
   * `provenance` records; it never authorises (ADR-0030 decision 7). The
   * field is excluded from the content hash, and per ADR-0020 an unhashed
   * field may not gate a decision — so nothing anywhere may widen or narrow
   * what this rule is permitted to do because a model wrote it, and nothing
   * may treat it as pre-validated. The core is asked about this document
   * exactly as it is asked about a hand-built one.
   *
   * `enabled` becomes `true` for the reason `loadForEdit` gives: pressing Arm
   * means armed. The document arrives disarmed because arriving may not arm
   * (ADR-0030 decision 5), and adoption is the trader's act, not the model's.
   */
  adoptModelDraft(document: RuleDocument) {
    const next: RuleDocument = { ...document, enabled: true };
    // Absent rather than present-and-undefined: a document without a veto
    // must keep the hash it had before the field was ever touched.
    if (!document.veto) delete next.veto;
    this.draft = next;
    // The model's document is not the bot that was open: saving it as that
    // bot would write another rule under the bot's identity.
    this.botSnapshot = null;
    // A model's rule is a rule: the grid editor, if open, gives way to it.
    this.gridMode = false;
    this.gridSnapshot = null;
    // The document changed, so a verdict about the previous one is not a
    // verdict about this one.
    this.refusals = [];
    this.hasValidated = false;
    this.mode = "build";
  }

  setSymbol(symbol: string) {
    this.draft.symbol = symbol;
  }

  setTimeframe(timeframe: TimeframeString) {
    this.draft.trigger_timeframe = timeframe;
  }

  /**
   * FEAT-0477 — the evaluation mode, with `close` stored as the *absence* of
   * the field rather than as the string `"close"`.
   *
   * The core omits `EvaluationMode::Close` from the canonical form so that every
   * document written before the field existed keeps its content hash. Writing
   * `"close"` here would still hash identically — the core drops it on the way
   * in — but it would start persisting a default that was never persisted
   * before, so a stored document would stop being byte-identical to the one
   * this panel wrote yesterday. Mirroring the serialisation rule in the setter
   * keeps the two in step without anyone having to remember the asymmetry.
   */
  setEvaluationMode(mode: EvaluationMode) {
    this.draft.evaluation_mode = mode === "close" ? undefined : mode;
  }

  /**
   * Asks the core whether the draft is acceptable and records what it said.
   *
   * Returns the accepted document, or `null`. Never throws: the panel calls
   * this on every edit to keep field-level refusals live, and a validator
   * that throws into a `$derived` would take the whole panel down over a
   * half-typed threshold.
   */
  validateDraft(): RuleDocument | null {
    this.hasValidated = true;
    try {
      const accepted = ruleSchema.validate(
        $state.snapshot(this.draft) as RuleDocument,
      );
      this.refusals = [];
      this.coreUnavailable = false;
      return accepted;
    } catch (e) {
      if (isRuleRefusedError(e)) {
        this.refusals = e.refusals;
        this.coreUnavailable = false;
        return null;
      }
      if (e instanceof RuleCoreUnavailableError) {
        this.refusals = [];
        this.coreUnavailable = true;
        return null;
      }
      // Anything else is a genuine failure. Not dressed up as a refusal
      // — see `toRefusedError` in ruleSchema.ts for the same rule.
      logger.error("alerts", "rule validation failed unexpectedly", e);
      this.refusals = [];
      this.coreUnavailable = true;
      return null;
    }
  }
}

export const alertPanelState = new AlertPanelStore();

/**
 * The refusals that belong against one field of the form.
 *
 * Prefix-matched on dotted path segments, not substring-matched: the core
 * names `conditions.of.0.left`, and the condition list renders a control for
 * `conditions`. Segment-wise matching lets a parent control show what its
 * children were refused for without `condition` also swallowing
 * `conditions_extra`, which a naive `startsWith` would.
 */
export function refusalsForField(
  refusals: readonly RuleRefusal[],
  field: string,
): RuleRefusal[] {
  return refusals.filter(
    (r) => r.field === field || r.field.startsWith(`${field}.`),
  );
}

/**
 * Refusals no rendered control claimed, so the panel can still show them.
 *
 * Without this a refusal against a field the shell has no input for — one of
 * the builder tabs that has not shipped yet — would be swallowed, and the arm
 * button would refuse with nothing on screen explaining why. Silence in front
 * of a refused rule is the BUG-0382 shape: stored, never fires, no warning.
 */
export function unclaimedRefusals(
  refusals: readonly RuleRefusal[],
  claimedFields: readonly string[],
): RuleRefusal[] {
  return refusals.filter(
    (r) =>
      !claimedFields.some((f) => r.field === f || r.field.startsWith(`${f}.`)),
  );
}
