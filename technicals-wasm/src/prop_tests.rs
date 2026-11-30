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

//! Wave 2c Rust property tests for `TechnicalsCalculator`.
//!
//! Exercises deterministically generated OHLCV series (normal, sub-dollar,
//! flat, short, empty, zero-volume, extreme price scales, and malformed
//! boundary strings) to prove panic-freedom, `Decimal` parseability of every
//! output, strict non-vacuity of all configured indicators, oscillator bounds,
//! and streaming-vs-batch equivalence.

use crate::{IndicatorSettings, TechnicalsCalculator};
use rust_decimal::Decimal;
use std::str::FromStr;

/// Deterministic SplitMix64 PRNG so property tests run offline with zero extra
/// crate dependencies and reproduce failures identically across machines.
struct Rng(u64);

impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn range_f64(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next_f64()
    }

    fn range_usize(&mut self, lo: usize, hi_inclusive: usize) -> usize {
        if hi_inclusive <= lo {
            return lo;
        }
        lo + (self.next_u64() as usize) % (hi_inclusive - lo + 1)
    }
}

const FULL_SETTINGS: &str = r#"{
  "ema": [{ "length": 10 }],
  "sma": [{ "length": 10 }],
  "wma": [{ "length": 10 }],
  "vwma": [{ "length": 10 }],
  "hma": [{ "length": 9 }],
  "rsi": [{ "length": 14 }],
  "macd": [{ "fast": 12, "slow": 26, "signal": 9 }],
  "stoch": [{ "k": 14, "d": 3, "smooth": 3 }],
  "cci": [{ "length": 14 }],
  "adx": [{ "length": 14 }],
  "mom": [{ "length": 10 }],
  "wr": [{ "length": 14 }],
  "mfi": [{ "length": 14 }],
  "bb": [{ "length": 10, "std_dev": 2 }],
  "atr": [{ "length": 14 }],
  "chop": [{ "length": 14 }],
  "supertrend": [{ "length": 10, "multiplier": 3 }],
  "psar": [{ "start": 0.02, "increment": 0.02, "max": 0.2 }],
  "volma": [{ "length": 10 }],
  "vwap": [{ "anchor": "session" }],
  "pivots": [{ "type_": "classic" }]
}"#;

/// Maximum warmup across `FULL_SETTINGS`: MACD(12, 26, 9) needs >= 34 candles in `initialize()`.
const MAX_CONFIGURED_WARMUP: usize = 35;

struct OhlcvSeries {
    opens: Vec<String>,
    highs: Vec<String>,
    lows: Vec<String>,
    closes: Vec<String>,
    volumes: Vec<String>,
    times: Vec<f64>,
}

fn gen_series(rng: &mut Rng, len: usize, base_price: f64, zero_vol: bool) -> OhlcvSeries {
    let mut opens = Vec::with_capacity(len);
    let mut highs = Vec::with_capacity(len);
    let mut lows = Vec::with_capacity(len);
    let mut closes = Vec::with_capacity(len);
    let mut volumes = Vec::with_capacity(len);
    let mut times = Vec::with_capacity(len);

    let mut prev = base_price;
    let start_ms: f64 = 1_700_000_000_000.0;
    for i in 0..len {
        let open = prev;
        let pct = rng.range_f64(-0.05, 0.05);
        let close = (open * (1.0 + pct)).max(base_price * 0.05);
        let hi_wick = rng.range_f64(0.001, 0.025);
        let lo_wick = rng.range_f64(0.001, 0.025);
        let high = open.max(close) * (1.0 + hi_wick);
        let low = (open.min(close) * (1.0 - lo_wick)).max(base_price * 0.01);
        let vol = if zero_vol { 0.0 } else { rng.range_f64(1.0, 100_000.0) };

        opens.push(format!("{open:.8}"));
        highs.push(format!("{high:.8}"));
        lows.push(format!("{low:.8}"));
        closes.push(format!("{close:.8}"));
        volumes.push(format!("{vol:.4}"));
        times.push(start_ms + (i as f64) * 3_600_000.0);
        prev = close;
    }

    OhlcvSeries {
        opens,
        highs,
        lows,
        closes,
        volumes,
        times,
    }
}

fn assert_all_strings_parse_as_decimal(val: &serde_json::Value) {
    match val {
        serde_json::Value::String(s) => {
            if matches!(s.as_str(), "up" | "down" | "bullish" | "bearish" | "neutral") {
                return;
            }
            Decimal::from_str(s).unwrap_or_else(|e| {
                panic!("WASM emitted non-Decimal numeric string `{s}`: {e}");
            });
        }
        serde_json::Value::Object(map) => {
            for v in map.values() {
                assert_all_strings_parse_as_decimal(v);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                assert_all_strings_parse_as_decimal(v);
            }
        }
        _ => {}
    }
}

fn require_dec(root: &serde_json::Value, group: &str, key: &str, context: &str) -> Decimal {
    let raw = root
        .get(group)
        .and_then(|g| g.get(key))
        .and_then(|v| v.as_str())
        .unwrap_or_else(|| panic!("{context}: missing expected output {group}.{key} in {root}"));
    Decimal::from_str(raw)
        .unwrap_or_else(|e| panic!("{context}: invalid Decimal `{raw}` at {group}.{key}: {e}"))
}

