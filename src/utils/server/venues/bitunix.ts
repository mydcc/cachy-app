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

import { Decimal } from "decimal.js";
import type {
  BitunixResponse,
  BitunixOrder,
} from "../../../types/bitunix";
import type { NormalizedOrder, NormalizedPosition } from "../../../types/exchange";
import type { OrderRequestPayload } from "../../../types/orderSchemas";
import type { AccountSettingsPayload } from "../../../types/accountSettingsSchemas";
import { formatApiNum } from "../../utils";
import { safeJsonParse } from "../../safeJson";
import { bitunixCallHeaders, type PresignedEnvelope } from "../presignedEnvelope";
import {
  fetchWithTimeout,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  type UpstreamApiError,
} from "../fetchWithTimeout";
import { ORDER_ERRORS, type ExchangeError } from "../../exchange/orderErrors";
import {
  assertBitunixOrderMatchesAccountMode,
  assertBitunixPlaceOrderCloseContract,
  isReducingPlaceOrder,
} from "../../exchange/bitunixBodies";
import {
  UPSTREAM_RETRY_ATTEMPTS,
  isRetryableUpstreamStatus,
  retryAfterHeaderMs,
  sleep,
  upstreamRetryDelayMs,
} from "./upstreamRetry";
import type {
  ExchangeAccountData,
  KlinePriceSource,
  KlineQuery,
  TickersQuery,
  VenueKline,
  VenueModule,
} from "./types";

type ApiError = UpstreamApiError;

// --- Bitunix Helpers ---

/**
 * The status Cachy answers with when the venue refuses. Same value as the
 * Bitget half (BUG-0604) — a refusal is a refusal regardless of venue, and the
 * two test files assert the same number.
 */
const VENUE_REJECTED_STATUS = 502;

/**
 * Throws the error Bitunix actually described, or returns when the call succeeded.
 *
 * Bitunix answers `{code, msg, data}` with `code: 0` on success, and pairs a
 * business failure with a non-2xx status — so a check that tests `response.ok`
 * before reading the envelope discards the only diagnostic the venue offers.
 * That is what turned every Bitunix refusal into an opaque HTTP 500 on the
 * client (BUG-0604 fixed the Bitget half; this is the Bitunix half).
 *
 * The status check stays as the fallback for an upstream that answers with no
 * readable envelope at all, so a truncated or non-JSON body still fails loudly
 * instead of parsing to `undefined`.
 */
function assertBitunixOk(response: Response, text: string): void {
  let code: unknown;
  let message = "";
  try {
    const parsed = safeJsonParse(text);
    if (parsed && typeof parsed === "object") {
      code = (parsed as { code?: unknown }).code;
      const msg = (parsed as { msg?: unknown }).msg;
      if (typeof msg === "string") message = msg;
    }
  } catch {
    // Not a readable envelope — the status check below is the fallback.
  }
  if (code !== undefined && String(code) !== "0") {
    throw bitunixVenueError(String(code), message, response.status);
  }
  if (!response.ok) {
    throw bitunixVenueError(String(response.status), text.slice(0, 200), response.status);
  }
}

/**
 * Builds an error that carries the venue's code, message and HTTP status as
 * fields rather than only inside its string.
 *
 * `venueCode` is what `assertBitunixOk` found in the envelope; on the
 * no-envelope path the HTTP status is all there is. The client is always told
 * 502: relaying the venue's status would hand a browser a 4xx for a request
 * Cachy itself got wrong at the exchange.
 */
function bitunixVenueError(
  venueCode: string,
  venueMessage: string,
  httpStatus: number,
): ExchangeError {
  const detail = venueMessage ? `${venueCode} ${venueMessage}` : venueCode;
  const error = new Error(`Bitunix Error: ${detail}`) as ExchangeError;
  error.venueCode = venueCode;
  error.venueMessage = venueMessage;
  error.venueHttpStatus = httpStatus;
  error.status = VENUE_REJECTED_STATUS;
  return error;
}

/**
 * Keeps unwrapped Bitunix success payloads in plain-object shape for the
 * browser's fail-closed `parseVenueResponseEnvelope` reader (FEAT-0988):
 * endpoints like `close_all_position` document `{"code":0,"data":"","msg":"Success"}`,
 * and returning bare `""` or `undefined` to `json(...)` would serialize a JSON
 * primitive or empty body that the mutating reader rightly flags as unknown.
 */
function ensurePlainObjectResult(data: unknown): Record<string, unknown> {
    return data !== null && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : { success: true };
}

async function cancelBitunixOrder(envelope: PresignedEnvelope, venueBody: string) {
    const baseUrl = "https://fapi.bitunix.com";
    const path = "/api/v1/futures/trade/cancel_orders";

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitunixCallHeaders(envelope),
        body: venueBody,
    });

    if (!response.ok) {
        // If 404/400, order might already be filled/cancelled. Ignore.
        // Unchanged by the BUG-0604 follow-up: this is a status-based
        // idempotency swallow, not an envelope reading, and narrowing it to
        // specific venue codes would change cancel semantics.
        // Return an explicit object sentinel so `json(result)` never emits an
        // empty body that the client's fail-closed reader treats as unknown.
        const text = await response.text();
        if (response.status === 400 || response.status === 404) return { success: true };
        assertBitunixOk(response, text);
    }

    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text);

    // cancel_orders reports per-order outcomes rather than failing the whole
    // call — surface a rejected order (e.g. already filled) as an error
    // instead of a silent success.
    const failure = res.data?.failureList?.[0];
    if (failure) {
      // Keep the venue's business code on the error so the order route's
      // failure log can name the rejection without the trade body (BUG-0779).
      // No `.status`: the client contract stays 500 for a per-order refusal.
      const error = new Error(
        failure.errorMsg || `Cancel failed: ${failure.errorCode}`,
      ) as ExchangeError;
      error.venueCode = String(failure.errorCode ?? "CANCEL_FAILED");
      error.venueHttpStatus = response.status;
      throw error;
    }

    return ensurePlainObjectResult(res.data);
}

