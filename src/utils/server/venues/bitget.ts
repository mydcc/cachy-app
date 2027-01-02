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

import type { NormalizedOrder, NormalizedPosition } from "../../../types/exchange";
import type { OrderRequestPayload } from "../../../types/orderSchemas";
import { formatApiNum } from "../../utils";
import { normalizeBitgetOrderStatus } from "../../exchange/bitgetOrderStatus";
import { safeJsonParse } from "../../safeJson";

import { bitgetCallHeaders, type PresignedEnvelope } from "../presignedEnvelope";
import {
  fetchWithTimeout,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
} from "../fetchWithTimeout";
import { ORDER_ERRORS, type ExchangeError } from "../../exchange/orderErrors";
import { bitgetUpstreamPath } from "../../exchange/restSigningPlan";
import type {
  ExchangeAccountData,
  KlineQuery,
  TickersQuery,
  VenueKline,
  VenueModule,
} from "./types";

// Raw fields read off Bitget's UTA order endpoints (`/api/v3/trade/*`).
// Both list endpoints answer `data: {list, cursor}` with the same order shape
// — verified live 2026-10-03 (`docs/bitget-api/14_uta_v3.md`), full field list
// transcribed from the vendor's documented samples. The two differ in which
// fields are populated, not in which exist: `cumExecQty` is "0" on a live
// order, `avgPrice` is "0" until the first fill.
//
// `filledQty` appears here in no generation — BUG-0589/BUG-0590. The aggregate
// fill is `cumExecQty`, one execution is `execQty` on `/fills` (not read here).
interface BitgetRawOrder {
  orderId?: string;
  clientOid?: string;
  symbol?: string;
  orderType?: string;
  side?: string;
  price?: string | number;
  qty?: string | number;
  cumExecQty?: string | number;
  cumExecValue?: string | number;
  avgPrice?: string | number;
  orderStatus?: string;
  posSide?: string;
  holdMode?: string;
  marginMode?: string;
  feeDetail?: Array<{ feeCoin?: string; fee?: string | number }>;
  createdTime?: string | number;
  updatedTime?: string | number;
}

// Raw fields read off Bitget's UTA position endpoint
// (`/api/v3/position/current-position`). Verified live 2026-10-03; full field
// list from the vendor's documented sample. `data` is `{list}` with no cursor,
// and `list` is `null` — not `[]` — when the account holds no position.
interface BitgetRawPosition {
  symbol?: string;
  marginCoin?: string;
  holdMode?: string;
  posSide?: string;
  marginMode?: string;
  total?: string | number;
  available?: string | number;
  frozen?: string | number;
  leverage?: string | number;
  avgPrice?: string | number;
  markPrice?: string | number;
  liquidationPrice?: string | number;
  unrealisedPnl?: string | number;
  createdTime?: string | number;
  updatedTime?: string | number;
}

// Raw fields read off Bitget's UTA account endpoint (`/api/v3/account/assets`).
// Verified live 2026-10-03. `data` is a bare object, not a list. There is no
// position mode on this endpoint — `holdMode` arrives per position and per
// order instead, so the mode reaches the store through the positions lane.
interface BitgetRawAccount {
  accountEquity?: string | number;
  effEquity?: string | number;
  usdtEquity?: string | number;
  unrealisedPnl?: string | number;
  mmr?: string | number;
  imr?: string | number;
  assets?: Array<{
    coin?: string;
    equity?: string | number;
    balance?: string | number;
    available?: string | number;
    locked?: string | number;
  }>;
}

// --- Bitget Helpers ---

/**
 * The status Cachy answers with when the venue refuses. Chosen in
 * `apiResponse.ts` too, and asserted in both test files — a refusal must never
 * arrive as a 200 or as an internal fault.
 */
const VENUE_REJECTED_STATUS = 502;

