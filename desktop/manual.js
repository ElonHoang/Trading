// Lệnh giả lập do người dùng tự đặt. Thuần JS: giá và thời gian do bên gọi đưa vào.
// Tách khỏi kèo của bot vì khớp theo giá trực tiếp, không theo nến đóng.

import { returnPercent } from './paper.js';

const round = (v, d) => Number(Number(v).toFixed(d));
export const roundPrice = (v) => Number(Number(v).toPrecision(6));

/** TP xa nhất do người dùng kéo; các mốc trước giữ đúng tỉ lệ R. */
function targetsFor(entry, takeProfit, multiples) {
  const max = multiples[multiples.length - 1];
  return multiples.map((r, i) => ({ label: `TP${i + 1}`, price: roundPrice(entry + ((takeProfit - entry) * r) / max) }));
}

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
  const takeProfit = input.takeProfit == null
    ? entry + dir * takeProfitR[takeProfitR.length - 1] * risk : Number(input.takeProfit);
  if (!(takeProfit > 0) || (long ? takeProfit <= entry : takeProfit >= entry)) {
    throw new Error(long ? 'Chốt lời của lệnh Mua phải cao hơn giá vào' : 'Chốt lời của lệnh Bán phải thấp hơn giá vào');
  }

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
    targets: targetsFor(entry, takeProfit, takeProfitR),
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
  // Đã chạm TP1 thì SL ít nhất ở giá vào; SL người dùng dời xa hơn về phía lãi vẫn giữ.
  const stopOf = () => (position.hitTps.includes(tp1.label)
    ? Math[long ? 'max' : 'min'](position.entry, position.stopLoss) : position.stopLoss);
  const resultOf = (stop) => {
    if (long ? stop > position.entry : stop < position.entry) return 'trail';
    return position.hitTps.length ? 'breakeven' : 'stopped';
  };
  const stopped = () => (long ? low <= stopOf() : high >= stopOf());

  if (position.status === 'pending') {
    if (!(long ? low <= position.entry : high >= position.entry)) return null;
    position.status = 'open';
    position.openedAt = new Date(now).toISOString();
    // Ngay trong khoảng khớp lệnh chỉ xét phía bất lợi, không ghi nhận TP.
    return stopped() ? finish(position, stopOf(), resultOf(stopOf()), fees, now) : 'filled';
  }
  if (position.status !== 'open') return null;
  if (stopped()) {
    return finish(position, stopOf(), resultOf(stopOf()), fees, now);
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

/**
 * Sửa lệnh đang chờ hoặc đang mở. Lệnh đã khớp chỉ được SIẾT cắt lỗ, không nới,
 * đúng kỷ luật của chiến lược.
 */
export function editOrder(position, changes, price, takeProfitR = [0.75, 1.5, 2.25]) {
  if (position.status !== 'open' && position.status !== 'pending') throw new Error('Lệnh đã đóng');
  if (!(price > 0)) throw new Error('Chưa có giá trực tiếp, thử lại sau vài giây');
  const long = position.side === 'long';
  const pending = position.status === 'pending';
  const above = (a, b) => (long ? a > b : a < b);   // a nằm phía lãi so với b
  const entry = pending && changes.entry != null ? roundPrice(changes.entry) : position.entry;
  const stopLoss = changes.stop != null ? roundPrice(changes.stop) : position.stopLoss;
  const last = position.targets[position.targets.length - 1].price;
  const takeProfit = changes.target != null ? Number(changes.target) : entry + (last - position.entry);

  if (pending) {
    if (!above(price, entry)) throw new Error('Giá chờ phải nằm phía chưa khớp so với giá hiện tại');
    if (!above(entry, stopLoss)) throw new Error('Cắt lỗ nằm sai phía so với giá vào');
    if (!above(takeProfit, entry)) throw new Error('Chốt lời nằm sai phía so với giá vào');
  } else {
    if (changes.stop != null && !above(stopLoss, position.stopLoss)) {
      throw new Error('Lệnh đã khớp không được nới cắt lỗ');
    }
    if (changes.stop != null && !above(price, stopLoss)) throw new Error('Cắt lỗ đã vượt giá hiện tại');
    if (changes.target != null && !(above(takeProfit, price) && above(takeProfit, entry))) {
      throw new Error('Chốt lời phải nằm phía trước giá hiện tại');
    }
  }

  const targets = changes.target != null || entry !== position.entry
    ? targetsFor(entry, takeProfit, takeProfitR) : position.targets;
  // Mốc đã chạm thì giữ nguyên giá, vì phần đó đã chốt rồi.
  position.targets = targets.map((t, i) => (position.hitTps.includes(t.label) ? position.targets[i] : t));
  Object.assign(position, { entry, stopLoss });
  position.quantity = round(position.amount / entry, 6);
  position.riskUsd = round((position.amount * Math.abs(entry - stopLoss)) / entry, 2);
  return position;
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