async function cancelAllBitunixOrders(envelope: PresignedEnvelope, venueBody: string) {
    const baseUrl = "https://fapi.bitunix.com";
    const path = "/api/v1/futures/trade/cancel_all_orders";

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitunixCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text);

    // Surface partial failures from failureList if any
    const failure = res.data?.failureList?.[0];
    if (failure) {
        throw new Error(failure.errorMsg || `Cancel failed: ${failure.errorCode}`);
    }

    return ensurePlainObjectResult(res.data);
}

async function closeAllBitunixPositions(envelope: PresignedEnvelope, venueBody: string) {
    const baseUrl = "https://fapi.bitunix.com";
    const path = "/api/v1/futures/trade/close_all_position";

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitunixCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text);

    return ensurePlainObjectResult(res.data);
}

async function flashCloseBitunixPosition(envelope: PresignedEnvelope, venueBody: string) {
    const baseUrl = "https://fapi.bitunix.com";
    const path = "/api/v1/futures/trade/flash_close_position";

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitunixCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text);

    return ensurePlainObjectResult(res.data);
}

async function fetchBitunixOrderDetail(
    envelope: PresignedEnvelope,
): Promise<NormalizedOrder> {
    const baseUrl = "https://fapi.bitunix.com";
    const path = "/api/v1/futures/trade/get_order_detail";
    const url = envelope.query
        ? `${baseUrl}${path}?${envelope.query}`
        : `${baseUrl}${path}`;

    const response = await fetchWithTimeout(url, {
        method: "GET",
        headers: bitunixCallHeaders(envelope),
    });

    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text) as BitunixResponse<BitunixOrder>;

    const o = res.data;
    if (!o) throw new Error("Order not found");

    return {
        id: o.orderId,
        orderId: o.orderId,
        clientId: o.clientId,
        symbol: o.symbol,
        type: o.type ?? o.orderType ?? "",
        side: o.side,
        price: formatApiNum(o.price) || null,
        amount: formatApiNum(o.qty) || "0",
        // Preserve absence/invalidity as "" rather than fabricating "0" —
        // `modifyOrder` requires an explicitly reported finite zero to credit
        // a resting order's frozen margin.
        filled: formatApiNum(o.tradeQty) ?? "",
        avgPrice: formatApiNum(o.avgPrice ?? o.averagePrice) || "0",
        realizedPNL: formatApiNum(o.realizedPNL) || "0",
        fee: formatApiNum(o.fee) || "0",
        // Strict boolean check so a malformed truthy value (e.g. "false")
        // never falsely marks a normal order as reduceOnly.
        reduceOnly: o.reduceOnly === true,
        status: o.status || "UNKNOWN",
        time: (o.ctime && !isNaN(Number(o.ctime))) ? Number(o.ctime) : 0, // audit: safe — epoch-ms timestamp validation and conversion, not a financial value
        mtime: o.mtime,
        leverage: o.leverage,
        marginMode: o.marginMode,
        positionMode: o.positionMode,
        tpPrice: o.tpPrice,
        tpStopType: o.tpStopType,
        tpOrderType: o.tpOrderType,
        slPrice: o.slPrice,
        slStopType: o.slStopType,
        slOrderType: o.slOrderType,
    };
}

async function modifyBitunixOrder(
    envelope: PresignedEnvelope,
    venueBody: string,
) {
    const baseUrl = "https://fapi.bitunix.com";
    const path = "/api/v1/futures/trade/modify_order";

    const response = await fetchWithTimeout(`${baseUrl}${path}`, {
        method: "POST",
        headers: bitunixCallHeaders(envelope),
        body: venueBody,
    });

    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text);

    return ensurePlainObjectResult(res.data);
}

/**
 * Posts an already-built body.
 *
 * The body arrives as a string from `buildVenueBody`, and both signers take a
 * string verbatim — re-serialising an object here would be a second chance to
 * disagree with the client about the signed bytes, which is the one thing the
 * shared builder exists to rule out (FEAT-0405 AC4).
 */
async function placeBitunixOrder(
  envelope: PresignedEnvelope,
  venueBody: string,
): Promise<BitunixOrder> {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/trade/place_order";

  const response = await fetchWithTimeout(`${baseUrl}${path}`, {
    method: "POST",
    headers: bitunixCallHeaders(envelope),
    body: venueBody,
  });

  const text = await response.text();
  assertBitunixOk(response, text);
  const res: BitunixResponse<BitunixOrder> = safeJsonParse(text);

  return res.data;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Builds a `TypeError` carrying `ExchangeError` metadata (`status: 502`,
 * `venueCode`, `venueMessage`, optional `venueHttpStatus`) so `/api/orders`
 * classifies malformed or rejected Bitunix pending-orders responses as HTTP
 * 502 upstream failures instead of HTTP 500 `UNKNOWN`.
 */
function bitunixPendingOrdersError(
  venueCode: string,
  message: string,
  httpStatus?: number,
): ExchangeError {
  const error = new TypeError(message) as ExchangeError;
  error.venueCode = venueCode;
  error.venueMessage = message;
  if (httpStatus !== undefined) error.venueHttpStatus = httpStatus;
  error.status = VENUE_REJECTED_STATUS;
  return error;
}

function normalizeLeverage(raw: unknown): string | number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  return undefined;
}