/**
 * Throws the error Bitget actually described, or returns when the call succeeded.
 *
 * Bitget pairs a business failure with a non-2xx status: `30032` (V1
 * decommissioned), `40085` (UTA account calling a Classic path), `400172`
 * (parameter verification), `40009` (bad signature) all arrive as HTTP 400 or
 * 400. So a check that tests `response.ok` before reading the envelope discards
 * the only diagnostic the venue offers, and the caller is left with a generic
 * string — which is what turned a decommissioned endpoint into an opaque HTTP
 * 500 on the client. `fetchBitgetKlines` already reads the envelope first for
 * exactly this reason; this lifts that ordering to every signed call.
 *
 * The status check stays as the fallback for an upstream that answers with no
 * readable envelope at all, so a truncated or non-JSON body still fails loudly
 * instead of parsing to `undefined`.
 */
function assertBitgetOk(response: Response, text: string): void {
  const envelope = parseBitgetEnvelope(text);
  const venueCode = envelope?.code;
  const venueMessage = envelope?.msg ?? "";

  if (venueCode !== undefined && venueCode !== "00000") {
    throw bitgetVenueError(venueCode, venueMessage, response.status);
  }
  if (!response.ok) {
    throw bitgetVenueError(String(response.status), text.slice(0, 200), response.status);
  }
}

/**
 * Builds an error that carries the venue's code, message and HTTP status as
 * fields rather than only inside its string.
 *
 * `venueCode` is what `assertBitgetOk` found in the envelope; `fallbackCode` is
 * for the no-envelope case, where the HTTP status is all there is. The status
 * rides along so the API layer can answer 502 instead of a blanket 500.
 */
function bitgetVenueError(
  venueCode: string,
  venueMessage: string,
  httpStatus: number,
): ExchangeError {
  const detail = venueMessage ? `${venueCode} ${venueMessage}` : venueCode;
  const error = new Error(
    `Bitget Error: ${detail}`,
  ) as ExchangeError;
  error.venueCode = venueCode;
  error.venueMessage = venueMessage;
  error.venueHttpStatus = httpStatus;
  // What our own client is told, which is not what Bitget answered. Relaying
  // Bitget's status would hand a browser a 400 for a request Cachy got wrong
  // at the exchange, or — because Bitget also reports business errors on a
  // 200 — a 200 carrying an error body. 502 says "the exchange refused", in
  // every case, and the venue's own status stays available for diagnosis.
  error.status = VENUE_REJECTED_STATUS;
  return error;
}

/**
 * Appends the hedge-mode hint to a Bitget error whose message mentions mode,
 * position or side — the vendor never names the cause. Applied only on the
 * order-placement path, where a refusal costs the user a trade; the read paths
 * would only produce a misleading suggestion.
 */
function withHedgeModeHint(e: unknown): unknown {
  const error = e as ExchangeError;
  const message = error?.venueMessage?.toLowerCase() ?? "";
  if (!message) return e;
  if (!/mode|position|side/.test(message)) return e;
  error.message = `${error.message} (Possible cause: Mismatch between App (Hedge Mode) and Exchange settings. Check One-Way vs Hedge Mode)`;
  return error;
}

/**
 * Ensures unwrapped Bitget mutation results always serialize as a plain JSON
 * object (`{ ... }`) so the client's fail-closed `parseVenueResponseEnvelope`
 * never misclassifies an empty/primitive `res.data` on a confirmed HTTP 200
 * write as `OrderStatusUnknownError` (FEAT-0988).
 */
function ensurePlainObjectResult(value: unknown): Record<string, unknown> {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return { success: true };
}

/**
 * Posts an already-built body.
 *
 * The body arrives as a string from `buildVenueBody` and the signer takes it
 * verbatim, so the client and the server cannot disagree about the bytes that
 * were signed (FEAT-0405 AC4).
 */
async function placeBitgetOrder(
    envelope: PresignedEnvelope,
    venueBody: string,
): Promise<unknown> {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/orders", "place-order");

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitgetCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    try {
        assertBitgetOk(response, text);
    } catch (e) {
        // The hedge/one-way mismatch is the most common reason an otherwise
        // correct Bitget order is refused, and it is invisible in the vendor's
        // message. This is the money path, so it keeps the hint.
        throw withHedgeModeHint(e);
    }

    const res = safeJsonParse(text);

    return ensurePlainObjectResult(res?.data);
}

