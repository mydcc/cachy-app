/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { z } from "zod";
import { StrictDecimal } from "./schemas";

/**
 * Zod-Schemas für API-Response-Validierung
 */

const StrictPositiveDecimal = StrictDecimal.refine((val) => val.gt(0), {
    message: "Value must be positive"
});

/**
 * Money boundary (BUG-0425): financial values crossing a schema stay strings.
 * Venues send both JSON numbers and numeric strings; a raw number carries at
 * most 0.5ulp of parse error (unavoidable), but passing it through as `number`
 * widens the gap at every later conversion. Normalizing to the shortest
 * round-trip string keeps downstream `new Decimal()` exact and makes any
 * future f64 arithmetic on outputs a type error. Timestamps and codes stay
 * plain unions — only money and precision-critical IDs go here.
 */
const MoneyLike = z.union([z.string(), z.number()]).transform((v) => String(v));

// Bitunix Ticker Schema
// Note: optional fields are also .nullable() because StrictDecimal rejects null/undefined.
// This lets Zod handle explicit null at the schema level before StrictDecimal runs,
// so an API returning `{"open": null}` doesn't fail the entire validation.
export const BitunixTickerSchema = z.object({
  symbol: z.string(),
  lastPrice: StrictPositiveDecimal,
  // BUG-0512: the venue sends markPrice on this endpoint
  // (docs/bitunix-api/04_market.md — Get Tickers). It used to be dropped
  // here, so the REST gap-bridge could never refresh the mark price and
  // every PnL kept pricing off a frozen WS value.
  markPrice: StrictDecimal.nullable().optional(),
  open: StrictDecimal.nullable().optional(),
  high: StrictDecimal.nullable().optional(),
  low: StrictDecimal.nullable().optional(),
  baseVol: StrictDecimal.nullable().optional(),
  quoteVol: StrictDecimal.nullable().optional(),
});

export const BitunixTickerResponseSchema = z.object({
  code: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  data: z.array(BitunixTickerSchema).optional(),
});

// Bitunix Funding Rate Schema (REST market/funding_rate/batch,
// market/get_funding_rate_history). The docs describe fundingRate as a
// fraction (e.g. "0.0005" = 0.05%), but live wire data confirms it is
// actually already a PERCENTAGE - same as the WS `price` channel's `fr`
// field. This schema parses the raw value as-is; normalization to a
// fraction happens in apiService.fetchBitunixFundingRates.
export const BitunixFundingRateSchema = z.object({
  symbol: z.string(),
  markPrice: StrictDecimal.nullable().optional(),
  lastPrice: StrictDecimal.nullable().optional(),
  indexPrice: StrictDecimal.nullable().optional(),
  fundingRate: StrictDecimal,
  nextFundingTime: z.union([z.number(), z.string()]),
  fundingInterval: z.union([z.number(), z.string()]).optional(),
  maxFundingRate: StrictDecimal.nullable().optional(),
  minFundingRate: StrictDecimal.nullable().optional(),
});

export const BitunixFundingRateBatchResponseSchema = z.object({
  code: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  data: z.array(BitunixFundingRateSchema).optional(),
});

export const BitunixFundingRateHistoryItemSchema = z.object({
  fundingRate: StrictDecimal,
  fundingTime: z.union([z.number(), z.string()]),
  markPrice: StrictDecimal.nullable().optional(),
});

export const BitunixFundingRateHistoryResponseSchema = z.object({
  code: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  data: z.array(BitunixFundingRateHistoryItemSchema).optional(),
});

// Bitunix Kline Schema
export const BitunixKlineSchema = z.object({
  open: StrictDecimal,
  high: StrictDecimal,
  low: StrictDecimal,
  close: StrictDecimal,
  vol: StrictDecimal.nullable().optional(),
  volume: StrictDecimal.nullable().optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
  time: z.union([z.number(), z.string()]).optional(),
  ts: z.union([z.number(), z.string()]).optional(),
});

// Bitunix Trading Pair Schema (market/trading_pairs) — precision, order-size
// limits, leverage range and symbol status. Read-only metadata used to
// validate/round order inputs client-side (no order placement yet).
export const BitunixTradingPairSchema = z.object({
  symbol: z.string(),
  base: z.string().optional(),
  quote: z.string().optional(),
  minTradeVolume: StrictDecimal.nullable().optional(),
  maxLimitOrderVolume: StrictDecimal.nullable().optional(),
  maxMarketOrderVolume: StrictDecimal.nullable().optional(),
  basePrecision: z.number().optional(),
  quotePrecision: z.number().optional(),
  // BUG-0433: leverage is a small integer (safe as f64 up to 2^53) and these
  // are UI range metadata, not money — deliberately numeric so the leverage
  // slider can do its range arithmetic without a Decimal round-trip.
  minLeverage: z.number().optional(),
  maxLeverage: z.number().optional(),
  defaultLeverage: z.number().optional(),
  priceProtectScope: StrictDecimal.nullable().optional(),
  symbolStatus: z.string().optional(),
  isApiSupported: z.boolean().optional(),
});