/**
 * Pure normalizer for Bitunix `GET /api/v1/futures/trade/get_pending_orders`
 * responses (`docs/bitunix-api/07_trade.md` § Get Pending Orders).
 *
 * Accepts the raw REST envelope (both `{ code: 0, data: { orderList } }` and
 * bare `{ code: 0, data: [...] }`) so contract tests can drive the real unwrap
 * and mapping directly against documented fixtures without mocking `fetch`
 * (FEAT-0989).
 *
 * Fails closed with a 502-tagged `ExchangeError` (`TypeError`) on:
 * - non-object envelopes, missing `code`, `data: null`/`undefined`/primitive,
 *   or a `data` record without an `orderList` array (never turns a malformed
 *   response into `[]`, which would look like "no open orders"; an empty
 *   account carries `orderList: []` or `data: []`),
 * - non-zero or malformed venue `code` (does not rely solely on callers
 *   running `assertBitunixOk` first),
 * - non-object order elements in `orderList`/`data`,
 * - missing/empty `side` (`bitunix-pending-order-side-missing`) or any `side`
 *   outside Bitunix's documented `BUY`/`SELL` values
 *   (`bitunix-pending-order-side-unknown`).
 */
export function normalizeBitunixPendingOrders(
  res: unknown,
  httpStatus?: number,
): NormalizedOrder[] {
  if (!isPlainRecord(res)) {
    throw bitunixPendingOrdersError(
      "UNREADABLE",
      "bitunix-pending-orders-unreadable: expected JSON object envelope",
      httpStatus,
    );
  }

  if (!("code" in res) || res.code === undefined) {
    throw bitunixPendingOrdersError(
      "UNREADABLE",
      "bitunix-pending-orders-unreadable: missing envelope code",
      httpStatus,
    );
  }

  if (
    (typeof res.code !== "number" && typeof res.code !== "string") ||
    String(res.code).trim() !== "0"
  ) {
    const codeText = String(res.code);
    throw bitunixPendingOrdersError(
      codeText,
      `bitunix-pending-orders-error-code:${codeText}`,
      httpStatus,
    );
  }

  const data = res.data;
  let listData: unknown[];
  if (Array.isArray(data)) {
    listData = data;
  } else if (isPlainRecord(data)) {
    if (Array.isArray(data.orderList)) {
      listData = data.orderList;
    } else {
      throw bitunixPendingOrdersError(
        "UNREADABLE",
        "bitunix-pending-orders-unreadable: expected data.orderList array",
        httpStatus,
      );
    }
  } else {
    throw bitunixPendingOrdersError(
      "UNREADABLE",
      "bitunix-pending-orders-unreadable: expected data object or array",
      httpStatus,
    );
  }

  return listData.map((raw) => {
    if (!isPlainRecord(raw)) {
      throw bitunixPendingOrdersError(
        "UNREADABLE",
        "bitunix-pending-orders-unreadable: expected order object element",
        httpStatus,
      );
    }
    const o = raw as unknown as BitunixOrder;
    if (typeof o.side !== "string" || o.side.trim() === "") {
      throw bitunixPendingOrdersError(
        "UNREADABLE",
        "bitunix-pending-order-side-missing",
        httpStatus,
      );
    }
    const side = o.side.trim().toUpperCase();
    if (side !== "BUY" && side !== "SELL") {
      throw bitunixPendingOrdersError(
        "UNREADABLE",
        "bitunix-pending-order-side-unknown",
        httpStatus,
      );
    }
    return {
      id: o.orderId,
      orderId: o.orderId,
      clientId: o.clientId,
      symbol: o.symbol,
      type: o.type ?? o.orderType ?? "",
      side,
      price: formatApiNum(o.price) || null,
      amount: formatApiNum(o.qty) || "0",
      filled: formatApiNum(o.tradeQty) || "0",
      status: o.status || "UNKNOWN",
      time: o.ctime || 0,
      mtime: o.mtime,
      fee: formatApiNum(o.fee) || "0",
      realizedPNL: formatApiNum(o.realizedPNL) || "0",
      // Bitunix documents these on Get Pending Orders too ("Analog zu Get
      // History Orders", docs/bitunix-api/07_trade.md:500) but they were
      // never mapped through — the order tooltip's Leverage/Margin Mode/TP-SL
      // rows always rendered empty regardless of what the exchange sent.
      leverage: normalizeLeverage(o.leverage),
      marginMode: o.marginMode,
      positionMode: o.positionMode,
      tpPrice: o.tpPrice,
      tpStopType: o.tpStopType,
      tpOrderType: o.tpOrderType,
      slPrice: o.slPrice,
      slStopType: o.slStopType,
      slOrderType: o.slOrderType,
    };
  });
}

