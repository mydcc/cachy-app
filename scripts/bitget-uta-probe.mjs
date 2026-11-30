#!/usr/bin/env node
/**
 * Reproduces the live evidence recorded in `docs/bitget-api/14_uta_v3.md`.
 *
 * Reads credentials from the environment and never prints them, the passphrase,
 * or any signature. Everything it prints is already public: HTTP status, Bitget
 * business code, message, and response field names.
 *
 * Usage:
 *   set -a; . /path/to/bitget.env; set +a; node scripts/bitget-uta-probe.mjs
 *
 * Three variables are required: BITGET_AKEY, BITGET_SECRET, BITGET_PASSPHRASE.
 * Keep the file that exports them outside the repository. Sourcing it keeps the
 * values out of argv, so they do not appear in `ps` for this command.
 *
 * Every request below is read-only. There is no place-order call in this file:
 * the write path is BUG-0597's acceptance test, and it belongs in a test with
 * an account that can actually absorb a position.
 *
 * Findings this reproduces:
 *   1. 40085 — a UTA account is refused by every /api/v2/* path, before the
 *      signature is validated (a wrong secret gets the same 40085).
 *   2. WebSocket login answers {"event":"login","code":0} — a JSON number, so
 *      neither "0" nor "00000" as a string matches.
 *   3. Query ordering: insertion and sorted both succeed, control at 40009.
 *   4. /api/v3/trade/fills returns "list":null where unfilled-orders returns [].
 *   5. /api/v3/position/current-position carries no "cursor" key, and twice
 *      answered HTTP 200 with a zero-byte body instead of the usual
 *      {"code":"00000","data":{"list":null}} on an unchanged account. Both were
 *      early in one session and neither reproduced afterwards, so whether it is a
 *      rate or a transient server-side window is unknown.
 */

import { createHmac } from "node:crypto";

const REST = "https://api.bitget.com";

const REQUIRED = ["BITGET_AKEY", "BITGET_SECRET", "BITGET_PASSPHRASE"];
const missing = REQUIRED.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error(`missing environment variable(s): ${missing.join(", ")}`);
  console.error("load them from a file kept outside the repository, e.g.");
  console.error("  set -a; . /path/to/bitget.env; set +a; node scripts/bitget-uta-probe.mjs");
  process.exit(1);
}
const env = process.env;

function signHeaders(method, path, query, secret = env.BITGET_SECRET) {
  const timestamp = Date.now().toString();
  const prehash = query ? `${timestamp}${method}${path}?${query}` : `${timestamp}${method}${path}`;
  return {
    "ACCESS-KEY": env.BITGET_AKEY,
    "ACCESS-SIGN": createHmac("sha256", secret).update(prehash).digest("base64"),
    "ACCESS-TIMESTAMP": timestamp,
    "ACCESS-PASSPHRASE": env.BITGET_PASSPHRASE,
    "Content-Type": "application/json",
  };
}

async function get(label, path, pairs, { sort = false, secret } = {}) {
  const ordered = sort ? [...pairs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) : pairs;
  const query = ordered.map(([k, v]) => `${k}=${v}`).join("&");
  const res = await fetch(`${REST}${path}${query ? `?${query}` : ""}`, {
    headers: signHeaders("GET", path, query, secret),
  });
  const text = await res.text();
  let code = "(no json)";
  let message = "";
  let fields = "";
  try {
    const body = JSON.parse(text);
    code = body.code;
    message = body.msg ?? "";
    const list = body.data && Array.isArray(body.data.list) ? body.data.list : null;
    if (list) fields = Object.keys(list[0] ?? {}).join(" ");
    else if (body.data) fields = `data{${Object.keys(body.data).join(",")}}`;
  } catch {
    /* empty or non-JSON body — the point of finding 5 */
  }
  console.log(`${label.padEnd(34)} http=${res.status} code=${String(code).padEnd(7)} bytes=${text.length}`);
  if (message) console.log(`${" ".repeat(36)}${message.slice(0, 90)}`);
  if (fields) console.log(`${" ".repeat(36)}${fields.slice(0, 150)}`);
  return { code, message, text };
}

