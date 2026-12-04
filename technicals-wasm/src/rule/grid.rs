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

//! A grid bot's document — FEAT-0819, ADR-0027.
//!
//! A distinct kind, not a `RuleDocument` with extra fields. A rule is a
//! trigger `Condition` plus an action; a grid is a price range, a ladder and a
//! budget. Its only trigger is an optional one-shot start (ADR-0027 point 11),
//! which starts the run and fires no action of its own. Bolting a ladder onto a rule
//! would leave one of them with a field it does not honour, which is the
//! exact shape the rule schema refuses everywhere else.
//!
//! What it shares with a rule is everything that is not the strategy's
//! shape: the condition language (the trend filter and the stop-out are
//! ordinary `Condition` trees, validated by the same walker at the same sites
//! a veto and an exit use), the provenance block, the refusal vocabulary and
//! the content-hash discipline (sorted keys, decimals as strings, identity
//! and lifecycle fields excluded).
//!
//! Decisions held here rather than in the runtime, because the runtime must
//! never see a document that contradicts them:
//!
//! - **One side** (ADR-0027 point 8). `side` is `long` or `short`; there is no
//!   neutral grid.
//! - **Quote budget** (point 10). `sizing.basis` is `quote_budget`; a
//!   `percent_risk` grid is refused by name, because a ladder has no single
//!   stop distance to size against.
//! - **Mandatory stop-out** (ADR-0027, "budget and stop-out limits are not
//!   optional"). An empty `stop_out` is refused, unless a `relative_range`
//!   carries its own stop beyond the range (point 12); there is no other
//!   opt-out.
//! - **Paper only** (point 6). `simulate` is the only level a grid accepts;
//!   `send` waits for FEAT-0035 and its own gate decision.

use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use super::condition::{CompareOp, Condition, ConditionSite, CrossDirection, Operand};
use super::consequence::ConsequenceLevel;
use super::document::{check_warmup_ceiling, Provenance};
use super::refusal::{RefusalCode, Refused, RuleRefusal};
use super::sha256::sha256_hex;
use super::timeframe::Timeframe;

/// The grid document version this build authors and reads.
///
/// Its own counter, not the rule schema's: the two kinds evolve separately,
/// and a rule migration must never have to reason about a grid.
pub const GRID_SCHEMA_VERSION: u16 = 1;

/// The most levels one grid may hold.
///
/// The paper book and its UI were built for a handful of resting orders
/// (ADR-0027, "What this costs"), and every level is one of them. A hundred
/// keeps a dense ladder possible without letting one document flood the book.
pub const MAX_GRID_LEVELS: u32 = 100;

/// The fewest levels that still make a ladder: one to open, one to close.
pub const MIN_GRID_LEVELS: u32 = 2;

/// The discriminator a stored grid carries, so a reader can tell the two
/// document kinds apart before it parses either.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GridKind {
    Grid,
}

/// Which side of the book the grid trades (ADR-0027 point 8).
///
/// A long grid opens with buy levels and closes with sell levels; a short
/// grid is the mirror. It reserves exactly this `(symbol, side)`.
///
/// A neutral grid (point 14) opens longs below its start price and shorts
/// above it, and reserves both `(symbol, long)` and `(symbol, short)`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GridSide {
    Long,
    Short,
    Neutral,
}

/// How the levels are spaced between the bounds.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GridSpacing {
    /// Equal price steps.
    Arithmetic,
    /// Equal percentage steps.
    Geometric,
}

/// How a grid's size is stated.
///
/// `PercentRisk` parses so that it can be refused by name: a serde error on an
/// unknown variant would reach the trader as "unknown field", which hides the
/// actual reason.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GridSizeBasis {
    /// A total budget in the quote currency, split evenly across the levels.
    QuoteBudget,
    /// Refused for a grid (ADR-0027 point 10).
    PercentRisk,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GridSizing {
    pub basis: GridSizeBasis,
    pub amount: Decimal,
}

/// A serialisable, versioned, validated grid strategy.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GridDocument {
    pub kind: GridKind,
    /// Not hashed, for the reason the rule schema gives: a migration must not
    /// move a recorded identity.
    pub schema_version: u16,
    /// Local identity. Not hashed.
    pub id: String,
    /// Human label. Not hashed.
    pub name: String,
    pub symbol: String,
    pub side: GridSide,
    /// The cadence the trend filter and the stop-out are read at — the same
    /// role a rule's `trigger_timeframe` plays for its exits.
    pub evaluation_timeframe: Timeframe,
    /// The absolute range. Present together, or both absent when the grid
    /// carries a `relative_range` instead (ADR-0027 point 12).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lower_price: Option<Decimal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upper_price: Option<Decimal>,
    /// A range resolved from the anchor price when a run starts (point 12).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative_range: Option<RelativeRange>,
    /// Waited for once per run before the grid starts (point 11). Optional.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_trigger: Option<Condition>,
    pub level_count: u32,
    pub spacing: GridSpacing,
    pub sizing: GridSizing,
    /// ADR-0027 point 13: buy (long) or sell (short) the levels on the losing
    /// side of the price at once when the run starts, instead of holding them
    /// back until the price passes their line. Off unless stated; `false` is
    /// normalised to absent, so stating the default does not move the hash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_on_start: Option<bool>,
    /// FEAT-0872 — trail the range in the profitable direction (ADR-0027
    /// point 15): a long grid up, a short grid down, never a neutral one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trailing: Option<GridTrailing>,
    /// FEAT-0869 — the leverage the grid's opening fills are booked at, a
    /// whole number from 1 to [`GRID_MAX_LEVERAGE`]. Every grid states one
    /// (ADR-0027 point 18); it stays optional here only so a grid stored
    /// before keeps loading and keeps its identity. The runtime refuses to
    /// start or resume such a grid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leverage: Option<Decimal>,
    /// While this reads false the grid withdraws its resting opening orders
    /// (ADR-0027 point 9). Optional: a grid without one is always willing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trend_filter: Option<Condition>,
    /// Any one of these holding cancels the ladder and closes the position.
    /// Required and non-empty, unless a `relative_range` carries its own stop.
    #[serde(default)]
    pub stop_out: Vec<Condition>,
    pub consequence_level: ConsequenceLevel,
    pub enabled: bool,
    pub provenance: Provenance,
}

/// How far a grid may trail — ADR-0027 point 15. Both bounds are required:
/// a missing one is a parse refusal, not a default.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GridTrailing {
    /// Shifts by one step a run may take at most, 1 to [`GRID_MAX_SHIFTS`].
    pub max_shifts: u32,
    /// The outer line may not pass this price: above it for a long grid,
    /// below it for a short one.
    pub limit_price: Decimal,
}

/// The most shifts a trailing grid may state.
pub const GRID_MAX_SHIFTS: u32 = 1000;

/// A range stated as percentages of the anchor price — ADR-0027 point 12.
///
/// `lower = anchor × (1 − below_pct / 100)`, `upper = anchor × (1 + above_pct / 100)`.
/// The stop lies beyond the range on the losing side: `anchor × (1 − stop_pct / 100)`
/// for a long grid, `anchor × (1 + stop_pct / 100)` for a short one. A neutral
/// grid loses on both sides, so it carries both stops at the same distance.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct RelativeRange {
    pub below_pct: Decimal,
    pub above_pct: Decimal,
    pub stop_pct: Decimal,
}

/// A range in prices. `stop` is the price a close at or through stops the
/// grid; only a relative range has one, an absolute range relies on `stop_out`.
///
/// For a long grid `stop` lies below the range, for a short one above it. A
/// neutral grid has a stop on each side: `stop` below and `upper_stop` above.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ResolvedRange {
    pub lower: Decimal,
    pub upper: Decimal,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop: Option<Decimal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upper_stop: Option<Decimal>,
}

