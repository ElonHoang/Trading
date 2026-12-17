// Lệnh giả lập do người dùng tự đặt. Thuần JS: giá và thời gian do bên gọi đưa vào.
// Tách khỏi kèo của bot vì khớp theo giá trực tiếp, không theo nến đóng.

import { returnPercent } from './paper.js';

const round = (v, d) => Number(Number(v).toFixed(d));
export const roundPrice = (v) => Number(Number(v).toPrecision(6));

/**
 * Dựng lệnh và tính khối lượng theo mức rủi ro: dính SL thì mất đúng
 * `riskPercent`% số dư (chưa kể phí), trừ khi vốn trống không đủ.
 */
export function createOrder(input, { price, balance, free, takeProfitR = [0.75, 1.5, 2.25], now = Date.now() }) {
  const { symbol, market = 'spot', side, type } = input;
  if (side !== 'long' && side !== 'short') throw new Error('Chọn chiều Mua hoặc Bán');
  if (!(price > 0)) throw new Error('Chưa có giá trực tiếp cho mã này, thử lại sau vài giây');
  const long = side === 'long';
  const entry = type === 'limit' ? Number(input.entry) : price;
  const stopLoss = Number(input.stopLoss);
  const riskPercent = Number(input.riskPercent);
  if (!(entry > 0)) throw new Error('Giá vào không hợp lệ');
  if (type === 'limit' && (long ? entry >= price : entry <= price)) {
    throw new Error(long ? 'Lệnh chờ Mua phải đặt DƯỚI giá hiện tại' : 'Lệnh chờ Bán phải đặt TRÊN giá hiện tại');
  }
  if (!(stopLoss > 0) || (long ? stopLoss >= entry : stopLoss <= entry)) {
    throw new Error(long ? 'Cắt lỗ của lệnh Mua phải thấp hơn giá vào' : 'Cắt lỗ của lệnh Bán phải cao hơn giá vào');
  }
  if (!(riskPercent >= 0.1 && riskPercent <= 10)) throw new Error('Rủi ro phải từ 0,1% đến 10%');

  const distance = Math.abs(entry - stopLoss) / entry;
  const wanted = (balance * riskPercent) / 100 / distance;
  const amount = round(Math.min(wanted, free), 2);
  if (!(amount >= 1)) throw new Error('Không đủ vốn giả lập còn trống');
  const dir = long ? 1 : -1;
  const risk = Math.abs(entry - stopLoss);

  return {
    id: `manual|${now}`,
    manual: true,
    symbol,
    market,
    interval: 'tự đặt',
    side,
    type,
    entry: roundPrice(entry),
    stopLoss: roundPrice(stopLoss),
    targets: takeProfitR.map((r, i) => ({ label: `TP${i + 1}`, price: roundPrice(entry + dir * r * risk) })),
    amount,
    quantity: round(amount / entry, 6),
    riskUsd: round(amount * distance, 2),
    capped: wanted > free,
    hitTps: [],
    status: type === 'limit' ? 'pending' : 'open',
    createdAt: new Date(now).toISOString(),
    openedAt: type === 'limit' ? null : new Date(now).toISOString(),
    checkedAt: now,
  };
}

function finish(position, exit, result, fees, now) {
  const percent = returnPercent(position, exit, position.hitTps, fees);
  Object.assign(position, {
    status: 'closed',
    result,
    exit,
    closedAt: new Date(now).toISOString(),
    pnlPercent: percent,
    pnlUsd: round((position.amount * percent) / 100, 2),
  });
  return 'closed';
}

/**
 * Cho lệnh đi qua một khoảng giá (một tick thì high = low). Một khoảng chạm cả
 * SL lẫn TP thì tính là SL, giống backtest. Trả về loại sự kiện hoặc null.
 */
export function stepOrder(position, { high, low }, fees, now = Date.now()) {
  const long = position.side === 'long';
  const tp1 = position.targets[0];
  const stopOf = () => (position.hitTps.includes(tp1.label) ? position.entry : position.stopLoss);
  const stopped = () => (long ? low <= stopOf() : high >= stopOf());

  if (position.status === 'pending') {
    if (!(long ? low <= position.entry : high >= position.entry)) return null;
    position.status = 'open';
    position.openedAt = new Date(now).toISOString();
    // Ngay trong khoảng khớp lệnh chỉ xét phía bất lợi, không ghi nhận TP.
    return stopped() ? finish(position, position.stopLoss, 'stopped', fees, now) : 'filled';
  }
  if (position.status !== 'open') return null;
  if (stopped()) {
    return finish(position, stopOf(), position.hitTps.length ? 'breakeven' : 'stopped', fees, now);
  }
  let progressed = false;
  for (const target of position.targets) {
    if (!position.hitTps.includes(target.label) && (long ? high >= target.price : low <= target.price)) {
      position.hitTps.push(target.label);
      progressed = true;
    }
  }
  const last = position.targets[position.targets.length - 1];
  if (position.hitTps.includes(last.label)) return finish(position, last.price, 'target', fees, now);
  return progressed ? 'progress' : null;
}

/** Đóng tay lệnh đang mở theo giá thị trường, hoặc huỷ lệnh chờ. */
export function closeOrder(position, price, fees, now = Date.now()) {
  if (position.status === 'pending') {
    position.status = 'cancelled';
    return 'cancelled';
  }
  if (position.status !== 'open') return null;
  if (!(price > 0)) throw new Error('Chưa có giá trực tiếp để đóng lệnh');
  return finish(position, price, 'manual', fees, now);
}