async function fetchBitgetPendingOrders(
    envelope: PresignedEnvelope,
): Promise<NormalizedOrder[]> {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/orders", "pending");
    // `category: USDT-FUTURES` is one of the parameters the client signed,
    // so it arrives in the envelope rather than being rebuilt here.
    const url = envelope.query
        ? `${baseUrl}${path}?${envelope.query}`
        : `${baseUrl}${path}`;

    const response = await fetchWithTimeout(url, {
        method: "GET",
        headers: bitgetCallHeaders(envelope),
    });

    const text = await response.text();
    assertBitgetOk(response, text);
    const res = safeJsonParse(text);

    // UTA answers `data: {list, cursor}` — and `list` is `null`, not `[]`,
    // on some endpoints when there is nothing to list. Either way there is
    // nothing to map, and reaching for `.map` on it would throw.
    const orders = res?.data?.list ?? [];
    return orders.map((o: BitgetRawOrder) => ({
        id: o.orderId,
        orderId: o.orderId,
        clientId: o.clientOid,
        symbol: o.symbol,
        type: o.orderType,
        side: o.side,
        price: formatApiNum(o.price) || "0",
        amount: formatApiNum(o.qty) || "0",
        filled: formatApiNum(o.cumExecQty) || "0",
        avgPrice: formatApiNum(o.avgPrice) || "0",
        // The store's vocabulary, as the WS path writes it (BUG-0860).
        status: normalizeBitgetOrderStatus(o.orderStatus) ?? "",
        time: Number(o.createdTime) || 0,
        fee: formatApiNum(o.feeDetail?.[0]?.fee) || "0",
        // UTA order endpoints carry no per-order realised PnL (fills carry
        // `execPnl` per execution, which is not read here). Required field,
        // so "0" explicitly rather than omitted.
        realizedPNL: "0",
    }));
}

async function fetchBitgetHistoryOrders(
    envelope: PresignedEnvelope,
    payload: Extract<OrderRequestPayload, { type: "history" }>,
): Promise<NormalizedOrder[]> {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/orders", "history");
    // The query is the client's, built through `buildOrdersHistoryQueryParams`
    // on both sides. That is also where the endpoint's "last seven days"
    // default now lives: a default computed here would be dated from *this*
    // process's clock and would never equal the one the client signed.
    const url = envelope.query
        ? `${baseUrl}${path}?${envelope.query}`
        : `${baseUrl}${path}`;

    const response = await fetchWithTimeout(url, {
        headers: bitgetCallHeaders(envelope),
    });

    const text = await response.text();
    assertBitgetOk(response, text);
    const res = safeJsonParse(text);

    const orders = res?.data?.list ?? [];
    let mapped: NormalizedOrder[] = orders.map((o: BitgetRawOrder) => ({
        id: o.orderId,
        orderId: o.orderId,
        clientId: o.clientOid,
        symbol: o.symbol,
        type: o.orderType,
        side: o.side,
        price: formatApiNum(o.price) || "0",
        amount: formatApiNum(o.qty) ?? "",
        // BUG-1063 - "" when not read, as on Bitunix.
        filled: formatApiNum(o.cumExecQty) ?? "",
        avgPrice: formatApiNum(o.avgPrice) || "0",
        // The store's vocabulary, as the WS path writes it (BUG-0860).
        status: normalizeBitgetOrderStatus(o.orderStatus) ?? "",
        time: Number(o.createdTime) || 0,
        // A live order has no fills yet, so no fee exists to read — the
        // documented unfilled-orders sample carries no fee field at all.
        // `feeDetail` is read where the venue sends it (history) and degrades
        // to "0" here.
        fee: formatApiNum(o.feeDetail?.[0]?.fee) || "0",
        // As above: no per-order realised PnL on UTA order endpoints.
        realizedPNL: "0",
    }));

    const { startTime, endTime } = payload;
    if (startTime !== undefined && !isNaN(startTime)) {
        mapped = mapped.filter((o) => (o.time ?? 0) >= startTime);
    }
    if (endTime !== undefined && !isNaN(endTime)) {
        mapped = mapped.filter((o) => (o.time ?? 0) <= endTime);
    }

    return mapped;
}

async function cancelBitgetOrder(
    envelope: PresignedEnvelope,
    venueBody: string,
) {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/orders", "cancel-order");

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitgetCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitgetOk(response, text);

    const res = safeJsonParse(text);

    return ensurePlainObjectResult(res?.data);
}