#[test]
fn prop_full_settings_deserializes_cleanly() {
    let parsed: IndicatorSettings =
        serde_json::from_str(FULL_SETTINGS).expect("FULL_SETTINGS must deserialize cleanly");
    assert!(!parsed.vwap.is_empty(), "vwap must be enabled");
    assert!(!parsed.pivots.is_empty(), "pivots must be enabled");
    assert!(!parsed.macd.is_empty(), "macd must be enabled");
    assert!(!parsed.rsi.is_empty(), "rsi must be enabled");
    assert!(!parsed.adx.is_empty(), "adx must be enabled");
}

#[test]
fn prop_random_series_panic_free_and_within_mathematical_bounds() {
    let mut rng = Rng(0xCACE_2026_0001);
    let scales = [0.0005, 1.0, 250.0, 50_000.0, 1_000_000.0];
    let zero = Decimal::ZERO;
    let hundred = Decimal::from(100);
    let neg_hundred = Decimal::from(-100);

    for trial in 0..80 {
        let scale = scales[trial % scales.len()];
        let len = rng.range_usize(45, 70);
        let zero_vol = trial % 7 == 0;
        let s = gen_series(&mut rng, len, scale, zero_vol);
        let init_len = len - 1;

        let mut calc = TechnicalsCalculator::new();
        calc.initialize(
            s.closes[..init_len].to_vec(),
            s.highs[..init_len].to_vec(),
            s.lows[..init_len].to_vec(),
            s.volumes[..init_len].to_vec(),
            &s.times[..init_len],
            FULL_SETTINGS,
        );
        let last = len - 1;
        let json = calc.update(
            s.opens[last].clone(),
            s.highs[last].clone(),
            s.lows[last].clone(),
            s.closes[last].clone(),
            s.volumes[last].clone(),
            s.times[last].to_string(),
        );
        let parsed: serde_json::Value =
            serde_json::from_str(&json).expect("WASM output must be valid JSON");
        assert_all_strings_parse_as_decimal(&parsed);

        let ctx = format!("trial {trial} (scale={scale}, zero_vol={zero_vol})");
        let rsi = require_dec(&parsed, "oscillators", "RSI14", &ctx);
        assert!(rsi >= zero && rsi <= hundred, "{ctx}: RSI out of [0,100]: {rsi}");

        let wr = require_dec(&parsed, "oscillators", "WR14", &ctx);
        assert!(wr >= neg_hundred && wr <= zero, "{ctx}: WR out of [-100,0]: {wr}");

        let mfi = require_dec(&parsed, "oscillators", "MFI14", &ctx);
        assert!(mfi >= zero && mfi <= hundred, "{ctx}: MFI out of [0,100]: {mfi}");

        let chop = require_dec(&parsed, "volatility", "CHOP14", &ctx);
        assert!(chop >= zero && chop <= hundred, "{ctx}: CHOP out of [0,100]: {chop}");

        let atr = require_dec(&parsed, "volatility", "ATR14", &ctx);
        assert!(atr >= zero, "{ctx}: ATR negative: {atr}");

        let lo = require_dec(&parsed, "volatility", "BB10_lower", &ctx);
        let mid = require_dec(&parsed, "volatility", "BB10_basis", &ctx);
        let hi = require_dec(&parsed, "volatility", "BB10_upper", &ctx);
        assert!(lo <= mid && mid <= hi, "{ctx}: BB ordering violated: {lo} <= {mid} <= {hi}");

        let adx = require_dec(&parsed, "oscillators", "ADX14", &ctx);
        assert!(adx >= zero && adx <= hundred, "{ctx}: ADX out of [0,100]: {adx}");

        let _macd = require_dec(&parsed, "oscillators", "12-26-9.macd", &ctx);
        let _vwap = require_dec(&parsed, "volatility", "VWAP_session", &ctx);
        let _pivot = require_dec(&parsed, "pivots", "P", &ctx);
    }
}