impl ResolvedRange {
    /// True when `close` is at or through a stop of this range on `side`.
    /// `None` when the range carries no stop to read.
    pub fn stop_reached(&self, side: GridSide, close: Decimal) -> Option<bool> {
        let below = |stop: Decimal| close <= stop;
        let above = |stop: Decimal| close >= stop;
        match side {
            GridSide::Long => self.stop.map(below),
            GridSide::Short => self.stop.map(above),
            GridSide::Neutral => match (self.stop, self.upper_stop) {
                (Some(low), Some(high)) => Some(below(low) || above(high)),
                _ => None,
            },
        }
    }
}

/// FEAT-0871 — the way a stop-out condition stops on a pure price against a
/// constant: `Some(true)` when the price falls through it (it stops a long),
/// `Some(false)` when it rises through it (it stops a short), `None` for any
/// other condition.
fn price_stop_falls(condition: &Condition) -> Option<bool> {
    let falls = |op: CompareOp| match op {
        CompareOp::Lt | CompareOp::Lte => Some(true),
        CompareOp::Gt | CompareOp::Gte => Some(false),
        CompareOp::Eq | CompareOp::Neq => None,
    };
    match condition {
        Condition::Compare { left, op, right, .. } => match (left, right) {
            (Operand::Price { .. }, Operand::Constant { .. }) => falls(*op),
            // `constant > price` is the price below the constant.
            (Operand::Constant { .. }, Operand::Price { .. }) => falls(*op).map(|f| !f),
            _ => None,
        },
        Condition::Cross { left, direction, right, .. } => {
            let below = match direction {
                CrossDirection::Below => true,
                CrossDirection::Above => false,
                CrossDirection::Any => return None,
            };
            match (left, right) {
                (Operand::Price { .. }, Operand::Constant { .. }) => Some(below),
                (Operand::Constant { .. }, Operand::Price { .. }) => Some(!below),
                _ => None,
            }
        }
        _ => None,
    }
}

/// The direction a price stop reads and the price it reads it against:
/// `Some((true, v))` when the price falling through `v` stops the grid,
/// `Some((false, v))` when rising through it does.
fn price_stop_at(condition: &Condition) -> Option<(bool, Decimal)> {
    let constant = |operand: &Operand| match operand {
        Operand::Constant { value } => Some(*value),
        _ => None,
    };
    match condition {
        Condition::Compare { left, op, right, .. } => {
            let falls = match op {
                CompareOp::Lt | CompareOp::Lte => true,
                CompareOp::Gt | CompareOp::Gte => false,
                CompareOp::Eq | CompareOp::Neq => return None,
            };
            match (left, right) {
                (Operand::Price { .. }, right) => constant(right).map(|v| (falls, v)),
                (left, Operand::Price { .. }) => constant(left).map(|v| (!falls, v)),
                _ => None,
            }
        }
        Condition::Cross { left, direction, right, .. } => {
            let falls = match direction {
                CrossDirection::Below => true,
                CrossDirection::Above => false,
                CrossDirection::Any => return None,
            };
            match (left, right) {
                (Operand::Price { .. }, right) => constant(right).map(|v| (falls, v)),
                (left, Operand::Price { .. }) => constant(left).map(|v| (!falls, v)),
                _ => None,
            }
        }
        _ => None,
    }
}

/// The highest leverage a grid may state; the highest any supported venue offers.
pub const GRID_MAX_LEVERAGE: u32 = 125;

/// Fields that identify or annotate the grid rather than define it.
pub(crate) const GRID_EXCLUDED_FROM_HASH: &[&str] =
    &["schema_version", "id", "name", "enabled", "provenance"];

impl GridDocument {
    /// Every reason this grid is not usable, or `Ok`.
    pub fn validate(&self) -> Result<(), Refused> {
        let mut out: Vec<RuleRefusal> = Vec::new();

        if self.schema_version != GRID_SCHEMA_VERSION {
            out.push(RuleRefusal::new(
                RefusalCode::UnsupportedSchemaVersion,
                "schema_version",
                format!(
                    "grid document version {} is not readable by this build, which reads {}",
                    self.schema_version, GRID_SCHEMA_VERSION
                ),
            ));
        }
        if self.id.trim().is_empty() {
            out.push(RuleRefusal::new(
                RefusalCode::UnknownField,
                "id",
                "a grid needs a stable local identity",
            ));
        }
        if self.symbol.trim().is_empty() {
            out.push(RuleRefusal::new(
                RefusalCode::InvalidSymbol,
                "symbol",
                "a grid must name the market it trades",
            ));
        }

        self.validate_range(&mut out);
        self.validate_level_count(&mut out);
        self.validate_sizing(&mut out);
        self.validate_leverage(&mut out);
        self.validate_trailing(&mut out);
        self.validate_level(&mut out);
        self.validate_conditions(&mut out);
        self.validate_live_stop(&mut out);
        self.provenance.validate("provenance", &mut out);

        if out.is_empty() {
            Ok(())
        } else {
            Err(Refused { refusals: out })
        }
    }