/**
 * Cancels every resting order of one symbol after a flash close (BUG-1118).
 * The venue answers per order (`{orderId, clientOid, code, msg}`), and a
 * `00000` envelope can still carry a failed leg — so a failed leg is a
 * failure here, not a success the caller reads past. Documented, unverified
 * live (`docs/bitget-api/15_uta_writes.md`); the builder refuses a missing
 * symbol, so this never widens to the whole category from Cachy.
 */
async function cancelBitgetAllOrders(
    envelope: PresignedEnvelope,
    venueBody: string,
) {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/orders", "cancel-all");

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitgetCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitgetOk(response, text);

    const res = safeJsonParse(text);
    const legs = Array.isArray(res?.data) ? res.data : null;
    const failed = legs?.find(
        (leg: unknown) =>
            leg !== null &&
            typeof leg === "object" &&
            "code" in leg &&
            String(leg.code) !== "00000",
    ) as { code?: unknown; msg?: unknown } | undefined;
    if (failed) {
        throw bitgetVenueError(
            String(failed.code),
            typeof failed.msg === "string" ? failed.msg : "",
            response.status,
        );
    }

    return ensurePlainObjectResult(res?.data);
}

// --- Account ---

/**
 * The path Bitget is asked on, read from the same table the browser signs
 * against (`BITGET_UPSTREAM_PATHS` and, on `/api/orders`, `BITGET_ORDER_PATHS`
 * in `restSigningPlan`). `action` is what selects a row on the latter.
 *
 * Bitget's prehash covers the request path, so a literal here and a literal in
 * the signer is a divergence whose only symptom is a venue rejection in the
 * middle of a trade. Thrown rather than defaulted when the table has no entry:
 * a call sent to Cachy's own path carries a signature Bitget cannot verify.
 */
function bitgetPath(cachyPath: string, action?: string): string {
    const path = bitgetUpstreamPath(cachyPath, action);
    if (path === null) throw new Error(ORDER_ERRORS.VALIDATION_ERROR);
    return path;
}

async function fetchBitgetAccount(
    envelope: PresignedEnvelope,
): Promise<ExchangeAccountData> {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/account");
    const url = envelope.query
        ? `${baseUrl}${path}?${envelope.query}`
        : `${baseUrl}${path}`;

    const response = await fetchWithTimeout(url, {
        headers: bitgetCallHeaders(envelope)
    });

    const text = await response.text();
    assertBitgetOk(response, text);
    const res = safeJsonParse(text);

    const data = (res?.data ?? null) as BitgetRawAccount | null;
    if (!data) throw new Error("No account data found");

    return {
        // `effEquity` is documented as the net value available for margin —
        // that is what "available" means here. `accountEquity` is the total
        // including unrealised PnL, which is what the balance lane shows.
        available: formatApiNum(data.effEquity),
        // `imr` is the account's initial margin *requirement*. The pre-UTA field
        // was locked funds — a different quantity with the same label: locked
        // is what the venue holds, requirement is what it demands. On an
        // unleveraged empty account both are "0" and the difference is
        // invisible; on a leveraged one the "Margin" display reads the
        // requirement, not the lockup. Closest available, labelled here so
        // the next reader does not mistake it for identical.
        margin: formatApiNum(data.imr),
        totalUnrealizedPnL: formatApiNum(data.unrealisedPnl),
        // UTA is multi-asset: there is no single margin coin at account level,
        // and no single frozen total either — `locked` exists per coin in
        // `assets`, and summing across coins would be a meaningless number.
        // Positions carry their own `marginCoin`.
        equity: formatApiNum(data.accountEquity),
    };
}

// --- Balance ---

async function fetchBitgetBalance(
  envelope: PresignedEnvelope,
): Promise<string> {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/balance");
    const url = envelope.query
        ? `${baseUrl}${path}?${envelope.query}`
        : `${baseUrl}${path}`;

    const response = await fetchWithTimeout(url, {
        headers: bitgetCallHeaders(envelope)
    });

    const text = await response.text();
    assertBitgetOk(response, text);
    const res = safeJsonParse(text);

    const data = (res?.data ?? null) as BitgetRawAccount | null;
    if (!data) return "0";

    // Return equity (total balance including unrealized PnL) or marginBalance (wallet balance + unrealized PnL)?
    // Usually equity is what users want to see as "Total Balance".
    return formatApiNum(data.accountEquity) || "0";
}

