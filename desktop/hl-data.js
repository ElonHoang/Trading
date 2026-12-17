// Nguồn dữ liệu Hyperliquid cho app desktop. prepare.js chép file này ĐÈ lên
// core/src/data/binance.js, nên nó phải xuất đúng những tên mà file đó xuất và
// không được import file nội bộ nào. Bot Telegram ở repo gốc không đổi.
//
// Mã vẫn viết dạng "BTCUSDT" trong app (để sổ lệnh cũ còn đọc được); ở đây đổi
// thành tên coin của Hyperliquid ("BTC").
//
// Hyperliquid không có khối lượng mua chủ động theo nến (CVD), tỉ lệ long/short
// đám đông và lịch sử open interest: ba thứ đó lấy từ Binance Futures qua bản
// gốc (binance-source.js). Binance lỗi thì nhóm tương ứng bị engine bỏ qua.

import {
  fetchFuturesKlines as binanceKlines, fetchDerivatives as binanceDerivatives,
  fetchPositioning, positioningPeriod,
} from './binance-source.js';

export { fetchPositioning, positioningPeriod };

const API = 'https://api.hyperliquid.xyz/info';

export const INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '3d', '1w', '1M'];

export const INTERVAL_MS = {
  '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3,
  '1h': 3600e3, '2h': 7200e3, '4h': 14400e3, '6h': 21600e3, '8h': 28800e3,
  '12h': 43200e3, '1d': 86400e3, '3d': 259200e3, '1w': 604800e3, '1M': 2592000e3,
};

export const coinOf = (symbol) => String(symbol).toUpperCase().replace(/(USDT|USDC)$/, '');

// ---------------- Gọi API, giữ dưới hạn mức 1200 weight/phút ----------------
const BUDGET = 900;       // chừa phần cho biểu đồ và giá trực tiếp
let spent = [];           // { at, weight }
let gate = Promise.resolve();

function reserve(weight) {
  gate = gate.then(async () => {
    for (;;) {
      spent = spent.filter((s) => Date.now() - s.at < 60_000);
      if (spent.reduce((sum, s) => sum + s.weight, 0) + weight <= BUDGET) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    spent.push({ at: Date.now(), weight });
  });
  return gate;
}

async function post(body, weight = 20, retries = 2) {
  await reserve(weight);
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 429 && retries) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return post(body, weight, retries - 1);
  }
  if (!res.ok) throw new Error(`Không lấy được dữ liệu từ Hyperliquid (HTTP ${res.status})`);
  return res.json();
}

// ---------------- Danh sách hợp đồng và số liệu hiện tại ----------------
let ctxCache = null;
let ctxAt = 0;

async function contexts() {
  if (!ctxCache || Date.now() - ctxAt > 15_000) {
    const pending = post({ type: 'metaAndAssetCtxs' }).then(([meta, ctxs]) => (
      new Map(meta.universe.map((u, i) => [u.name, { ...u, ctx: ctxs[i] }]))));
    ctxCache = pending;
    ctxAt = Date.now();
    pending.catch(() => { ctxCache = null; });
  }
  return ctxCache;
}

async function assetOf(symbol) {
  const asset = (await contexts()).get(coinOf(symbol));
  if (!asset) throw new Error(`Hyperliquid không có hợp đồng ${coinOf(symbol)}`);
  return asset;
}

export async function fetchSymbolInfo() {
  return new Map([...(await contexts())].map(([coin, a]) => [`${coin}USDT`, {
    baseAsset: coin, quoteAsset: 'USDT', status: a.isDelisted ? 'BREAK' : 'TRADING',
  }]));
}

export async function fetchTradingSymbols() {
  return new Set([...(await fetchSymbolInfo())].filter(([, v]) => v.status === 'TRADING').map(([k]) => k));
}

export const fetchFuturesSymbols = fetchTradingSymbols;
export const baseAssetOf = async (symbol) => (await fetchSymbolInfo()).get(symbol)?.baseAsset ?? null;
export const symbolStatusOf = async (symbol) => (await fetchSymbolInfo()).get(symbol)?.status ?? null;

export function normalizeSymbol(input) {
  const s = String(input || '').trim().toUpperCase().replace(/[/\-_\s]/g, '');
  if (!s) throw new Error('Thiếu mã token');
  return `${coinOf(s)}USDT`;
}

export async function resolveSymbol(input) {
  const symbol = normalizeSymbol(input);
  const set = await fetchTradingSymbols().catch(() => null);
  if (set && !set.has(symbol)) throw new Error(`Hyperliquid không có hợp đồng ${coinOf(symbol)}`);
  return symbol;
}

const ticker = (coin, a) => {
  const price = Number(a.ctx.midPx ?? a.ctx.markPx);
  const open = Number(a.ctx.prevDayPx);
  return {
    symbol: `${coin}USDT`,
    lastPrice: price,
    priceChangePercent: open ? ((price - open) / open) * 100 : 0,
    highPrice: null,
    lowPrice: null,
    volume: Number(a.ctx.dayBaseVlm),
    quoteVolume: Number(a.ctx.dayNtlVlm),
  };
};