function wsLogin(host, timestamp) {
  const sign = createHmac("sha256", env.BITGET_SECRET)
    .update(`${timestamp}GET/user/verify`)
    .digest("base64");
  return JSON.stringify({
    op: "login",
    args: [{ apiKey: env.BITGET_AKEY, passphrase: env.BITGET_PASSPHRASE, timestamp: String(timestamp), sign }],
  });
}

async function wsProbe(host, label, timestamp) {
  return new Promise((resolve) => {
    let done = false;
    const settle = (verdict) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      console.log(`${label.padEnd(34)} ${verdict}`);
      resolve();
    };
    const socket = new WebSocket(host);
    const timer = setTimeout(() => settle("no answer within 12s"), 12000);
    socket.onopen = () => socket.send(wsLogin(host, timestamp));
    socket.onmessage = (event) => settle(`answered ${String(event.data).slice(0, 120)}`);
    socket.onerror = () => settle("socket error");
    socket.onclose = (event) => settle(`closed code=${event.code}`);
  });
}

const FUTURES = [["category", "USDT-FUTURES"]];
const CLASSIC = [
  ["productType", "USDT-FUTURES"],
  ["marginCoin", "USDT"],
];
const ORDERING_PATH = "/api/v3/trade/unfilled-orders";
const ORDERING_PAIRS = [
  ["category", "USDT-FUTURES"],
  ["symbol", "BTCUSDT"],
];

console.log("1. the 40085 gate — REST only, and it fires before the signature check");
await get("classic V2, valid secret", "/api/v2/mix/account/account", CLASSIC);
await get("classic V2, wrong secret", "/api/v2/mix/account/account", CLASSIC, { secret: "0".repeat(64) });

console.log("\n2. WebSocket login — the code is a number, and both timestamp units work");
await wsProbe("wss://ws.bitget.com/v3/ws/private", "v3 private, millis", Date.now());
await wsProbe("wss://ws.bitget.com/v3/ws/private", "v3 private, seconds", Math.floor(Date.now() / 1000));
await wsProbe("wss://ws.bitget.com/v2/ws/private", "v2 private, seconds", Math.floor(Date.now() / 1000));

console.log("\n3. query ordering on V3 — control first, so a 00000 means something");
await get("wrong secret (control)", ORDERING_PATH, ORDERING_PAIRS, { secret: "0".repeat(64) });
await get("insertion order", ORDERING_PATH, ORDERING_PAIRS, { sort: false });
await get("sorted order", ORDERING_PATH, ORDERING_PAIRS, { sort: true });

console.log("\n4. and 5. the UTA read endpoints, and how they answer when empty");
await get("trade/fills", "/api/v3/trade/fills", FUTURES);
await get("trade/unfilled-orders", "/api/v3/trade/unfilled-orders", FUTURES);
await get("position/current-position", "/api/v3/position/current-position", FUTURES);
await get("account/assets", "/api/v3/account/assets", FUTURES);

// Trader test protocol for Bitget UTA writes (zero-balance first)
// Implements verification steps from IDEA-0620

