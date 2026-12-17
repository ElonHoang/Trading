// Sổ tài khoản giả lập. Thuần JS, không đọc ghi đĩa: bên gọi lo phần lưu.
//
// Mỗi kèo vào sổ đúng một lần với số vốn tại thời điểm mở, nên đổi cài đặt
// về sau không làm đổi lãi/lỗ của lệnh cũ.

const round = (v, d = 2) => Number(Number(v).toFixed(d));
const keyOf = (t) => `${t.symbol}|${t.openedAtCandle}`;

export function emptyAccount(startingBalance = 1000) {
  return { startingBalance, positions: {} };
}

/**
 * % lãi/lỗ trên vốn của một lệnh, chưa đòn bẩy, phí trừ trên mỗi lần thoát.
 * Đã chạm TP1 thì `partialFraction` chốt ở TP1, phần còn lại đóng ở giá `exit`.
 * Khác `tradeReturnPercent()` ở lệnh chạm TP cuối: hàm đó tính cả lệnh thoát ở
 * TP cuối, còn ở đây phần đã chốt tại TP1 vẫn giữ giá TP1.
 */
export function returnPercent(position, exit, hitTps, { partialFraction = 0.5, feePercent = 0.06 } = {}) {
  const dir = position.side === 'long' ? 1 : -1;
  const gain = (price) => ((price - position.entry) / position.entry) * 100 * dir - feePercent;
  const tp1 = position.targets?.[0];
  const part = tp1 && (hitTps ?? []).includes(tp1.label) ? partialFraction : 0;
  return round((part ? gain(tp1.price) * part : 0) + gain(exit) * (1 - part), 4);
}

/**
 * Cùng quy ước với bản tổng hợp ngày: thắng = đã chạm TP1, thua = SL trước TP1.
 * Lệnh đóng tay trước TP1 thì xét theo lãi/lỗ, nếu không cắt lỗ non sẽ không bị tính là thua.
 */
export function winStats(closed) {
  const early = (p) => !p.hitTps.length && (p.result === 'manual' || p.result === 'trail');
  const wins = closed.filter((p) => p.hitTps.length || (early(p) && p.pnlUsd > 0)).length;
  const losses = closed.filter((p) => (!p.hitTps.length && p.result === 'stopped') || (early(p) && p.pnlUsd < 0)).length;
  return {
    wins,
    losses,
    winRate: wins + losses ? round((wins / (wins + losses)) * 100, 1) : null,
    pnlUsd: round(closed.reduce((s, p) => s + p.pnlUsd, 0)),
  };
}

/** Thống kê từng mã, mã nhiều lệnh xếp trước. */
export function bySymbol(closed) {
  const groups = new Map();
  for (const p of closed) groups.set(p.symbol, [...(groups.get(p.symbol) ?? []), p]);
  return [...groups].map(([symbol, list]) => ({ symbol, count: list.length, ...winStats(list) }))
    .sort((a, b) => b.count - a.count || a.symbol.localeCompare(b.symbol));
}

/** Số dư sau mỗi lệnh đóng, theo thứ tự thời gian. */
export function balanceCurve(startingBalance, closed) {
  let balance = startingBalance;
  const sorted = [...closed].sort((a, b) => String(a.closedAt).localeCompare(String(b.closedAt)));
  return [balance, ...sorted.map((p) => (balance = round(balance + p.pnlUsd)))];
}

export function summary(account) {
  const all = Object.values(account.positions);
  const closed = all.filter((p) => p.status === 'closed');
  const open = all.filter((p) => p.status === 'open');
  const pnl = closed.reduce((s, p) => s + p.pnlUsd, 0);
  const balance = account.startingBalance + pnl;
  // Lệnh chờ cũng giữ chỗ vốn để khớp rồi không vượt số dư.
  const locked = all.filter((p) => p.status === 'open' || p.status === 'pending')
    .reduce((s, p) => s + p.amount, 0);
  return {
    startingBalance: account.startingBalance,
    balance: round(balance),
    free: round(balance - locked),
    pnlUsd: round(pnl),
    openCount: open.length,
    closedCount: closed.length,
    ...winStats(closed),
    bot: winStats(closed.filter((p) => !p.manual)),
    manual: winStats(closed.filter((p) => p.manual)),
  };
}

/**
 * Đối chiếu sổ với kèo đang mở và kèo đã chốt của monitor.
 * Trả về các sự kiện mới để bên gọi thông báo.
 */
export function syncAccount(account, { open, closed, amount, partialFraction, feePercent, others = {} }) {
  const events = [];
  const add = (call) => {
    // `others` là lệnh tự đặt: dùng chung một số vốn với lệnh của bot.
    const enough = summary({ ...account, positions: { ...others, ...account.positions } }).free >= amount;
    const position = {
      symbol: call.symbol,
      interval: call.interval,
      side: call.side,
      entry: call.entry,
      stopLoss: call.stopLoss,
      targets: call.targets,
      openedAt: call.openedAt,
      openedAtCandle: call.openedAtCandle,
      amount,
      hitTps: call.tpHit ?? [],
      status: enough ? 'open' : 'skipped',
    };
    account.positions[keyOf(call)] = position;
    return position;
  };

  for (const trade of closed) {
    let position = account.positions[keyOf(trade)];
    if (!position) position = add(trade);
    if (position.status !== 'open') continue;
    const hitTps = trade.result.hitTps ?? [];
    const percent = returnPercent(position, trade.result.lastPrice, hitTps, { partialFraction, feePercent });
    Object.assign(position, {
      status: 'closed',
      result: trade.result.status,
      hitTps,
      exit: trade.result.lastPrice,
      closedAt: trade.closedAt,
      pnlPercent: percent,
      pnlUsd: round((position.amount * percent) / 100),
    });
    events.push({ kind: 'closed', position });
  }

  for (const call of open) {
    const position = account.positions[keyOf(call)];
    if (!position) {
      const added = add(call);
      events.push({ kind: added.status === 'open' ? 'opened' : 'skipped', position: added });
    } else if (position.status === 'open') {
      position.hitTps = call.tpHit ?? position.hitTps;
    }
  }
  return events;
}