export const fetchAllTickers = async () => [...(await contexts())].map(([coin, a]) => ticker(coin, a));
export const fetchTicker24h = async (symbol) => ticker(coinOf(symbol), await assetOf(symbol));

export async function screenSymbols({ topVolume = 15, minQuoteVolumeUsd = 3e6 } = {}) {
  const rows = (await fetchAllTickers()).filter((t) => t.quoteVolume >= minQuoteVolumeUsd)
    .sort((a, b) => b.quoteVolume - a.quoteVolume);
  return { symbols: rows.slice(0, topVolume).map((r) => r.symbol), scanned: rows.length, totalPairs: rows.length, futuresFiltered: true };
}

// ---------------- Nến ----------------
const mapCandle = (k, now = Date.now()) => ({
  openTime: k.t,
  open: +k.o,
  high: +k.h,
  low: +k.l,
  close: +k.c,
  volume: +k.v,
  closeTime: k.T,
  quoteVolume: +k.v * +k.c,
  trades: k.n,
  closed: k.T < now,
  market: 'futures',
});

/** Nến từ `startTime`; Hyperliquid chỉ giữ khoảng 5000 nến gần nhất. */
export async function fetchCandlesSince(symbol, interval, startTime, count = 500) {
  if (!INTERVALS.includes(interval)) throw new Error(`Hyperliquid không có khung ${interval}`);
  const rows = await post({
    type: 'candleSnapshot',
    req: { coin: coinOf(symbol), interval, startTime, endTime: Date.now() },
  }, 20 + Math.ceil(count / 60));
  const now = Date.now();
  return rows.map((k) => mapCandle(k, now));
}

async function candles(symbol, interval, total) {
  const count = Math.min(Math.max(total, 50), 5000);
  const rows = await fetchCandlesSince(symbol, interval, Date.now() - count * INTERVAL_MS[interval], count);
  return rows.slice(-count);
}

/**
 * Nến Hyperliquid kèm khối lượng mua chủ động suy từ TỈ LỆ mua của nến Binance
 * cùng giờ (hai sàn khác khối lượng nên không chép thẳng con số).
 */
export async function fetchKlines(symbol, interval = '4h', limit = 500) {
  const [rows, other] = await Promise.all([
    candles(symbol, interval, limit),
    binanceKlines(symbol, interval, Math.min(limit, 1000)).catch(() => []),
  ]);
  const share = new Map(other.filter((c) => c.volume > 0).map((c) => [c.openTime, c.takerBuyVolume / c.volume]));
  return rows.map((c) => (share.has(c.openTime) ? { ...c, takerBuyVolume: c.volume * share.get(c.openTime) } : c));
}
export const fetchFuturesKlines = fetchKlines;
export const fetchKlinesHistory = (symbol, interval = '4h', total = 3000) => candles(symbol, interval, total);
export const fetchFuturesKlinesHistory = fetchKlinesHistory;

// ---------------- Sổ lệnh, phái sinh ----------------
export async function fetchOrderBookImbalance(symbol, _limit, wallMult = 4) {
  try {
    const book = await post({ type: 'l2Book', coin: coinOf(symbol) }, 2);
    const [bids, asks] = book.levels;
    const value = (lv) => +lv.px * +lv.sz;
    const bid = bids.reduce((s, lv) => s + value(lv), 0);
    const ask = asks.reduce((s, lv) => s + value(lv), 0);
    if (!(bid + ask)) return null;
    const mid = (+bids[0].px + +asks[0].px) / 2;
    const walls = (levels, side, total) => {
      const avg = total / levels.length;
      return levels.filter((lv) => value(lv) >= avg * wallMult)
        .sort((a, b) => value(b) - value(a)).slice(0, 3)
        .map((lv) => ({
          side, price: +lv.px, value: value(lv), ratioToAvg: value(lv) / avg,
          distancePct: ((+lv.px - mid) / mid) * 100,
        }));
    };
    return {
      bidValue: bid,
      askValue: ask,
      imbalance: (bid - ask) / (bid + ask),
      midPrice: mid,
      spreadPct: ((+asks[0].px - +bids[0].px) / mid) * 100,
      walls: [...walls(bids, 'bid', bid), ...walls(asks, 'ask', ask)],
      depthSpanPct: (((mid - +bids[bids.length - 1].px) + (+asks[asks.length - 1].px - mid)) / mid) * 50,
      levels: bids.length + asks.length,
    };
  } catch {
    return null;
  }
}


export async function fetchDerivatives(symbol) {
  try {
    const [{ ctx }, other] = await Promise.all([assetOf(symbol), binanceDerivatives(symbol)]);
    return {
      // Hyperliquid tính funding theo GIỜ; engine đặt ngưỡng theo kỳ 8 giờ.
      fundingRate: Number(ctx.funding) * 8,
      markPrice: Number(ctx.markPx),
      openInterest: Number(ctx.openInterest),
      // Hyperliquid không có lịch sử OI: lấy % thay đổi từ Binance.
      openInterestChangePct: other?.openInterestChangePct ?? null,
    };
  } catch {
    return null;
  }
}