// --- Klines ---

// [timestamp, open, high, low, close, volume, quoteVol]
type BitgetCandleTuple = [string | number, string | number, string | number, string | number, string | number, string | number, (string | number)?];

/**
 * V2 market endpoints and the USDT-M product name.
 *
 * BUG-0576 — Bitget decommissioned the `/api/mix/v1/…` generation and answers
 * `30032 "The V1 API has been decommissioned"` before it looks at anything
 * else, which took out tickers and every kline. V2 changes three things at
 * once, all confirmed against the live API on 2026-09-30:
 *
 *   - the contract is the bare pair (`BTCUSDT`, no `_UMCBL`); sending the
 *     suffixed form answers `40034 "Parameter … does not exist"`
 *   - `productType` is required even on a single-symbol ticker and has to
 *     read `USDT-FUTURES` rather than V1's `umcbl`; without it the venue
 *     answers `400172 "Parameter verification failed"`
 *   - the paths sit under `/api/v2/mix/…`
 */
const BITGET_V2_BASE_URL = "https://api.bitget.com";
const BITGET_V2_PRODUCT_TYPE = "USDT-FUTURES";
const BITGET_V2_CANDLES_PATH = "/api/v2/mix/market/candles";
const BITGET_V2_TICKER_PATH = "/api/v2/mix/market/ticker";
const BITGET_V2_TICKERS_PATH = "/api/v2/mix/market/tickers";

/**
 * Bitget's own ceiling for one candles request, in rows.
 *
 * Above it the venue rejects the request rather than truncating it:
 * `limit=1000` answers `00000` with 1000 rows, `limit=1001` answers
 * `40053 "Value range verification failed: limit should be between (0, 1000]"`
 * (both verified 2026-09-30).
 *
 * The klines route clamps as well, and both ceilings happen to be 1000 today —
 * but that coincidence is not a contract. `MAX_KLINE_LIMIT` in
 * `lib/server/klineCacheKey.ts` is documented as *Bitunix's*: the largest value
 * a caller currently asks for, above which Bitunix truncates rather than
 * rejects. Clamping here is what keeps Bitget's ceiling from moving under us
 * when that unrelated constant changes.
 */
const BITGET_V2_MAX_CANDLES = 1000;

/**
 * Reads Bitget's `{code, msg, requestTime, data}` envelope without throwing.
 *
 * `safeJsonParse` raises on anything that is not JSON, and an upstream that
 * answers an HTML error page must not surface as a parse error: the HTTP status
 * is the useful diagnosis there, and the caller still checks it. `null` means
 * "no envelope to read", not "a good response".
 */
function parseBitgetEnvelope(
  text: string,
): { code?: string; msg?: string; data?: unknown } | null {
  try {
    const parsed = safeJsonParse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reduces a symbol Cachy is holding to the bare contract V2 addresses.
 *
 * BUG-0599 stopped `normalizeSymbol` from appending the V1 `_UMCBL` suffix, so
 * the strip below is no longer compensating for this app's own helper — it is
 * the wire-boundary guarantee, and it stays for that reason. Both callers take a
 * symbol from outside the store: `fetchBitgetKlines` is reached through the
 * chart's timeframe plumbing and `fetchBitgetTickers` through the query-string
 * route, so a raw `BTCUSDT_UMCBL` can arrive from a persisted payload, a
 * bookmark, or a hand-edited request without ever passing through
 * `normalizeSymbol`. Without the strip that reaches the venue and comes back
 * `40034`, with nothing in the app to explain it.
 *
 * Keeping it here rather than relying on `stripLegacyVenueSuffix` alone is deliberate:
 * this is the last point before the query string is built, so the guarantee does
 * not depend on every caller upstream having normalized.
 */
function bitgetV2Symbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/_UMCBL$/, "");
}

