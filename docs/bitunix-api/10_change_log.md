# Change Log

> Upstream crawl log, frozen at crawl date 2026-08-08. Cachy-side amendments live in `INTEGRATION_STATUS.md`, not here.

Source: https://www.bitunix.com/api-docs/futures/log/change_log.html

`.github/workflows/exchange-api-watch.yml` compares that page with the `##` and
`###` headings below every Monday and opens an issue for entries missing here.

This page documents updates to the OpenAPI documentation.

## Cachy amendments (since crawl)

- FEAT-0068/0069/0070, BUG-0292/0293, funding-percent finding, and native close-all / flash-close / Safe-Modify wiring landed after the crawl — see `INTEGRATION_STATUS.md` (reviewed 2026-09-05).

## 2026-10-27

### Get Kline — missing candles fix and query parameter correction

`GET /api/v1/futures/market/kline`

- History klines are filled from the first missing candle in the query window
- `startTime` is not supported and was removed from the request parameters
- The query is `endTime` plus `limit`, counting backward; the candle whose open
  time equals `endTime` is not included
- Set `endTime` to an interval-aligned candle open time

## 2026-10-15

### Get Kline — MARK_PRICE type fix

`type=MARK_PRICE` now takes effect. Values are `LAST_PRICE` (default) and
`MARK_PRICE`.

## 2026-10-08

### Get Kline

`time` is the candle open time in Unix ms. The response contains only closed
candles.

## 2026-06-15

### WebSocket Connection Limits

WebSocket connection rate limit documentation added under [WebSocket Preparing for
Access](08_websocket.md).

- The WebSocket server accepts at most **5 messages per second**
- Messages include PING frames, PONG frames and JSON-formatted
  messages (e.g. subscribe/unsubscribe requests)
- If the message rate exceeds this limit, the connection
  is disconnected
- IPs that are disconnected repeatedly may be blocked by the server