export const BitunixTradingPairResponseSchema = z.object({
  code: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  data: z.array(BitunixTradingPairSchema).optional(),
});

// Bitget V2 mix contracts (GET /api/v2/mix/market/contracts) — precision,
// order-size limits, leverage range and status per instrument (BUG-0501).
// V1 (`/api/mix/v1/...`) is decommissioned and answers 30032, so this is V2
// or nothing. All numerics arrive as strings; the mapping site converts, so
// one bad field cannot discard the whole row. V2 symbols carry no _UMCBL
// suffix ("BTCUSDT"); the client normalises to Cachy's venue key.
export const BitgetContractsSchema = z.object({
  symbol: z.string(),
  volumePlace: z.string().optional(),
  pricePlace: z.string().optional(),
  minTradeNum: z.string().optional(),
  maxOrderQty: z.string().optional(),
  maxMarketOrderQty: z.string().optional(),
  minLever: z.string().optional(),
  maxLever: z.string().optional(),
  symbolStatus: z.string().optional(),
});

export const BitgetContractsResponseSchema = z.object({
  code: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  data: z.array(BitgetContractsSchema).optional(),
});

// Bitunix Position Tier Schema (position/get_position_tiers) — maintenance
// margin per position-size bracket.
export const BitunixPositionTierSchema = z.object({
  symbol: z.string(),
  level: z.number(),
  startValue: StrictDecimal.nullable().optional(),
  endValue: StrictDecimal.nullable().optional(),
  // BUG-0433: integer tier metadata, deliberately numeric for the same reason
  // as the trading-pair leverage fields above.
  leverage: z.number().optional(),
  maintenanceMarginRate: StrictDecimal.nullable().optional(),
});

export const BitunixPositionTierResponseSchema = z.object({
  code: z.union([z.number(), z.string()]),
  msg: z.string().optional(),
  data: z.array(BitunixPositionTierSchema).optional(),
});

// Bitunix Leverage/Margin-Mode Schema (account/get_leverage_margin_mode).
// Our own proxy route already unwraps {code,msg,data} into a flat object
// (see routes/api/leverage-margin-mode), so this validates that flat shape,
// not the raw Bitunix envelope.
// `leverage` is coerced rather than required to arrive as a number: this
// schema is all-or-nothing, so one stringified field used to discard the
// whole read — `marginMode` included — and the chip then froze on its last
// value with only a logger line to show for it (BUG-0409, fragility #1).
// The lower bound is load-bearing, not decoration: `Number(null)` is `0`,
// so a bare coercion would validate a null leverage as `0x` instead of
// dropping the read. The venue's range starts at 1x, so nothing legitimate
// is lost; non-numeric strings still fail as NaN.
export const BitunixLeverageMarginModeSchema = z.object({
  symbol: z.string(),
  marginCoin: z.string(),
  leverage: z.coerce.number().min(1),
  marginMode: z.string(),
});

// Bitget Kline Schema
// Format: [timestamp, open, high, low, close, volume, ...]
// Can be string or number
export const BitgetKlineSchema = z.tuple([
  z.union([z.string(), z.number()]), // timestamp (never computed on, stays raw)
  MoneyLike, // open
  MoneyLike, // high
  MoneyLike, // low
  MoneyLike, // close
  MoneyLike, // volume
]).rest(z.unknown()); // Allow extra fields

// Position Schema (Bitunix & Generic)
export const PositionRawSchema = z.object({
    symbol: z.string(),
    // Allow flexibility in field names (Bitunix vs Bitget vs Others)
    // We map them to canonical fields later, but here we define what we expect from raw JSON
    side: z.string().optional(),
    positionSide: z.string().optional(),
    holdSide: z.string().optional(),

    // Amount fields
    qty: MoneyLike.optional(),
    size: MoneyLike.optional(),
    amount: MoneyLike.optional(),

    // Price fields
    avgOpenPrice: MoneyLike.optional(),
    entryPrice: MoneyLike.optional(),

    // PnL
    unrealizedPNL: MoneyLike.optional(),
    unrealizedPnl: MoneyLike.optional(),

    leverage: MoneyLike.optional(),
    marginMode: z.string().optional(),
    liquidationPrice: MoneyLike.optional(),
    liqPrice: MoneyLike.optional(),
    // Bitunix sends both on Get Pending Positions (docs/bitunix-api/05_position.md)
    // and the position WS channel. Without positionId/positionMode surviving
    // this schema, closePosition()/flashClosePosition() can't tell a
    // HEDGE-mode account from a ONE_WAY one, or which position to target —
    // see BUG-0062.
    positionId: MoneyLike.optional(),
    positionMode: z.string().optional(),
    // FEAT-0904: display only, read by `fundingFigure`; it must never reject
    // a position row.
    funding: z.unknown().optional()
}).refine(data => {
    // Hardening: A position must have at least one quantity field to be valid.
    // Otherwise it's likely a malformed response or an empty object from a weird API state.
    return (data.qty !== undefined || data.size !== undefined || data.amount !== undefined);
}, {
    message: "Position object missing quantity field (qty, size, or amount)",
    path: ["qty"]
});