async function fetchBitunixPendingOrders(envelope: PresignedEnvelope): Promise<NormalizedOrder[]> {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/trade/get_pending_orders";
  // This endpoint signs no parameters at all, so `envelope.query` is the empty
  // string the client sent rather than an absent header — there is nothing to
  // append, and appending a bare `?` would make the URL differ from the one
  // the signature was built for.
  const url = envelope.query
    ? `${baseUrl}${path}?${envelope.query}`
    : `${baseUrl}${path}`;

  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: bitunixCallHeaders(envelope),
  });

  const text = await response.text();
  assertBitunixOk(response, text);
  let parsed: unknown;
  try {
    parsed = safeJsonParse(text);
  } catch {
    throw bitunixPendingOrdersError(
      "UNREADABLE",
      "bitunix-pending-orders-unreadable: invalid JSON response",
      response.status,
    );
  }
  return normalizeBitunixPendingOrders(parsed, response.status);
}

async function fetchBitunixHistoryOrders(
  envelope: PresignedEnvelope,
  payload: Extract<OrderRequestPayload, { type: "history" }>,
): Promise<NormalizedOrder[]> {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/trade/get_history_orders";
  // Bitunix's own split: queryCanceled=false returns everything except
  // CANCELED (up to 90 days back); true returns ONLY CANCELED (up to 3 days
  // back). Neither call alone is a complete history.
  //
  // The query itself is the client's — see `buildOrdersHistoryQueryParams`,
  // which both sides build through. Only the range filter below is read off
  // the payload, because the venue's own startTime/endTime are not honoured by
  // every response shape and the mapped rows are filtered locally as before.
  const url = envelope.query
    ? `${baseUrl}${path}?${envelope.query}`
    : `${baseUrl}${path}`;

  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: bitunixCallHeaders(envelope),
  });

  const text = await response.text();
  assertBitunixOk(response, text);
  const res = safeJsonParse(text);

  let listData: BitunixOrder[] = [];
  if (res.data) {
    if (Array.isArray(res.data)) listData = res.data;
    else if ("orderList" in res.data) listData = res.data.orderList;
  }

  let mapped: NormalizedOrder[] = listData.map((o) => ({
    id: o.orderId,
    orderId: o.orderId,
    clientId: o.clientId,
    symbol: o.symbol,
    type: o.type ?? o.orderType ?? "",
    side: o.side,
    price: formatApiNum(o.price) || "0",
    amount: formatApiNum(o.qty) ?? "",
    // BUG-1063 - "" when not read: "0" would be shown as "never executed".
    filled: formatApiNum(o.tradeQty) ?? "",
    avgPrice: formatApiNum(o.avgPrice ?? o.averagePrice) || "0",
    realizedPNL: formatApiNum(o.realizedPNL) || "0",
    fee: formatApiNum(o.fee) || "0",
    reduceOnly: Boolean(o.reduceOnly),
    status: o.status || "UNKNOWN",
    // Hardening: Explicitly validate time, default to 0 only if missing/invalid
    time: (o.ctime && !isNaN(Number(o.ctime))) ? Number(o.ctime) : 0, // audit: safe — epoch-ms timestamp validation and conversion, not a financial value
    mtime: o.mtime,
    // Bitunix documents all of these on Get History Orders
    // (docs/bitunix-api/07_trade.md:294-325) but they were never mapped
    // through — the order tooltip's Leverage/Margin Mode/TP-SL rows always
    // rendered empty regardless of what the exchange sent.
    leverage: o.leverage,
    marginMode: o.marginMode,
    positionMode: o.positionMode,
    tpPrice: o.tpPrice,
    tpStopType: o.tpStopType,
    tpOrderType: o.tpOrderType,
    slPrice: o.slPrice,
    slStopType: o.slStopType,
    slOrderType: o.slOrderType,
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

// --- Account ---

async function fetchBitunixAccount(
  envelope: PresignedEnvelope,
): Promise<ExchangeAccountData> {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/account";
  const url = envelope.query
    ? `${baseUrl}${path}?${envelope.query}`
    : `${baseUrl}${path}`;

  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: bitunixCallHeaders(envelope),
  });

  const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text);

  const data = Array.isArray(res.data) ? res.data[0] : res.data;

  if (!data) throw new Error("No account data found");

  const available = new Decimal(data.available || "0");
  const margin = new Decimal(data.margin || "0");
  const crossPnL = new Decimal(data.crossUnrealizedPNL || "0");
  const isoPnL = new Decimal(data.isolationUnrealizedPNL || "0");
  const totalPnL = crossPnL.plus(isoPnL);

  return {
    available: formatApiNum(available),
    margin: formatApiNum(margin),
    totalUnrealizedPnL: formatApiNum(totalPnL),
    marginCoin: data.marginCoin,
    frozen: formatApiNum(data.frozen),
    transfer: formatApiNum(data.transfer),
    bonus: formatApiNum(data.bonus),
    positionMode: data.positionMode,
    crossUnrealizedPNL: formatApiNum(crossPnL),
    isolationUnrealizedPNL: formatApiNum(isoPnL),
  };
}

/**
 * How long a reducing order waits for the account read it carries (BUG-1009).
 * Shorter than the order's own budget (`DEFAULT_UPSTREAM_TIMEOUT_MS`), so a
 * hung read cannot hold a close longer than a hung order would.
 */
export const POSITION_MODE_READ_TIMEOUT_MS = 4000;

function unverifiedPositionMode(details: string): ExchangeError {
  const error: ExchangeError = new Error(ORDER_ERRORS.POSITION_MODE_UNVERIFIED);
  error.code = "POSITION_MODE_UNVERIFIED";
  error.status = 400;
  error.details = details;
  return error;
}

