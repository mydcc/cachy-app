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

//! The bounded-oscillator formulas of the calculator, as pure functions —
//! FEAT-0857.
//!
//! They used to be written out inline in `initialize`, `update` and `shift`,
//! once per call site. Pulled out here unchanged, so the exhaustive tests at
//! the bottom of this file check the code the calculator actually runs, not a
//! copy of it.

use rust_decimal::Decimal;
use rust_decimal_macros::dec;

/// `100 - 100 / (1 + up / down)`: RSI from Wilder-smoothed average gain and
/// loss, MFI from positive and negative money flow.
///
/// A window with nothing on the down side reads 100 (BUG-0315). The ratio and
/// the `+ 1` are checked, because `down` can decay toward `1e-28` and the plain
/// operators panic on overflow (BUG-0849); an overflowing ratio is a
/// vanishing down side, so it reads 100 as well.
pub(crate) fn ratio_oscillator(up: Decimal, down: Decimal) -> Decimal {
    if down <= Decimal::ZERO {
        return dec!(100.0);
    }
    match up
        .checked_div(down)
        .and_then(|ratio| ratio.checked_add(Decimal::ONE))
    {
        Some(denom) => dec!(100.0) - (dec!(100.0) / denom),
        None => dec!(100.0),
    }
}

/// Stochastic %K: where `close` sits in the window's range, 0 at the low and
/// 100 at the high. A window with no range reads 50.
pub(crate) fn stochastic_k(max_high: Decimal, min_low: Decimal, close: Decimal) -> Decimal {
    if max_high == min_low {
        dec!(50.0)
    } else {
        (close - min_low) / (max_high - min_low) * dec!(100.0)
    }
}

/// Williams %R: 0 at the window's high, -100 at its low. A window with no range
/// reads -50.
pub(crate) fn williams_r(max_high: Decimal, min_low: Decimal, close: Decimal) -> Decimal {
    if max_high == min_low {
        -dec!(50.0)
    } else {
        (max_high - close) / (max_high - min_low) * -dec!(100.0)
    }
}

#[cfg(test)]
mod exhaustive {
    //! Exhaustive checks of the three kernels (FEAT-0857).
    //!
    //! Each test walks *every* input of a stated finite domain, so on that
    //! domain the property is proven, not sampled. A model checker was tried
    //! first and could not decide `rust_decimal`'s 96-bit division in useful
    //! time; FEAT-0857 records the measurements.
    //!
    //! Every call runs under `catch_unwind`, so a panic is reported with the
    //! input that caused it instead of aborting the walk anonymously.
    //!
    //! **Domains.** Prices, volumes and smoothed averages are non-negative.
    //! - grid: every mantissa `0..=255` at every scale `0..=4`, i.e. 1 280
    //!   values from `0` to `255` in steps down to `0.0001`, for pairs;
    //! - window grid: the same with mantissas `0..=63` (320 values), for the
    //!   well-formed `low <= close <= high` triples;
    //! - small: every whole number `-128..=127`, used for triples where the
    //!   grid would be too large and the sign is still worth covering;
    //! - extremes: the edges of `Decimal` itself — `MAX`, the smallest
    //!   positive value `1e-28`, and the magnitudes between.
    use super::*;
    use std::panic::{catch_unwind, AssertUnwindSafe};

    const MANTISSA_MAX: i64 = 255;
    const WINDOW_MANTISSA_MAX: i64 = 63;
    const SCALE_MAX: u32 = 4;
    /// `1e-24`: four orders of magnitude above two 28-digit roundings of a
    /// value <= 100.
    const ROUNDING_TOLERANCE: Decimal = Decimal::from_parts(1, 0, 0, false, 24);

    fn grid() -> Vec<Decimal> {
        (0..=SCALE_MAX)
            .flat_map(|scale| (0..=MANTISSA_MAX).map(move |m| Decimal::new(m, scale)))
            .collect()
    }

    fn window_grid() -> Vec<Decimal> {
        (0..=SCALE_MAX)
            .flat_map(|scale| (0..=WINDOW_MANTISSA_MAX).map(move |m| Decimal::new(m, scale)))
            .collect()
    }

    fn small() -> Vec<Decimal> {
        (i8::MIN..=i8::MAX).map(Decimal::from).collect()
    }

    fn extremes() -> Vec<Decimal> {
        vec![
            Decimal::ZERO,
            Decimal::new(1, 28),
            Decimal::new(5, 28),
            Decimal::new(1, 18),
            Decimal::new(1, 8),
            dec!(0.5),
            Decimal::ONE,
            dec!(100),
            dec!(65000.12345678),
            dec!(1e12),
            dec!(1e18),
            Decimal::MAX / dec!(1000),
            Decimal::MAX - Decimal::ONE,
            Decimal::MAX,
        ]
    }

    fn call(name: &str, inputs: &[Decimal], f: impl FnOnce() -> Decimal) -> Decimal {
        catch_unwind(AssertUnwindSafe(f))
            .unwrap_or_else(|_| panic!("{name} panicked on {inputs:?}"))
    }

