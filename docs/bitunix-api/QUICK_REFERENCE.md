# Bitunix API - Quick Reference

**⚡ Quick reference for developers**

---

## Base URL

```
https://fapi.bitunix.com
```

## Authentication Headers

```typescript
{
  "api-key": apiKey,
  "nonce": randomString(32),
  "timestamp": Date.now().toString(),
  "sign": signature,
  "Content-Type": "application/json"
}
```

## Signature Generation (JavaScript)

```javascript
const digest = SHA256(nonce + timestamp + apiKey + queryParamsStr + bodyString);
const sign = SHA256(digest + secretKey);
```

---

## Core Endpoints

| Action       | Method | Endpoint                                   |
| ------------ | ------ | ------------------------------------------ |
| Place Order  | POST   | `/api/v1/futures/trade/place_order`        |
| Cancel Order | POST   | `/api/v1/futures/trade/cancel_orders`      |
| Cancel All   | POST   | `/api/v1/futures/trade/cancel_all_orders`  |
| Modify Order | POST   | `/api/v1/futures/trade/modify_order`       |
| Get Pending  | GET    | `/api/v1/futures/trade/get_pending_orders` |
| Order Detail | GET    | `/api/v1/futures/trade/get_order_detail`   |
| Batch Order  | POST   | `/api/v1/futures/trade/batch_order`        |
| Funding Rate (batch) | GET | `/api/v1/futures/market/funding_rate/batch` |
| Funding Rate History | GET | `/api/v1/futures/market/get_funding_rate_history` |

> ### ⚠️ `fundingRate` is a percentage on both REST endpoints
>
> The vendor states no scale, and its example values (`0.0005` for the batch,
> `-0.00001191` for the history) look like fractions. Live values are percentages
> on both endpoints: `0.0076` means 0.0076 %. Both are divided by 100 once, at
> ingestion. The evidence is in `04_market.md` (BUG-1042).

REST ingestion lives in `fetchBitunixFundingRates` and
`fetchBitunixFundingRateHistory`
([src/services/api/marketData.ts](../../src/services/api/marketData.ts)).
The WebSocket `price` channel's `fr` field is no longer normalised, because
that path is unused.

---

## Rate Limits

- Place / Modify Order: **20/sec/uid**
- TP/SL place and modify: **20/sec/uid**
- Cancel Order (`cancel_orders`): **10/sec/uid**
- Cancel All (`cancel_all_orders`): **20/sec/uid**
- Get Pending: **10/sec**

---

## Critical Error Codes

- `20003` - Insufficient balance
- `20005` - Invalid leverage
- `30001` - Order would liquidate
- `30013` - Max orders exceeded
- `30018` - Reduce-only conflict
- `30042` - Client ID duplicate (Cachy mints `clientId` per attempt)

---

## Place Order Example

```typescript
POST /api/v1/futures/trade/place_order
{
  "symbol": "BTCUSDT",
  "side": "BUY",
  "orderType": "LIMIT",
  "qty": "0.01",
  "price": "50000",
  "effect": "GTC"
}
```

---

**Full Docs:** `README.md`