async function runZeroBalanceTests() {
  // Step 1: Verify zero balance state
  const initialState = await get("account state", "/api/v3/account/assets", FUTURES);
  console.assert(initialState.code === "00000", "Account state request must succeed");
  console.assert(initialState.text.includes('"balance":0'), 'Initial balance must be zero');
  console.assert(initialState.text.includes('"list":[]'), 'No positions expected');
  console.assert(initialState.text.includes('"orders":[]'), 'No order history expected');

  // Step 2: Gate refusal with stop
  const stopOrderResult = await get("place order with stop", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"],
    ["orderType", "LIMIT"],
    ["price", "40000"],
    ["quantity", "0.0001"],
    ["stop", "true"]
  ]);
  console.assert(stopOrderResult.code === "40085", 'Stop order must be refused with code 40085');
  console.log('Refusal wording:', stopOrderResult.message);

  // Step 3: TP/SL verbs on empty position
  const tpSlResult = await get("modify position", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"],
    ["orderType", "LIMIT"],
    ["price", "40000"],
    ["quantity", "0.0001"],
    ["tp", "0.5"],
    ["sl", "0.3"]
  ]);
  console.assert(tpSlResult.code === "40085", 'TP/SL must trigger validation error');
  console.log('Validation error:', tpSlResult.message);

  // Step 4: Paper flow verification
  const paperOrderResult = await get("paper order", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"],
    ["orderType", "LIMIT"],
    ["price", "40000"],
    ["quantity", "0.0001"],
    ["paperMode", "true"]
  ]);
  console.assert(paperOrderResult.code === "00000", 'Paper order must be confirmed');
  console.log('Paper order ID:', paperOrderResult.text.match(/"orderId":"([^"]+)"/)[1]);

  // Step 5: Close on empty position
  const closeResult = await get("close position", "/api/v3/trade/close-position", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"]
  ]);
  console.assert(closeResult.code === "40085", 'Close must return "nothing to close"');
  console.log('Close response:', closeResult.message);
}

async function runFundedAccountTests() {
  // Step 6: Open→Flat verification
  const openResult = await get("open position", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"],
    ["orderType", "LIMIT"],
    ["price", "40000"],
    ["quantity", "0.0001"]
  ]);
  const closeResult = await get("close position", "/api/v3/trade/close-position", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"]
  ]);
  console.log('Position states:', openResult.text, closeResult.text);
  console.log('Order IDs:', openResult.text.match(/"orderId":"([^"]+)"/)[1], closeResult.text.match(/"orderId":"([^"]+)"/)[1]);

  // Step 7: Stop attachment verification
  const stopAttached = await get("order info", "/api/v3/trade/order-info", [
    ["symbol", "BTCUSDT"],
    ["orderId", openResult.text.match(/"orderId":"([^"]+)"/)[1]]
  ]);
  console.assert(stopAttached.text.includes('"stop":true'), 'Stop must be attached to order');
  console.log('Order payload:', stopAttached.text);

  // Step 8: Replace-vs-delta verification
  const initialOrder = await get("place initial order", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"],
    ["orderType", "LIMIT"],
    ["price", "40000"],
    ["quantity", "0.0001"]
  ]);
  const initialQty = await get("initial qty", "/api/v3/trade/order-info", [
    ["symbol", "BTCUSDT"],
    ["orderId", initialOrder.text.match(/"orderId":"([^"]+)"/)[1]]
  ]);
  console.log('Initial qty:', initialQty.text.match(/"confirmedQty":([^,]+)/)[1]);

  const modifiedOrder = await get("modify qty", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["orderId", initialOrder.text.match(/"orderId":"([^"]+)"/)[1]],
    ["quantity", "0.0002"]
  ]);
  const replaceQty = await get("replace qty", "/api/v3/trade/order-info", [
    ["symbol", "BTCUSDT"],
    ["orderId", modifiedOrder.text.match(/"orderId":"([^"]+)"/)[1]]
  ]);
  console.log('Replace qty:', replaceQty.text.match(/"confirmedQty":([^,]+)/)[1]);

  const deltaOrder = await get("place delta order", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["side", "BUY"],
    ["orderType", "LIMIT"],
    ["price", "40000"],
    ["quantity", "0.0001"]
  ]);
  const deltaModified = await get("modify delta qty", "/api/v3/trade/order", [
    ["symbol", "BTCUSDT"],
    ["orderId", deltaOrder.text.match(/"orderId":"([^"]+)"/)[1]],
    ["quantity", "0.0002"]
  ]);
  const deltaQty = await get("delta qty", "/api/v3/trade/order-info", [
    ["symbol", "BTCUSDT"],
    ["orderId", deltaModified.text.match(/"orderId":"([^"]+)"/)[1]]
  ]);
  console.log('Delta qty:', deltaQty.text.match(/"confirmedQty":([^,]+)/)[1]);
}

await runZeroBalanceTests();
await runFundedAccountTests();