/**
 * The account's position mode as the venue states it, through the account
 * read the client presigned. Fails closed (BUG-1009): a missing probe, a failed
 * or slow read, a venue error or an answer that is not exactly `ONE_WAY` or
 * `HEDGE` all refuse the order. Nothing here is guessed or defaulted.
 */
async function readBitunixPositionMode(
  probe: PresignedEnvelope | null,
): Promise<"ONE_WAY" | "HEDGE"> {
  if (!probe) throw unverifiedPositionMode("Reducing place-order carries no account read");
  let mode: unknown;
  try {
    const response = await fetchWithTimeout(
      `https://fapi.bitunix.com/api/v1/futures/account?${probe.query ?? ""}`,
      { method: "GET", headers: bitunixCallHeaders(probe) },
      POSITION_MODE_READ_TIMEOUT_MS,
    );
    const text = await response.text();
    assertBitunixOk(response, text);
    const res = safeJsonParse(text) as BitunixResponse<unknown>;
    const data = Array.isArray(res.data) ? res.data[0] : res.data;
    mode = (data as { positionMode?: unknown } | null | undefined)?.positionMode;
  } catch {
    throw unverifiedPositionMode("Account read failed or timed out");
  }
  if (mode !== "ONE_WAY" && mode !== "HEDGE") {
    throw unverifiedPositionMode("Account read carries no valid positionMode");
  }
  return mode;
}

// --- Balance ---

async function fetchBitunixBalance(
  envelope: PresignedEnvelope,
): Promise<string> {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/account";
  const url = envelope.query
    ? `${baseUrl}${path}?${envelope.query}`
    : `${baseUrl}${path}`;

  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: bitunixCallHeaders(envelope),
  });

  const text = await response.text();
    assertBitunixOk(response, text);

  const data = safeJsonParse(text);

  // Parsing Logic
  const accountInfo = data.data;

  if (!accountInfo) {
    return "0";
  }

  // Case: It returns an array of assets (as per documentation)
  if (Array.isArray(accountInfo)) {
    const usdt = accountInfo.find(
      (a) =>
        a.marginCoin === "USDT" || a.currency === "USDT" || a.asset === "USDT",
    );
    if (usdt) {
      // Calculate total wallet balance = available + margin + frozen
      // If explicit marginBalance/equity is present, prioritize that.
      if (usdt.marginBalance) return formatApiNum(usdt.marginBalance) || "0";
      if (usdt.equity) return formatApiNum(usdt.equity) || "0";

      const available = new Decimal(usdt.available || "0");
      const margin = new Decimal(usdt.margin || "0");
      const frozen = new Decimal(usdt.frozen || "0");
      return formatApiNum(available.plus(margin).plus(frozen)) || "0";
    }
  }

  // Case: Direct property on the object (fallback)
  if (accountInfo.marginBalance) {
    return formatApiNum(accountInfo.marginBalance) || "0";
  }

  // Fallback: available
  if (accountInfo.available) {
    return formatApiNum(accountInfo.available) || "0";
  }

  // Fallback: equity
  if (accountInfo.equity) {
    return formatApiNum(accountInfo.equity) || "0";
  }

  return "0";
}

// --- Klines ---

// Bitunix kline entry — field names vary across API versions/endpoints,
// hence the pairs (open/o, id/time, ...).
interface BitunixRawKline {
  open?: string | number;
  o?: string | number;
  high?: string | number;
  h?: string | number;
  low?: string | number;
  l?: string | number;
  close?: string | number;
  c?: string | number;
  quoteVol?: string | number;
  q?: string | number;
  volume?: string | number;
  vol?: string | number;
  v?: string | number;
  amount?: string | number;
  id?: string | number;
  time?: string | number;
  ts?: string | number;
}

