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

//! The rule document: what a strategy *is*, per ADR-0012 decision 1.
//!
//! # What the content hash covers, and why not everything
//!
//! FEAT-0303 asks for "a content hash that identifies this exact rule in a
//! journal entry or decision log". That is a question about *meaning*, not about
//! bytes, so the hash covers the semantic fields — symbol, trigger timeframe,
//! conditions, veto and action — and excludes everything in
//! [`EXCLUDED_FROM_HASH`]: identity and labelling (`id`, `name`, `enabled`,
//! `provenance`), the encoding (`schema_version`), and the per-rule lifecycle
//! fields (`trigger_methods`, `frequency`, `valid_until_ms`, `note`), which
//! change only how loudly a rule announces itself. That list, not this
//! paragraph, is the definition; the test below pins it so excluding a field is
//! a deliberate edit with a reason next to it.
//!
//! The exclusion is the useful half. Renaming a rule from "rsi dip" to "RSI dip"
//! must not make an audit think the strategy changed; arming and disarming the
//! same rule must not produce two strategies in the log; and two traders who
//! independently wrote the same rule should be able to see that they did. What
//! must change the hash is anything that changes what the rule *does* — and a
//! test below asserts both halves rather than trusting the field list.
//!
//! Canonical form is JSON with sorted keys: `serde_json`'s `Map` is a `BTreeMap`
//! unless the `preserve_order` feature is on, so round-tripping through `Value`
//! sorts every object. Decimals are already strings in this crate, so no float
//! formatting can drift between platforms.

use serde::{Deserialize, Serialize};

use super::condition::{Condition, ConditionSite, MAX_CONDITION_DEPTH, MAX_RULE_WARMUP_CANDLES};
use super::consequence::{ConsequenceLevel, OrderIntent, OrderSide, RuleAction, StopDistance};
use super::lifecycle::{validate_note, validate_validity, TriggerFrequency, TriggerMethod};
use super::refusal::{RefusalCode, Refused, RuleRefusal};
use super::sha256::sha256_hex;
use super::timeframe::Timeframe;
use super::version::{migrate_to_current, SchemaVersion};

/// Who wrote this rule.
///
/// ADR-0012 decision 4: a model proposes, and its proposal is held to the same
/// validation as a hand-built rule. Recording which is which is what lets the
/// register of decision 8 answer "how have model-proposed rules actually done"
/// without anyone having to remember.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum AuthoringSource {
    Human,
    Model,
}

/// Where the document came from.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Provenance {
    pub source: AuthoringSource,
    /// Unix milliseconds. Supplied by the caller rather than read from a clock,
    /// because this crate compiles to WASM where the host owns the clock, and
    /// because a deterministic document is one nothing stamps behind your back.
    pub created_at_ms: i64,
    /// Which model proposed it, when `source` is `model`. Class A like the rest
    /// of the document — it never leaves the device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The content hash of the document this one was derived from — FEAT-0396.
    ///
    /// Set when a trader promotes an alert into a bot. Promotion writes a *new*
    /// document rather than raising the original's consequence level, because the
    /// level is hashed and the hash is the strategy's identity: mutating in place
    /// would leave every past announcement pointing at an identity the document
    /// no longer has. This field is what keeps "descends from" answerable after
    /// that split.
    ///
    /// The source's **hash**, not its `id`: `id` is local identity a re-import
    /// can reassign, while the hash is the identity a journal entry already
    /// records, so the link survives an export and a second device.
    ///
    /// Unhashed, like everything under `provenance`, and therefore *nothing may
    /// gate a decision on it*. Two documents with the same content hash must
    /// authorise identically, so a field outside the hash cannot be allowed to
    /// change what a document may do. It records history; it confers no
    /// permission.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derived_from_hash: Option<String>,
}

/// The exact length of a content hash: a hex SHA-256 digest, as `sha256_hex`
/// produces one.
///
/// Named rather than inlined because it is a *contract* and not merely a width —
/// the validator below refuses a stored hash reference of any other shape, and a
/// literal at each end would be two numbers that only happen to agree.
const CONTENT_HASH_HEX_LEN: usize = 64;

impl Provenance {
    /// Every reason this provenance is not usable, appended to `out`.
    ///
    /// Only `derived_from_hash` has a shape to get wrong, and checking it
    /// strictly is affordable exactly once: no stored document can carry the
    /// field, because it did not exist before this change. A constraint
    /// introduced together with its field refuses nothing that validated
    /// yesterday — which is why the price-source and window additions had to
    /// stay permissive and this one does not.
    ///
    /// Refused rather than normalised, on the grounds `sha256_hex` already
    /// states for the producing side: `A1B2` and `a1b2` must never be two
    /// identities for one rule. Lower-casing a caller's value here would also
    /// rewrite a stored document's bytes without changing its content hash,
    /// since `provenance` is excluded from the hash — leaving two documents
    /// identical in the journal and different on disk.
    pub(crate) fn validate(&self, path: &str, out: &mut Vec<RuleRefusal>) {
        let Some(hash) = self.derived_from_hash.as_deref() else {
            return;
        };

        let is_content_hash = hash.len() == CONTENT_HASH_HEX_LEN
            && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));

        if !is_content_hash {
            // The length, never the value: `detail` reaches logs, and a strategy
            // hash identifies a trader's own rule — Class A, which ADR-0001
            // keeps off every wire, a debug log included.
            out.push(RuleRefusal::new(
                RefusalCode::InvalidDerivedFromHash,
                format!("{path}.derived_from_hash"),
                format!(
                    "a derivation names its source by content hash, which is \
                     {CONTENT_HASH_HEX_LEN} lowercase hex characters; got {}",
                    hash.chars().count()
                ),
            ));
        }
    }
}

/// When inside the trigger timeframe the rule is read — FEAT-0477.
///
/// Hashed, unlike the lifecycle fields next to it. `trigger_timeframe` is
/// hashed because it says at which instant a condition is read, and this is
/// that same axis at finer grain: a rule that counts a level as touched the
/// moment price trades there and a rule that only counts it if the candle
/// *closes* there are two different strategies, and a journal entry naming one
/// must not match the other. `frequency` and `trigger_methods` change how
/// loudly a rule speaks; this changes what it is looking at.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum EvaluationMode {
    /// Decide once, when the trigger candle closes. The only behaviour that
    /// existed before this field, and therefore the default.
    #[default]
    Close,
    /// Decide on the candle still forming, at most once per candle.
    ///
    /// The value read is provisional: the same candle can move back through the
    /// level before it closes, so an announcement made here can turn out to
    /// describe a wick that is no longer there. That is the trade the trader is
    /// opting into, which is why it is opt-in per rule and not a global setting.
    Intrabar,
}

impl EvaluationMode {
    /// Whether this is the value every document written before the field had.
    ///
    /// Drives `skip_serializing_if`, and that is what keeps existing hashes
    /// intact: the default never reaches the canonical form, so a stored rule
    /// is byte-identical before and after this field exists. The same mechanism
    /// carried `PriceSource::Last` (FEAT-0390) and `IndicatorRef.field`
    /// (FEAT-0454) in without a migration.
    fn is_close(&self) -> bool {
        matches!(self, Self::Close)
    }
}

/// How much of the owned position one exit closes — FEAT-0809.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExitClose {
    All,
    Partial,
}

/// One way this bot leaves the position it owns — FEAT-0809.
///
/// `when` is the same condition language the trigger speaks, evaluated at the
/// same anchor while the position is open; `ConditionSite::Exit` is what keeps
/// the site-specific rules honest — external feeds refused for the same
/// backtest-honesty reason the trigger refuses them, account state legal from
/// `simulate` up exactly as in the trigger. The `close` half says what the
/// exit does when `when` holds.
///
/// `fraction` rides as `Option` with `skip_serializing_if` so an `all` exit
/// serialises without one; the validators below refuse the field where it
/// cannot mean anything, and `deny_unknown_fields` keeps the wire honest.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ExitRule {
    pub when: Condition,
    pub close: ExitClose,
    /// How much of the owned position a `partial` close takes: `0 < f <= 1`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fraction: Option<rust_decimal::Decimal>,
}

/// How often a bot may open a position — FEAT-0822.
///
/// Absent means `OncePerCandle`, which is the `(rule, anchor)` guard the
/// engine has always run, now named and user-settable: a rule is evaluated
/// once per closed candle, and at most one submission per evaluation. `Once`
/// expires after the first entry that lands — the accidental-double-fire
/// default the platform ships with, not a hard-coded law. `Multi` allows
/// deliberate re-entries up to the document's own limits; a grid bot
/// (FEAT-0819) fires per filled level and answers to its own policy.
///
/// Not to be confused with `TriggerFrequency`, which says how often a rule
/// may *announce* and is not hashed: this one is hashed, because how often a
/// strategy enters is part of what it means.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FiringPolicy {
    Once,
    /// The absent value: the engine's `(rule, anchor)` cadence, which is what
    /// every rule before this field already did.
    #[default]
    OncePerCandle,
    Multi,
}

impl FiringPolicy {
    /// Drives `skip_serializing_if`: the default never reaches the canonical
    /// form, so a stored rule is byte-identical before and after this field
    /// exists — the same mechanism that carried every optional field in.
    fn is_once_per_candle(&self) -> bool {
        matches!(self, Self::OncePerCandle)
    }
}

/// FEAT-0823. When a bot turns a signal into an entry.
///
/// Engine semantics, not a condition: `immediate` is the only behaviour the
/// engine ever had — the entry rides the signal's own close — while
/// `confirmation` holds the entry one candle and checks that the market
/// agreed (direction first; a custom confirmation condition is a later
/// extension once offset operands exist). The signal itself is evaluated by
/// the same condition language at the same close; only the *acting on it*
/// waits.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EntryTrigger {
    /// The absent value: the entry rides the signal's own close, which is
    /// what every rule before this field already did.
    #[default]
    Immediate,
    Confirmation,
}

impl EntryTrigger {
    /// Drives `skip_serializing_if`, the same hash-stability mechanism every
    /// default-carrying field before this one used: a document without the
    /// field is byte-identical before and after FEAT-0823 exists.
    fn is_immediate(&self) -> bool {
        matches!(self, Self::Immediate)
    }
}

/// A serialisable, versioned, schema-validated strategy.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct RuleDocument {
    pub schema_version: SchemaVersion,
    /// Local identity. Not hashed — see the module docs.
    pub id: String,
    /// Human label. Not hashed.
    pub name: String,
    pub symbol: String,
    /// The evaluation anchor. The rule is evaluated once per close of this
    /// timeframe, and every condition reads the last candle of its own timeframe
    /// that had already closed at that instant.
    pub trigger_timeframe: Timeframe,
    /// Whether the trigger candle is read at its close or while it forms.
    /// Hashed — see [`EvaluationMode`] for why this one is not a lifecycle field.
    #[serde(default, skip_serializing_if = "EvaluationMode::is_close")]
    pub evaluation_mode: EvaluationMode,
    pub conditions: Condition,
    /// Optional suppression. External feeds are legal here and only here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub veto: Option<Condition>,
    pub action: RuleAction,
    /// FEAT-0809. Ways this bot leaves the position it owns, evaluated by the
    /// same core while the position is open. Hashed — an exit is part of what
    /// the strategy means, and a journal entry must not keep pointing at a
    /// rule whose exits were edited. Absent means the resting stop is the
    /// whole exit story, exactly as it was for every rule before this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exits: Option<Vec<ExitRule>>,
    /// FEAT-0809. A profit target, resolved against the actual entry like
    /// `OrderIntent::stop` and never a stored price, so it cannot go stale.
    /// Hashed, for the same reason the stop is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub take_profit: Option<StopDistance>,
    /// FEAT-0822. How often this bot may open a position. Hashed. Absent
    /// means `once_per_candle`, exactly the cadence every rule before this
    /// field had.
    #[serde(default, skip_serializing_if = "FiringPolicy::is_once_per_candle")]
    pub firing_policy: FiringPolicy,
    /// FEAT-0822. The most rows this bot may own at once. Hashed. Absent
    /// means one — the bound FEAT-0488 already enforced, so a document
    /// without the field keeps the behaviour it always had.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_positions: Option<u32>,
    /// FEAT-0822. The most entries this bot may land per calendar day.
    /// Hashed. Absent means unbounded by day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_entries_per_day: Option<u32>,
    /// FEAT-0822. The most one entry may risk, in the account currency,
    /// resolved against the entry and its stop. Hashed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_risk_per_position: Option<rust_decimal::Decimal>,
    /// FEAT-0822. The total open risk this bot's rows may hold, in the
    /// account currency. Hashed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_cap: Option<rust_decimal::Decimal>,
    /// FEAT-0823. How an entry is released after the conditions fire:
    /// immediately, or only once the next closed candle confirms the
    /// direction. Engine semantics like `frequency` — the core answers
    /// the conditions, the loop owns the wait. Hashed. Absent means
    /// `immediate`, the only behaviour the engine ever had before this
    /// field.
    #[serde(default, skip_serializing_if = "EntryTrigger::is_immediate")]
    pub entry_trigger: EntryTrigger,
    /// Armed or not. Not hashed: arming is not a change of strategy.
    #[serde(default)]
    pub enabled: bool,
    pub provenance: Provenance,

    // The lifecycle fields. Flat on the document rather than gathered into a
    // nested `lifecycle` object on purpose: `canonical_value` excludes by key
    // name, so a nested bag would be one entry in `EXCLUDED_FROM_HASH` and
    // every field added inside it later would go unhashed in silence. Four flat
    // names cost four entries and keep "a new field is hashed until someone
    // says otherwise, loudly" true.
    /// Which channels announce a trigger. Not hashed: where an alarm is heard
    /// is not what it means. Empty means the notification service's own default
    /// policy, which is what every rule authored before this field had.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub trigger_methods: Vec<TriggerMethod>,
    /// How often it may announce. Not hashed.
    #[serde(default)]
    pub frequency: TriggerFrequency,
    /// The instant after which the rule expires *without* firing. Not hashed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub valid_until_ms: Option<i64>,
    /// Why this rule was armed, in the author's own words. Class A, never
    /// leaves the device, not hashed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// The warmup ceiling for one condition tree, extracted so the trigger, the
/// veto and each exit's `when` are held to the same limit with one message —
/// and so the refusal names which tree is too deep, which a bare maximum
/// over `warmup_candles()` cannot do.
pub(crate) fn check_warmup_ceiling(site: &str, tree: &Condition, out: &mut Vec<RuleRefusal>) {
    let needed = tree.warmup_candles();
    if needed > MAX_RULE_WARMUP_CANDLES {
        out.push(RuleRefusal::new(
            RefusalCode::RuleWarmupTooDeep,
            site,
            format!(
                "this rule needs {needed} closed candles before it can produce a \
                 verdict, and at most {MAX_RULE_WARMUP_CANDLES} are loaded. Without \
                 this refusal the alert would simply never fire: the evaluation gate \
                 withholds a verdict while the series is too short and has no \
                 separate state for a requirement that can never be met. Shorten a \
                 window or an indicator period."
            ),
        ));
    }
}