async function fetchBitgetKlines(
  symbol: string,
  interval: string,
  limit: number,
  start?: number,
  end?: number,
) {
  // Bitget granularities, verified live 2026-10-07 (unauthenticated V2):
  // 1m, 3m, 5m, 15m, 30m, 1H, 4H, 6H, 12H, 1D, 1W, 1M serve `00000`;
  // every other spelling the chart offers (2m, 6m, 9m, 10m, 12m, 24m, 27m,
  // 45m, 2h, 8h, 3d, …) answers `400171`, including the lowercase hour forms
  // (`6h`, `12h`) — V2 takes the same names V1 did and rejects the lowercase
  // spellings, so this mapping carries over unchanged from V1.
  //
  // Anything not in this map is refused here, before a request exists, rather
  // than letting the venue's `400171` escape as a chart error (BUG-0576). An
  // unrecognised spelling is a caller bug, not a venue limitation, and a
  // request the venue can only reject is an upstream call spent learning
  // nothing. Deliberately no case-folding: `1M` and `1m` differ by case alone.
  const map: Record<string, string> = {
    "1m": "1m",
    "3m": "3m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1H",
    "4h": "4H",
    "6h": "6H",
    "12h": "12H",
    "1d": "1D",
    "1w": "1W",
    "1M": "1M",
  };
  const mappedInterval = map[interval];
  if (!mappedInterval) {
    throw new Error(
      `Bitget does not serve granularity "${interval}"; served: ${Object.keys(map).join(", ")}`,
    );
  }

  const params: Record<string, string> = {
    symbol: bitgetV2Symbol(symbol),
    productType: BITGET_V2_PRODUCT_TYPE,
    granularity: mappedInterval,
  };
  // V2 honours `limit` here. V1's documentation was ambiguous about it, which
  // is why `limit` used to arrive as a parameter and then go unused, leaving
  // the row count to Bitget's default. Guarded so a missing or nonsensical
  // limit leaves the venue's own default in place rather than sending
  // `limit=NaN`, and capped at the venue's ceiling rather than relying on the
  // route's clamp happening to match it.
  if (Number.isFinite(limit) && limit > 0) {
    params.limit = String(Math.min(Math.floor(limit), BITGET_V2_MAX_CANDLES));
  }
  if (start) params.startTime = start.toString();
  if (end) params.endTime = end.toString();

  // If no start/end, Bitget returns latest.

  const queryString = new URLSearchParams(params).toString();

  const response = await fetchWithTimeout(`${BITGET_V2_BASE_URL}${BITGET_V2_CANDLES_PATH}?${queryString}`, {}, DEFAULT_UPSTREAM_TIMEOUT_MS);

  // [[timestamp, open, high, low, close, volume, quoteVol], ...]
  // timestamp is string or number? usually string in response.

  const text = await response.text();
  const envelope = parseBitgetEnvelope(text);

  // Bitget wraps every V2 response in `{code, msg, requestTime, data}`, and
  // the candle array sits in `data`. This used to test the envelope itself for
  // being an array, which is never true — so a perfectly good 200 was reported
  // as "no candles" and every chart stayed empty regardless of the endpoint.
  //
  // The envelope is read before the status is judged, because Bitget pairs
  // every business error with a 4xx: `40034` unknown symbol, `400172` missing
  // productType, `400171` bad granularity and `40053` limit out of range all
  // arrive as HTTP 400 (verified 2026-09-30). Checking `response.ok` first
  // therefore discarded `msg` on every one of them and reduced a precise vendor
  // diagnosis to "Bitget API error: 400". The status check stays as the
  // fallback for an upstream that answers with no readable envelope at all.
  if (envelope && envelope.code !== undefined && envelope.code !== "00000") {
    throw new Error(
      `Bitget Error: ${envelope.code} ${envelope.msg || ""}`.trim(),
    );
  }
  if (!response.ok) {
    throw new Error(`Bitget API error: ${response.status}`);
  }

  const rows = envelope ? envelope.data : undefined;
  if (!Array.isArray(rows)) {
    // An explicitly empty `data` is a real answer and lands in the branch
    // above the map; anything else here is a shape this parser does not know.
    console.warn("[Klines] Unexpected Bitget response format", envelope);
    return [];
  }

  // Optimize: Return plain strings
  const candles = rows
    .map((k: BitgetCandleTuple) => ({
      timestamp: parseInt(String(k[0])),
      open: k[1],
      high: k[2],
      low: k[3],
      close: k[4],
      volume: k[5], // base volume
    }))
    .sort((a, b) => a.timestamp - b.timestamp);

  // A short series is observable rather than silent: when the venue returns
  // fewer rows than requested on an unbounded fetch, that is logged the way
  // the Bitunix path logs it, instead of being reported as a complete fetch
  // (BUG-0576). Bounded ranges legitimately return fewer rows, so only the
  // unbounded case logs.
  const sentLimit = params.limit === undefined ? undefined : parseInt(params.limit);
  if (!start && !end && sentLimit !== undefined && candles.length < sentLimit) {
    console.warn(
      `[Klines] Bitget returned ${candles.length} of ${sentLimit} requested candles for ${symbol} ${mappedInterval} — short series, not a complete fetch`,
    );
  }
  return candles;
}