async function fetchBitunixKlines(
  symbol: string,
  interval: string,
  limit: number,
  start?: number,
  end?: number,
  priceSource: KlinePriceSource = "last",
) {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/market/kline";

  const map: Record<string, string> = {
    "1m": "1m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1h",
    "4h": "4h",
    "1d": "1d",
    "1w": "1w",
    "1M": "1M",
  };
  const mappedInterval = map[interval] || interval;

  const params: Record<string, string> = {
    symbol: symbol.toUpperCase(),
    interval: mappedInterval,
    limit: limit.toString(),
  };
  // No `startTime`: the venue dropped it and counts backward from `endTime`
  // (BUG-1087). `start` only filters the one page asked for below; a window
  // wider than a page is the caller's to walk, as the client does.
  if (end) params.endTime = end.toString();
  // Only sent for a mark request. The endpoint defaults to `LAST_PRICE`, so
  // omitting it keeps every existing call byte-identical on the wire — the
  // chart and every indicator go through here.
  if (priceSource === "mark") params.type = "MARK_PRICE";

  const queryString = new URLSearchParams(params).toString();
  const fullUrl = `${baseUrl}${path}?${queryString}`;

  const requestInit: RequestInit = {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "en-US,en;q=0.9",
    },
  };

  let response!: Response;
  for (let attempt = 1; attempt <= UPSTREAM_RETRY_ATTEMPTS; attempt++) {
    try {
      response = await fetchWithTimeout(fullUrl, requestInit, DEFAULT_UPSTREAM_TIMEOUT_MS);
    } catch (e) {
      // Timeouts (surfaced as 504) are transient — retry them. Everything
      // else propagates immediately.
      if ((e as ApiError)?.status === 504 && attempt < UPSTREAM_RETRY_ATTEMPTS) {
        await sleep(upstreamRetryDelayMs(attempt));
        continue;
      }
      throw e;
    }
    if (response.ok || !isRetryableUpstreamStatus(response.status) || attempt === UPSTREAM_RETRY_ATTEMPTS) {
      break;
    }
    const delay =
      response.status === 429
        ? (retryAfterHeaderMs(response) ?? upstreamRetryDelayMs(attempt))
        : upstreamRetryDelayMs(attempt);
    await sleep(delay);
  }

  if (!response.ok) {
    const text = await response.text();
    let data;
    try {
      data = safeJsonParse(text);
    } catch {
      // Leave `data` undefined: the upstream body was not valid JSON.
      // The shape check below rejects it and returns a proper error response.
    }

    if (
      data &&
      (data.code === 2 ||
        data.code === "2" ||
        (data.msg &&
          typeof data.msg === "string" &&
          data.msg.toLowerCase().includes("system error")))
    ) {
      const error = new Error("Symbol not found") as ApiError;
      error.status = 404;
      throw error;
    }

    const safeText = text.slice(0, 100);
    console.error(`Bitunix API error ${response.status}: ${safeText}...`);
    if (data && typeof data === "object" && "code" in data && String(data.code) !== "0") {
      throw bitunixVenueError(
        String(data.code),
        typeof data.msg === "string" ? data.msg : "",
        response.status,
      );
    }
    throw bitunixVenueError(String(response.status), text.slice(0, 200), response.status);
  }

  const responseText = await response.text();
  const data = safeJsonParse(responseText);

  if (data.code !== 0 && data.code !== "0") {
    if (
        data.code === 2 ||
        data.code === "2" ||
        (data.msg && data.msg.toLowerCase().includes("system error"))
      ) {
        const error = new Error("Symbol not found") as ApiError;
        error.status = 404;
        throw error;
      }
      throw bitunixVenueError(
        String(data.code),
        typeof data.msg === "string" ? data.msg : "",
        response.status,
      );
  }

  const results = data.data || [];
  
  if (limit > 5) {
      console.log(`[Bitunix API] ${symbol}:${interval} requested ${limit} with end ${end}. Got ${results.length}. FirstTS: ${results[0]?.time || results[0]?.id}, LastTS: ${results[results.length-1]?.time || results[results.length-1]?.id}`);
  }

  const mapped = results.map((k: BitunixRawKline) => ({
    open: String(k.open || k.o || 0),
    high: String(k.high || k.h || 0),
    low: String(k.low || k.l || 0),
    close: String(k.close || k.c || 0),
    volume: String(k.quoteVol || k.q || k.volume || k.vol || k.v || k.amount || 0),
    timestamp: k.id || k.time || k.ts || 0, // Swapped id and time priority
  }));

  // Optimization: Bitunix usually returns data in descending order.
  if (mapped.length > 1 && Number(mapped[0].timestamp) > Number(mapped[mapped.length - 1].timestamp)) { // audit: safe — comparing epoch-ms timestamps for sort order, not a financial computation
    mapped.reverse();
  }

  return start
    ? mapped.filter((k: { timestamp: string | number }) => Number(k.timestamp) >= start) // audit: safe — epoch-ms
    : mapped;
}

// --- Positions ---

// Raw Bitunix position fields — names vary across API versions/endpoints,
// hence the fallback chains at each read site below.
interface BitunixRawPosition {
  positionId?: string | number;
  side?: string | number;
  positionSide?: string;
  symbol: string;
  qty?: string | number;
  positionAmount?: string | number;
  holdVolume?: string | number;
  avgOpenPrice?: string | number;
  openAvgPrice?: string | number;
  avgPrice?: string | number;
  liquidationPrice?: string | number;
  liqPrice?: string | number;
  markPrice?: string | number;
  mark_price?: string | number;
  margin?: string | number;
  positionMargin?: string | number;
  maintMargin?: string | number;
  unrealizedPNL?: string | number;
  unrealizedPnL?: string | number;
  openLoss?: string | number;
  leverage?: string | number;
  marginMode?: string | number;
  marginRate?: string | number;
  realizedPNL?: string | number;
  funding?: string | number;
}