impl RuleDocument {
    /// Every reason this document is not usable, or `Ok`.
    pub fn validate(&self) -> Result<(), Refused> {
        let mut out: Vec<RuleRefusal> = Vec::new();

        self.schema_version
            .check_readable("schema_version")
            .unwrap_or_else(|e| out.push(e));

        if self.id.trim().is_empty() {
            out.push(RuleRefusal::new(
                RefusalCode::UnknownField,
                "id",
                "a rule needs a stable local identity",
            ));
        }
        if self.symbol.trim().is_empty() {
            out.push(RuleRefusal::new(
                RefusalCode::InvalidSymbol,
                "symbol",
                "a rule must name the market it watches",
            ));
        }

        let may_read_account = self.action.consequence_level.may_read_account_state();

        self.conditions.validate(
            "conditions",
            ConditionSite::Trigger,
            self.trigger_timeframe,
            may_read_account,
            0,
            &mut out,
        );

        if let Some(veto) = &self.veto {
            veto.validate(
                "veto",
                ConditionSite::Veto,
                self.trigger_timeframe,
                may_read_account,
                0,
                &mut out,
            );
        }

        // FEAT-0809. Exits are strategy: hashed like the trigger, validated
        // like the trigger, and refused for a document that can never own the
        // position they promise to close. `may_read_account` is the same
        // gate the account conditions answer to — a `notify` rule holds no
        // book, so nothing would ever evaluate an exit against a position.
        // One refusal per offending field: a document that carries both is
        // told about both, not just whichever the branch happened to pick.
        let has_exits = self.exits.as_ref().is_some_and(|e| !e.is_empty());
        if !may_read_account && has_exits {
            out.push(RuleRefusal::new(
                RefusalCode::ExitsAtNotifyLevel,
                "exits",
                "a `notify` rule carries an exit nothing will ever evaluate: it owns no \
                 position to close. Author the rule at `simulate` or above",
            ));
        }
        if !may_read_account && self.take_profit.is_some() {
            out.push(RuleRefusal::new(
                RefusalCode::ExitsAtNotifyLevel,
                "take_profit",
                "a `notify` rule carries a take-profit nothing would ever place: it owns \
                 no position to close. Author the rule at `simulate` or above",
            ));
        }
        // FEAT-0822. A firing policy or a limit describes what an owned
        // position may do, so it belongs to documents that can own one. Per
        // field, for the same reason the exits gate above is: a document
        // carrying several is told about each. The absent policy is the
        // engine's existing cadence and stays legal everywhere, exactly as a
        // version 3 rule already was.
        if !may_read_account && !self.firing_policy.is_once_per_candle() {
            out.push(RuleRefusal::new(
                RefusalCode::FieldNotHonouredAtLevel,
                "firing_policy",
                "a `notify` rule carries a firing policy but owns no position to fire \
                 into. Author the rule at `simulate` or above",
            ));
        }
        for (field, present) in [
            ("max_positions", self.max_positions.is_some()),
            ("max_entries_per_day", self.max_entries_per_day.is_some()),
            ("max_risk_per_position", self.max_risk_per_position.is_some()),
            ("budget_cap", self.budget_cap.is_some()),
        ] {
            if may_read_account || !present {
                continue;
            }
            out.push(RuleRefusal::new(
                RefusalCode::FieldNotHonouredAtLevel,
                field,
                "a `notify` rule carries a limit on positions it will never own. \
                 Author the rule at `simulate` or above",
            ));
        }
        // FEAT-0822. A limit the trader did not write is worse than none:
        // these are shape refusals, not clamps. Zero or below reads as
        // `InvalidLimit` naming the field, at every consequence level.
        if self.max_positions == Some(0) {
            out.push(RuleRefusal::new(
                RefusalCode::InvalidLimit,
                "max_positions",
                "max_positions `0` is not a limit; absence already means one",
            ));
        }
        if self.max_entries_per_day == Some(0) {
            out.push(RuleRefusal::new(
                RefusalCode::InvalidLimit,
                "max_entries_per_day",
                "max_entries_per_day `0` is not a limit; absence already means none",
            ));
        }
        for (field, value) in [
            ("max_risk_per_position", self.max_risk_per_position),
            ("budget_cap", self.budget_cap),
        ] {
            let Some(value) = value else { continue };
            if value <= rust_decimal::Decimal::ZERO {
                out.push(RuleRefusal::new(
                    RefusalCode::InvalidLimit,
                    field,
                    format!("`{value}` is not a risk limit: it must be positive"),
                ));
            }
        }
        // FEAT-0823. An entry trigger mode describes what an owned position
        // may enter, so it belongs to documents that can own one — the same
        // reason the firing policy above is gated. The absent mode is
        // `immediate`, legal everywhere, exactly as every rule before this
        // field was.
        if !may_read_account && !self.entry_trigger.is_immediate() {
            out.push(RuleRefusal::new(
                RefusalCode::FieldNotHonouredAtLevel,
                "entry_trigger",
                "a `notify` rule chooses an entry trigger mode but owns no \
                 position to enter. Author the rule at `simulate` or above",
            ));
        }
        // FEAT-0823. Confirmation waits for a closed confirmation candle;
        // an intrabar rule never sees one — its conditions are read against
        // a candle still forming, so the wait would hold a signal nothing
        // can ever confirm. Refused together rather than ignored: a rule
        // that looks armed and never enters is the exact failure this code
        // exists to name.
        if !self.entry_trigger.is_immediate() && !self.evaluation_mode.is_close() {
            out.push(RuleRefusal::new(
                RefusalCode::ConfirmationNeedsCloses,
                "entry_trigger",
                "confirmation entries wait for a closed confirmation candle; an \
                 `intrabar` rule never sees one. Author the rule at \
                 `evaluation_mode: close`",
            ));
        }
        // FEAT-0815. A session is tested at the anchor candle's close. On an
        // intrabar rule the trigger series ends with the candle still forming,
        // so that instant is a future close: the window would open and shut up
        // to one trigger interval early. Refused instead of shifted.
        if !self.evaluation_mode.is_close() {
            let trees = std::iter::once(("conditions".to_string(), &self.conditions))
                .chain(self.veto.iter().map(|v| ("veto".to_string(), v)))
                .chain(self.exits.iter().flatten().enumerate().map(|(i, e)| (format!("exits[{i}].when"), &e.when)));
            for (field, tree) in trees {
                if crate::rule::condition::has_session(tree) {
                    out.push(RuleRefusal::new(
                        RefusalCode::InvalidSessionWindow,
                        field,
                        "a session window is tested at a closed trigger candle; an \
                         `intrabar` rule reads a candle still forming. Author the rule at \
                         `evaluation_mode: close`",
                    ));
                }
            }
        }
        if self.exits.as_ref().is_some_and(|e| e.is_empty()) {
            out.push(RuleRefusal::new(
                RefusalCode::EmptyExitsArray,
                "exits",
                "an empty exits array is refused rather than read as no exits: absence \
                 already means that, exactly as it did before this field existed",
            ));
        }
        if let Some(exits) = &self.exits {
            for (i, exit) in exits.iter().enumerate() {
                let field = format!("exits[{i}]");
                match (exit.close, exit.fraction) {
                    (ExitClose::All, Some(_)) => out.push(RuleRefusal::new(
                        RefusalCode::ExitFractionInvalid,
                        format!("{field}.fraction"),
                        "`close: \"all\"` closes the whole owned position; a fraction \
                         here is a field nothing reads",
                    )),
                    (ExitClose::Partial, None) => out.push(RuleRefusal::new(
                        RefusalCode::ExitFractionInvalid,
                        format!("{field}.fraction"),
                        "`close: \"partial\"` needs a fraction: how much of the owned \
                         position this exit closes",
                    )),
                    _ => {}
                }
                if let Some(fraction) = exit.fraction {
                    if fraction <= rust_decimal::Decimal::ZERO
                        || fraction > rust_decimal::Decimal::ONE
                    {
                        out.push(RuleRefusal::new(
                            RefusalCode::ExitFractionInvalid,
                            format!("{field}.fraction"),
                            format!("fraction `{fraction}` is not in (0, 1]"),
                        ));
                    }
                }
                exit.when.validate(
                    &format!("{field}.when"),
                    ConditionSite::Exit,
                    self.trigger_timeframe,
                    may_read_account,
                    0,
                    &mut out,
                );
            }
        }
        if let Some(take_profit) = &self.take_profit {
            // The sibling of `validate_stop`'s `StopNotHonoured` branch: a
            // `reduce_only` intent closes exposure rather than opening it, so
            // nothing would ever place this target either. Same code as the
            // other unread-field refusals at this level, naming the field.
            if self
                .action
                .order
                .as_ref()
                .is_some_and(|order| order.reduce_only)
            {
                out.push(RuleRefusal::new(
                    RefusalCode::FieldNotHonouredAtLevel,
                    "take_profit",
                    "a `reduce_only` intent closes exposure rather than opening it, so \
                     nothing would ever place this take-profit",
                ));
            }
            let distance = take_profit.magnitude();
            if distance <= rust_decimal::Decimal::ZERO {
                out.push(RuleRefusal::new(
                    RefusalCode::InvalidDecimal,
                    "take_profit.distance",
                    format!("take-profit distance `{distance}` is not positive"),
                ));
            } else if self.action.order.as_ref().is_some_and(|o| o.side == OrderSide::Sell)
                && distance >= rust_decimal::Decimal::from(100)
            {
                // The ceiling mirrors `validate_stop` with the side flipped.
                // A long's target sits *above* its entry, where any distance
                // names a price that exists, but a short's target sits below,
                // and a hundred percent below a short entry is zero — past
                // that is a negative price. Refusing at authoring time beats
                // discovering it at the venue.
                out.push(RuleRefusal::new(
                    RefusalCode::InvalidDecimal,
                    "take_profit.distance",
                    format!(
                        "a take-profit `{distance}` percent below a short entry is at or \
                         through zero"
                    ),
                ));
            }
        }

        self.action.validate("action", &mut out);
        self.provenance.validate("provenance", &mut out);

        validate_note(self.note.as_deref(), "note", &mut out);
        validate_validity(
            self.valid_until_ms,
            self.provenance.created_at_ms,
            "valid_until_ms",
            &mut out,
        );

        // Duplicates would announce the same trigger twice on one channel.
        let mut seen = self.trigger_methods.clone();
        seen.sort_unstable();
        seen.dedup();
        if seen.len() != self.trigger_methods.len() {
            out.push(RuleRefusal::new(
                RefusalCode::DuplicateTriggerMethod,
                "trigger_methods",
                "a channel is listed twice, which would announce the trigger \
                 twice on it",
            ));
        }

        // The ceiling that keeps an over-deep rule from being silent instead of
        // refused. Checked per tree so the refusal names which half is too
        // deep; `warmup_candles()` reduces to a maximum and carries no path, so
        // this is the finest granularity available without a second walker.
        // FEAT-0809: each exit's `when` is a fourth tree held to the same
        // ceiling, with its own slot in the message.
        check_warmup_ceiling("conditions", &self.conditions, &mut out);
        if let Some(veto) = &self.veto {
            check_warmup_ceiling("veto", veto, &mut out);
        }
        if let Some(exits) = &self.exits {
            for (i, exit) in exits.iter().enumerate() {
                check_warmup_ceiling(&format!("exits[{i}].when"), &exit.when, &mut out);
            }
        }

        if out.is_empty() {
            Ok(())
        } else {
            Err(Refused { refusals: out })
        }
    }

    /// Whether this rule may be asked to do `requested`.
    ///
    /// The gate FEAT-0303 requires: a rule authorising `notify` refuses a caller
    /// asking it to send, and the refusal names `action.consequence_level`.
    pub fn authorise(&self, requested: ConsequenceLevel) -> Result<(), RuleRefusal> {
        self.action.consequence_level.authorise(requested)
    }

    /// Derive a bot from this document: a **new** document that proposes an
    /// order where this one only announces, recording which strategy it
    /// descends from — FEAT-0396.
    ///
    /// Takes `&self` and returns a new value, so "the source alert is left
    /// exactly as it was, still armed" is a property of the signature rather
    /// than a promise a test has to keep watching. The caller stores both.
    ///
    /// Why a new document at all, when raising `consequence_level` in place
    /// would be one assignment: the level is hashed, and the hash *is* the
    /// strategy's identity. Mutating in place would leave every past
    /// announcement of that alert pointing at an identity the document no
    /// longer has, and the surviving history would read as though the bot had
    /// been proposing orders all along. It would also end the alert the trader
    /// is still relying on — one document cannot sit at two consequence levels,
    /// and running both is the entire point of the workflow.
    ///
    /// The source is validated before anything is derived from it. A derivation
    /// that names an unusable document as its origin is worse than one that
    /// names nothing: it claims a lineage that can never be reproduced.
    ///
    /// Not named `promote_in_place` for a reason that is worth stating once:
    /// there is no in-place form, and there is no method here that raises a
    /// level. If one is ever wanted, it has to argue with the paragraph above.
    pub fn promote(
        &self,
        new_id: &str,
        order: OrderIntent,
        created_at_ms: i64,
    ) -> Result<Self, Refused> {
        self.validate()?;

        let derived_from = self
            .content_hash()
            .map_err(|e| Refused { refusals: vec![e] })?;

        let bot = Self {
            id: new_id.to_string(),
            action: RuleAction {
                consequence_level: ConsequenceLevel::Simulate,
                order: Some(order),
            },
            // Disarmed. Arming is the trader's own act and a different one from
            // choosing a size; a bot that started armed would propose its first
            // simulated order off the same click that authored it. The *source*
            // keeps whatever `enabled` it had, which is the criterion.
            enabled: false,
            provenance: Provenance {
                // A human clicked promote, even when the alert it descends from
                // was model-proposed. Carrying `model` forward would credit a
                // model with a document it never saw — and `source` is what
                // ADR-0012 decision 8's register counts.
                source: AuthoringSource::Human,
                created_at_ms,
                model: None,
                derived_from_hash: Some(derived_from),
            },
            ..self.clone()
        };

        bot.validate()?;
        Ok(bot)
    }

    /// The semantic subset of the document, as sorted-key JSON.
    ///
    /// Built by round-tripping the whole document through `serde_json::Value` and
    /// then *removing* the excluded keys, rather than by assembling the included
    /// ones by hand. That direction matters: a field added to the struct later is
    /// hashed by default, so forgetting to update this function makes the hash
    /// over-sensitive (a visible test failure) instead of blind to a new field
    /// that changes behaviour (a silent audit hole).
    ///
    /// BUG-0838 — a decimal's scale is spelling, not meaning: `30` and `30.00`
    /// hash as one value. Only the hashed form is normalised; the stored
    /// document keeps the spelling it was written with.
    pub fn canonical_value(&self) -> Result<serde_json::Value, RuleRefusal> {
        let mut value = self.legacy_canonical_value()?;
        normalise_hashed_decimals(&mut value);
        Ok(value)
    }

    /// The canonical value before BUG-0838: decimals at their authored scale.
    /// Only [`Self::legacy_content_hash`] reads it.
    fn legacy_canonical_value(&self) -> Result<serde_json::Value, RuleRefusal> {
        let mut value = serde_json::to_value(self).map_err(|e| {
            RuleRefusal::new(
                RefusalCode::UnknownField,
                "",
                format!("document could not be canonicalised: {e}"),
            )
        })?;

        if let Some(map) = value.as_object_mut() {
            for excluded in EXCLUDED_FROM_HASH {
                map.remove(*excluded);
            }
        }
        Ok(value)
    }

    /// Canonical JSON: sorted keys, no whitespace, decimals as strings.
    pub fn canonical_json(&self) -> Result<String, RuleRefusal> {
        serialise_canonical(&self.canonical_value()?)
    }

    /// Lowercase hex SHA-256 of the canonical form — the identity a journal entry
    /// or decision log records.
    pub fn content_hash(&self) -> Result<String, RuleRefusal> {
        Ok(sha256_hex(self.canonical_json()?.as_bytes()))
    }

    /// BUG-0838 — the hash this document was recorded under before decimals
    /// were normalised. It differs from [`Self::content_hash`] only for a
    /// document carrying a decimal at a non-canonical scale (`30.00`), and lets
    /// a journal entry or a derived bot recorded under it still find its rule.
    pub fn legacy_content_hash(&self) -> Result<String, RuleRefusal> {
        let json = serialise_canonical(&self.legacy_canonical_value()?)?;
        Ok(sha256_hex(json.as_bytes()))
    }