    fn validate_range(&self, out: &mut Vec<RuleRefusal>) {
        let absolute = self.lower_price.is_some() || self.upper_price.is_some();
        match (&self.relative_range, absolute) {
            (Some(_), true) => out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "relative_range",
                "a grid states its range as prices or as percentages of its start, not both",
            )),
            (Some(range), false) => self.validate_relative_range(range, out),
            (None, _) => self.validate_absolute_range(out),
        }
    }

    fn validate_relative_range(&self, range: &RelativeRange, out: &mut Vec<RuleRefusal>) {
        let hundred = Decimal::ONE_HUNDRED;
        if range.below_pct <= Decimal::ZERO || range.below_pct >= hundred {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "relative_range.below_pct",
                format!("`{}` % below the start must lie between 0 and 100", range.below_pct),
            ));
        }
        if range.above_pct <= Decimal::ZERO {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "relative_range.above_pct",
                format!("`{}` % above the start is not positive", range.above_pct),
            ));
        }
        // The stop lies beyond the range on the side a grid loses on; a
        // neutral grid loses on both, so its stop lies beyond both edges.
        let below_lower = range.stop_pct > range.below_pct && range.stop_pct < hundred;
        let above_upper = range.stop_pct > range.above_pct;
        let beyond = match self.side {
            GridSide::Long => below_lower,
            GridSide::Short => above_upper,
            GridSide::Neutral => below_lower && above_upper,
        };
        if !beyond {
            let edge = match self.side {
                GridSide::Long => "below the lower edge, and under 100",
                GridSide::Short => "above the upper edge",
                GridSide::Neutral => "beyond both edges, and under 100",
            };
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "relative_range.stop_pct",
                format!("the stop `{}` % must lie {edge}", range.stop_pct),
            ));
        }
    }

    /// Resolve the range against `anchor`, the close the run starts from.
    ///
    /// An absolute grid ignores the anchor. Every price is a `Decimal`; the
    /// runtime rounds them to the venue's step when it builds the ladder.
    pub fn resolve_range(&self, anchor: Decimal) -> Result<ResolvedRange, RuleRefusal> {
        if let Some(range) = &self.relative_range {
            if anchor <= Decimal::ZERO {
                return Err(RuleRefusal::new(
                    RefusalCode::GridInvalidRange,
                    "anchor",
                    format!("anchor price `{anchor}` is not positive"),
                ));
            }
            let pct = |p: Decimal| anchor * p / Decimal::ONE_HUNDRED;
            let stop_below = (anchor - pct(range.stop_pct)).normalize();
            let stop_above = (anchor + pct(range.stop_pct)).normalize();
            let (stop, upper_stop) = match self.side {
                GridSide::Long => (stop_below, None),
                GridSide::Short => (stop_above, None),
                GridSide::Neutral => (stop_below, Some(stop_above)),
            };
            return Ok(ResolvedRange {
                lower: (anchor - pct(range.below_pct)).normalize(),
                upper: (anchor + pct(range.above_pct)).normalize(),
                stop: Some(stop),
                upper_stop,
            });
        }
        match (self.lower_price, self.upper_price) {
            (Some(lower), Some(upper)) => Ok(ResolvedRange {
                lower,
                upper,
                stop: None,
                upper_stop: None,
            }),
            _ => Err(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "lower_price",
                "a grid without a relative range needs a lower and an upper price",
            )),
        }
    }

    fn validate_absolute_range(&self, out: &mut Vec<RuleRefusal>) {
        let (Some(lower_price), Some(upper_price)) = (self.lower_price, self.upper_price) else {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                if self.lower_price.is_none() { "lower_price" } else { "upper_price" },
                "a grid states a lower and an upper price, or a range relative to its start",
            ));
            return;
        };
        if lower_price <= Decimal::ZERO {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "lower_price",
                format!("lower price `{lower_price}` is not positive"),
            ));
        }
        if upper_price <= lower_price {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "upper_price",
                format!("upper price `{upper_price}` must lie above lower price `{lower_price}`"),
            ));
        }
    }

    fn validate_level_count(&self, out: &mut Vec<RuleRefusal>) {
        if !(MIN_GRID_LEVELS..=MAX_GRID_LEVELS).contains(&self.level_count) {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidLevelCount,
                "level_count",
                format!(
                    "a grid holds {MIN_GRID_LEVELS} to {MAX_GRID_LEVELS} levels; got {}",
                    self.level_count
                ),
            ));
        }
    }

    fn validate_sizing(&self, out: &mut Vec<RuleRefusal>) {
        if self.sizing.basis == GridSizeBasis::PercentRisk {
            out.push(RuleRefusal::new(
                RefusalCode::GridRiskSizingUnsupported,
                "sizing.basis",
                "a ladder has no single stop distance, so it cannot be sized by \
                 percent of risk; state a quote budget",
            ));
        }
        if self.sizing.amount <= Decimal::ZERO {
            out.push(RuleRefusal::new(
                RefusalCode::InvalidDecimal,
                "sizing.amount",
                format!("budget `{}` is not positive", self.sizing.amount),
            ));
        }
    }

    fn validate_leverage(&self, out: &mut Vec<RuleRefusal>) {
        let Some(leverage) = self.leverage else { return };
        if leverage < Decimal::ONE
            || leverage > Decimal::from(GRID_MAX_LEVERAGE)
            || leverage.fract() != Decimal::ZERO
        {
            out.push(RuleRefusal::new(
                RefusalCode::InvalidDecimal,
                "leverage",
                format!(
                    "leverage `{leverage}` is not a whole number from 1 to {GRID_MAX_LEVERAGE}"
                ),
            ));
        }
    }

    fn validate_trailing(&self, out: &mut Vec<RuleRefusal>) {
        let Some(trailing) = &self.trailing else { return };
        if self.side == GridSide::Neutral {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "trailing",
                "a neutral grid has no profitable direction to trail in",
            ));
        }
        if !(1..=GRID_MAX_SHIFTS).contains(&trailing.max_shifts) {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "trailing.max_shifts",
                format!(
                    "a grid trails 1 to {GRID_MAX_SHIFTS} steps; got {}",
                    trailing.max_shifts
                ),
            ));
        }
        if trailing.limit_price <= Decimal::ZERO {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "trailing.limit_price",
                format!("limit price `{}` is not positive", trailing.limit_price),
            ));
            return;
        }
        // An absolute range shows at once whether the limit lies on the side
        // the grid trails to; a relative one only at its start.
        let beyond = match (self.side, self.lower_price, self.upper_price) {
            (GridSide::Long, _, Some(upper)) => trailing.limit_price > upper,
            (GridSide::Short, Some(lower), _) => trailing.limit_price < lower,
            _ => true,
        };
        if !beyond {
            out.push(RuleRefusal::new(
                RefusalCode::GridInvalidRange,
                "trailing.limit_price",
                format!(
                    "limit price `{}` must lie beyond the range in the direction the grid trails",
                    trailing.limit_price
                ),
            ));
        }
    }

    fn validate_level(&self, out: &mut Vec<RuleRefusal>) {
        match self.consequence_level {
            ConsequenceLevel::Simulate => {}
            ConsequenceLevel::Notify => out.push(RuleRefusal::new(
                RefusalCode::ConsequenceLevelTooLow,
                "consequence_level",
                "a grid places orders; `notify` cannot. Author it at `simulate`",
            )),
            // ADR-0031 decision 2: a live grid is a `send` copy of a paper
            // grid. What it needs beyond a paper grid is refused by
            // `validate_live_stop` here and by the runtime's live gate.
            ConsequenceLevel::Send => {}
        }
    }

    /// ADR-0031 decision 5 — the venue stop of a live position sits at the
    /// grid's price stop, so a live grid states one on every side it opens:
    /// below for a long, above for a short, both for a neutral one. A
    /// relative range carries both in its range (point 12).
    fn validate_live_stop(&self, out: &mut Vec<RuleRefusal>) {
        if self.consequence_level != ConsequenceLevel::Send || self.relative_range.is_some() {
            return;
        }
        let stops: Vec<(bool, Decimal)> = self.stop_out.iter().filter_map(price_stop_at).collect();
        let (Some(lower), Some(upper)) = (self.lower_price, self.upper_price) else {
            // `validate_range` refuses a grid with neither prices nor a
            // relative range, so this is unreachable; refuse rather than guess.
            return;
        };
        // The venue stop sits at the price stop, so it has to lie beyond the
        // range on the losing side and name a real, positive price. A stop
        // inside or on the far side of the range would fire at once and
        // protect nothing the ladder opens.
        let below = stops
            .iter()
            .any(|(falls, value)| *falls && value.gt(&Decimal::ZERO) && *value < lower);
        let above = stops
            .iter()
            .any(|(falls, value)| !*falls && value.gt(&Decimal::ZERO) && *value > upper);
        let covered = match self.side {
            GridSide::Long => below,
            GridSide::Short => above,
            GridSide::Neutral => below && above,
        };
        if !covered {
            out.push(RuleRefusal::new(
                RefusalCode::GridLiveNeedsPriceStop,
                "stop_out",
                "a live grid needs a price stop on the side it loses on; the venue \
                 stop of its position sits there",
            ));
        }
    }

    fn validate_conditions(&self, out: &mut Vec<RuleRefusal>) {
        // `simulate` and `send` pass and both may read account state;
        // validating as if it could keeps an account condition from being
        // refused twice on a `notify` document already refused for its level.
        const MAY_READ_ACCOUNT: bool = true;

        if let Some(filter) = &self.trend_filter {
            filter.validate(
                "trend_filter",
                ConditionSite::Veto,
                self.evaluation_timeframe,
                MAY_READ_ACCOUNT,
                0,
                out,
            );
            check_warmup_ceiling("trend_filter", filter, out);
        }

        if let Some(trigger) = &self.start_trigger {
            trigger.validate(
                "start_trigger",
                ConditionSite::Trigger,
                self.evaluation_timeframe,
                MAY_READ_ACCOUNT,
                0,
                out,
            );
            check_warmup_ceiling("start_trigger", trigger, out);
        }

        // A relative range carries its own stop (point 12), so the list may be empty.
        if self.stop_out.is_empty() && self.relative_range.is_none() {
            out.push(RuleRefusal::new(
                RefusalCode::GridStopOutRequired,
                "stop_out",
                "a grid accumulates exposure level by level, so it must state when \
                 it gives up; an empty stop-out is refused, with no opt-out",
            ));
        }
        // FEAT-0871: a neutral grid opens longs below and shorts above, so an
        // absolute one needs a price stop on each side; a relative one carries
        // both in its range (point 12).
        if self.side == GridSide::Neutral
            && self.relative_range.is_none()
            && !self.stop_out.is_empty()
        {
            let falls: Vec<bool> = self.stop_out.iter().filter_map(price_stop_falls).collect();
            if !(falls.contains(&true) && falls.contains(&false)) {
                out.push(RuleRefusal::new(
                    RefusalCode::GridStopOutRequired,
                    "stop_out",
                    "a neutral grid opens both directions, so it needs a price stop \
                     below its range and one above it",
                ));
            }
        }
        for (i, rule) in self.stop_out.iter().enumerate() {
            let field = format!("stop_out[{i}]");
            rule.validate(
                &field,
                ConditionSite::Exit,
                self.evaluation_timeframe,
                MAY_READ_ACCOUNT,
                0,
                out,
            );
            check_warmup_ceiling(&field, rule, out);
        }
    }

    /// The canonical value: everything that defines the strategy, nothing that
    /// only names or annotates it.
    pub fn canonical_value(&self) -> Result<serde_json::Value, RuleRefusal> {
        let mut value = serde_json::to_value(self).map_err(|e| {
            RuleRefusal::new(
                RefusalCode::UnknownField,
                "",
                format!("grid could not be canonicalised: {e}"),
            )
        })?;
        if let Some(map) = value.as_object_mut() {
            for excluded in GRID_EXCLUDED_FROM_HASH {
                map.remove(*excluded);
            }
            // "Any one holding" carries no order, and a repeated condition adds
            // nothing, so neither may move the identity: the hashed list is
            // sorted by its canonical text and deduplicated.
            if let Some(serde_json::Value::Array(rules)) = map.get_mut("stop_out") {
                rules.sort_by_cached_key(|rule| rule.to_string());
                rules.dedup();
            }
        }
        Ok(value)
    }

    /// Lowercase hex SHA-256 of the canonical form.
    pub fn content_hash(&self) -> Result<String, RuleRefusal> {
        let canonical = serde_json::to_string(&self.canonical_value()?).map_err(|e| {
            RuleRefusal::new(
                RefusalCode::UnknownField,
                "",
                format!("canonical grid could not be serialised: {e}"),
            )
        })?;
        Ok(sha256_hex(canonical.as_bytes()))
    }

    /// Every timeframe the grid reads, evaluation timeframe first.
    pub fn timeframes(&self) -> Vec<Timeframe> {
        let mut out = vec![self.evaluation_timeframe];
        if let Some(trigger) = &self.start_trigger {
            trigger.timeframes(&mut out);
        }
        if let Some(filter) = &self.trend_filter {
            filter.timeframes(&mut out);
        }
        for rule in &self.stop_out {
            rule.timeframes(&mut out);
        }
        out
    }

    /// Every timeframe the grid reads from the mark-price series.
    pub fn mark_timeframes(&self) -> Vec<Timeframe> {
        let mut out = Vec::new();
        if let Some(trigger) = &self.start_trigger {
            trigger.mark_timeframes(&mut out);
        }
        if let Some(filter) = &self.trend_filter {
            filter.mark_timeframes(&mut out);
        }
        for rule in &self.stop_out {
            rule.mark_timeframes(&mut out);
        }
        out
    }

    /// How many candles of history the evaluation timeframe needs before the
    /// grid's conditions can produce an answer at all.
    pub fn warmup_candles(&self) -> u32 {
        let filter = self
            .trend_filter
            .as_ref()
            .map(|f| f.warmup_candles())
            .unwrap_or(0);
        let stop_out = self
            .stop_out
            .iter()
            .map(|r| r.warmup_candles())
            .max()
            .unwrap_or(0);
        let trigger = self
            .start_trigger
            .as_ref()
            .map(|t| t.warmup_candles())
            .unwrap_or(0);
        filter.max(stop_out).max(trigger)
    }
}