async function fetchBitunixPositions(
  envelope: PresignedEnvelope,
): Promise<NormalizedPosition[]> {
  const baseUrl = "https://fapi.bitunix.com";
  const path = "/api/v1/futures/position/get_pending_positions";
  const url = envelope.query
    ? `${baseUrl}${path}?${envelope.query}`
    : `${baseUrl}${path}`;

  const response = await fetchWithTimeout(url, {
    method: "GET",
    headers: {
      ...bitunixCallHeaders(envelope),
      // Add User-Agent to avoid potential blocking
      "User-Agent": "CachyApp/1.0",
    },
  });

  const text = await response.text();
    assertBitunixOk(response, text);

  const data = safeJsonParse(text);

  // Normalized Position Object
  const rawPositions = Array.isArray(data.data) ? data.data : [];

  return rawPositions
    .map((p: BitunixRawPosition) => {
      // Robust side detection
      let side = "SHORT";
      if (p.side) {
        const s = p.side.toString().toUpperCase();
        if (s === "LONG" || s === "BUY" || s === "1") {
          side = "LONG";
        }
      } else if (p.positionSide) {
        const ps = p.positionSide.toString().toUpperCase();
        if (ps === "LONG") side = "LONG";
      }

      return {
        positionId: p.positionId !== undefined ? String(p.positionId) : undefined,
        symbol: p.symbol,
        side: side,
        // size: "qty" as per docs. Fallback to older fields.
        size: formatApiNum(p.qty || p.positionAmount || p.holdVolume),
        // entryPrice: "avgOpenPrice" as per docs.
        entryPrice: formatApiNum(
          p.avgOpenPrice || p.openAvgPrice || p.avgPrice,
        ),

        // Fixed Duplicate Keys Issue:
        liquidationPrice: formatApiNum(p.liquidationPrice || p.liqPrice),
        markPrice: formatApiNum(p.markPrice || p.mark_price),
        margin: formatApiNum(
          p.margin || p.positionMargin || p.maintMargin,
        ),

        // unrealizedPnL: "unrealizedPNL" as per docs.
        unrealizedPnL: formatApiNum(
          p.unrealizedPNL || p.unrealizedPnL || p.openLoss,
        ),
        marginRate: formatApiNum(p.marginRate),
        realizedPnl: formatApiNum(p.realizedPNL),
        // The venue's cumulative funding for this position; realizedPNL
        // already includes it (docs/bitunix-api/05_position.md).
        funding: formatApiNum(p.funding),
        leverage: formatApiNum(p.leverage),
        // marginType: "ISOLATION" | "CROSS" as per docs.
        marginMode:
          p.marginMode === "CROSS" ||
          p.marginMode === "cross" ||
          p.marginMode === 1 ||
          p.marginMode === "1"
            ? "cross"
            : "isolated",
      };
    })
    .filter((p: NormalizedPosition) => parseFloat(p.size || "0") !== 0); // audit: safe — zero-size filter: parseFloat used only for equality comparison, not stored or computed
}


// --- Tickers ---

function bitunixTickersUrl(query: TickersQuery): string {
  let apiUrl = `https://fapi.bitunix.com/api/v1/futures/market/tickers`;
  if (query.symbols) {
    apiUrl += `?symbols=${query.symbols}`;
  }
  return apiUrl;
}

/**
 * Bitunix answers an unknown symbol with HTTP 200 and `code: 2` (or a "system
 * error" message) rather than a 404, so the tickers route has to read the body
 * to tell "no such symbol" from a successful empty result.
 */
function bitunixIsSymbolNotFoundBody(data: unknown): boolean {
  const body = data as { code?: unknown; msg?: unknown } | null | undefined;
  return Boolean(
    body &&
      (body.code === 2 ||
        body.code === "2" ||
        (body.msg &&
          typeof body.msg === "string" &&
          body.msg.toLowerCase().includes("system error"))),
  );
}

// --- Venue module ---

/**
 * Runs one order-route action against Bitunix.
 *
 * Resolves to `null` for an action Bitunix does not implement, which is what
 * the route's inline `if/else if` chain did when no branch matched.
 *
 * FEAT-0405 A5 — nothing here signs. `venueBody` is the exact string the client
 * signed; the three read actions carry no body at all, because their signature
 * covers `envelope.query`, which is also what the URL below is built from.
 *
 * BUG-0979 — `close-position` is retired on Bitunix and refused fail-closed
 * with HTTP 400 `VALIDATION_ERROR`, and `place-order` re-verifies the
 * `tradeSide: "CLOSE"` contract (BUG-1001: `reduceOnly` by position mode +
 * non-empty `positionId`) on both the Cachy payload and the wire body before
 * forwarding upstream.
 */