// --- TP/SL Request Validation Schemas ---

// Common Headers
const BaseRequest = z.object({
    exchange: z.literal("bitunix"),
    apiKey: z.string().optional(),
    apiSecret: z.string().optional(),
});

// Base params for lists
const BaseTpSlParams = z.object({
    symbol: z.string().optional(),
}).passthrough();

// Specific params for Cancel
const CancelTpSlParams = z.object({
    orderId: MoneyLike,
    symbol: z.string(),
    planType: z.enum(["PROFIT", "LOSS"]).optional(),
});

const StopType = z.enum(["LAST_PRICE", "MARK_PRICE"]);
const PriceLike = MoneyLike;

/*
/**
 * Params for modifying an existing TP/SL order — **WIRE FORMAT** (BUG-0293).
 *
 * The venue reads `tpPrice`/`slPrice` (at least one required), each with its
 * own stop type, order type/price and quantity — the same per-leg fields
 * `place` uses, not a `planType` switch. `symbol` is not a parameter of this
 * endpoint either; it is identified by `orderId` alone. See `06_tp_sl.md`
 * §Modify TP/SL Order.
 *
 * This schema is used to validate wire bodies in signedRequest (the FEAT-0011
 * gate) and to verify the wire format before sending to the venue.
 */
const ModifyTpSlParams = z.object({
    orderId: MoneyLike,
    tpPrice: PriceLike.optional(),
    tpStopType: StopType.optional(),
    tpOrderType: z.enum(["LIMIT", "MARKET"]).optional(),
    tpOrderPrice: PriceLike.optional(),
    tpQty: PriceLike.optional(),
    slPrice: PriceLike.optional(),
    slStopType: StopType.optional(),
    slOrderType: z.enum(["LIMIT", "MARKET"]).optional(),
    slOrderPrice: PriceLike.optional(),
    slQty: PriceLike.optional(),
}).refine(
    (p) => p.tpPrice !== undefined || p.slPrice !== undefined,
    { message: "At least one of tpPrice or slPrice is required" },
).refine(
    // BUG-1003: the other half of the documented rule. A plan without a
    // quantity is position-wide and belongs to `modify-position`.
    (p) => p.tpQty !== undefined || p.slQty !== undefined,
    { message: "At least one of tpQty or slQty is required" },
);

/*
 * Params for creating TP/SL where none exists (FEAT-0070).
 *
 * Both endpoints require at least one of tpPrice/slPrice, and the partial one
 * additionally at least one of tpQty/slQty. Those rules are enforced here
 * rather than left to the venue: Bitunix answers a violation with a numeric
 * code and a terse message, which surfaces to the trader as a failed order
 * with no indication of which field was missing.
 */
const PositionTpSlParams = z.object({
    symbol: z.string(),
    positionId: z.string(),
    tpPrice: PriceLike.optional(),
    tpStopType: StopType.optional(),
    slPrice: PriceLike.optional(),
    slStopType: StopType.optional(),
}).refine(
    (p) => p.tpPrice !== undefined || p.slPrice !== undefined,
    { message: "At least one of tpPrice or slPrice is required" },
);

/*
 * Params for modifying a position-wide plan — the same documented shape the
 * create endpoint takes (`06_tp_sl.md` §Modify Position TP/SL Order). Used
 * when a leg is added to a plan that already carries the other one: the venue
 * allows a single position-wide plan per position, so the second `place_order`
 * of a two-leg plan would replace the first, not extend it (BUG-0687).
 */
const ModifyPositionTpSlParams = PositionTpSlParams;