/// Parse untrusted JSON into a validated grid.
pub fn parse_grid(json: &str) -> Result<GridDocument, Refused> {
    let not_a_grid = |e: serde_json::Error| {
        Refused::one(
            RefusalCode::UnknownField,
            "",
            format!("grid document does not match schema v{GRID_SCHEMA_VERSION}: {e}"),
        )
    };
    let mut raw: serde_json::Value = serde_json::from_str(json).map_err(not_a_grid)?;
    // `rust_decimal` keeps the scale it was given, so `38000` and `38000.0`
    // would serialise — and hash — as two strategies. The condition trees are
    // normalised on the untyped value (their decimals sit in many variants);
    // the top-level fields below on the typed one. Affordable only because no
    // grid has been stored yet; the rule schema's decimals predate this and
    // are not normalised (BUG-0838).
    if let Some(map) = raw.as_object_mut() {
        for key in ["start_trigger", "trend_filter", "stop_out"] {
            if let Some(tree) = map.get_mut(key) {
                normalise_condition_decimals(tree);
            }
        }
    }
    let mut document: GridDocument = serde_json::from_value(raw).map_err(not_a_grid)?;
    document.lower_price = document.lower_price.map(|p| p.normalize());
    document.upper_price = document.upper_price.map(|p| p.normalize());
    if let Some(range) = document.relative_range.as_mut() {
        range.below_pct = range.below_pct.normalize();
        range.above_pct = range.above_pct.normalize();
        range.stop_pct = range.stop_pct.normalize();
    }
    document.sizing.amount = document.sizing.amount.normalize();
    if document.open_on_start == Some(false) {
        document.open_on_start = None;
    }
    document.leverage = document.leverage.map(|l| l.normalize());
    if let Some(trailing) = document.trailing.as_mut() {
        trailing.limit_price = trailing.limit_price.normalize();
    }
    // A venue symbol is one market whatever its case; the runtime reserves
    // `(symbol, side)`, so two spellings must not become two reservations.
    document.symbol = document.symbol.trim().to_ascii_uppercase();
    document.validate()?;
    Ok(document)
}

/// Normalise every decimal a condition tree carries, in place.
///
/// Decimals cross the wire as strings in exactly two places of a condition:
/// a `value` (constants, account and feed thresholds) and an indicator's
/// `params` (a ratio parameter; a count is a JSON number and is left alone).
/// Only a string that parses as a decimal is touched, so feed names,
/// timeframes and pattern names keep their spelling.
fn normalise_condition_decimals(node: &mut serde_json::Value) {
    match node {
        serde_json::Value::Array(items) => items.iter_mut().for_each(normalise_condition_decimals),
        serde_json::Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                match key.as_str() {
                    "value" => normalise_decimal_string(child),
                    "params" => {
                        if let serde_json::Value::Object(params) = child {
                            params.values_mut().for_each(normalise_decimal_string);
                        }
                    }
                    _ => normalise_condition_decimals(child),
                }
            }
        }
        _ => {}
    }
}

fn normalise_decimal_string(value: &mut serde_json::Value) {
    if let serde_json::Value::String(text) = value {
        if let Ok(decimal) = text.parse::<Decimal>() {
            *text = decimal.normalize().to_string();
        }
    }
}

