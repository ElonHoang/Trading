// Bối cảnh cho cột bên phải. Chỉ để đọc: không cộng điểm, không đổi quyết định.
// Nguồn miễn phí, không cần key: CoinGecko và alternative.me.

import { buildContext } from './core/src/analysis/context.js';

const TTL_MS = 10 * 60e3;
let cache = null;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Số liệu toàn thị trường. Nguồn nào lỗi thì phần đó là null. */
export async function marketOverview() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const [global, fear] = await Promise.all([
    getJson('https://api.coingecko.com/api/v3/global').catch(() => null),
    getJson('https://api.alternative.me/fng/').catch(() => null),
  ]);
  const value = {
    btcDominance: global?.data?.market_cap_percentage?.btc ?? null,
    marketCapChange24h: global?.data?.market_cap_change_percentage_24h_usd ?? null,
    fearGreed: fear?.data?.[0] ? Number(fear.data[0].value) : null,
  };
  // Chỉ giữ cache khi lấy được đủ, để lỗi mạng tạm thời không kẹt 10 phút.
  if (global && fear) cache = { at: Date.now(), value };
  return value;
}

/** Tokenomics, tin tức và rủi ro delist của một cặp (Kĩ năng 2 của repo). */
export async function tokenIntel(symbol) {
  const context = await buildContext(symbol).catch(() => null);
  if (!context) return null;
  const t = context.tokenomics;
  return {
    name: t?.name ?? context.baseAsset,
    rank: t?.marketCapRank ?? null,
    marketCapUsd: t?.marketCapUsd ?? null,
    circulatingSupply: t?.circulatingSupply ?? null,
    circulatingPercent: t?.circulatingPercent ?? null,
    fdvToMarketCap: t?.fdvToMarketCap ?? null,
    change7d: t?.priceChange7dPercent ?? null,
    news: (context.news?.items ?? []).slice(0, 3).map((n) => ({ title: n.title, tone: n.tone, source: n.source })),
    warnings: context.warnings.filter((w) => w.severity !== 'info').map((w) => w.text),
    supports: context.supports,
  };
}