// --- Positions ---

async function fetchBitgetPositions(
  envelope: PresignedEnvelope,
): Promise<NormalizedPosition[]> {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/positions");
    const url = envelope.query
        ? `${baseUrl}${path}?${envelope.query}`
        : `${baseUrl}${path}`;

    const response = await fetchWithTimeout(url, {
        headers: bitgetCallHeaders(envelope)
    });

    const text = await response.text();
    assertBitgetOk(response, text);
    const res = safeJsonParse(text);

    // `list` is `null` when the account holds no position — and the endpoint
    // occasionally answers 200 with an empty body instead of the envelope
    // (observed twice, `docs/bitget-api/14_uta_v3.md`), which parses to a
    // non-object and lands here the same way: no positions, not an error.
    const data = res?.data?.list ?? [];

    return data
        .filter((p: BitgetRawPosition) => parseFloat(String(p.total || "0")) !== 0) // Filter empty positions
        .map((p: BitgetRawPosition) => {
            return {
                symbol: p.symbol,
                side: (p.posSide || "").toUpperCase(),
                size: formatApiNum(p.total),
                entryPrice: formatApiNum(p.avgPrice),
                markPrice: formatApiNum(p.markPrice),
                liquidationPrice: formatApiNum(p.liquidationPrice),
                unrealizedPnL: formatApiNum(p.unrealisedPnl),
                leverage: formatApiNum(p.leverage),
                // UTA says `crossed` / `isolated`; Cachy canonical is
                // `cross` / `isolated` (capabilities + hydratePositions).
                marginMode: (p.marginMode || "").toLowerCase() === "crossed" ? "cross" : (p.marginMode || ""),
                // No verified single "margin" field: the UTA position carries
                // notionals and PnL, not locked funds. Omitted rather than
                // mapped from a lookalike (BUG-0001).
                // `holdMode` (`hedge_mode`) is what the order port reads to
                // choose its request shape — carried, not interpreted here.
                holdMode: p.holdMode,
            };
        });
}


// --- Tickers ---

function bitgetTickersUrl(query: TickersQuery): string {
  // BUG-0576 — V2 needs `productType` on the single-symbol form too, not just
  // on the list form; without it the venue answers 400172.
  if (query.symbols) {
    const params = new URLSearchParams({
      symbol: bitgetV2Symbol(query.symbols),
      productType: BITGET_V2_PRODUCT_TYPE,
    });
    return `${BITGET_V2_BASE_URL}${BITGET_V2_TICKER_PATH}?${params.toString()}`;
  }
  return `${BITGET_V2_BASE_URL}${BITGET_V2_TICKERS_PATH}?productType=${BITGET_V2_PRODUCT_TYPE}`;
}

/**
 * Bitget signals success with `code: "00000"` and reports a bad symbol as a
 * non-2xx, so the tickers route never applied the Bitunix body test here.
 * Returning false keeps that exactly as it was.
 */
function bitgetIsSymbolNotFoundBody(): boolean {
  return false;
}

// --- Venue module ---

/**
 * Runs one order-route action against Bitget.
 *
 * Refuses actions Bitget does not implement with HTTP 400 `VALIDATION_ERROR`
 * rather than resolving to `200 null` (FEAT-0988), so an unimplemented action
 * fails closed as a clear validation error instead of looking like an
 * unreadable HTTP 200 status-unknown response.
 */