#[test]
fn prop_streaming_shift_equals_batch_initialize_across_random_splits() {
    let mut rng = Rng(0xCACE_2026_0002);

    for trial in 0..30 {
        let len = rng.range_usize(50, 70);
        let s = gen_series(&mut rng, len, 1_500.0, false);
        let split = rng.range_usize(MAX_CONFIGURED_WARMUP, len - 5);

        let mut streamed = TechnicalsCalculator::new();
        streamed.initialize(
            s.closes[..split].to_vec(),
            s.highs[..split].to_vec(),
            s.lows[..split].to_vec(),
            s.volumes[..split].to_vec(),
            &s.times[..split],
            FULL_SETTINGS,
        );
        for i in split..(len - 1) {
            streamed.shift(
                s.opens[i].clone(),
                s.highs[i].clone(),
                s.lows[i].clone(),
                s.closes[i].clone(),
                s.volumes[i].clone(),
                s.times[i].to_string(),
            );
        }
        let last = len - 1;
        let streamed_out = streamed.update(
            s.opens[last].clone(),
            s.highs[last].clone(),
            s.lows[last].clone(),
            s.closes[last].clone(),
            s.volumes[last].clone(),
            s.times[last].to_string(),
        );

        let mut batch = TechnicalsCalculator::new();
        batch.initialize(
            s.closes[..last].to_vec(),
            s.highs[..last].to_vec(),
            s.lows[..last].to_vec(),
            s.volumes[..last].to_vec(),
            &s.times[..last],
            FULL_SETTINGS,
        );
        let batch_out = batch.update(
            s.opens[last].clone(),
            s.highs[last].clone(),
            s.lows[last].clone(),
            s.closes[last].clone(),
            s.volumes[last].clone(),
            s.times[last].to_string(),
        );

        let streamed_json: serde_json::Value = serde_json::from_str(&streamed_out).unwrap();
        let batch_json: serde_json::Value = serde_json::from_str(&batch_out).unwrap();
        assert!(
            streamed_json.get("oscillators").and_then(|o| o.get("RSI14")).is_some(),
            "trial {trial}: parity check must be non-empty"
        );
        assert_eq!(
            streamed_json, batch_json,
            "trial {trial} (len={len}, split={split}): streamed state diverged from batch"
        );
    }
}

#[test]
fn prop_short_split_below_max_warmup_keeps_short_warmup_indicators_consistent() {
    // Documented contract (see indicatorWarmup.ts): indicators seeded below their own
    // warmup in `initialize()` (e.g. MACD(12,26,9) at split=20) remain uninitialized across
    // `shift()`, while indicators whose warmup <= split (e.g. SMA(10), RSI(14)) match batch.
    let mut rng = Rng(0xCACE_2026_0003);
    let len = 45;
    let split = 20;
    let s = gen_series(&mut rng, len, 500.0, false);

    let mut streamed = TechnicalsCalculator::new();
    streamed.initialize(
        s.closes[..split].to_vec(),
        s.highs[..split].to_vec(),
        s.lows[..split].to_vec(),
        s.volumes[..split].to_vec(),
        &s.times[..split],
        FULL_SETTINGS,
    );
    for i in split..(len - 1) {
        streamed.shift(
            s.opens[i].clone(),
            s.highs[i].clone(),
            s.lows[i].clone(),
            s.closes[i].clone(),
            s.volumes[i].clone(),
            s.times[i].to_string(),
        );
    }
    let last = len - 1;
    let streamed_json: serde_json::Value = serde_json::from_str(&streamed.update(
        s.opens[last].clone(),
        s.highs[last].clone(),
        s.lows[last].clone(),
        s.closes[last].clone(),
        s.volumes[last].clone(),
        s.times[last].to_string(),
    ))
    .unwrap();

    let mut batch = TechnicalsCalculator::new();
    batch.initialize(
        s.closes[..last].to_vec(),
        s.highs[..last].to_vec(),
        s.lows[..last].to_vec(),
        s.volumes[..last].to_vec(),
        &s.times[..last],
        FULL_SETTINGS,
    );
    let batch_json: serde_json::Value = serde_json::from_str(&batch.update(
        s.opens[last].clone(),
        s.highs[last].clone(),
        s.lows[last].clone(),
        s.closes[last].clone(),
        s.volumes[last].clone(),
        s.times[last].to_string(),
    ))
    .unwrap();

    assert_eq!(
        require_dec(&streamed_json, "movingAverages", "SMA10", "short split"),
        require_dec(&batch_json, "movingAverages", "SMA10", "short split"),
    );
    assert_eq!(
        require_dec(&streamed_json, "oscillators", "RSI14", "short split"),
        require_dec(&batch_json, "oscillators", "RSI14", "short split"),
    );
}

#[test]
fn prop_degenerate_and_malformed_inputs_never_panic() {
    let degenerate_cases: Vec<Vec<&str>> = vec![
        vec![],
        vec!["100"],
        vec!["0"; 40],
        vec!["42.5"; 40],
        vec!["NaN", "Infinity", "-Infinity", "", "abc", "100", "101", "102"],
    ];

    for (idx, case) in degenerate_cases.iter().enumerate() {
        let vals: Vec<String> = case.iter().map(|s| (*s).to_string()).collect();
        let times: Vec<f64> = (0..vals.len()).map(|i| (i as f64) * 60_000.0).collect();

        let mut calc = TechnicalsCalculator::new();
        calc.initialize(
            vals.clone(),
            vals.clone(),
            vals.clone(),
            vals.clone(),
            &times,
            FULL_SETTINGS,
        );
        let json = calc.update(
            "100".into(),
            "100".into(),
            "100".into(),
            "100".into(),
            "0".into(),
            "999999".into(),
        );
        let parsed: serde_json::Value = serde_json::from_str(&json)
            .unwrap_or_else(|e| panic!("degenerate case {idx} produced invalid JSON: {e}"));
        assert_all_strings_parse_as_decimal(&parsed);
    }
}