    /// Every timeframe the document reads, trigger first.
    pub fn timeframes(&self) -> Vec<Timeframe> {
        let mut out = vec![self.trigger_timeframe];
        self.conditions.timeframes(&mut out);
        if let Some(veto) = &self.veto {
            veto.timeframes(&mut out);
        }
        if let Some(exits) = &self.exits {
            for exit in exits {
                exit.when.timeframes(&mut out);
            }
        }
        out
    }

    /// Every timeframe the document reads from the mark-price series.
    ///
    /// Empty for the overwhelming majority of rules, which is the point: a
    /// caller fetches a second, mark-price candle series only when some
    /// condition actually names one.
    pub fn mark_timeframes(&self) -> Vec<Timeframe> {
        let mut out = Vec::new();
        self.conditions.mark_timeframes(&mut out);
        if let Some(veto) = &self.veto {
            veto.mark_timeframes(&mut out);
        }
        if let Some(exits) = &self.exits {
            for exit in exits {
                exit.when.mark_timeframes(&mut out);
            }
        }
        out
    }

    /// How many candles of history the trigger timeframe needs before this rule
    /// can produce a verdict at all.
    pub fn warmup_candles(&self) -> u32 {
        let veto = self.veto.as_ref().map(|v| v.warmup_candles()).unwrap_or(0);
        let exits = self
            .exits
            .as_ref()
            .map(|es| es.iter().map(|e| e.when.warmup_candles()).max().unwrap_or(0))
            .unwrap_or(0);
        self.conditions.warmup_candles().max(veto).max(exits)
    }
}

/// The canonical form as JSON text, the bytes both hashes are taken over.
fn serialise_canonical(value: &serde_json::Value) -> Result<String, RuleRefusal> {
    serde_json::to_string(value).map_err(|e| {
        RuleRefusal::new(
            RefusalCode::UnknownField,
            "",
            format!("canonical form could not be serialised: {e}"),
        )
    })
}

/// Hashed keys whose value is text, never a decimal, even when it reads like
/// one: a venue symbol, a feed id, a session's `HH:MM` and timezone, an
/// indicator's id, output and price field.
///
/// The walk below decides by key, not by type, so it holds only while every
/// string field of a [`RuleDocument`] is either a decimal, listed here, or
/// never a plain decimal (`1h`, `lt`, `close`). A new text field that can hold
/// one belongs in this list. The grid's hash (`grid.rs`) allowlists its two
/// decimal keys instead, because a grid has few and a rule has many.
const HASHED_TEXT_KEYS: &[&str] = &[
    "symbol", "feed", "from", "to", "timezone", "id", "output", "field",
];

/// BUG-0838 — normalise every decimal string in the hashed value, in place.
///
/// Walks the untyped value rather than the typed document: decimals sit in many
/// variants, and a decimal field added later is normalised by default instead
/// of splitting one strategy into two identities again.
fn normalise_hashed_decimals(node: &mut serde_json::Value) {
    match node {
        serde_json::Value::Array(items) => items.iter_mut().for_each(normalise_hashed_decimals),
        serde_json::Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if HASHED_TEXT_KEYS.contains(&key.as_str()) {
                    continue;
                }
                normalise_hashed_decimals(child);
            }
        }
        serde_json::Value::String(text) => {
            if !is_plain_decimal(text) {
                return;
            }
            if let Ok(decimal) = text.parse::<rust_decimal::Decimal>() {
                *text = decimal.normalize().to_string();
            }
        }
        _ => {}
    }
}

/// `-?digits[.digits]` — the only spelling a stored decimal has (validation
/// writes no sign, exponent or bare point). Anything else is left as text, so
/// `1e5` cannot be read lossily as `100000`.
fn is_plain_decimal(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, "0"));
    !whole.is_empty()
        && !fraction.is_empty()
        && whole.bytes().all(|b| b.is_ascii_digit())
        && fraction.bytes().all(|b| b.is_ascii_digit())
}

/// Fields that identify or annotate the rule rather than define it.
///
/// Kept next to the test that pins it so the two cannot drift apart.
pub(crate) const EXCLUDED_FROM_HASH: &[&str] = &[
    // How the document is *encoded*, not what it says. Excluded so that a
    // document migrated from an older version keeps the hash it was recorded
    // under — a journal entry naming a strategy must not stop matching it
    // because the app learned a new field. This is affordable exactly once,
    // before any rule is live on a funded account; after that, changing what is
    // hashed rewrites history.
    "schema_version",
    "id",
    "name",
    "enabled",
    "provenance",
    // Lifecycle. See the fields on `RuleDocument` for why each is here.
    "trigger_methods",
    "frequency",
    "valid_until_ms",
    "note",
];

/// Parse untrusted JSON into a validated document: migrate, then parse, then
/// validate.
///
/// The order is deliberate. Migration runs on untyped JSON because a document at
/// an older version does not necessarily parse into the current typed shape —
/// that is what a migration is for. Only then does `deny_unknown_fields` get to
/// reject leftovers, and only then does semantic validation run.
pub fn parse_document(json: &str) -> Result<RuleDocument, Refused> {
    let mut raw: serde_json::Value = serde_json::from_str(json).map_err(|e| {
        Refused::one(
            RefusalCode::UnknownField,
            "",
            format!("document is not valid JSON: {e}"),
        )
    })?;

    migrate_to_current(&mut raw).map_err(|e| Refused { refusals: vec![e] })?;

    let document: RuleDocument = serde_json::from_value(raw).map_err(|e| {
        // serde's message already names the offending key, which is exactly what
        // a refusal has to carry. Classifying it further would mean parsing
        // serde's prose, and a wrong classification is worse than an honest one.
        Refused::one(
            RefusalCode::UnknownField,
            "",
            format!(
                "document does not match schema v{}: {e}",
                super::version::CURRENT_SCHEMA_VERSION
            ),
        )
    })?;

    document.validate()?;
    Ok(document)
}

/// Serialise a validated document. The inverse of [`parse_document`].
pub fn serialise_document(document: &RuleDocument) -> Result<String, RuleRefusal> {
    serde_json::to_string(
        &serde_json::to_value(document)
            .map_err(|e| RuleRefusal::new(RefusalCode::UnknownField, "", format!("{e}")))?,
    )
    .map_err(|e| RuleRefusal::new(RefusalCode::UnknownField, "", format!("{e}")))
}