const PlaceTpSlParams = z.object({
    symbol: z.string(),
    positionId: z.string(),
    tpPrice: PriceLike.optional(),
    tpStopType: StopType.optional(),
    tpOrderType: z.enum(["LIMIT", "MARKET"]).optional(),
    tpOrderPrice: PriceLike.optional(),
    tpQty: PriceLike.optional(),
    slPrice: PriceLike.optional(),
    slStopType: StopType.optional(),
    slOrderType: z.enum(["LIMIT", "MARKET"]).optional(),
    slOrderPrice: PriceLike.optional(),
    slQty: PriceLike.optional(),
}).refine(
    (p) => p.tpPrice !== undefined || p.slPrice !== undefined,
    { message: "At least one of tpPrice or slPrice is required" },
).refine(
    (p) => p.tpQty !== undefined || p.slQty !== undefined,
    { message: "At least one of tpQty or slQty is required" },
).refine(
    // A leg with a price but no quantity is the mistake this catches: the
    // venue would place it against whatever default it picks, which is not
    // what the trader dialled in.
    (p) => p.tpPrice === undefined || p.tpQty !== undefined,
    { message: "tpQty is required when tpPrice is given" },
).refine(
    (p) => p.slPrice === undefined || p.slQty !== undefined,
    { message: "slQty is required when slPrice is given" },
);

const PendingRequest = BaseRequest.extend({
    action: z.literal("pending"),
    params: BaseTpSlParams.optional()
});

const HistoryRequest = BaseRequest.extend({
    action: z.literal("history"),
    params: BaseTpSlParams.optional()
});

const CancelRequest = BaseRequest.extend({
    action: z.literal("cancel"),
    params: CancelTpSlParams
});

const ModifyRequest = BaseRequest.extend({
    action: z.literal("modify"),
    params: ModifyTpSlParams
});

const PlacePositionRequest = BaseRequest.extend({
    action: z.literal("place-position"),
    params: PositionTpSlParams
});

/*
 * BUG-0687 — the endpoint that adds a missing leg to the one position-wide
 * plan a position may carry. Distinct action from `place-position` on purpose:
 * the venue treats a second place as a replacement, and a caller that means
 * "add to the existing plan" must not be able to reach the replacing endpoint
 * by getting an action string wrong.
 */
const ModifyPositionRequest = BaseRequest.extend({
    action: z.literal("modify-position"),
    params: ModifyPositionTpSlParams
});

const PlaceRequest = BaseRequest.extend({
    action: z.literal("place"),
    params: PlaceTpSlParams
});

export const TpSlRequestSchema = z.discriminatedUnion("action", [
    PendingRequest,
    HistoryRequest,
    CancelRequest,
    ModifyRequest,
    PlacePositionRequest,
    ModifyPositionRequest,
    PlaceRequest
]);

/**
 * Validate response size to prevent memory issues
 * @param data Response data as string
 * @param maxSizeMB Maximum allowed size in MB
 * @returns true if size is acceptable
 */
export function validateResponseSize(
  data: string,
  maxSizeMB: number = 10,
): boolean {
  const sizeBytes = new Blob([data]).size;
  const sizeMB = sizeBytes / (1024 * 1024);

  if (sizeMB > maxSizeMB) {
    console.error(
      `[API] Response too large: ${sizeMB.toFixed(2)}MB (max: ${maxSizeMB}MB)`,
    );
    return false;
  }

  return true;
}

/**
 * Sanitize error message for logging (remove sensitive data, limit length)
 * @param message Error message
 * @param maxLength Maximum length
 * @returns Sanitized message
 */
export function sanitizeErrorMessage(
  message: string,
  maxLength: number = 100,
): string {
  // Enhanced sanitization to handle JSON, mixed quotes, and various separators
  // Matches: key="value", "key": "value", key: value, etc.

  // `\s*` inside the name as well as after it: an exchange answers a bad key
  // with "Invalid API Key: <the key>", and the space is what let the value
  // through unmasked.
  const keys = "api\\s*[_-]?\\s*key|secret|token|password|passphrase";
  // Regex explanation:
  // 1. (["']?) : Group 1 (q1) - Optional quote for key
  // 2. (${keys}) : Group 2 (key) - Sensitive key name
  // \1 : Backreference to q1
  // \s*([=:])\s* : Group 3 (sep) - Separator
  // 3. (["']?) : Group 4 (q2) - Optional quote for value
  // 4. ([^"'\s,}&]+) : Group 5 (val) - Value content (no quotes, spaces, comma, }, &)
  // \4 : Backreference to q2
  const regex = new RegExp(
    `(["']?)(${keys})\\1(\\s*[=:]\\s*)(["']?)([^"'\\s,}&]+)\\4`,
    "gi"
  );

  let sanitized = message.replace(regex, (match, q1, key, sep, q2) => {
    // Preserve the key, separator and quotes, but mask the value
    return `${q1}${key}${q1}${sep}${q2}***${q2}`;
  });

  // Limit length
  if (maxLength > 0 && sanitized.length > maxLength) {
    sanitized = sanitized.slice(0, maxLength) + "...";
  }

  return sanitized;
}