    /// RSI / MFI: never panics, stays in `[0, 100]`, reads exactly 100 with
    /// nothing on the down side and exactly 0 with nothing on the up side.
    fn check_ratio(up: Decimal, down: Decimal) {
        let value = call("ratio_oscillator", &[up, down], || {
            ratio_oscillator(up, down)
        });
        assert!(
            (Decimal::ZERO..=dec!(100)).contains(&value),
            "ratio_oscillator({up}, {down}) = {value} is outside [0, 100]"
        );
        if down.is_zero() {
            assert_eq!(value, dec!(100), "ratio_oscillator({up}, 0) must read 100");
            return;
        }
        if up.is_zero() {
            assert_eq!(
                value,
                Decimal::ZERO,
                "ratio_oscillator(0, {down}) must read 0"
            );
        }
        // Exact, not approximate: `up >= down` makes the rounded ratio >= 1
        // (1 is representable and rounding is monotone), so `100 / denom` <= 50.
        // This is what pins the overflow branch to 100 rather than to 0.
        if up >= down {
            assert!(
                value >= dec!(50),
                "ratio_oscillator({up}, {down}) = {value} < 50"
            );
        }
        if up <= down {
            assert!(
                value <= dec!(50),
                "ratio_oscillator({up}, {down}) = {value} > 50"
            );
        }
    }

    /// %K and %R on one window: never panic; when `low <= close <= high`, %K
    /// lies in `[0, 100]` and %R in `[-100, 0]`, a flat window reads 50 and
    /// -50, and the window's own high and low read the ends of the scale.
    fn check_window(high: Decimal, low: Decimal, close: Decimal) {
        let inputs = [high, low, close];
        let k = call("stochastic_k", &inputs, || stochastic_k(high, low, close));
        let r = call("williams_r", &inputs, || williams_r(high, low, close));
        if !(low <= close && close <= high) {
            return;
        }
        assert!(
            (Decimal::ZERO..=dec!(100)).contains(&k),
            "stochastic_k({high}, {low}, {close}) = {k} is outside [0, 100]"
        );
        assert!(
            (dec!(-100)..=Decimal::ZERO).contains(&r),
            "williams_r({high}, {low}, {close}) = {r} is outside [-100, 0]"
        );
        // %K and %R read the same position from opposite ends: k - r = 100.
        // Each quotient is rounded once to 28 significant digits of a value
        // <= 100, so the two errors together stay far below the tolerance.
        let drift = (k - r - dec!(100)).abs();
        assert!(
            drift <= ROUNDING_TOLERANCE,
            "%K {k} and %R {r} disagree on {inputs:?}"
        );
        if high == low {
            assert_eq!((k, r), (dec!(50), dec!(-50)), "flat window {inputs:?}");
        } else if close == high {
            assert_eq!(
                (k, r),
                (dec!(100), Decimal::ZERO),
                "close at the high {inputs:?}"
            );
        } else if close == low {
            assert_eq!(
                (k, r),
                (Decimal::ZERO, dec!(-100)),
                "close at the low {inputs:?}"
            );
        }
    }

    #[test]
    fn ratio_oscillator_holds_on_every_grid_pair() {
        let values = grid();
        for &up in &values {
            for &down in &values {
                check_ratio(up, down);
            }
        }
    }

    #[test]
    fn ratio_oscillator_holds_on_every_extreme_pair() {
        let values = extremes();
        for &up in &values {
            for &down in &values {
                check_ratio(up, down);
            }
        }
    }

    #[test]
    fn stochastic_and_williams_hold_on_every_small_triple() {
        let values = small();
        for &high in &values {
            for &low in &values {
                for &close in &values {
                    check_window(high, low, close);
                }
            }
        }
    }

    #[test]
    fn stochastic_and_williams_hold_on_every_well_formed_window_grid_triple() {
        // The full grid would be 1 280^3 = 2.1e9 triples, so windows use
        // mantissas up to WINDOW_MANTISSA_MAX at every scale. Equal values in
        // different scales (`1`, `1.0`) are kept apart on purpose: they are
        // different representations and both reach the kernels.
        let values = window_grid();
        for &high in &values {
            for &low in values.iter().filter(|&&low| low <= high) {
                for &close in values.iter().filter(|&&c| low <= c && c <= high) {
                    check_window(high, low, close);
                }
            }
        }
    }

    #[test]
    fn stochastic_and_williams_hold_on_every_well_formed_extreme_triple() {
        // Ill-formed extreme windows are excluded: they overflow (BUG-0863,
        // pinned below). The small walk still proves ill-formed windows
        // panic-free at magnitudes where the quotient cannot overflow.
        let values = extremes();
        for &high in &values {
            for &low in values.iter().filter(|&&low| low <= high) {
                for &close in values.iter().filter(|&&c| low <= c && c <= high) {
                    check_window(high, low, close);
                }
            }
        }
    }

    // BUG-0863: a close outside its window's range — an unparseable high read
    // as 0 is enough — makes the quotient overflow `Decimal` and the kernel
    // panic, which tears down the WASM instance. These pins go red when the bug
    // is fixed; then delete them and drop the well-formed filter above.
    #[test]
    #[should_panic(expected = "overflowed")]
    fn bug_0863_stochastic_k_overflows_on_a_close_far_outside_its_window() {
        stochastic_k(Decimal::ZERO, Decimal::new(1, 28), dec!(0.5));
    }

    #[test]
    #[should_panic(expected = "overflowed")]
    fn bug_0863_williams_r_overflows_on_a_close_far_outside_its_window() {
        williams_r(Decimal::ZERO, Decimal::new(1, 28), dec!(0.5));
    }
}
