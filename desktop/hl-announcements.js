// prepare.js chép đè lên core/src/data/announcements.js: app không đọc thông báo
// của Binance nữa, chỉ kiểm tra hợp đồng còn giao dịch trên Hyperliquid không.

import { symbolStatusOf } from './binance.js';

export const fetchDelistAnnouncements = async () => [];
export const fetchListingAnnouncements = async () => [];
export const findNonTradingPairs = async () => [];

export async function fetchDelistRisk(symbol) {
  const status = await symbolStatusOf(symbol).catch(() => null);
  return {
    symbolStatus: status,
    statusIsTrading: status === 'TRADING',
    announcementsChecked: 0,
    matchedAnnouncements: [],
    unparsedNotices: [],
    sourceAvailable: status != null,
  };
}