/// Serialise a validated grid. The inverse of [`parse_grid`].
pub fn serialise_grid(document: &GridDocument) -> Result<String, RuleRefusal> {
    serde_json::to_string(
        &serde_json::to_value(document)
            .map_err(|e| RuleRefusal::new(RefusalCode::UnknownField, "", format!("{e}")))?,
    )
    .map_err(|e| RuleRefusal::new(RefusalCode::UnknownField, "", format!("{e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid_json(overrides: &[(&str, serde_json::Value)]) -> String {
        let mut doc = serde_json::json!({
            "kind": "grid",
            "schema_version": 1,
            "id": "grid-1",
            "name": "BTC range",
            "symbol": "BTCUSDT",
            "side": "long",
            "evaluation_timeframe": "1h",
            "lower_price": "40000",
            "upper_price": "50000",
            "level_count": 10,
            "spacing": "arithmetic",
            "sizing": { "basis": "quote_budget", "amount": "1000" },
            "stop_out": [{
                "kind": "compare",
                "left": { "kind": "price", "field": "close" },
                "op": "lt",
                "right": { "kind": "constant", "value": "38000" },
                "timeframe": "1h"
            }],
            "consequence_level": "simulate",
            "enabled": true,
            "provenance": { "source": "human", "created_at_ms": 1700000000000i64 }
        });
        for (key, value) in overrides {
            doc[*key] = value.clone();
        }
        doc.to_string()
    }

    fn codes(json: &str) -> Vec<(RefusalCode, String)> {
        parse_grid(json)
            .unwrap_err()
            .refusals
            .into_iter()
            .map(|r| (r.code, r.field))
            .collect()
    }

    #[test]
    fn an_arithmetic_and_a_geometric_grid_both_validate_and_round_trip() {
        for spacing in ["arithmetic", "geometric"] {
            let json = grid_json(&[("spacing", serde_json::json!(spacing))]);
            let parsed = parse_grid(&json).unwrap();
            let canonical = serialise_grid(&parsed).unwrap();
            assert_eq!(parse_grid(&canonical).unwrap(), parsed, "{spacing}");
            assert_eq!(
                serialise_grid(&parse_grid(&canonical).unwrap()).unwrap(),
                canonical
            );
        }
    }

    #[test]
    fn a_percent_risk_grid_is_refused_by_name() {
        let json = grid_json(&[(
            "sizing",
            serde_json::json!({ "basis": "percent_risk", "amount": "1" }),
        )]);
        assert!(codes(&json).contains(&(
            RefusalCode::GridRiskSizingUnsupported,
            "sizing.basis".into()
        )));
    }

    #[test]
    fn an_empty_stop_out_is_refused_and_an_absent_one_does_not_parse() {
        let empty = grid_json(&[("stop_out", serde_json::json!([]))]);
        assert!(codes(&empty).contains(&(RefusalCode::GridStopOutRequired, "stop_out".into())));

        let mut absent: serde_json::Value = serde_json::from_str(&grid_json(&[])).unwrap();
        absent.as_object_mut().unwrap().remove("stop_out");
        assert!(parse_grid(&absent.to_string()).is_err());
    }

    #[test]
    fn a_send_level_grid_validates_with_its_own_hash_and_notify_is_too_low() {
        // ADR-0031 decision 2: a live grid is a derived `send` copy; the core
        // accepts it, and it hashes apart from the paper grid it came from.
        let send = grid_json(&[("consequence_level", serde_json::json!("send"))]);
        let live = parse_grid(&send).unwrap();
        let paper = parse_grid(&grid_json(&[])).unwrap();
        assert_ne!(live.content_hash().unwrap(), paper.content_hash().unwrap());
        assert_eq!(parse_grid(&serialise_grid(&live).unwrap()).unwrap(), live);
        let notify = grid_json(&[("consequence_level", serde_json::json!("notify"))]);
        assert!(codes(&notify).contains(&(
            RefusalCode::ConsequenceLevelTooLow,
            "consequence_level".into()
        )));
    }

    #[test]
    fn the_range_must_be_positive_and_ordered() {
        let inverted = grid_json(&[("upper_price", serde_json::json!("40000"))]);
        assert!(codes(&inverted).contains(&(RefusalCode::GridInvalidRange, "upper_price".into())));
        let zero = grid_json(&[("lower_price", serde_json::json!("0"))]);
        assert!(codes(&zero).contains(&(RefusalCode::GridInvalidRange, "lower_price".into())));
    }

    #[test]
    fn the_level_count_is_bounded_on_both_ends() {
        for count in [0, 1, MAX_GRID_LEVELS + 1] {
            let json = grid_json(&[("level_count", serde_json::json!(count))]);
            assert!(
                codes(&json).contains(&(RefusalCode::GridInvalidLevelCount, "level_count".into())),
                "{count}"
            );
        }
        for count in [MIN_GRID_LEVELS, MAX_GRID_LEVELS] {
            assert!(parse_grid(&grid_json(&[("level_count", serde_json::json!(count))])).is_ok());
        }
    }

    #[test]
    fn a_budget_that_is_not_positive_is_refused() {
        let json = grid_json(&[(
            "sizing",
            serde_json::json!({ "basis": "quote_budget", "amount": "0" }),
        )]);
        assert!(codes(&json).contains(&(RefusalCode::InvalidDecimal, "sizing.amount".into())));
    }

    #[test]
    fn the_stop_out_refuses_an_external_feed_like_an_exit_does() {
        let json = grid_json(&[(
            "stop_out",
            serde_json::json!([{ "kind": "external_feed", "feed": "liquidation_heatmap", "op": "gt", "value": "0.9" }]),
        )]);
        let refused = codes(&json);
        assert!(
            refused
                .iter()
                .any(|(_, field)| field.starts_with("stop_out[0]")),
            "got: {refused:?}"
        );
    }

    #[test]
    fn a_condition_finer_than_the_evaluation_timeframe_is_refused_in_the_trend_filter() {
        let json = grid_json(&[(
            "trend_filter",
            serde_json::json!({
                "kind": "compare",
                "left": { "kind": "price", "field": "close" },
                "op": "gt",
                "right": { "kind": "constant", "value": "1" },
                "timeframe": "1m"
            }),
        )]);
        let refused = codes(&json);
        assert!(
            refused
                .iter()
                .any(|(_, field)| field.starts_with("trend_filter")),
            "got: {refused:?}"
        );
    }

    #[test]
    fn an_unknown_field_is_refused_rather_than_dropped() {
        let json = grid_json(&[("neutral", serde_json::json!(true))]);
        assert!(parse_grid(&json).is_err());
    }

    #[test]
    fn a_leverage_must_be_a_whole_number_from_one_to_the_cap() {
        for bad in ["0", "-2", "0.5", "10.5", "126"] {
            let json = grid_json(&[("leverage", serde_json::json!(bad))]);
            assert!(
                codes(&json).contains(&(RefusalCode::InvalidDecimal, "leverage".to_string())),
                "leverage {bad} must be refused"
            );
        }
        for good in ["1", "10", "10.0", "125"] {
            let json = grid_json(&[("leverage", serde_json::json!(good))]);
            assert!(parse_grid(&json).is_ok(), "leverage {good} must parse");
        }
    }

    #[test]
    fn a_leverage_moves_the_hash_and_its_spelling_does_not() {
        let base = parse_grid(&grid_json(&[])).unwrap();
        // A grid without a leverage keeps the identity it had before the field existed.
        assert!(base.canonical_value().unwrap().get("leverage").is_none());
        let ten = parse_grid(&grid_json(&[("leverage", serde_json::json!("10"))])).unwrap();
        let ten_point = parse_grid(&grid_json(&[("leverage", serde_json::json!("10.0"))])).unwrap();
        assert_ne!(ten.content_hash().unwrap(), base.content_hash().unwrap());
        assert_eq!(ten.content_hash().unwrap(), ten_point.content_hash().unwrap());
        assert!(serialise_grid(&ten_point).unwrap().contains("\"leverage\":\"10\""));
    }

    #[test]
    fn identity_and_lifecycle_fields_are_not_hashed_and_strategy_fields_are() {
        let base = parse_grid(&grid_json(&[])).unwrap().content_hash().unwrap();
        assert_eq!(base.len(), 64);

        for (key, value) in [
            ("id", serde_json::json!("grid-2")),
            ("name", serde_json::json!("renamed")),
            ("enabled", serde_json::json!(false)),
        ] {
            let hash = parse_grid(&grid_json(&[(key, value)]))
                .unwrap()
                .content_hash()
                .unwrap();
            assert_eq!(hash, base, "{key} must not move the hash");
        }
        for (key, value) in [
            ("side", serde_json::json!("short")),
            ("spacing", serde_json::json!("geometric")),
            ("level_count", serde_json::json!(11)),
            ("upper_price", serde_json::json!("50001")),
        ] {
            let hash = parse_grid(&grid_json(&[(key, value)]))
                .unwrap()
                .content_hash()
                .unwrap();
            assert_ne!(hash, base, "{key} must move the hash");
        }
    }

    #[test]
    fn a_condition_constant_spelled_differently_keeps_the_hash_and_the_stored_form() {
        let spelled = |value: &str| {
            grid_json(&[(
                "stop_out",
                serde_json::json!([{
                    "kind": "compare",
                    "left": { "kind": "price", "field": "close" },
                    "op": "lt",
                    "right": { "kind": "constant", "value": value },
                    "timeframe": "1h"
                }]),
            )])
        };
        let plain = parse_grid(&spelled("38000")).unwrap();
        let padded = parse_grid(&spelled("38000.00")).unwrap();
        assert_eq!(
            padded.content_hash().unwrap(),
            plain.content_hash().unwrap()
        );
        assert_eq!(
            serialise_grid(&padded).unwrap(),
            serialise_grid(&plain).unwrap()
        );
        // The timeframe beside it is a string too, and must keep its spelling.
        assert!(serialise_grid(&padded)
            .unwrap()
            .contains(r#""timeframe":"1h""#));
    }

    #[test]
    fn a_ratio_parameter_spelled_differently_keeps_the_hash() {
        let filter = |std_dev: &str| {
            grid_json(&[(
                "trend_filter",
                serde_json::json!({
                    "kind": "compare",
                    "left": { "kind": "price", "field": "close" },
                    "op": "gt",
                    "right": { "kind": "indicator", "indicator": {
                        "id": "bollinger",
                        "params": { "period": 20, "std_dev": std_dev },
                        "output": "middle"
                    } },
                    "timeframe": "1h"
                }),
            )])
        };
        let plain = parse_grid(&filter("2")).unwrap();
        let padded = parse_grid(&filter("2.0")).unwrap();
        assert_eq!(
            padded.content_hash().unwrap(),
            plain.content_hash().unwrap()
        );
    }

    #[test]
    fn the_order_and_repetition_of_stop_outs_do_not_move_the_hash() {
        let rule = |value: &str| {
            serde_json::json!({
                "kind": "compare",
                "left": { "kind": "price", "field": "close" },
                "op": "lt",
                "right": { "kind": "constant", "value": value },
                "timeframe": "1h"
            })
        };
        let hash = |rules: serde_json::Value| {
            parse_grid(&grid_json(&[("stop_out", rules)]))
                .unwrap()
                .content_hash()
                .unwrap()
        };
        let ab = hash(serde_json::json!([rule("38000"), rule("37000")]));
        assert_eq!(hash(serde_json::json!([rule("37000"), rule("38000")])), ab);
        assert_eq!(
            hash(serde_json::json!([
                rule("38000"),
                rule("37000"),
                rule("38000")
            ])),
            ab
        );
    }

    #[test]
    fn a_malformed_derived_from_hash_is_refused_like_a_rules() {
        let json = grid_json(&[(
            "provenance",
            serde_json::json!({ "source": "human", "created_at_ms": 0, "derived_from_hash": "ABC" }),
        )]);
        assert!(codes(&json).contains(&(
            RefusalCode::InvalidDerivedFromHash,
            "provenance.derived_from_hash".into()
        )));
    }

    #[test]
    fn a_lowercase_symbol_is_stored_as_the_market_it_names() {
        let lower = parse_grid(&grid_json(&[("symbol", serde_json::json!(" btcusdt "))])).unwrap();
        assert_eq!(lower.symbol, "BTCUSDT");
        assert_eq!(
            lower.content_hash().unwrap(),
            parse_grid(&grid_json(&[])).unwrap().content_hash().unwrap()
        );
    }

    #[test]
    fn the_level_count_refusal_text_states_the_bounds_the_code_enforces() {
        for (lang, raw) in [
            ("en", include_str!("../../../src/locales/locales/en.json")),
            ("de", include_str!("../../../src/locales/locales/de.json")),
        ] {
            let doc: serde_json::Value = serde_json::from_str(raw).unwrap();
            let text = doc["rules"]["refusal"]["gridInvalidLevelCount"]
                .as_str()
                .unwrap();
            assert!(
                text.contains(&MIN_GRID_LEVELS.to_string())
                    && text.contains(&MAX_GRID_LEVELS.to_string()),
                "{lang}: {text}"
            );
        }
    }

    #[test]
    fn an_equal_decimal_spelled_differently_keeps_the_hash() {
        let base = parse_grid(&grid_json(&[])).unwrap().content_hash().unwrap();
        let spelled = parse_grid(&grid_json(&[("lower_price", serde_json::json!("40000.0"))]))
            .unwrap()
            .content_hash()
            .unwrap();
        // Two spellings of one price must be one strategy identity.
        assert_eq!(spelled, base);
        let budget = parse_grid(&grid_json(&[(
            "sizing",
            serde_json::json!({ "basis": "quote_budget", "amount": "1000.00" }),
        )]))
        .unwrap()
        .content_hash()
        .unwrap();
        assert_eq!(budget, base);
    }

    #[test]
    fn timeframes_mark_timeframes_and_warmup_collect_from_filter_and_stop_out() {
        let doc = parse_grid(&grid_json(&[
            (
                "trend_filter",
                serde_json::json!({
                    "kind": "compare",
                    "left": { "kind": "indicator", "indicator": { "id": "ema", "params": { "period": 50 } } },
                    "op": "gt",
                    "right": { "kind": "constant", "value": "40000" },
                    "timeframe": "4h"
                }),
            ),
            (
                "stop_out",
                serde_json::json!([
                    {
                        "kind": "compare",
                        "left": { "kind": "price", "field": "close", "source": "mark" },
                        "op": "lt",
                        "right": { "kind": "constant", "value": "38000" },
                        "timeframe": "1d"
                    },
                    {
                        "kind": "compare",
                        "left": { "kind": "indicator", "indicator": { "id": "rsi", "params": { "period": 14 } } },
                        "op": "lt",
                        "right": { "kind": "constant", "value": "20" },
                        "timeframe": "1h"
                    }
                ]),
            ),
        ]))
        .unwrap();

        let tfs: Vec<String> = doc.timeframes().iter().map(|t| t.canonical()).collect();
        assert_eq!(tfs, vec!["1h", "4h", "1d"]);
        let mark_tfs: Vec<String> = doc.mark_timeframes().iter().map(|t| t.canonical()).collect();
        assert_eq!(mark_tfs, vec!["1d"]);
        assert_eq!(doc.warmup_candles(), 51);
    }

    /// A relative grid: the absolute prices removed, `relative_range` set.
    fn relative_json(side: &str, range: serde_json::Value, stop_out: serde_json::Value) -> String {
        let mut doc: serde_json::Value = serde_json::from_str(&grid_json(&[
            ("side", serde_json::json!(side)),
            ("relative_range", range),
            ("stop_out", stop_out),
        ]))
        .unwrap();
        let map = doc.as_object_mut().unwrap();
        map.remove("lower_price");
        map.remove("upper_price");
        doc.to_string()
    }

    fn range(below: &str, above: &str, stop: &str) -> serde_json::Value {
        serde_json::json!({ "below_pct": below, "above_pct": above, "stop_pct": stop })
    }

    #[test]
    fn a_relative_grid_validates_round_trips_and_needs_no_stop_out_list() {
        let json = relative_json("long", range("5", "5", "8"), serde_json::json!([]));
        let parsed = parse_grid(&json).unwrap();
        assert_eq!(parsed.lower_price, None);
        let canonical = serialise_grid(&parsed).unwrap();
        assert_eq!(parse_grid(&canonical).unwrap(), parsed);
        assert!(!canonical.contains("lower_price"));
    }

    #[test]
    fn an_absolute_grid_still_needs_a_stop_out_and_serialises_without_the_new_fields() {
        let empty = grid_json(&[("stop_out", serde_json::json!([]))]);
        assert!(codes(&empty).contains(&(RefusalCode::GridStopOutRequired, "stop_out".into())));

        let canonical = serialise_grid(&parse_grid(&grid_json(&[])).unwrap()).unwrap();
        for key in ["relative_range", "start_trigger"] {
            assert!(!canonical.contains(key), "{key} must not appear on an old grid");
        }
    }

    #[test]
    fn a_grid_with_both_ranges_or_neither_is_refused() {
        let both = grid_json(&[("relative_range", range("5", "5", "8"))]);
        assert!(codes(&both).contains(&(RefusalCode::GridInvalidRange, "relative_range".into())));

        let mut neither: serde_json::Value = serde_json::from_str(&grid_json(&[])).unwrap();
        neither.as_object_mut().unwrap().remove("upper_price");
        assert!(codes(&neither.to_string())
            .contains(&(RefusalCode::GridInvalidRange, "upper_price".into())));
    }

    #[test]
    fn a_relative_stop_must_lie_beyond_the_range_on_the_losing_side() {
        let refused = |side: &str, r: serde_json::Value| {
            parse_grid(&relative_json(side, r, serde_json::json!([]))).is_err_and(|e| {
                e.refusals.iter().any(|x| {
                    x.code == RefusalCode::GridInvalidRange && x.field == "relative_range.stop_pct"
                })
            })
        };
        // Long: below the lower edge, and under 100 % so the stop stays positive.
        assert!(refused("long", range("5", "5", "5")));
        assert!(refused("long", range("5", "5", "4")));
        assert!(refused("long", range("5", "5", "100")));
        assert!(!refused("long", range("5", "5", "6")));
        // Short: above the upper edge; the lower edge does not bound it.
        assert!(refused("short", range("5", "5", "5")));
        assert!(!refused("short", range("50", "5", "6")));
        assert!(!refused("short", range("5", "5", "150")));
    }

    #[test]
    fn a_neutral_relative_stop_must_lie_beyond_both_edges() {
        let refused = |r: serde_json::Value| {
            parse_grid(&relative_json("neutral", r, serde_json::json!([]))).is_err_and(|e| {
                e.refusals.iter().any(|x| {
                    x.code == RefusalCode::GridInvalidRange && x.field == "relative_range.stop_pct"
                })
            })
        };
        // Beyond the lower edge only, or the upper edge only, is not enough.
        assert!(refused(range("5", "10", "8")));
        assert!(refused(range("10", "5", "8")));
        assert!(refused(range("5", "5", "100")));
        assert!(!refused(range("5", "10", "12")));
    }

    fn both_sides_stop() -> serde_json::Value {
        let stop = |op: &str, value: &str| {
            serde_json::json!({
                "kind": "compare",
                "left": { "kind": "price", "field": "close" },
                "op": op,
                "right": { "kind": "constant", "value": value },
                "timeframe": "1h"
            })
        };
        serde_json::json!([stop("lt", "38000"), stop("gt", "46000")])
    }

    /// ADR-0031 decision 5: the venue stop sits at the grid's price stop, so a
    /// live grid must state one on the side it loses on.
    #[test]
    fn a_live_grid_without_a_price_stop_on_its_losing_side_is_refused() {
        let price_stop = |op: &str, value: &str| {
            serde_json::json!({
                "kind": "compare",
                "left": { "kind": "price", "field": "close" },
                "op": op,
                "right": { "kind": "constant", "value": value },
                "timeframe": "1h"
            })
        };
        let live = |side: &str, stops: serde_json::Value| {
            grid_json(&[
                ("consequence_level", serde_json::json!("send")),
                ("side", serde_json::json!(side)),
                ("stop_out", stops),
            ])
        };
        let refused = (RefusalCode::GridLiveNeedsPriceStop, "stop_out".to_string());

        // A stop that reads no price against a constant gives the venue nothing.
        let no_price = live("long", serde_json::json!([price_stop("eq", "38000")]));
        assert!(codes(&no_price).contains(&refused));
        // A short stopped only below its range would grow unprotected above.
        let wrong_side = live("short", serde_json::json!([price_stop("lt", "38000")]));
        assert!(codes(&wrong_side).contains(&refused));

        // The venue stop sits at the price stop, so it must lie beyond the
        // range on the losing side: a long stopped *above* its range would be
        // stopped out at once, and never protect what the ladder opens.
        let inside = live("long", serde_json::json!([price_stop("lt", "42000")]));
        assert!(codes(&inside).contains(&refused));
        let above = live("long", serde_json::json!([price_stop("lt", "60000")]));
        assert!(codes(&above).contains(&refused));
        // A constant that is not a positive price gives the venue nothing.
        for invalid in ["0", "-38000"] {
            let invalid = live("long", serde_json::json!([price_stop("lt", invalid)]));
            assert!(codes(&invalid).contains(&refused), "{invalid}");
        }

        assert!(parse_grid(&live("long", serde_json::json!([price_stop("lt", "38000")]))).is_ok());
        assert!(parse_grid(&live("short", serde_json::json!([price_stop("gt", "52000")]))).is_ok());
        // The paper grid keeps its freedom: any stop-out condition will do.
        let paper = grid_json(&[("stop_out", serde_json::json!([price_stop("eq", "38000")]))]);
        assert!(parse_grid(&paper).is_ok());
        // A relative range carries its price stop in the range (point 12).
        let mut relative: serde_json::Value = serde_json::from_str(&relative_json(
            "long",
            range("5", "5", "8"),
            serde_json::json!([]),
        ))
        .unwrap();
        relative["consequence_level"] = serde_json::json!("send");
        assert!(parse_grid(&relative.to_string()).is_ok());
    }

    #[test]
    fn an_absolute_neutral_grid_needs_a_price_stop_on_each_side() {
        let neutral = |stops: serde_json::Value| {
            grid_json(&[("side", serde_json::json!("neutral")), ("stop_out", stops)])
        };
        // Only a stop below: the short side would grow without one.
        let one_sided = neutral(serde_json::json!([{
            "kind": "compare",
            "left": { "kind": "price", "field": "close" },
            "op": "lte",
            "right": { "kind": "constant", "value": "39000" },
            "timeframe": "1h"
        }]));
        assert!(codes(&one_sided).contains(&(RefusalCode::GridStopOutRequired, "stop_out".into())));
        assert!(parse_grid(&neutral(both_sides_stop())).is_ok());
        // A constant on the left and a cross count by the way the price moves.
        let mirrored = neutral(serde_json::json!([
            {
                "kind": "compare",
                "left": { "kind": "constant", "value": "38000" },
                "op": "gt",
                "right": { "kind": "price", "field": "close" },
                "timeframe": "1h"
            },
            {
                "kind": "cross",
                "left": { "kind": "price", "field": "close" },
                "direction": "above",
                "right": { "kind": "constant", "value": "46000" },
                "timeframe": "1h"
            }
        ]));
        assert!(parse_grid(&mirrored).is_ok());
        // A one-directional grid keeps needing only one.
        assert!(parse_grid(&grid_json(&[])).is_ok());
    }

    #[test]
    fn a_neutral_grid_validates_round_trips_and_moves_the_hash() {
        let neutral = parse_grid(&grid_json(&[
            ("side", serde_json::json!("neutral")),
            ("stop_out", both_sides_stop()),
        ]))
        .unwrap();
        assert_eq!(neutral.side, GridSide::Neutral);
        let canonical = serialise_grid(&neutral).unwrap();
        assert!(canonical.contains("\"side\":\"neutral\""));
        assert_eq!(parse_grid(&canonical).unwrap(), neutral);
        let long = parse_grid(&grid_json(&[])).unwrap();
        assert_ne!(neutral.content_hash().unwrap(), long.content_hash().unwrap());
    }

    #[test]
    fn a_neutral_relative_range_resolves_a_stop_on_each_side() {
        let neutral =
            parse_grid(&relative_json("neutral", range("5", "10", "12"), serde_json::json!([])))
                .unwrap();
        let r = neutral.resolve_range(Decimal::new(100, 0)).unwrap();
        assert_eq!(
            (r.lower, r.upper, r.stop, r.upper_stop),
            (
                Decimal::new(95, 0),
                Decimal::new(110, 0),
                Some(Decimal::new(88, 0)),
                Some(Decimal::new(112, 0))
            )
        );
        assert_eq!(r.stop_reached(GridSide::Neutral, Decimal::new(100, 0)), Some(false));
        assert_eq!(r.stop_reached(GridSide::Neutral, Decimal::new(88, 0)), Some(true));
        assert_eq!(r.stop_reached(GridSide::Neutral, Decimal::new(112, 0)), Some(true));
        // A one-sided grid never carries the upper stop.
        let long = parse_grid(&relative_json("long", range("5", "10", "8"), serde_json::json!([])))
            .unwrap();
        assert_eq!(long.resolve_range(Decimal::new(100, 0)).unwrap().upper_stop, None);
    }

    #[test]
    fn trailing_needs_both_bounds_and_a_direction_to_trail_in() {
        let trailing = |v: serde_json::Value| grid_json(&[("trailing", v)]);
        let ok = parse_grid(&trailing(serde_json::json!({ "max_shifts": 5, "limit_price": "60000.0" })))
            .unwrap();
        assert_eq!(
            ok.trailing,
            Some(GridTrailing { max_shifts: 5, limit_price: Decimal::new(60000, 0) })
        );
        // Missing either bound is a parse refusal, not a default.
        assert!(parse_grid(&trailing(serde_json::json!({ "max_shifts": 5 }))).is_err());
        assert!(parse_grid(&trailing(serde_json::json!({ "limit_price": "60000" }))).is_err());

        let fields = |json: String| -> Vec<String> { codes(&json).into_iter().map(|(_, f)| f).collect() };
        assert!(fields(trailing(serde_json::json!({ "max_shifts": 0, "limit_price": "60000" })))
            .contains(&"trailing.max_shifts".to_string()));
        // A long grid trails up: its limit lies above the range.
        assert!(fields(trailing(serde_json::json!({ "max_shifts": 5, "limit_price": "45000" })))
            .contains(&"trailing.limit_price".to_string()));
        let short = grid_json(&[
            ("side", serde_json::json!("short")),
            ("trailing", serde_json::json!({ "max_shifts": 5, "limit_price": "30000" })),
        ]);
        assert!(parse_grid(&short).is_ok());
        let neutral = grid_json(&[
            ("side", serde_json::json!("neutral")),
            ("trailing", serde_json::json!({ "max_shifts": 5, "limit_price": "60000" })),
        ]);
        assert!(fields(neutral).contains(&"trailing".to_string()));
    }

    #[test]
    fn trailing_is_part_of_the_strategy_hash() {
        let plain = parse_grid(&grid_json(&[])).unwrap();
        let trailing = parse_grid(&grid_json(&[(
            "trailing",
            serde_json::json!({ "max_shifts": 5, "limit_price": "60000" }),
        )]))
        .unwrap();
        assert_ne!(plain.content_hash().unwrap(), trailing.content_hash().unwrap());
        let spelled = parse_grid(&grid_json(&[(
            "trailing",
            serde_json::json!({ "max_shifts": 5, "limit_price": "60000.00" }),
        )]))
        .unwrap();
        assert_eq!(trailing.content_hash().unwrap(), spelled.content_hash().unwrap());
        assert!(!serialise_grid(&plain).unwrap().contains("trailing"));
    }

    #[test]
    fn a_relative_range_refuses_a_lower_edge_at_or_below_zero() {
        let json = relative_json("short", range("100", "5", "10"), serde_json::json!([]));
        assert!(codes(&json)
            .contains(&(RefusalCode::GridInvalidRange, "relative_range.below_pct".into())));
    }

    #[test]
    fn a_relative_range_resolves_from_the_anchor_and_an_absolute_one_ignores_it() {
        let long = parse_grid(&relative_json("long", range("5", "10", "8"), serde_json::json!([])))
            .unwrap();
        let r = long.resolve_range(Decimal::new(60000, 0)).unwrap();
        assert_eq!(
            (r.lower.to_string(), r.upper.to_string(), r.stop.map(|s| s.to_string())),
            ("57000".into(), "66000".into(), Some("55200".into()))
        );

        let short = parse_grid(&relative_json("short", range("5", "10", "12"), serde_json::json!([])))
            .unwrap();
        assert_eq!(short.resolve_range(Decimal::new(100, 0)).unwrap().stop, Some(Decimal::new(112, 0)));
        assert!(short.resolve_range(Decimal::ZERO).is_err());

        let absolute = parse_grid(&grid_json(&[])).unwrap();
        let r = absolute.resolve_range(Decimal::new(1, 0)).unwrap();
        assert_eq!((r.lower, r.upper, r.stop), (Decimal::new(40000, 0), Decimal::new(50000, 0), None));
    }

    #[test]
    fn a_start_trigger_is_validated_at_the_trigger_site_and_moves_the_hash() {
        let trigger = serde_json::json!({
            "kind": "compare",
            "left": { "kind": "price", "field": "close" },
            "op": "gt",
            "right": { "kind": "constant", "value": "60000.0" },
            "timeframe": "1h"
        });
        let with = parse_grid(&grid_json(&[("start_trigger", trigger)])).unwrap();
        let without = parse_grid(&grid_json(&[])).unwrap();
        assert_ne!(with.content_hash().unwrap(), without.content_hash().unwrap());
        // Decimals in the trigger are normalised like any other condition's.
        assert!(serialise_grid(&with).unwrap().contains("\"60000\""));

        let feed = serde_json::json!({
            "kind": "external_feed", "feed": "liquidation_heatmap", "op": "gt", "value": "0.9"
        });
        assert!(codes(&grid_json(&[("start_trigger", feed)]))
            .iter()
            .any(|(_, field)| field.starts_with("start_trigger")));
    }

    #[test]
    fn open_on_start_is_part_of_the_strategy_and_stating_false_changes_nothing() {
        let hash = |overrides: &[(&str, serde_json::Value)]| {
            parse_grid(&grid_json(overrides)).unwrap().content_hash().unwrap()
        };
        let absent = hash(&[]);
        assert_eq!(hash(&[("open_on_start", serde_json::json!(false))]), absent);
        assert_ne!(hash(&[("open_on_start", serde_json::json!(true))]), absent);

        let parsed = parse_grid(&grid_json(&[("open_on_start", serde_json::json!(true))])).unwrap();
        assert_eq!(parsed.open_on_start, Some(true));
        let canonical = serialise_grid(&parsed).unwrap();
        assert_eq!(parse_grid(&canonical).unwrap(), parsed);

        let off = parse_grid(&grid_json(&[("open_on_start", serde_json::json!(false))])).unwrap();
        assert!(!serialise_grid(&off).unwrap().contains("open_on_start"));
    }

    #[test]
    fn open_on_start_must_be_a_boolean() {
        assert!(parse_grid(&grid_json(&[("open_on_start", serde_json::json!("yes"))])).is_err());
    }
}
