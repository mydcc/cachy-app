

export interface BitgetWSArg {
  instType: string;
  channel: string;
  instId: string;
}

export interface BitgetWSMessage {
  action: string;
  arg: BitgetWSArg;
  // Shape varies by channel (klines, orders, positions, tickers, ...) — see
  // bitgetWs.ts's handleMessage() for the actual per-channel reads. Same
  // reasoning as BitunixWSMessage.data.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any[];
  ts?: number;
}

export interface BitgetOrderPayload {
  symbol: string;
  side: string; // buy, sell
  orderType: string; // limit, market
  force: string; // gtc, ioc, fok, post_only (V1's "normal" is dead)
  price?: string;
  size: string; // quantity
  clientOid?: string;
  reduceOnly?: boolean;
  /**
   * UTA preset protection, Cachy-side spellings (BUG-0597 Phase F). The
   * place body maps these onto `takeProfit` / `stopLoss` plus the trigger,
   * order-type and limit-price fields. Wired and tested, but unreachable
   * live while `tpSlAtEntry` is false — the gate refuses entries that
   * carry a stop. (The `presetStop*` pair below is the Classic V2
   * spelling and stays unmapped on the UTA path.)
   */
  tpPrice?: string;
  tpStopType?: string;
  tpOrderType?: string;
  tpOrderPrice?: string;
  slPrice?: string;
  slStopType?: string;
  slOrderType?: string;
  slOrderPrice?: string;
  presetStopSurplusPrice?: string; // TP
  presetStopLossPrice?: string; // SL
  /**
   * UTA hedge position side (long|short). Present on hedge intents, absent
   * on one-way — the builder enforces the split, see below.
   */
  posSide?: string;
  /**
   * UTA margin mode. Required: the venue defaults an omitted field to cross,
   * and a default that moves margin is not one Cachy takes silently.
   */
  marginMode?: string;
}