async function executeOrder(
  envelope: PresignedEnvelope,
  payload: OrderRequestPayload,
  venueBody: string,
): Promise<unknown> {
  // Unreachable from the orders route once the envelope has been read: the
  // passphrase header is mandatory on a route the plan marks Bitget-reachable,
  // so `bitgetCallHeaders` below is what refuses a request without one. The
  // check keeps the message legible rather than letting a missing header read
  // as a missing envelope.
  if (!envelope.passphrase) throw new Error(ORDER_ERRORS.PASSPHRASE_REQUIRED);

  if (payload.type === "pending") {
    const orders = await fetchBitgetPendingOrders(envelope);
    return { orders };
  }
  if (payload.type === "history") {
    const orders = await fetchBitgetHistoryOrders(envelope, payload);
    return { orders };
  }
  if (payload.type === "place-order") {
    return await placeBitgetOrder(envelope, venueBody);
  }
  if (payload.type === "close-position") {
    return await placeBitgetOrder(envelope, venueBody);
  }
  if (payload.type === "modify-order") {
    return await modifyBitgetOrder(envelope, venueBody);
  }
  if (payload.type === "cancel-order") {
    return await cancelBitgetOrder(envelope, venueBody);
  }
  if (payload.type === "cancel-all") {
    return await cancelBitgetAllOrders(envelope, venueBody);
  }

  const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
  error.code = "VALIDATION_ERROR";
  error.status = 400;
  error.details = `Bitget ${payload.type} action is unsupported`;
  throw error;
}

/**
 * Sends an order modification. The response shape is not pinned beyond
 * passing `data` through as a plain object — the modify response was not
 * transcribed, and per BUG-0001 the venue boundary does not invent fields to
 * normalize. Callers confirm via `order-info`, not via this return value.
 */
async function modifyBitgetOrder(
    envelope: PresignedEnvelope,
    venueBody: string,
) {
    const baseUrl = "https://api.bitget.com";
    const path = bitgetPath("/api/orders", "modify-order");

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitgetCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitgetOk(response, text);

    const res = safeJsonParse(text);

    return ensurePlainObjectResult(res?.data);
}

/*
 * FEAT-0068 — not wired for Bitget.
 *
 * Bitget has its own leverage / margin-mode / position-mode endpoints, but
 * Cachy has no verified request format for them and BUG-0001 is the standing
 * reminder not to guess an exchange's wire format. `null` is the venue
 * boundary's "I do not implement this", which the route turns into a refusal
 * rather than a 200 — and the client adapter refuses one step earlier still,
 * so this is the backstop, not the message the trader reads.
 *
 * `/api/account-settings` names Bitunix alone in `ROUTE_SIGNING_PLAN`, so a
 * Bitget account is refused while its envelope is being built and never reaches
 * this. It takes no parameters for that reason: there is nothing to forward to
 * a venue that has no endpoint, and a shorter signature keeps a call site from
 * having to invent them.
 */
async function executeAccountSetting(): Promise<null> {
  return null;
}

export const bitgetVenue: VenueModule = {
  id: "bitget",
  requiresPassphrase: true,

  fetchAccount(envelope: PresignedEnvelope): Promise<ExchangeAccountData> {
    return fetchBitgetAccount(envelope);
  },

  fetchBalance(envelope: PresignedEnvelope): Promise<string> {
    return fetchBitgetBalance(envelope);
  },

  // `/api/v2/mix/market/candles` serves the last-price series only. V2 can
  // serve mark candles on the same path via `kLineType=mark` (verified
  // 2026-09-30), but wiring it is its own change; until then a mark request is
  // refused rather than answered with last-price candles wearing a mark label.
  supportsMarkKlines: false,

  fetchKlines(query: KlineQuery): Promise<VenueKline[]> {
    return fetchBitgetKlines(
      query.symbol,
      query.interval,
      query.limit,
      query.start,
      query.end,
    );
  },

  fetchPositions(envelope: PresignedEnvelope): Promise<NormalizedPosition[]> {
    return fetchBitgetPositions(envelope);
  },

  tickersUrl: bitgetTickersUrl,

  isSymbolNotFoundBody: bitgetIsSymbolNotFoundBody,

  executeOrder,

  executeAccountSetting,
};