async function executeOrder(
  envelope: PresignedEnvelope,
  payload: OrderRequestPayload,
  venueBody: string,
  accountProbe?: PresignedEnvelope | null,
): Promise<unknown> {
  if (payload.type === "pending") {
    const orders = await fetchBitunixPendingOrders(envelope);
    return { orders };
  }
  if (payload.type === "history") {
    const orders = await fetchBitunixHistoryOrders(envelope, payload);
    return { orders };
  }
  if (payload.type === "place-order") {
    assertBitunixPlaceOrderCloseContract(payload, "payload");
    if (typeof venueBody !== "string" || venueBody.trim().length === 0) {
      const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
      error.code = "VALIDATION_ERROR";
      error.status = 400;
      error.details = "Missing Bitunix place-order venueBody";
      throw error;
    }
    let parsedBody: unknown;
    try {
      parsedBody = safeJsonParse(venueBody);
    } catch {
      const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
      error.code = "VALIDATION_ERROR";
      error.status = 400;
      error.details = "Invalid JSON in Bitunix place-order venueBody";
      throw error;
    }
    if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
      const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
      error.code = "VALIDATION_ERROR";
      error.status = 400;
      error.details = "Invalid object in Bitunix place-order venueBody";
      throw error;
    }
    const wire = parsedBody as Record<string, unknown>;
    assertBitunixPlaceOrderCloseContract(wire, "wire");
    const normTradeSide = (v: unknown): string | undefined =>
      typeof v === "string" ? v.trim().toUpperCase() : undefined;
    const normPositionId = (v: unknown): string | undefined =>
      typeof v === "string" ? v : undefined;
    const payloadReduceOnly = Boolean(payload.reduceOnly);
    const wireReduceOnly =
      wire.reduceOnly === undefined ? false : wire.reduceOnly;
    if (
      normTradeSide(payload.tradeSide) !== normTradeSide(wire.tradeSide) ||
      normPositionId(payload.positionId) !== normPositionId(wire.positionId) ||
      typeof wireReduceOnly !== "boolean" ||
      payloadReduceOnly !== wireReduceOnly
    ) {
      const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
      error.code = "VALIDATION_ERROR";
      error.status = 400;
      error.details =
        "Bitunix place-order venueBody does not match payload tradeSide/reduceOnly/positionId";
      throw error;
    }
    // BUG-1009: a reducing order is checked against the mode the venue
    // reports. No read, no order; the client's own caches are not consulted.
    if (isReducingPlaceOrder(wire) || isReducingPlaceOrder(payload)) {
      const actualMode = await readBitunixPositionMode(accountProbe ?? null);
      assertBitunixOrderMatchesAccountMode(payload, wire, actualMode);
    }
    return await placeBitunixOrder(envelope, venueBody);
  }
  if (payload.type === "close-position") {
    const error: ExchangeError = new Error(ORDER_ERRORS.VALIDATION_ERROR);
    error.code = "VALIDATION_ERROR";
    error.status = 400;
    error.details =
      "Bitunix close-position action is unsupported; use place-order with tradeSide=CLOSE or flash-close-position";
    throw error;
  }
  if (payload.type === "close-all-positions") {
    return await closeAllBitunixPositions(envelope, venueBody);
  }
  if (payload.type === "flash-close-position") {
    return await flashCloseBitunixPosition(envelope, venueBody);
  }
  if (payload.type === "cancel-all") {
    return await cancelAllBitunixOrders(envelope, venueBody);
  }
  if (payload.type === "cancel-order") {
    return await cancelBitunixOrder(envelope, venueBody);
  }
  if (payload.type === "order-detail") {
    return await fetchBitunixOrderDetail(envelope);
  }
  if (payload.type === "modify-order") {
    return await modifyBitunixOrder(envelope, venueBody);
  }

  return null;
}

/*
 * FEAT-0068 — the account-settings write family.
 *
 * All four endpoints are POSTs under `/api/v1/futures/account/` that share
 * one shape: a JSON body, a signature over it, and a response whose payload
 * nobody needs — success is `code: 0`, and the *state* is read back from the
 * private WebSocket or a refetch rather than believed from this echo (see
 * FEAT-0068's acceptance criteria). So the helper returns the body it sent,
 * and the caller confirms elsewhere.
 *
 * The signature is the client's, not this process's: the route forwards the
 * envelope it just verified, and `body` is the same string the client signed.
 * `bitunixCallHeaders` is the single place that maps an envelope onto Bitunix's
 * header names, so this cannot drift from the other callers.
 */
async function postBitunixAccount(
  envelope: PresignedEnvelope,
  path: string,
  body: string,
): Promise<unknown> {
  const baseUrl = "https://fapi.bitunix.com";

  const response = await fetchWithTimeout(`${baseUrl}${path}`, {
    method: "POST",
    headers: bitunixCallHeaders(envelope),
    body,
  });

  const text = await response.text();
  assertBitunixOk(response, text);

  const res = safeJsonParse(text) as BitunixResponse<unknown>;

  // The preconditions this family documents — "not while a position or order
  // is open" for margin mode and position mode — are enforced by the exchange,
  // and the assert above is where that refusal becomes an error rather than a
  // silent success. The UI disables the control beforehand; that is courtesy,
  // this is the guarantee.
  return res.data ?? null;
}

/**
 * One endpoint per action. The bodies these endpoints carry are not assembled
 * here either: the client builds them through `buildVenueBody`, signs them, and
 * the route hands the string it received straight to `postBitunixAccount`. The
 * "either `side` or `positionId`" rule for `adjust-position-margin` moved with
 * them.
 */
const ACCOUNT_SETTING_PATHS: Record<AccountSettingsPayload["type"], string> = {
  "change-leverage": "/api/v1/futures/account/change_leverage",
  "change-margin-mode": "/api/v1/futures/account/change_margin_mode",
  "change-position-mode": "/api/v1/futures/account/change_position_mode",
  "adjust-position-margin": "/api/v1/futures/account/adjust_position_margin",
};

async function executeAccountSetting(
  envelope: PresignedEnvelope,
  payload: AccountSettingsPayload,
  venueBody: string,
): Promise<unknown> {
  return postBitunixAccount(envelope, ACCOUNT_SETTING_PATHS[payload.type], venueBody);
}

export const bitunixVenue: VenueModule = {
  id: "bitunix",
  requiresPassphrase: false,

  fetchAccount(envelope: PresignedEnvelope): Promise<ExchangeAccountData> {
    return fetchBitunixAccount(envelope);
  },

  fetchBalance(envelope: PresignedEnvelope): Promise<string> {
    return fetchBitunixBalance(envelope);
  },

  supportsMarkKlines: true,

  fetchKlines(query: KlineQuery): Promise<VenueKline[]> {
    return fetchBitunixKlines(
      query.symbol,
      query.interval,
      query.limit,
      query.start,
      query.end,
      query.priceSource,
    );
  },

  fetchPositions(envelope: PresignedEnvelope): Promise<NormalizedPosition[]> {
    return fetchBitunixPositions(envelope);
  },

  tickersUrl: bitunixTickersUrl,

  isSymbolNotFoundBody: bitunixIsSymbolNotFoundBody,

  executeOrder,

  executeAccountSetting,
};