/// The deepest nesting a document may carry, re-exported so a UI can stop a
/// trader before the validator has to.
pub const MAX_DEPTH: usize = MAX_CONDITION_DEPTH;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rule::condition::{
        AccountField, CompareOp, CrossDirection, Dimension, LogicOp, Operand, PositionSide,
        PriceField, PriceSource, WindowAgg, MAX_WINDOW_LOOKBACK,
    };
    use crate::rule::consequence::{OrderIntent, OrderSide, SizeBasis};
    use crate::rule::indicator::{IndicatorRef, ParamValue};
    use rust_decimal::Decimal;
    use std::collections::BTreeMap;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    fn tf(s: &str) -> Timeframe {
        Timeframe::parse(s).unwrap()
    }

    fn rsi(period: u32) -> IndicatorRef {
        let mut params = BTreeMap::new();
        params.insert("period".to_string(), ParamValue::Count(period));
        IndicatorRef {
            id: "rsi".to_string(),
            params,
            output: "value".to_string(),
            field: None,
        }
    }

    /// "RSI below 30 on the 4h close" — the sentence the whole item is about.
    fn rsi_dip() -> RuleDocument {
        RuleDocument {
            schema_version: SchemaVersion::CURRENT,
            id: "rule-1".to_string(),
            name: "RSI dip".to_string(),
            symbol: "BTCUSDT".to_string(),
            trigger_timeframe: tf("4h"),
            conditions: Condition::Compare {
                left: Operand::Indicator { indicator: rsi(14) },
                op: CompareOp::Lt,
                right: Operand::Constant { value: d("30") },
                timeframe: tf("4h"),
            },
            veto: None,
            action: RuleAction {
                consequence_level: ConsequenceLevel::Notify,
                order: None,
            },
            enabled: true,
            provenance: Provenance {
                source: AuthoringSource::Human,
                created_at_ms: 1_700_000_000_000,
                model: None,
                derived_from_hash: None,
            },
            evaluation_mode: EvaluationMode::Close,
            trigger_methods: Vec::new(),
            frequency: TriggerFrequency::Once,
            valid_until_ms: None,
            note: None,
            exits: None,
            take_profit: None,
            firing_policy: FiringPolicy::OncePerCandle,
            max_positions: None,
            max_entries_per_day: None,
            max_risk_per_position: None,
            budget_cap: None,
            entry_trigger: EntryTrigger::Immediate,
        }
    }

    // ---- round-trip and hash stability -------------------------------------

    #[test]
    fn a_document_round_trips_through_serialisation_unchanged() {
        let original = rsi_dip();
        let json = serialise_document(&original).unwrap();
        let parsed = parse_document(&json).unwrap();
        assert_eq!(parsed, original);
    }

    #[test]
    fn the_hash_is_stable_across_round_trips() {
        let original = rsi_dip();
        let first = original.content_hash().unwrap();

        let mut current = original.clone();
        for _ in 0..5 {
            let json = serialise_document(&current).unwrap();
            current = parse_document(&json).unwrap();
            assert_eq!(current.content_hash().unwrap(), first);
        }
        assert_eq!(first.len(), 64);
    }

    /// Field *order* in the input must not change the hash — otherwise two
    /// byte-different spellings of one rule would be two rules in the log.
    #[test]
    fn the_hash_ignores_key_order_in_the_source_json() {
        let doc = rsi_dip();
        let canonical = serialise_document(&doc).unwrap();

        let mut value: serde_json::Value = serde_json::from_str(&canonical).unwrap();
        // Re-serialise from a Value, which sorts keys; then hand-build a
        // differently-ordered spelling of the same object.
        let reordered = format!(
            r#"{{"provenance":{},"enabled":{},"action":{},"conditions":{},"trigger_timeframe":{},"symbol":{},"name":{},"id":{},"schema_version":{}}}"#,
            value["provenance"],
            value["enabled"],
            value["action"],
            value["conditions"],
            value["trigger_timeframe"],
            value["symbol"],
            value["name"],
            value["id"],
            value["schema_version"]
        );
        assert_ne!(
            reordered, canonical,
            "the test needs a genuinely different byte string"
        );
        value = serde_json::from_str(&reordered).unwrap();
        let from_reordered: RuleDocument = serde_json::from_value(value).unwrap();
        assert_eq!(
            from_reordered.content_hash().unwrap(),
            doc.content_hash().unwrap()
        );
    }

    /// BUG-0838 — a decimal's scale is spelling, not meaning: `30` and `30.00`
    /// are one constant, so they must be one strategy identity.
    #[test]
    fn an_equal_decimal_spelled_differently_keeps_the_hash() {
        let doc = rsi_dip();
        let canonical = serialise_document(&doc).unwrap();
        let spelled = canonical.replace(r#""value":"30""#, r#""value":"30.00""#);
        assert_ne!(spelled, canonical, "the test needs a genuinely different spelling");
        let parsed = parse_document(&spelled).unwrap();
        assert_eq!(parsed.content_hash().unwrap(), doc.content_hash().unwrap());
        // The stored document keeps the spelling it was written with.
        assert!(serialise_document(&parsed).unwrap().contains(r#""value":"30.00""#));
    }

    /// BUG-0838 — the legacy hash is the identity a non-canonical spelling was
    /// recorded under, and equals the hash for every canonical one. Both
    /// literals are what `content_hash` returned before the fix.
    #[test]
    fn the_legacy_hash_keeps_the_identity_a_spelling_was_recorded_under() {
        const CANONICAL: &str = "2b772d251dc44615f7a5f369ac0a09a0d3359dc7460f5e5d7b26896423589aba";
        const PADDED: &str = "83646f7277b0f4719e5795e1d10c6d2dce221d7ce97a56019bd6d33051d0bf93";
        let doc = rsi_dip();
        assert_eq!(doc.content_hash().unwrap(), CANONICAL);
        assert_eq!(doc.legacy_content_hash().unwrap(), CANONICAL);

        let spelled = serialise_document(&doc)
            .unwrap()
            .replace(r#""value":"30""#, r#""value":"30.00""#);
        let parsed = parse_document(&spelled).unwrap();
        assert_eq!(parsed.content_hash().unwrap(), CANONICAL);
        assert_eq!(parsed.legacy_content_hash().unwrap(), PADDED);
    }

    /// BUG-0838 — text that reads like a number is not a decimal: a feed id
    /// `1.0` stays a different feed from `1`.
    #[test]
    fn a_numeric_looking_text_field_is_not_normalised() {
        let mut value = serde_json::json!({ "feed": "1.0", "value": "2.50", "nested": [{ "id": "3.0", "x": "4.0" }] });
        normalise_hashed_decimals(&mut value);
        assert_eq!(
            value,
            serde_json::json!({ "feed": "1.0", "value": "2.5", "nested": [{ "id": "3.0", "x": "4" }] })
        );
    }

    /// BUG-0838 — a feed id is text in a real document too: `1.0` and `1`
    /// name two feeds, and keep two identities.
    #[test]
    fn a_numeric_looking_feed_id_keeps_its_own_identity() {
        let with_feed = |feed: &str| {
            let mut doc = rsi_dip();
            doc.veto = Some(Condition::ExternalFeed {
                feed: feed.to_string(),
                op: CompareOp::Gt,
                value: d("1"),
            });
            doc
        };
        assert_ne!(
            with_feed("1.0").content_hash().unwrap(),
            with_feed("1").content_hash().unwrap()
        );
    }

    /// BUG-0838 — only a plain decimal is normalised. Scientific notation
    /// parses lossily (`1e5` → `100000`), so a future text field holding one
    /// would otherwise share an identity with a different spelling.
    #[test]
    fn scientific_notation_is_not_read_as_a_decimal() {
        let mut value = serde_json::json!({ "x": "1e5", "y": "+30.0", "z": "-0.50" });
        normalise_hashed_decimals(&mut value);
        assert_eq!(value, serde_json::json!({ "x": "1e5", "y": "+30.0", "z": "-0.5" }));
    }

    /// The two halves of the hashing decision, asserted rather than assumed.
    #[test]
    fn the_hash_tracks_meaning_and_ignores_labelling() {
        let base = rsi_dip();
        let hash = base.content_hash().unwrap();

        for mutate in [
            (|doc: &mut RuleDocument| doc.name = "Completely different label".to_string())
                as fn(&mut RuleDocument),
            |doc: &mut RuleDocument| doc.id = "some-other-uuid".to_string(),
            |doc: &mut RuleDocument| doc.enabled = !doc.enabled,
            |doc: &mut RuleDocument| doc.provenance.created_at_ms = 42,
            |doc: &mut RuleDocument| doc.provenance.source = AuthoringSource::Model,
        ] {
            let mut altered = base.clone();
            mutate(&mut altered);
            assert_eq!(
                altered.content_hash().unwrap(),
                hash,
                "labelling changed the strategy hash"
            );
        }

        for mutate in [
            (|doc: &mut RuleDocument| doc.symbol = "ETHUSDT".to_string()) as fn(&mut RuleDocument),
            |doc: &mut RuleDocument| doc.trigger_timeframe = tf("1h"),
            |doc: &mut RuleDocument| {
                doc.conditions = Condition::Compare {
                    left: Operand::Indicator { indicator: rsi(21) },
                    op: CompareOp::Lt,
                    right: Operand::Constant { value: d("30") },
                    timeframe: tf("4h"),
                }
            },
            |doc: &mut RuleDocument| {
                doc.conditions = Condition::Compare {
                    left: Operand::Indicator { indicator: rsi(14) },
                    op: CompareOp::Gt,
                    right: Operand::Constant { value: d("30") },
                    timeframe: tf("4h"),
                }
            },
            |doc: &mut RuleDocument| doc.action.consequence_level = ConsequenceLevel::Simulate,
        ] {
            let mut altered = base.clone();
            mutate(&mut altered);
            assert_ne!(
                altered.content_hash().unwrap(),
                hash,
                "a change of meaning left the hash alone"
            );
        }
    }

    /// Guards the direction of `canonical_value`: it *removes* an excluded list
    /// rather than assembling an included one, so a field added to the struct is
    /// hashed by default. If someone adds a behavioural field and this list is
    /// not the reason it is excluded, the hash still covers it.
    #[test]
    fn only_labelling_fields_are_excluded_from_the_hash() {
        assert_eq!(
            EXCLUDED_FROM_HASH,
            &[
                "schema_version",
                "id",
                "name",
                "enabled",
                "provenance",
                "trigger_methods",
                "frequency",
                "valid_until_ms",
                "note",
            ],
            "this list is pinned on purpose: adding a field to `RuleDocument` \
             hashes it by default, and excluding it must be a deliberate edit \
             here with a reason next to the field"
        );

        // Every field is set to a non-default value first, so that a field
        // excluded from the hash is proven absent rather than merely skipped by
        // `skip_serializing_if`.
        let mut doc = rsi_dip();
        doc.trigger_methods = vec![TriggerMethod::Browser];
        doc.frequency = TriggerFrequency::EveryTime;
        doc.valid_until_ms = Some(1_800_000_000_000);
        doc.note = Some("entry on the retest".to_string());

        let canonical = doc.canonical_value().unwrap();
        let map = canonical.as_object().unwrap();
        for excluded in EXCLUDED_FROM_HASH {
            assert!(
                !map.contains_key(*excluded),
                "{excluded} is excluded but reached the canonical form"
            );
        }
        for included in ["symbol", "trigger_timeframe", "conditions", "action"] {
            assert!(map.contains_key(included), "{included} must be hashed");
        }
    }

    // ---- FEAT-0396: a promoted bot records what it descends from -----------

    /// The claim the whole derivation design rests on: recording where a bot
    /// came from changes no content hash, so a journal entry naming the source
    /// strategy keeps matching it, and the bot's identity stays the one its
    /// conditions earn.
    ///
    /// A stronger guarantee than the one the price source and the evaluation
    /// mode rest on. Theirs holds only while the field carries its default,
    /// because it is `skip_serializing_if` that keeps it out of the canonical
    /// form; this holds for every value, because `canonical_value` removes the
    /// whole `provenance` object by key before hashing.
    #[test]
    fn recording_a_derivation_changes_no_content_hash() {
        let base = rsi_dip();
        let hash = base.content_hash().unwrap();

        let mut derived = base.clone();
        derived.provenance.derived_from_hash = Some(hash.clone());

        assert_eq!(
            derived.content_hash().unwrap(),
            hash,
            "recording a derivation changed the strategy hash"
        );
        assert!(
            !derived
                .canonical_value()
                .unwrap()
                .as_object()
                .unwrap()
                .contains_key("provenance"),
            "provenance reached the canonical form"
        );
    }

    /// A document stored before this field existed carries no such key at all.
    /// It must parse, mean "no recorded derivation", and hash as it always did.
    #[test]
    fn a_document_stored_before_derivations_existed_still_parses() {
        let original = rsi_dip();
        let json = serialise_document(&original).unwrap();

        assert!(
            !json.contains("derived_from_hash"),
            "an absent derivation must not be serialised, or every stored \
             document changes shape the moment the app learns the field"
        );

        let parsed = parse_document(&json).unwrap();
        assert_eq!(parsed.provenance.derived_from_hash, None);
        assert_eq!(
            parsed.content_hash().unwrap(),
            original.content_hash().unwrap()
        );
    }

    /// The positive case, wired to a hash the crate actually produced rather
    /// than to a hand-typed literal of the right shape. A literal would pass
    /// even if `content_hash` had stopped producing that shape, which is the one
    /// thing worth checking here.
    #[test]
    fn the_hash_a_document_produces_is_accepted_as_a_derivation() {
        let source_hash = rsi_dip().content_hash().unwrap();

        let mut bot = rsi_dip();
        bot.id = "rule-2".to_string();
        bot.provenance.derived_from_hash = Some(source_hash);

        assert_eq!(bot.validate(), Ok(()));
        let json = serialise_document(&bot).unwrap();
        assert_eq!(parse_document(&json).unwrap(), bot);
    }

    /// Every shape that is not a content hash, refused by name.
    ///
    /// Uppercase is refused rather than lower-cased, on the grounds `sha256_hex`
    /// already states for the producing side — `A1B2` and `a1b2` must never be
    /// two identities for one rule. Normalising here would also rewrite a stored
    /// document's bytes without moving its content hash, since `provenance` is
    /// excluded from the hash, leaving two documents identical in the journal
    /// and different on disk.
    #[test]
    fn a_derivation_that_is_not_a_content_hash_is_refused_by_name() {
        let valid = rsi_dip().content_hash().unwrap();

        for bad in [
            String::new(),
            "abc".to_string(),
            valid[..CONTENT_HASH_HEX_LEN - 1].to_string(),
            format!("{valid}0"),
            "A".repeat(CONTENT_HASH_HEX_LEN),
            format!("z{}", &valid[1..]),
            format!("{} ", &valid[..CONTENT_HASH_HEX_LEN - 1]),
        ] {
            let mut doc = rsi_dip();
            doc.provenance.derived_from_hash = Some(bad.clone());

            let refused = doc
                .validate()
                .expect_err(&format!("{bad:?} was accepted as a content hash"));

            assert!(
                refused.has(RefusalCode::InvalidDerivedFromHash),
                "{bad:?} was refused for the wrong reason: {refused:?}"
            );
            assert!(
                refused
                    .refusals
                    .iter()
                    .any(|r| r.field == "provenance.derived_from_hash"),
                "the refusal must name the field a caller has to change"
            );
        }
    }

    // ---- FEAT-0396: promotion derives, it never raises a level in place ----

    fn order_of(size_basis: SizeBasis, size: &str) -> OrderIntent {
        OrderIntent {
            side: OrderSide::Buy,
            size_basis,
            size: d(size),
            reduce_only: false,
            stop: None,
        }
    }

    fn one_percent_of_equity() -> OrderIntent {
        order_of(SizeBasis::PercentOfEquity, "1")
    }

    /// The criterion itself: promotion writes a *new* document, and the alert it
    /// came from keeps its id, its level, and — the half a trader would actually
    /// notice — its arming.
    #[test]
    fn promoting_an_alert_leaves_it_armed_and_still_announcing() {
        let alert = rsi_dip();
        assert!(alert.enabled, "the fixture must start armed for this to mean anything");
        let before = alert.clone();

        let bot = alert
            .promote("rule-2", one_percent_of_equity(), 1_700_000_001_000)
            .unwrap();

        assert_eq!(alert, before, "promotion changed the alert it was derived from");
        assert_ne!(bot.id, before.id, "the bot reused the alert's local identity");
        assert_eq!(bot.id, "rule-2");
        assert_eq!(bot.action.consequence_level, ConsequenceLevel::Simulate);
        assert_eq!(bot.action.order, Some(one_percent_of_equity()));
        assert_eq!(bot.validate(), Ok(()));
        // Everything that is neither identity nor consequence is carried over:
        // the bot is the strategy the trader tested, not a new one.
        assert_eq!(bot.conditions, before.conditions);
        assert_eq!(bot.symbol, before.symbol);
        assert_eq!(bot.trigger_timeframe, before.trigger_timeframe);
    }

    /// The lineage points at the source, survives storage, and does not claim
    /// the bot and the alert are the same strategy — because they are not.
    #[test]
    fn a_promoted_bot_records_the_alert_it_descends_from() {
        let alert = rsi_dip();
        let alert_hash = alert.content_hash().unwrap();

        let bot = alert
            .promote("rule-2", one_percent_of_equity(), 1_700_000_001_000)
            .unwrap();

        assert_eq!(
            bot.provenance.derived_from_hash.as_deref(),
            Some(alert_hash.as_str())
        );
        assert_ne!(
            bot.content_hash().unwrap(),
            alert_hash,
            "a document that proposes an order is not the same strategy as the \
             alarm it came from, and the hash has to say so"
        );

        let json = serialise_document(&bot).unwrap();
        assert_eq!(parse_document(&json).unwrap(), bot, "the link did not survive storage");
    }

    /// A promoted bot is disarmed and is a human's document.
    ///
    /// Both halves are decisions rather than conveniences. Arming is a separate
    /// act from choosing a size, so the bot waits; and `provenance.source` is
    /// what ADR-0012 decision 8's register counts, so a human clicking promote
    /// must not be logged as a model proposing a bot.
    #[test]
    fn a_promoted_bot_starts_disarmed_and_credits_no_model() {
        let mut proposed = rsi_dip();
        proposed.provenance.source = AuthoringSource::Model;
        proposed.provenance.model = Some("a-model".to_string());

        let bot = proposed.promote("rule-2", one_percent_of_equity(), 42).unwrap();

        assert!(!bot.enabled, "a promoted bot armed itself");
        assert_eq!(bot.provenance.source, AuthoringSource::Human);
        assert_eq!(bot.provenance.model, None);
        assert_eq!(bot.provenance.created_at_ms, 42);
    }

    /// FEAT-0396's third criterion, pinned where the guarantee actually lives.
    ///
    /// Not in `validate()` — the bot is a perfectly valid document. What stops
    /// it reaching an exchange is the ladder: a document authored at `simulate`
    /// refuses a caller asking it to send, and names the field that would have
    /// to change. See the item's `## Correction (2026-09-18)` for why building
    /// this as a validation rule would have been wrong twice over.
    #[test]
    fn a_bot_authored_here_refuses_a_caller_asking_it_to_send() {
        let bot = rsi_dip()
            .promote("rule-2", one_percent_of_equity(), 1)
            .unwrap();

        assert_eq!(bot.validate(), Ok(()));
        assert_eq!(bot.authorise(ConsequenceLevel::Notify), Ok(()));
        assert_eq!(bot.authorise(ConsequenceLevel::Simulate), Ok(()));

        let refused = bot
            .authorise(ConsequenceLevel::Send)
            .expect_err("a `simulate` document authorised a send");
        assert_eq!(refused.code, RefusalCode::ConsequenceLevelTooLow);
        assert_eq!(refused.field, "action.consequence_level");
    }

    /// A derivation whose source could never run is refused rather than
    /// recorded: a lineage naming an unusable document claims a history nobody
    /// can reproduce.
    #[test]
    fn promoting_an_unusable_alert_is_refused_rather_than_recorded() {
        let mut broken = rsi_dip();
        broken.symbol = "   ".to_string();

        let refused = broken
            .promote("rule-2", one_percent_of_equity(), 1)
            .expect_err("a document naming no market was promoted anyway");

        assert!(
            refused.refusals.iter().any(|r| r.field == "symbol"),
            "the refusal must name the source's broken field: {refused:?}"
        );
    }

    /// Everything the promotion itself supplies is validated as part of the
    /// document it lands in, so a size no account could carry is refused by name
    /// now — not later, at the moment it would have been submitted.
    #[test]
    fn a_promotion_that_could_not_be_stored_is_refused_by_field() {
        for (new_id, order, field) in [
            ("", one_percent_of_equity(), "id"),
            ("rule-2", order_of(SizeBasis::PercentOfEquity, "0"), "action.order.size"),
            ("rule-2", order_of(SizeBasis::PercentOfEquity, "101"), "action.order.size"),
            ("rule-2", order_of(SizeBasis::BaseQuantity, "-1"), "action.order.size"),
        ] {
            let refused = rsi_dip()
                .promote(new_id, order, 1)
                .expect_err("a bot that could never run was produced");

            assert!(
                refused.refusals.iter().any(|r| r.field == field),
                "the refusal must name `{field}`, the thing a trader has to \
                 change: {refused:?}"
            );
        }
    }

    // ---- FEAT-0393: the lifecycle fields are labelling, not meaning ---------

    /// AC: two rules differing only in frequency, validity or note have the
    /// same content hash.
    #[test]
    fn lifecycle_fields_do_not_change_the_strategy_hash() {
        let base = rsi_dip();
        let hash = base.content_hash().unwrap();

        for mutate in [
            (|doc: &mut RuleDocument| doc.frequency = TriggerFrequency::EveryTime)
                as fn(&mut RuleDocument),
            |doc: &mut RuleDocument| doc.frequency = TriggerFrequency::OncePerCandleClose,
            |doc: &mut RuleDocument| doc.valid_until_ms = Some(1_800_000_000_000),
            |doc: &mut RuleDocument| doc.note = Some("invalidation, not entry".to_string()),
            |doc: &mut RuleDocument| {
                doc.trigger_methods = vec![TriggerMethod::Browser, TriggerMethod::Sound]
            },
        ] {
            let mut altered = base.clone();
            mutate(&mut altered);
            assert_eq!(
                altered.content_hash().unwrap(),
                hash,
                "a lifecycle field changed the strategy hash"
            );
        }
    }

    /// AC: a document written at the previous schema version migrates and keeps
    /// its hash.
    ///
    /// This is why `schema_version` is excluded from the hash. A journal entry
    /// records the strategy a trade was taken on; that strategy does not become
    /// a different one because the app learned how to expire a rule.
    #[test]
    fn a_v1_document_keeps_its_hash_after_migrating_to_v2() {
        let current = rsi_dip();

        // The same strategy as it was written at version 1: no lifecycle
        // fields, and the older version number.
        let mut v1 = serde_json::to_value(&current).unwrap();
        let map = v1.as_object_mut().unwrap();
        map.insert("schema_version".into(), serde_json::json!(1));
        for added_in_v2 in ["trigger_methods", "frequency", "valid_until_ms", "note"] {
            map.remove(added_in_v2);
        }

        let migrated = parse_document(&serde_json::to_string(&v1).unwrap()).unwrap();

        assert_eq!(migrated.schema_version, SchemaVersion::CURRENT);
        assert_eq!(migrated.frequency, TriggerFrequency::Once);
        assert_eq!(
            migrated.content_hash().unwrap(),
            current.content_hash().unwrap(),
            "migrating a document must not rename the strategy it records"
        );
    }

    #[test]
    fn a_blank_note_is_refused() {
        let mut doc = rsi_dip();
        doc.note = Some("  ".to_string());
        let refused = doc.validate().unwrap_err();
        assert!(refused.refusals.iter().any(|r| r.field == "note"));
    }

    #[test]
    fn a_validity_period_before_the_rule_was_authored_is_refused() {
        let mut doc = rsi_dip();
        doc.valid_until_ms = Some(doc.provenance.created_at_ms - 1);
        let refused = doc.validate().unwrap_err();
        assert!(refused.refusals.iter().any(|r| r.field == "valid_until_ms"));
    }

    #[test]
    fn the_same_channel_listed_twice_is_refused() {
        let mut doc = rsi_dip();
        doc.trigger_methods = vec![TriggerMethod::Browser, TriggerMethod::Browser];
        let refused = doc.validate().unwrap_err();
        assert!(refused.has(RefusalCode::DuplicateTriggerMethod));
        assert!(refused
            .refusals
            .iter()
            .any(|r| r.field == "trigger_methods"));
    }

    #[test]
    fn a_rule_with_every_lifecycle_field_set_round_trips() {
        let mut doc = rsi_dip();
        doc.trigger_methods = vec![TriggerMethod::InApp, TriggerMethod::Sound];
        doc.frequency = TriggerFrequency::OncePerCandleClose;
        doc.valid_until_ms = Some(doc.provenance.created_at_ms + 86_400_000);
        doc.note = Some("Wochenend-Setup, Einstieg am Retest".to_string());

        let parsed = parse_document(&serialise_document(&doc).unwrap()).unwrap();
        assert_eq!(parsed, doc);
    }

    // ---- FEAT-0390: price source and percentage moves ----------------------

    fn price_cross(source: PriceSource) -> Condition {
        Condition::Cross {
            left: Operand::Price {
                field: PriceField::Close,
                source,
            },
            direction: CrossDirection::Above,
            right: Operand::Constant { value: d("60000") },
            timeframe: tf("4h"),
        }
    }

    /// The claim the whole additive design rests on: a rule that reads the last
    /// price serialises exactly as it did before `source` existed, so every
    /// document already in `cachy_rules_v1` keeps its content hash and needs no
    /// migration. If this fails, the feature silently re-identifies every stored
    /// rule in the journal.
    #[test]
    fn a_last_price_source_is_absent_from_the_canonical_form() {
        let mut doc = rsi_dip();
        doc.conditions = price_cross(PriceSource::Last);
        let canonical = doc.canonical_json().unwrap();
        // `"source"` on its own would also match `provenance.source`, which is a
        // different field entirely; the operand's spelling is what matters here.
        assert!(
            !canonical.contains(r#""source":"last""#),
            "a default price source must not be serialised: {canonical}"
        );
    }

    // ---- FEAT-0477: when the candle is read is part of the strategy --------

    /// The default must never reach the canonical form.
    ///
    /// Every rule stored before this field existed is `close` by definition. If
    /// `close` serialised, all of them would hash differently the moment the app
    /// learned the field, and every journal entry naming one would stop matching
    /// it — the same failure, and the same fix, as the price source above.
    #[test]
    fn the_default_evaluation_mode_is_absent_from_the_canonical_form() {
        let doc = rsi_dip();
        assert_eq!(doc.evaluation_mode, EvaluationMode::Close);
        let canonical = doc.canonical_json().unwrap();
        assert!(
            !canonical.contains("evaluation_mode"),
            "a default evaluation mode must not be serialised: {canonical}"
        );
    }

    /// Reading the forming candle is a different strategy, and the hash says so.
    ///
    /// This is the half that makes the omission above safe: `close` is invisible,
    /// `intrabar` is not, so the two can never be mistaken for one another in a
    /// journal. It is also why this field is hashed while `frequency` is not —
    /// how loudly a rule speaks is labelling, which candle it reads is meaning.
    #[test]
    fn reading_the_forming_candle_changes_the_content_hash() {
        let at_close = rsi_dip();
        let mut intrabar = rsi_dip();
        intrabar.evaluation_mode = EvaluationMode::Intrabar;

        assert_ne!(
            at_close.content_hash().unwrap(),
            intrabar.content_hash().unwrap(),
            "deciding on the candle still forming is not the same strategy as \
             waiting for it to close, and must not share an identity with it"
        );
    }

    /// FEAT-0815: an intrabar rule's anchor is a forming candle, whose close is
    /// in the future, so a session window there is refused, not shifted.
    #[test]
    fn a_session_on_an_intrabar_rule_is_refused() {
        let session = Condition::Session {
            from: "08:00".to_string(),
            to: "16:00".to_string(),
            timezone: "UTC".to_string(),
        };
        let mut doc = rsi_dip();
        doc.veto = Some(session.clone());
        assert!(doc.validate().is_ok(), "a close rule may test a session");
        doc.evaluation_mode = EvaluationMode::Intrabar;
        let refused = doc.validate().expect_err("intrabar + session must be refused");
        assert!(refused
            .refusals
            .iter()
            .any(|r| r.code == RefusalCode::InvalidSessionWindow && r.field == "veto"));
        doc.veto = None;
        doc.conditions = Condition::Group { op: LogicOp::All, of: vec![session] };
        let refused = doc.validate().expect_err("in the trigger too");
        assert!(refused.refusals.iter().any(|r| r.field == "conditions"));
    }

    /// An intrabar document survives the round trip it will actually take.
    #[test]
    fn an_intrabar_document_round_trips() {
        let mut doc = rsi_dip();
        doc.evaluation_mode = EvaluationMode::Intrabar;

        let json = serialise_document(&doc).unwrap();
        assert!(json.contains("evaluation_mode"), "{json}");
        assert!(json.contains("intrabar"), "{json}");

        let parsed = parse_document(&json).unwrap();
        assert_eq!(parsed.evaluation_mode, EvaluationMode::Intrabar);
        assert_eq!(parsed.content_hash().unwrap(), doc.content_hash().unwrap());
    }

    fn indicator_rule(id: &str, params: &[(&str, u32)], output: &str) -> RuleDocument {
        let mut doc = rsi_dip();
        doc.conditions = Condition::Compare {
            left: Operand::Indicator {
                indicator: IndicatorRef {
                    id: id.to_string(),
                    params: params
                        .iter()
                        .map(|(name, n)| (name.to_string(), ParamValue::Count(*n)))
                        .collect(),
                    output: output.to_string(),
                    field: None,
                },
            },
            op: CompareOp::Lt,
            right: Operand::Constant { value: d("30") },
            timeframe: tf("4h"),
        };
        doc
    }

    /// FEAT-0454 — the content hash of indicator rules armed before indicator
    /// conditions could name a price, pinned as literals taken from the code
    /// that armed them. A round-trip test cannot catch a new field that is
    /// always serialised: both sides of the comparison would carry it. A
    /// literal can.
    #[test]
    fn indicator_rules_armed_before_a_price_source_keep_their_hash() {
        let pinned = [
            (
                indicator_rule("rsi", &[("period", 14)], "value"),
                "2b772d251dc44615f7a5f369ac0a09a0d3359dc7460f5e5d7b26896423589aba",
            ),
            (
                indicator_rule("cci", &[("period", 20)], "value"),
                "9b0481633ca118d7944ea03b37e7372c1bc7bb00bdf4c80b41f9e61456e8ebe1",
            ),
            (
                indicator_rule(
                    "macd",
                    &[("fast_period", 12), ("slow_period", 26), ("signal_period", 9)],
                    "histogram",
                ),
                "27ae840796cb35b3958285df690d07a74998d66460735de7feae0cec07fa4cf6",
            ),
        ];
        let (docs, hashes): (Vec<_>, Vec<_>) = pinned.into_iter().unzip();
        let actual: Vec<String> = docs.iter().map(|d| d.content_hash().unwrap()).collect();
        assert_eq!(actual, hashes);
    }

    fn rsi_rule_over(field: Option<PriceField>) -> RuleDocument {
        let mut doc = rsi_dip();
        doc.conditions = Condition::Compare {
            left: Operand::Indicator {
                indicator: IndicatorRef { field, ..rsi(14) },
            },
            op: CompareOp::Lt,
            right: Operand::Constant { value: d("30") },
            timeframe: tf("4h"),
        };
        doc
    }

    /// RSI over `(high + low) / 2` is a different alarm from RSI over the close.
    #[test]
    fn computing_an_indicator_over_another_price_changes_the_hash() {
        assert_ne!(
            rsi_rule_over(Some(PriceField::Hl2)).content_hash().unwrap(),
            rsi_rule_over(None).content_hash().unwrap(),
        );
    }

    /// Naming the close on an RSI is the rule armed without it: one hash, the
    /// pinned one, whichever way it is spelled or parsed.
    #[test]
    fn naming_the_default_price_keeps_the_pinned_hash() {
        let explicit = rsi_rule_over(Some(PriceField::Close));
        let pinned = "2b772d251dc44615f7a5f369ac0a09a0d3359dc7460f5e5d7b26896423589aba";
        assert_eq!(explicit.content_hash().unwrap(), pinned);

        let json = serialise_document(&explicit).unwrap();
        assert!(!json.contains(r#""field":"close""#), "{json}");
        assert_eq!(parse_document(&json).unwrap().content_hash().unwrap(), pinned);
    }

    /// The same document written before this field existed — i.e. with no
    /// `source` key at all — must parse, mean last price, and hash the same.
    #[test]
    fn a_document_without_a_price_source_parses_as_last_and_keeps_its_hash() {
        let mut doc = rsi_dip();
        doc.conditions = price_cross(PriceSource::Last);
        let json = serialise_document(&doc).unwrap();
        assert!(!json.contains(r#""source":"last""#));

        let parsed = parse_document(&json).unwrap();
        assert_eq!(parsed.conditions, price_cross(PriceSource::Last));
        assert_eq!(parsed.content_hash().unwrap(), doc.content_hash().unwrap());
    }

    /// Reading the mark series instead of the last series is a different alarm,
    /// so it must be a different strategy in the log.
    #[test]
    fn switching_to_the_mark_price_changes_the_content_hash() {
        let mut last = rsi_dip();
        last.conditions = price_cross(PriceSource::Last);
        let mut mark = rsi_dip();
        mark.conditions = price_cross(PriceSource::Mark);

        assert_ne!(
            last.content_hash().unwrap(),
            mark.content_hash().unwrap(),
            "the price series a rule reads is part of what it means"
        );
        assert!(serialise_document(&mark)
            .unwrap()
            .contains(r#""source":"mark""#));
    }

    #[test]
    fn a_mark_price_document_round_trips() {
        let mut doc = rsi_dip();
        doc.conditions = price_cross(PriceSource::Mark);
        let parsed = parse_document(&serialise_document(&doc).unwrap()).unwrap();
        assert_eq!(parsed, doc);
    }

    fn percent_move(lookback: u32) -> Condition {
        Condition::Compare {
            left: Operand::PercentChange {
                field: PriceField::Close,
                source: PriceSource::Last,
                lookback,
            },
            op: CompareOp::Gte,
            right: Operand::Constant { value: d("5") },
            timeframe: tf("4h"),
        }
    }

    /// A lookback of zero measures a candle against itself: always exactly zero
    /// percent, so the rule can never fire. Refused at authoring rather than
    /// stored as an alarm that stays silent — that is the BUG-0382 shape.
    #[test]
    fn a_percentage_move_with_no_lookback_is_refused_and_names_the_field() {
        let mut doc = rsi_dip();
        doc.conditions = percent_move(0);
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::InvalidLookback));
        let refusal = err
            .refusals
            .iter()
            .find(|r| r.code == RefusalCode::InvalidLookback)
            .unwrap();
        assert_eq!(refusal.field, "conditions.left.lookback");
    }

    #[test]
    fn a_percentage_move_with_a_real_lookback_is_accepted_and_round_trips() {
        let mut doc = rsi_dip();
        doc.conditions = percent_move(3);
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());
        assert_eq!(
            parse_document(&serialise_document(&doc).unwrap()).unwrap(),
            doc
        );
    }

    /// A percentage move cannot answer before its reference candle exists.
    #[test]
    fn a_percentage_move_needs_its_reference_candle_in_the_warmup() {
        let mut doc = rsi_dip();
        doc.conditions = percent_move(3);
        assert_eq!(doc.warmup_candles(), 4);
    }

    /// The mark series is fetched separately and not every venue serves one, so
    /// a caller has to be able to ask which timeframes actually need it —
    /// without walking the tree itself.
    #[test]
    fn only_conditions_that_read_the_mark_series_report_a_mark_timeframe() {
        let mut last_only = rsi_dip();
        last_only.conditions = price_cross(PriceSource::Last);
        assert!(last_only.mark_timeframes().is_empty());

        let mut mark = rsi_dip();
        mark.conditions = price_cross(PriceSource::Mark);
        assert_eq!(mark.mark_timeframes(), vec![tf("4h")]);
    }

    #[test]
    fn a_mark_condition_nested_in_a_group_still_reports_its_timeframe() {
        let mut doc = rsi_dip();
        doc.trigger_timeframe = tf("1h");
        doc.conditions = Condition::Group {
            op: LogicOp::All,
            of: vec![
                rsi_dip().conditions,
                Condition::Group {
                    op: LogicOp::Any,
                    of: vec![price_cross(PriceSource::Mark)],
                },
            ],
        };
        assert_eq!(doc.mark_timeframes(), vec![tf("4h")]);
    }

    // ---- rejection of unknown things ---------------------------------------

    #[test]
    fn an_unknown_top_level_field_is_rejected_rather_than_ignored() {
        let json = serialise_document(&rsi_dip()).unwrap();
        let with_extra = json.replace(r#""enabled":true"#, r#""enabled":true,"max_loss":"100""#);
        let err = parse_document(&with_extra).unwrap_err();
        assert!(err.to_string().contains("max_loss"), "got: {err}");
    }

    #[test]
    fn an_unknown_operator_is_rejected() {
        let json = serialise_document(&rsi_dip())
            .unwrap()
            .replace(r#""op":"lt""#, r#""op":"approximately""#);
        assert!(parse_document(&json).is_err());
    }

    /// ADR-0018 decision 7: an older core refuses the document, it does not
    /// silently drop the channel it does not know.
    #[test]
    fn an_unknown_trigger_method_refuses_the_whole_document() {
        let json = serialise_document(&rsi_dip()).unwrap();
        let mut value: serde_json::Value = serde_json::from_str(&json).unwrap();
        value["trigger_methods"] = serde_json::json!(["carrier_pigeon"]);
        let err = parse_document(&value.to_string()).unwrap_err();

        assert!(err.refusals.iter().any(|refusal| refusal.code == RefusalCode::UnknownField));
        assert!(
            err.refusals.iter().any(|refusal| refusal.detail.contains("carrier_pigeon")),
            "the refusal has to name the unknown method: {err}"
        );
    }

    #[test]
    fn an_unknown_condition_kind_is_rejected() {
        let json = serialise_document(&rsi_dip())
            .unwrap()
            .replace(r#""kind":"compare""#, r#""kind":"javascript""#);
        assert!(parse_document(&json).is_err());
    }

    /// ADR-0012 decision 1, as a structural property: there is no field anywhere
    /// in the schema that holds an expression, so supplied text cannot become a
    /// code path — it can only fail to parse.
    #[test]
    fn a_document_carrying_an_expression_has_nowhere_to_put_it() {
        for attempt in [
            r#"{"kind":"expression","source":"close > sma(20)"}"#,
            r#"{"kind":"compare","expression":"rsi(14) < 30"}"#,
            r#"{"kind":"script","body":"return true"}"#,
        ] {
            assert!(
                serde_json::from_str::<Condition>(attempt).is_err(),
                "`{attempt}` must not parse into a condition"
            );
        }
    }

    #[test]
    fn a_document_with_no_schema_version_is_refused() {
        // Removed structurally rather than by string replace. A literal needle
        // like `"schema_version":1,` stops matching the moment the version is
        // bumped, and the test then asserts a refusal on a perfectly valid
        // document — passing while testing nothing.
        let mut value = serde_json::to_value(rsi_dip()).unwrap();
        assert!(
            value
                .as_object_mut()
                .unwrap()
                .remove("schema_version")
                .is_some(),
            "the field must be there to be removed"
        );
        let stripped = serde_json::to_string(&value).unwrap();

        let err = parse_document(&stripped).unwrap_err();
        assert!(err.has(RefusalCode::UnsupportedSchemaVersion));
    }

    // ---- ADR-0012 decision 7: feeds veto, never trigger ---------------------

    fn feed_condition() -> Condition {
        Condition::ExternalFeed {
            feed: "liquidation_heatmap".to_string(),
            op: CompareOp::Gt,
            value: d("0.8"),
        }
    }

    #[test]
    fn a_third_party_feed_as_a_trigger_is_refused_and_cites_the_decision() {
        let mut doc = rsi_dip();
        doc.conditions = feed_condition();
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::ExternalFeedTrigger));
        let refusal = err
            .refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExternalFeedTrigger)
            .unwrap();
        assert!(refusal.detail.contains("ADR-0012"));
        assert!(refusal.detail.contains("veto"));
    }

    #[test]
    fn a_feed_nested_deep_inside_a_trigger_group_is_still_refused() {
        let mut doc = rsi_dip();
        doc.conditions = Condition::Group {
            op: LogicOp::All,
            of: vec![
                rsi_dip().conditions,
                Condition::Group {
                    op: LogicOp::Any,
                    of: vec![feed_condition()],
                },
            ],
        };
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::ExternalFeedTrigger));
        let refusal = err
            .refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExternalFeedTrigger)
            .unwrap();
        assert_eq!(refusal.field, "conditions.of[1].of[0]");
    }

    #[test]
    fn the_same_feed_is_accepted_as_a_veto() {
        let mut doc = rsi_dip();
        doc.veto = Some(feed_condition());
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());
    }

    // ---- consequence levels -------------------------------------------------

    #[test]
    fn a_notify_rule_cannot_read_account_state_and_the_refusal_says_why() {
        let mut doc = rsi_dip();
        doc.conditions = Condition::Group {
            op: LogicOp::All,
            of: vec![
                rsi_dip().conditions,
                Condition::Position {
                    side: PositionSide::Either,
                    open: false,
                },
            ],
        };
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::FieldNotHonouredAtLevel));
        let refusal = err
            .refusals
            .iter()
            .find(|r| r.code == RefusalCode::FieldNotHonouredAtLevel)
            .unwrap();
        assert_eq!(refusal.field, "conditions.of[1]");
        assert!(refusal.detail.contains("position book"));
    }

    #[test]
    fn the_same_account_condition_is_accepted_at_simulate() {
        let mut doc = rsi_dip();
        doc.conditions = Condition::Account {
            field: AccountField::UnrealisedPnlPercent,
            op: CompareOp::Lt,
            value: d("-2"),
        };
        doc.action = RuleAction {
            consequence_level: ConsequenceLevel::Simulate,
            order: Some(OrderIntent {
                side: OrderSide::Sell,
                size_basis: SizeBasis::PercentOfEquity,
                size: d("100"),
                reduce_only: true,
                stop: None,
            }),
        };
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());
    }

    /// FEAT-0303's acceptance criterion, at the document level.
    #[test]
    fn a_notify_document_refuses_a_caller_asking_it_to_send() {
        let err = rsi_dip().authorise(ConsequenceLevel::Send).unwrap_err();
        assert_eq!(err.code, RefusalCode::ConsequenceLevelTooLow);
        assert_eq!(err.field, "action.consequence_level");
    }

    // ---- structural bounds --------------------------------------------------

    #[test]
    fn a_condition_tree_deeper_than_the_bound_is_refused_rather_than_overflowing() {
        let mut nested = rsi_dip().conditions;
        for _ in 0..(MAX_DEPTH + 2) {
            nested = Condition::Group {
                op: LogicOp::All,
                of: vec![nested],
            };
        }
        let mut doc = rsi_dip();
        doc.conditions = nested;
        assert!(doc
            .validate()
            .unwrap_err()
            .has(RefusalCode::ConditionTreeTooDeep));
    }

    #[test]
    fn an_empty_group_is_refused() {
        let mut doc = rsi_dip();
        doc.conditions = Condition::Group {
            op: LogicOp::All,
            of: vec![],
        };
        assert!(doc
            .validate()
            .unwrap_err()
            .has(RefusalCode::EmptyConditionTree));
    }

    #[test]
    fn a_blank_symbol_is_refused() {
        let mut doc = rsi_dip();
        doc.symbol = "   ".to_string();
        assert!(doc.validate().unwrap_err().has(RefusalCode::InvalidSymbol));
    }

    // ---- multi-timeframe ----------------------------------------------------

    #[test]
    fn a_coarser_condition_under_a_finer_trigger_is_accepted() {
        let mut doc = rsi_dip();
        doc.trigger_timeframe = tf("1h");
        doc.conditions = Condition::Group {
            op: LogicOp::All,
            of: vec![
                Condition::Compare {
                    left: Operand::Indicator { indicator: rsi(14) },
                    op: CompareOp::Lt,
                    right: Operand::Constant { value: d("30") },
                    timeframe: tf("4h"),
                },
                Condition::Cross {
                    left: Operand::Price {
                        field: PriceField::Close,
                        source: PriceSource::Last,
                    },
                    direction: CrossDirection::Above,
                    right: Operand::Constant { value: d("60000") },
                    timeframe: tf("1h"),
                },
            ],
        };
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());
        assert_eq!(doc.timeframes(), vec![tf("1h"), tf("4h")]);
    }

    #[test]
    fn a_condition_finer_than_the_trigger_is_refused_by_name() {
        let mut doc = rsi_dip();
        doc.trigger_timeframe = tf("4h");
        doc.conditions = Condition::Compare {
            left: Operand::Indicator { indicator: rsi(14) },
            op: CompareOp::Lt,
            right: Operand::Constant { value: d("30") },
            timeframe: tf("15m"),
        };
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::ConditionTimeframeFinerThanTrigger));
        assert_eq!(err.refusals[0].field, "conditions.timeframe");
    }

    // ---- every refusal at once ---------------------------------------------

    /// Validation reports the whole list, not the first problem, so one repair
    /// pass is enough.
    #[test]
    fn validation_reports_every_problem_in_one_pass() {
        let mut doc = rsi_dip();
        doc.symbol = String::new();
        doc.id = String::new();
        doc.conditions = Condition::Group {
            op: LogicOp::All,
            of: vec![
                feed_condition(),
                Condition::Position {
                    side: PositionSide::Long,
                    open: true,
                },
            ],
        };
        let err = doc.validate().unwrap_err();
        assert!(err.refusals.len() >= 4, "got only: {err}");
        assert!(err.has(RefusalCode::InvalidSymbol));
        assert!(err.has(RefusalCode::UnknownField));
        assert!(err.has(RefusalCode::ExternalFeedTrigger));
        assert!(err.has(RefusalCode::FieldNotHonouredAtLevel));
    }

    // ---- FEAT-0028: volume is an operand, and it has a unit ----------------

    fn ind(id: &str, period: u32) -> IndicatorRef {
        let mut params = BTreeMap::new();
        params.insert("period".to_string(), ParamValue::Count(period));
        IndicatorRef {
            id: id.to_string(),
            params,
            output: "value".to_string(),
            field: None,
        }
    }

    fn compare(left: Operand, right: Operand) -> Condition {
        Condition::Compare {
            left,
            op: CompareOp::Gt,
            right,
            timeframe: tf("4h"),
        }
    }

    fn with(conditions: Condition) -> RuleDocument {
        let mut doc = rsi_dip();
        doc.conditions = conditions;
        doc
    }

    /// The reason `Volume` is its own operand and not a seventh `PriceField`.
    ///
    /// Both numbers are well-formed and nothing downstream would object: the
    /// rule would compare traded size against quote currency and fire on the
    /// crossover of two unrelated scales. Validation is the last place this is
    /// still visible.
    #[test]
    fn volume_against_a_price_is_refused_rather_than_compared() {
        let doc = with(compare(
            Operand::Volume {},
            Operand::Price {
                field: PriceField::Close,
                source: PriceSource::Last,
            },
        ));
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::OperandDimensionMismatch));
        let refusal = err
            .refusals
            .iter()
            .find(|r| r.code == RefusalCode::OperandDimensionMismatch)
            .unwrap();
        assert_eq!(refusal.field, "conditions");
        assert!(
            refusal.detail.contains("volume") && refusal.detail.contains("price"),
            "the refusal has to name both dimensions: {}",
            refusal.detail
        );
    }

    /// The same refusal through the indicator registry rather than through
    /// `PriceField`: an EMA is a price, so volume cannot be compared to it.
    #[test]
    fn volume_against_a_price_moving_average_is_refused_too() {
        let doc = with(compare(
            Operand::Volume {},
            Operand::Indicator {
                indicator: ind("ema", 20),
            },
        ));
        assert!(doc
            .validate()
            .unwrap_err()
            .has(RefusalCode::OperandDimensionMismatch));
    }

    /// A `Cross` is the other shape that reads two operands, so it carries the
    /// same check. Without it the refusal would be one shape's habit rather
    /// than the schema's rule.
    #[test]
    fn a_volume_crossing_a_price_is_refused_on_the_same_grounds() {
        let doc = with(Condition::Cross {
            left: Operand::Volume {},
            direction: CrossDirection::Above,
            right: Operand::Price {
                field: PriceField::Close,
                source: PriceSource::Last,
            },
            timeframe: tf("4h"),
        });
        assert!(doc
            .validate()
            .unwrap_err()
            .has(RefusalCode::OperandDimensionMismatch));
    }

    /// The condition FEAT-0028 actually asks for: volume against its own
    /// average. This is what the whole change exists to make expressible, so a
    /// dimension check that refused it would have missed the point entirely.
    #[test]
    fn volume_against_a_volume_average_is_accepted() {
        let doc = with(compare(
            Operand::Volume {},
            Operand::Indicator {
                indicator: ind("volume_ma", 20),
            },
        ));
        assert!(doc.validate().is_ok());
    }

    /// `Constant` is deliberately dimensionless — it is compared against a
    /// price, a percentage and an RSI in turn. A volume threshold has to keep
    /// working for the same reason all three do.
    #[test]
    fn volume_against_a_plain_threshold_is_accepted() {
        let doc = with(compare(
            Operand::Volume {},
            Operand::Constant {
                value: d("1000000"),
            },
        ));
        assert!(doc.validate().is_ok());
    }

    /// `bollinger` is why the dimension sits on the output and not on the
    /// indicator: three of its lines are prices and `percent_b` is a bare
    /// ratio. One dimension per indicator would have had to special-case this.
    #[test]
    fn bollinger_bands_are_prices_but_percent_b_is_not() {
        let mut params = BTreeMap::new();
        params.insert("period".to_string(), ParamValue::Count(20));
        let band = IndicatorRef {
            id: "bollinger".to_string(),
            params: params.clone(),
            output: "upper".to_string(),
            field: None,
        };
        let ratio = IndicatorRef {
            id: "bollinger".to_string(),
            params,
            output: "percent_b".to_string(),
            field: None,
        };
        assert_eq!(band.output_dimension(), Some(Dimension::Price));
        assert_eq!(ratio.output_dimension(), Some(Dimension::Unitless));
    }

    /// An unknown output already has a precise refusal from
    /// `IndicatorRef::validate`, which names what the registry does offer.
    /// Answering "unknown" for its dimension keeps one bad document to one
    /// refusal instead of adding a vaguer second one.
    #[test]
    fn an_unknown_output_has_no_dimension_and_so_adds_no_second_refusal() {
        let bogus = IndicatorRef {
            id: "rsi".to_string(),
            params: BTreeMap::new(),
            output: "histogram".to_string(),
            field: None,
        };
        assert_eq!(bogus.output_dimension(), None);
        let doc = with(compare(
            Operand::Volume {},
            Operand::Indicator { indicator: bogus },
        ));
        let err = doc.validate().unwrap_err();
        assert!(err.has(RefusalCode::UnknownIndicatorOutput));
        assert!(!err.has(RefusalCode::OperandDimensionMismatch));
    }

    /// The scope this change deliberately does not take.
    ///
    /// `Dimension` knows a price and a percentage are no more comparable than a
    /// price and a volume, and `check_dimensions` could refuse the pair with no
    /// extra code. It does not, because rules already sitting in a trader's
    /// `localStorage` validated yesterday: a saved alert that stops loading is
    /// a worse failure than the one being prevented. When this test is changed,
    /// it should be changed by a commit that also carries the migration.
    #[test]
    fn a_price_against_a_percentage_stays_accepted_until_its_own_change() {
        let doc = with(compare(
            Operand::Price {
                field: PriceField::Close,
                source: PriceSource::Last,
            },
            Operand::PercentChange {
                field: PriceField::Close,
                source: PriceSource::Last,
                lookback: 3,
            },
        ));
        assert!(doc.validate().is_ok());
    }

    /// The additive-schema claim, for the operand this change adds: a volume
    /// operand names itself in the canonical form and survives a round trip,
    /// and no document that predates it changes shape.
    #[test]
    fn a_volume_operand_round_trips_through_its_canonical_form() {
        let doc = with(compare(
            Operand::Volume {},
            Operand::Constant {
                value: d("1000000"),
            },
        ));
        let json = serde_json::to_string(&doc).unwrap();
        assert!(
            json.contains(r#"{"kind":"volume"}"#),
            "volume has to serialise as a bare kind: {json}"
        );
        let back: RuleDocument = serde_json::from_str(&json).unwrap();
        assert_eq!(back.conditions, doc.conditions);
    }

    fn close() -> Operand {
        Operand::Price {
            field: PriceField::Close,
            source: PriceSource::Last,
        }
    }

    fn window(agg: WindowAgg, lookback: u32, of: Operand) -> Operand {
        Operand::Window {
            of: Box::new(of),
            agg,
            lookback,
        }
    }

    /// Rule 2 of ADR-0016, checked through the guard rather than at the method.
    ///
    /// Asserting `dimension()` directly would prove the delegation and not that
    /// it is load-bearing. Running it through `check_dimensions` proves the
    /// thing that matters: a window over a volume is still a volume, so
    /// comparing it against a price is refused for the same reason the bare
    /// volume operand is — the guard was inherited, not re-implemented.
    #[test]
    fn a_window_is_denominated_in_whatever_it_aggregates() {
        let volume_window_vs_price = with(compare(
            window(WindowAgg::Max, 20, Operand::Volume {}),
            close(),
        ));
        let refusals = volume_window_vs_price.validate().unwrap_err().refusals;
        assert!(
            refusals
                .iter()
                .any(|r| r.code == RefusalCode::OperandDimensionMismatch),
            "a window over volume against a price has to be refused: {refusals:?}"
        );

        // And the pair that agrees stays legal, so the test cannot pass by
        // refusing every window.
        let volume_window_vs_volume = with(compare(
            window(WindowAgg::Max, 20, Operand::Volume {}),
            Operand::Volume {},
        ));
        assert!(volume_window_vs_volume.validate().is_ok());

        assert_eq!(
            window(WindowAgg::Min, 20, Operand::Volume {}).dimension(),
            Some(Dimension::Volume)
        );
    }

    /// Rule 4: `of.warmup_candles() + lookback - 1`.
    ///
    /// The `- 1` is the candle the two counts share — the window includes the
    /// close being evaluated, which the inner operand's own warmup already
    /// counts. Stated as a number here because the alternative to auditing it
    /// is discovering it when an alert stays quiet.
    #[test]
    fn a_window_costs_its_span_on_top_of_what_it_aggregates() {
        // A price operand needs 2 (a crossing reads the previous close).
        let over_price = with(compare(window(WindowAgg::Min, 10, close()), close()));
        assert_eq!(over_price.warmup_candles(), 11);

        // An rsi(14) needs its own warmup, and the window adds to it.
        let bare_rsi = with(compare(
            Operand::Indicator { indicator: rsi(14) },
            Operand::Constant { value: d("30") },
        ));
        let windowed = with(compare(
            window(
                WindowAgg::Min,
                10,
                Operand::Indicator { indicator: rsi(14) },
            ),
            Operand::Constant { value: d("30") },
        ));
        assert_eq!(
            windowed.warmup_candles(),
            bare_rsi.warmup_candles() + 9,
            "a 10-close window adds 9 candles to what it aggregates"
        );
    }

    /// Rule 3. A refusal rather than a depth budget: no one has named a use for
    /// a minimum of a maximum, and allowing it lets the history requirement
    /// compound where the type no longer says so.
    #[test]
    fn a_window_over_a_window_is_refused() {
        let doc = with(compare(
            window(WindowAgg::Min, 20, window(WindowAgg::Max, 20, close())),
            close(),
        ));
        let refusals = doc.validate().unwrap_err().refusals;
        assert!(
            refusals.iter().any(|r| r.code == RefusalCode::NestedWindow),
            "{refusals:?}"
        );
    }

    fn obv() -> Operand {
        Operand::Indicator {
            indicator: IndicatorRef {
                id: "obv".to_string(),
                params: BTreeMap::new(),
                output: "value".to_string(),
                field: None,
            },
        }
    }

    fn refused_as_self_relative(doc: &RuleDocument) -> bool {
        doc.validate()
            .err()
            .is_some_and(|e| e.has(RefusalCode::CumulativeNeedsOwnWindow))
    }

    /// FEAT-0446 group 4. OBV accumulates from the first candle it is handed,
    /// and the alert path hands it a rolling buffer, so its level moves with
    /// every trimmed candle: 9330 for 100 candles less history on the recorded
    /// fixture. Only a claim about OBV against its own window survives that
    /// shift, because the constant cancels.
    #[test]
    fn obv_against_anything_but_its_own_window_is_refused() {
        let refused = [
            ("a number", compare(obv(), Operand::Constant { value: d("1000000") })),
            ("a number, flipped", compare(Operand::Constant { value: d("1000000") }, obv())),
            (
                "another volume line",
                compare(
                    obv(),
                    Operand::Indicator {
                        indicator: IndicatorRef {
                            id: "volume_ma".to_string(),
                            params: BTreeMap::from([("period".to_string(), ParamValue::Count(20))]),
                            output: "value".to_string(),
                            field: None,
                        },
                    },
                ),
            ),
            ("the candle's volume", compare(obv(), Operand::Volume {})),
            (
                "its window against a number",
                compare(window(WindowAgg::Max, 20, obv()), Operand::Constant { value: d("5") }),
            ),
            ("itself", compare(obv(), obv())),
            (
                "its window against its window",
                compare(window(WindowAgg::Max, 20, obv()), window(WindowAgg::Min, 20, obv())),
            ),
            (
                "a window of volume",
                compare(obv(), window(WindowAgg::Max, 20, Operand::Volume {})),
            ),
        ];
        for (what, condition) in refused {
            assert!(
                refused_as_self_relative(&with(condition)),
                "OBV against {what} has to be refused"
            );
        }
    }

    #[test]
    fn obv_at_its_own_window_extreme_is_accepted_either_way_round() {
        let accepted = [
            compare(obv(), window(WindowAgg::Max, 20, obv())),
            compare(window(WindowAgg::Min, 50, obv()), obv()),
            Condition::Cross {
                left: obv(),
                direction: CrossDirection::Below,
                right: window(WindowAgg::Min, 20, obv()),
                timeframe: tf("4h"),
            },
        ];
        for condition in accepted {
            let doc = with(condition.clone());
            assert!(doc.validate().is_ok(), "{condition:?} has to be accepted: {:?}", doc.validate());
        }
    }

    /// Nested in a group, the refusal still applies to the member.
    #[test]
    fn obv_against_a_number_inside_a_group_is_refused() {
        let doc = with(Condition::Group {
            op: LogicOp::All,
            of: vec![
                compare(close(), Operand::Constant { value: d("1") }),
                compare(obv(), Operand::Constant { value: d("1") }),
            ],
        });
        assert!(refused_as_self_relative(&doc));
    }

    /// An OBV output the registry does not know is already refused, precisely,
    /// by `IndicatorRef::validate`. The cumulative guard stays out of it, the
    /// way the dimension guard does, so one bad document gets one refusal.
    #[test]
    fn an_unknown_obv_output_gets_only_the_unknown_output_refusal() {
        let histogram = || Operand::Indicator {
            indicator: IndicatorRef {
                id: "obv".to_string(),
                params: BTreeMap::new(),
                output: "histogram".to_string(),
                field: None,
            },
        };
        let conditions = [
            ("bare", compare(histogram(), Operand::Constant { value: d("1") })),
            (
                "windowed",
                compare(window(WindowAgg::Max, 20, histogram()), Operand::Constant { value: d("1") }),
            ),
            ("against a valid OBV", compare(obv(), window(WindowAgg::Max, 20, histogram()))),
        ];
        for (what, condition) in conditions {
            let refusals = with(condition).validate().unwrap_err().refusals;
            let codes: Vec<_> = refusals.iter().map(|r| r.code).collect();
            assert_eq!(codes, [RefusalCode::UnknownIndicatorOutput], "{what}: {refusals:?}");
        }
    }

    /// The refusal is scoped to what accumulates: every other indicator keeps
    /// comparing against a number.
    #[test]
    fn a_non_cumulative_indicator_against_a_number_is_untouched() {
        let doc = with(compare(
            Operand::Indicator { indicator: rsi(14) },
            Operand::Constant { value: d("30") },
        ));
        assert!(doc.validate().is_ok());
    }

    #[test]
    fn a_window_shorter_than_two_closes_or_longer_than_the_cap_is_refused() {
        for lookback in [0, 1, MAX_WINDOW_LOOKBACK + 1] {
            let doc = with(compare(window(WindowAgg::Min, lookback, close()), close()));
            let refusals = doc.validate().unwrap_err().refusals;
            assert!(
                refusals
                    .iter()
                    .any(|r| r.code == RefusalCode::InvalidWindowLookback),
                "lookback {lookback} has to be refused: {refusals:?}"
            );
        }

        // The ends of the accepted range stay accepted.
        for lookback in [2, MAX_WINDOW_LOOKBACK] {
            let doc = with(compare(window(WindowAgg::Min, lookback, close()), close()));
            let refusals = doc.validate().err().map(|e| e.refusals).unwrap_or_default();
            assert!(
                !refusals
                    .iter()
                    .any(|r| r.code == RefusalCode::InvalidWindowLookback),
                "lookback {lookback} is inside the range: {refusals:?}"
            );
        }
    }

    /// The refusal that keeps an over-deep rule from being silent.
    ///
    /// `ruleEvaluationGate` withholds a verdict while the series is shorter
    /// than the warmup requirement and has no separate state for "and it always
    /// will be", so without this the alert is indistinguishable from one still
    /// warming up. The example is ADR-0016's own: a 500-close window over an
    /// ema(50) needs 549 candles, which passes the per-operand cap and fails
    /// the total.
    #[test]
    fn a_rule_needing_more_history_than_the_app_loads_is_refused() {
        let mut params = BTreeMap::new();
        params.insert("period".to_string(), ParamValue::Count(50));
        let ema = IndicatorRef {
            id: "ema".to_string(),
            params,
            output: "value".to_string(),
            field: None,
        };

        let doc = with(compare(
            window(
                WindowAgg::Min,
                MAX_WINDOW_LOOKBACK,
                Operand::Indicator {
                    indicator: ema.clone(),
                },
            ),
            Operand::Indicator { indicator: ema },
        ));
        assert!(doc.warmup_candles() > MAX_RULE_WARMUP_CANDLES);

        let refusals = doc.validate().unwrap_err().refusals;
        let deep = refusals
            .iter()
            .find(|r| r.code == RefusalCode::RuleWarmupTooDeep)
            .unwrap_or_else(|| panic!("expected a warmup refusal: {refusals:?}"));
        assert_eq!(deep.field, "conditions");
        assert!(
            deep.detail.contains(&doc.warmup_candles().to_string()),
            "the refusal has to name the figure a trader must get under: {}",
            deep.detail
        );
    }

    /// Rule 7: the addition is additive. A window names itself in the canonical
    /// form, survives a round trip, and no document that predates it changes
    /// shape — so no stored rule's content hash moves and no migration is due.
    #[test]
    fn a_window_operand_round_trips_through_its_canonical_form() {
        let doc = with(compare(
            close(),
            window(WindowAgg::Min, 120, Operand::Volume {}),
        ));
        let json = serde_json::to_string(&doc).unwrap();
        assert!(
            json.contains(r#""kind":"window""#) && json.contains(r#""agg":"min""#),
            "a window has to serialise as snake_case kind and agg: {json}"
        );
        let back: RuleDocument = serde_json::from_str(&json).unwrap();
        assert_eq!(back.conditions, doc.conditions);
    }

    /// Rule 6: `Min` and `Max`, and nothing else. `sma`, `ema` and `volume_ma`
    /// already average over a period; a second spelling of the same number is a
    /// second thing to keep consistent with the first.
    #[test]
    fn a_window_has_no_aggregate_beyond_min_and_max() {
        let json =
            serde_json::to_string(&with(compare(close(), window(WindowAgg::Min, 10, close()))))
                .unwrap()
                .replace(r#""agg":"min""#, r#""agg":"mean""#);
        assert!(serde_json::from_str::<RuleDocument>(&json).is_err());
    }

    // ---- FEAT-0809: exits and the take-profit distance ----------------------

    /// A simulate document — the shape the whole item is about: a bot that
    /// owns a position and says how it leaves it.
    fn bot_with_exits(
        side: OrderSide,
        exits: Option<Vec<ExitRule>>,
        take_profit: Option<StopDistance>,
    ) -> RuleDocument {
        let mut doc = rsi_dip();
        doc.action = RuleAction {
            consequence_level: ConsequenceLevel::Simulate,
            order: Some(OrderIntent {
                side,
                size_basis: SizeBasis::PercentOfEquity,
                size: d("1"),
                reduce_only: false,
                stop: None,
            }),
        };
        doc.exits = exits;
        doc.take_profit = take_profit;
        doc
    }

    fn profit_target(percent: &str) -> StopDistance {
        StopDistance::PercentOfEntry {
            distance: d(percent),
        }
    }

    fn exit_all(when: Condition) -> ExitRule {
        ExitRule {
            when,
            close: ExitClose::All,
            fraction: None,
        }
    }

    #[test]
    fn exits_and_a_take_profit_round_trip_through_serialisation() {
        let doc = bot_with_exits(
            OrderSide::Buy,
            Some(vec![ExitRule {
                when: compare(close(), Operand::Constant { value: d("60000") }),
                close: ExitClose::Partial,
                fraction: Some(d("0.5")),
            }]),
            Some(profit_target("3")),
        );
        let json = serialise_document(&doc).unwrap();
        let back: RuleDocument = serde_json::from_str(&json).unwrap();
        assert_eq!(back, doc);
    }

    /// The alarm the TS integration test sounds with measured constants: a
    /// document without exits must serialise exactly as it always did, or
    /// every strategy identity recorded before the field silently moves.
    #[test]
    fn a_document_without_exits_keeps_its_canonical_form() {
        let doc = bot_with_exits(OrderSide::Buy, None, None);
        let json = serialise_document(&doc).unwrap();
        assert!(
            !json.contains("exits"),
            "absent exits must stay off the wire: {json}"
        );
        assert!(
            !json.contains("take_profit"),
            "absent take_profit must stay off the wire: {json}"
        );
    }

    #[test]
    fn exits_and_a_take_profit_are_part_of_the_strategy_identity() {
        let before = bot_with_exits(OrderSide::Buy, None, None).content_hash().unwrap();
        let with_exits = bot_with_exits(
            OrderSide::Buy,
            Some(vec![exit_all(compare(
                close(),
                Operand::Constant { value: d("60000") },
            ))]),
            None,
        )
        .content_hash()
        .unwrap();
        let with_target =
            bot_with_exits(OrderSide::Buy, None, Some(profit_target("3")))
                .content_hash()
                .unwrap();

        assert_ne!(
            with_exits, before,
            "an exit is what the strategy does, not how it is labelled"
        );
        assert_ne!(
            with_target, before,
            "a profit target is part of what the strategy means"
        );
        assert_ne!(with_exits, with_target);
    }

    /// The schema-version stamp never was part of the identity, so a stored
    /// v2 document reloads at v3 with every hash it was recorded under.
    #[test]
    fn a_version_stamp_is_not_part_of_the_strategy_identity() {
        let doc = bot_with_exits(OrderSide::Buy, None, None);
        let json = serialise_document(&doc).unwrap();

        let mut stored: serde_json::Value = serde_json::from_str(&json).unwrap();
        stored["schema_version"] = serde_json::json!(2);
        let reloaded = parse_document(&serde_json::to_string(&stored).unwrap()).unwrap();

        assert_eq!(reloaded.schema_version, SchemaVersion::CURRENT);
        assert_eq!(
            reloaded.content_hash().unwrap(),
            doc.content_hash().unwrap()
        );
    }

    #[test]
    fn a_notify_document_cannot_carry_exits() {
        let mut doc = rsi_dip();
        doc.exits = Some(vec![exit_all(compare(
            close(),
            Operand::Constant { value: d("60000") },
        ))]);
        let refusals = &doc.validate().unwrap_err().refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExitsAtNotifyLevel)
            .expect("a notify document with exits names the exit field");
        assert_eq!(refusal.field, "exits");

        let mut target_only = rsi_dip();
        target_only.take_profit = Some(profit_target("3"));
        let refusals = &target_only.validate().unwrap_err().refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExitsAtNotifyLevel)
            .expect("a notify document with a target names the target field");
        assert_eq!(refusal.field, "take_profit");
    }

    /// A document carrying both offending fields is told about both — one
    /// refusal per field, not whichever a single branch happened to pick.
    #[test]
    fn a_notify_document_with_both_fields_is_told_about_both() {
        let mut doc = rsi_dip();
        doc.exits = Some(vec![exit_all(compare(
            close(),
            Operand::Constant { value: d("60000") },
        ))]);
        doc.take_profit = Some(profit_target("3"));

        let refusals = &doc.validate().unwrap_err().refusals;
        let named: Vec<&str> = refusals
            .iter()
            .filter(|r| r.code == RefusalCode::ExitsAtNotifyLevel)
            .map(|r| r.field.as_str())
            .collect();
        assert_eq!(named, vec!["exits", "take_profit"]);
    }

    /// The sibling of the stop's `StopNotHonoured` branch: a target on an
    /// intent that closes rather than opens is a field nothing would ever
    /// read, and the crate refuses those where it finds them.
    #[test]
    fn a_take_profit_on_a_reduce_only_intent_is_refused() {
        let mut doc = bot_with_exits(OrderSide::Buy, None, Some(profit_target("3")));
        if let Some(order) = doc.action.order.as_mut() {
            order.reduce_only = true;
        }
        let refusals = &doc.validate().unwrap_err().refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::FieldNotHonouredAtLevel)
            .expect("a reduce-only intent names the target nothing would place");
        assert_eq!(refusal.field, "take_profit");

        // The same intent without a target stays clean — the refusal is
        // about the unread field, not about closing exposure.
        let mut clean = bot_with_exits(OrderSide::Buy, None, None);
        if let Some(order) = clean.action.order.as_mut() {
            order.reduce_only = true;
        }
        assert!(clean.validate().is_ok());
    }

    #[test]
    fn an_empty_exits_array_is_refused_rather_than_read_as_none() {
        let doc = bot_with_exits(OrderSide::Buy, Some(Vec::new()), None);
        let refusals = &doc.validate().unwrap_err().refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::EmptyExitsArray)
            .expect("an empty exits array is a refusal, not a no-op");
        assert_eq!(refusal.field, "exits");
    }

    #[test]
    fn a_partial_exit_needs_a_fraction_and_an_all_exit_refuses_one() {
        let partial_without = ExitRule {
            when: compare(close(), Operand::Constant { value: d("60000") }),
            close: ExitClose::Partial,
            fraction: None,
        };
        let refusals = &bot_with_exits(OrderSide::Buy, Some(vec![partial_without]), None)
            .validate()
            .unwrap_err()
            .refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExitFractionInvalid)
            .expect("a partial close must name the fraction it needs");
        assert_eq!(refusal.field, "exits[0].fraction");
        assert!(refusal.detail.contains("partial"));

        let all_with_one = ExitRule {
            when: compare(close(), Operand::Constant { value: d("60000") }),
            close: ExitClose::All,
            fraction: Some(d("0.5")),
        };
        let refusals = &bot_with_exits(OrderSide::Buy, Some(vec![all_with_one]), None)
            .validate()
            .unwrap_err()
            .refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExitFractionInvalid)
            .expect("an all close must refuse the fraction nothing reads");
        assert_eq!(refusal.field, "exits[0].fraction");
        assert!(refusal.detail.contains("all"));
    }

    #[test]
    fn an_exit_fraction_outside_its_range_is_refused() {
        for fraction in [Decimal::ZERO, d("-1"), d("1.5")] {
            let partial = ExitRule {
                when: compare(close(), Operand::Constant { value: d("60000") }),
                close: ExitClose::Partial,
                fraction: Some(fraction),
            };
            let refusals = &bot_with_exits(OrderSide::Buy, Some(vec![partial]), None)
                .validate()
                .unwrap_err()
                .refusals;
            assert!(
                refusals
                    .iter()
                    .any(|r| r.code == RefusalCode::ExitFractionInvalid),
                "fraction {fraction} must be refused"
            );
        }
        // The upper boundary is inclusive: closing the whole position through
        // `partial` with 1 is a legal spelling of the same intent.
        let whole = ExitRule {
            when: compare(close(), Operand::Constant { value: d("60000") }),
            close: ExitClose::Partial,
            fraction: Some(Decimal::ONE),
        };
        assert!(bot_with_exits(OrderSide::Buy, Some(vec![whole]), None)
            .validate()
            .is_ok());
    }

    /// The G1-decided acceptance criterion: an exit on
    /// `unrealised_pnl_percent` validates — the same operand the trigger
    /// already offers, legal at `simulate` and above, refused only for a
    /// `notify` document that cannot read account state at all.
    #[test]
    fn an_exit_reads_account_state_from_simulate_up() {
        let loss_exit = Condition::Account {
            field: AccountField::UnrealisedPnlPercent,
            op: CompareOp::Lte,
            value: d("-2"),
        };
        let doc = bot_with_exits(OrderSide::Buy, Some(vec![exit_all(loss_exit)]), None);
        assert!(doc.validate().is_ok());

        let mut notify = rsi_dip();
        notify.exits = Some(vec![exit_all(Condition::Account {
            field: AccountField::UnrealisedPnlPercent,
            op: CompareOp::Lte,
            value: d("-2"),
        })]);
        let refusals = &notify.validate().unwrap_err().refusals;
        assert!(
            refusals.iter().any(|r| r.code == RefusalCode::FieldNotHonouredAtLevel
                && r.field == "exits[0].when"),
            "the account gate names the exit's own field: {refusals:?}"
        );
    }

    #[test]
    fn an_external_feed_may_never_close_a_position() {
        let feed_exit = exit_all(Condition::ExternalFeed {
            feed: "liquidation_heatmap".to_string(),
            op: CompareOp::Gt,
            value: d("0.9"),
        });
        let refusals = &bot_with_exits(OrderSide::Buy, Some(vec![feed_exit]), None)
            .validate()
            .unwrap_err()
            .refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::ExternalFeedExit)
            .expect("an exit names the feed it refuses");
        assert_eq!(refusal.field, "exits[0].when");

        // The same feed stays legal in `veto` — the exit site is the third
        // site, not a change to the second.
        let mut vetoed = bot_with_exits(OrderSide::Buy, None, None);
        vetoed.veto = Some(Condition::ExternalFeed {
            feed: "liquidation_heatmap".to_string(),
            op: CompareOp::Gt,
            value: d("0.9"),
        });
        assert!(vetoed.validate().is_ok());
    }

    /// A tree deeper than `MAX_CONDITION_DEPTH` is refused at the exit site,
    /// with the field path naming where the depth lives.
    #[test]
    fn an_exit_tree_is_held_to_the_condition_depth_ceiling() {
        // MAX_CONDITION_DEPTH + 1 nested groups, built from the inside out.
        let mut deep = Condition::Group {
            op: LogicOp::All,
            of: vec![compare(close(), Operand::Constant { value: d("60000") })],
        };
        for _ in 0..MAX_CONDITION_DEPTH {
            deep = Condition::Group {
                op: LogicOp::All,
                of: vec![deep],
            };
        }
        let doc = bot_with_exits(OrderSide::Buy, Some(vec![exit_all(deep)]), None);
        let refusals = &doc.validate().unwrap_err().refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::ConditionTreeTooDeep)
            .expect("an exit's tree is held to the depth ceiling");
        assert!(
            refusal.field.starts_with("exits[0].when"),
            "the refusal names the exit's own tree: {}",
            refusal.field
        );
    }

    /// The G1-decided operand is not just accepted — an exit built on it is
    /// part of the strategy identity like any other.
    #[test]
    fn an_account_exit_is_hashed_like_any_other() {
        let plain = bot_with_exits(
            OrderSide::Buy,
            Some(vec![exit_all(compare(
                close(),
                Operand::Constant { value: d("60000") },
            ))]),
            None,
        )
        .content_hash()
        .unwrap();
        let pnl_exit = bot_with_exits(
            OrderSide::Buy,
            Some(vec![exit_all(Condition::Account {
                field: AccountField::UnrealisedPnlPercent,
                op: CompareOp::Lte,
                value: d("-2"),
            })]),
            None,
        )
        .content_hash()
        .unwrap();
        assert_ne!(pnl_exit, plain);
    }

    #[test]
    fn exit_conditions_count_toward_the_warmup_ceiling_and_are_named() {
        let deep = exit_all(compare(
            close(),
            window(WindowAgg::Min, MAX_RULE_WARMUP_CANDLES + 1, Operand::Volume {}),
        ));
        let doc = bot_with_exits(OrderSide::Buy, Some(vec![deep]), None);
        assert!(doc.warmup_candles() > MAX_RULE_WARMUP_CANDLES);

        let refusals = &doc.validate().unwrap_err().refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::RuleWarmupTooDeep)
            .expect("an exit's warmup is held to the same ceiling");
        assert_eq!(refusal.field, "exits[0].when");
    }

    #[test]
    fn exit_conditions_join_the_timeframe_and_mark_series_reads() {
        let doc = bot_with_exits(
            OrderSide::Buy,
            Some(vec![exit_all(Condition::Compare {
                left: Operand::Price {
                    field: PriceField::Close,
                    source: PriceSource::Mark,
                },
                op: CompareOp::Gt,
                right: Operand::Constant { value: d("60000") },
                timeframe: tf("1d"),
            })]),
            None,
        );
        assert!(doc.timeframes().contains(&tf("1d")));
        assert!(doc.mark_timeframes().contains(&tf("1d")));
    }

    #[test]
    fn a_take_profit_distance_is_validated_like_a_stop_mirrored_to_the_target_side() {
        let refusals = &bot_with_exits(OrderSide::Buy, None, Some(profit_target("0")))
            .validate()
            .unwrap_err()
            .refusals;
        let refusal = refusals
            .iter()
            .find(|r| r.code == RefusalCode::InvalidDecimal)
            .expect("a zero distance is not a target");
        assert_eq!(refusal.field, "take_profit.distance");

        // A short's target sits below its entry: a hundred percent down is
        // zero, past that a negative price.
        let refusals = &bot_with_exits(OrderSide::Sell, None, Some(profit_target("150")))
            .validate()
            .unwrap_err()
            .refusals;
        assert!(
            refusals.iter().any(|r| r.code == RefusalCode::InvalidDecimal
                && r.field == "take_profit.distance"),
            "a short must refuse a target through zero: {refusals:?}"
        );

        // The same distance on a long names a price above entry that exists —
        // the side is the whole difference, exactly as with the stop.
        assert!(bot_with_exits(OrderSide::Buy, None, Some(profit_target("150")))
            .validate()
            .is_ok());
    }

    // ---- FEAT-0822: the firing policy and the limits -----------------------

    /// The shape the item is about: a bot that says how often it may enter
    /// and what it may spend doing so.
    fn bot_with_policy(
        policy: FiringPolicy,
        max_positions: Option<u32>,
        max_entries_per_day: Option<u32>,
        max_risk_per_position: Option<rust_decimal::Decimal>,
        budget_cap: Option<rust_decimal::Decimal>,
    ) -> RuleDocument {
        let mut doc = bot_with_exits(OrderSide::Buy, None, None);
        doc.firing_policy = policy;
        doc.max_positions = max_positions;
        doc.max_entries_per_day = max_entries_per_day;
        doc.max_risk_per_position = max_risk_per_position;
        doc.budget_cap = budget_cap;
        doc
    }

    #[test]
    fn firing_policy_and_limits_round_trip_through_serialisation() {
        let doc = bot_with_policy(
            FiringPolicy::Multi,
            Some(3),
            Some(5),
            Some(d("100")),
            Some(d("500")),
        );
        let json = serialise_document(&doc).unwrap();
        let back: RuleDocument = serde_json::from_str(&json).unwrap();
        assert_eq!(back, doc);
    }

    /// The same alarm the exits test sounds, for the same reason: a v3
    /// document must serialise byte-identically at v4, or every strategy
    /// identity recorded before these fields silently moves.
    #[test]
    fn a_document_without_them_keeps_its_canonical_form() {
        let doc = bot_with_policy(FiringPolicy::OncePerCandle, None, None, None, None);
        let json = serialise_document(&doc).unwrap();
        for absent in [
            "firing_policy",
            "max_positions",
            "max_entries_per_day",
            "max_risk_per_position",
            "budget_cap",
        ] {
            assert!(
                !json.contains(absent),
                "absent {absent} must stay off the wire: {json}"
            );
        }
    }

    /// How often a strategy enters and what it may spend are strategy, not
    /// labelling — the same line the exits draw.
    #[test]
    fn the_policy_and_limits_are_part_of_the_strategy_identity() {
        let before =
            bot_with_policy(FiringPolicy::OncePerCandle, None, None, None, None)
                .content_hash()
                .unwrap();
        let with_policy =
            bot_with_policy(FiringPolicy::Multi, None, None, None, None)
                .content_hash()
                .unwrap();
        let with_limits =
            bot_with_policy(FiringPolicy::OncePerCandle, Some(2), Some(4), Some(d("50")), Some(d("250")))
                .content_hash()
                .unwrap();

        assert_ne!(with_policy, before, "cadence is what the strategy means");
        assert_ne!(with_limits, before, "limits are what the strategy means");
        assert_ne!(with_policy, with_limits);
    }

    /// One refusal per field, the discipline the exits gate set: a document
    /// carrying all five is told about all five, in field order.
    #[test]
    fn a_notify_document_is_told_about_every_policy_field_it_cannot_honour() {
        let mut doc = rsi_dip();
        doc.firing_policy = FiringPolicy::Multi;
        doc.max_positions = Some(3);
        doc.max_entries_per_day = Some(5);
        doc.max_risk_per_position = Some(d("100"));
        doc.budget_cap = Some(d("500"));

        let refusals = &doc.validate().unwrap_err().refusals;
        let named: Vec<&str> = refusals
            .iter()
            .filter(|r| r.code == RefusalCode::FieldNotHonouredAtLevel)
            .map(|r| r.field.as_str())
            .collect();
        assert_eq!(
            named,
            vec![
                "firing_policy",
                "max_positions",
                "max_entries_per_day",
                "max_risk_per_position",
                "budget_cap",
            ]
        );
    }

    /// A limit that cannot limit anything is refused, never clamped: a trader
    /// who wrote zero believes they are protected, and that belief is the
    /// hazard.
    #[test]
    fn zero_limits_are_refused_not_clamped() {
        let doc = bot_with_policy(
            FiringPolicy::Multi,
            Some(0),
            Some(0),
            Some(d("0")),
            Some(d("0")),
        );
        let refusals = &doc.validate().unwrap_err().refusals;
        let named: Vec<&str> = refusals
            .iter()
            .filter(|r| r.code == RefusalCode::InvalidLimit)
            .map(|r| r.field.as_str())
            .collect();
        assert_eq!(
            named,
            vec![
                "max_positions",
                "max_entries_per_day",
                "max_risk_per_position",
                "budget_cap",
            ]
        );

        // Negative risk money is the same lie as zero.
        let refusals = &bot_with_policy(
            FiringPolicy::Multi,
            None,
            None,
            Some(d("-1")),
            Some(d("-1")),
        )
        .validate()
        .unwrap_err()
        .refusals;
        assert!(
            refusals.iter().any(|r| r.code == RefusalCode::InvalidLimit
                && r.field == "max_risk_per_position"),
            "negative risk money must be refused: {refusals:?}"
        );
        assert!(
            refusals.iter().any(|r| r.code == RefusalCode::InvalidLimit
                && r.field == "budget_cap"),
            "a negative budget must be refused: {refusals:?}"
        );
    }

    /// The absent policy is legal everywhere a v3 rule already was: an alert
    /// that never heard of the field must not start refusing.
    #[test]
    fn the_absent_policy_changes_nothing_for_a_notify_rule() {
        assert!(rsi_dip().validate().is_ok());
    }

    // ---- FEAT-0823: the entry trigger mode ---------------------------------

    /// A simulate bot that waits for confirmation — the shape every test
    /// below starts from.
    fn bot_with_entry_trigger(trigger: EntryTrigger) -> RuleDocument {
        let mut doc = bot_with_policy(FiringPolicy::OncePerCandle, None, None, None, None);
        doc.entry_trigger = trigger;
        doc
    }

    #[test]
    fn entry_trigger_round_trips_through_serialisation() {
        let doc = bot_with_entry_trigger(EntryTrigger::Confirmation);
        let json = serialise_document(&doc).unwrap();
        let back: RuleDocument = serde_json::from_str(&json).unwrap();
        assert_eq!(back, doc);
    }

    /// The same alarm the exits and policy tests sound: a v4 document must
    /// serialise byte-identically at v5, or every strategy identity
    /// recorded before this field silently moves.
    #[test]
    fn a_document_without_an_entry_trigger_keeps_its_canonical_form() {
        let doc = bot_with_entry_trigger(EntryTrigger::Immediate);
        let json = serialise_document(&doc).unwrap();
        assert!(
            !json.contains("entry_trigger"),
            "absent entry_trigger must stay off the wire: {json}"
        );
    }

    #[test]
    fn the_entry_trigger_is_part_of_the_strategy_identity() {
        let immediate = bot_with_entry_trigger(EntryTrigger::Immediate);
        let confirmation = bot_with_entry_trigger(EntryTrigger::Confirmation);

        // Waiting for a candle is a different strategy from not waiting:
        // the hash must say so.
        assert_ne!(
            immediate.content_hash().unwrap(),
            confirmation.content_hash().unwrap()
        );
        // And the absent field is the default, so a rule written before
        // this field keeps the identity it was recorded under.
        let absent = bot_with_policy(FiringPolicy::OncePerCandle, None, None, None, None);
        assert_eq!(
            absent.content_hash().unwrap(),
            immediate.content_hash().unwrap()
        );
    }

    #[test]
    fn a_notify_document_is_refused_for_a_confirmation_entry_trigger() {
        let mut doc = rsi_dip();
        doc.entry_trigger = EntryTrigger::Confirmation;
        let refused = doc.validate().unwrap_err();
        assert_eq!(refused.refusals.len(), 1);
        assert_eq!(refused.refusals[0].code, RefusalCode::FieldNotHonouredAtLevel);
        assert_eq!(refused.refusals[0].field, "entry_trigger");
    }

    #[test]
    fn confirmation_needs_closes_on_an_intrabar_rule() {
        let mut doc = bot_with_entry_trigger(EntryTrigger::Confirmation);
        doc.evaluation_mode = EvaluationMode::Intrabar;
        let refused = doc.validate().unwrap_err();
        assert_eq!(refused.refusals.len(), 1);
        assert_eq!(refused.refusals[0].code, RefusalCode::ConfirmationNeedsCloses);
        assert_eq!(refused.refusals[0].field, "entry_trigger");
    }

    #[test]
    fn an_immediate_entry_trigger_is_legal_everywhere_a_rule_was() {
        let mut doc = rsi_dip();
        doc.entry_trigger = EntryTrigger::Immediate;
        assert!(doc.validate().is_ok());
        // And the combination the refusal exists to guard stays guarded only
        // one way: immediate entries on an intrabar rule are simply the
        // behaviour an intrabar rule already had.
        let mut intrabar = bot_with_entry_trigger(EntryTrigger::Immediate);
        intrabar.evaluation_mode = EvaluationMode::Intrabar;
        assert!(intrabar.validate().is_ok());
    }
}
