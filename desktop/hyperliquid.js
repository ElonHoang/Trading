// Đặt lệnh trên Hyperliquid TESTNET (tiền thử). `isTestnet: true` được ghi cứng.
//
// Bất biến: không để vị thế nào tồn tại mà thiếu cắt lỗ. Vào lệnh xong đặt SL/TP
// ngay trên sàn; đặt không được thì đóng vị thế ngay. Ký quỹ tách riêng
// (isolated); đòn bẩy theo cài đặt, mặc định 1x, tối đa 5x.

import { randomBytes } from 'node:crypto';
import { HttpTransport, InfoClient, ExchangeClient } from '@nktkas/hyperliquid';
import { walletFromKey } from './hl-wallet.js';
import { readJson, writeJson, createQueue } from './common.js';
import './renderer/common.js';

const MIN_USDT = 12;   // sàn yêu cầu lệnh tối thiểu 10 USDC, chừa phần trượt giá

const testnetClients = () => {
  const transport = new HttpTransport({ isTestnet: true });
  return {
    info: new InfoClient({ transport }),
    exchangeFor: (wallet) => new ExchangeClient({ transport, wallet }),
  };
};

/** Giá hợp lệ: tối đa 5 chữ số có nghĩa và 6 − szDecimals số lẻ. */
export function roundPx(price, szDecimals) {
  if (price >= 100000) return String(Math.round(price));
  return String(Number(Number(price.toPrecision(5)).toFixed(6 - szDecimals)));
}

const cloid = () => `0x${randomBytes(16).toString('hex')}`;
/** Sàn đã trả lời "không" thì kết quả rõ ràng; còn lại là chưa biết. */
const rejected = (error) => error.name === 'ApiRequestError';

export function createHyperliquid({
  file, clients = testnetClients(), now = Date.now, onEvent = () => {},
  getLimits = async () => globalThis.Yii.TESTNET,
}) {
  const { info, exchangeFor } = clients;
  let exchange = null;
  let wallet = null;      // { agent, user }
  let account = null;     // { balance, free }
  let positions = null;
  let error = null;
  let limits = { ...globalThis.Yii.TESTNET, minUsdt: MIN_USDT };
  const refresh = async () => { limits = { ...(await getLimits()), minUsdt: MIN_USDT }; };

  const serial = createQueue();

  async function load() {
    positions ??= await readJson(file, []);
    return positions;
  }

  const save = () => writeJson(file, positions);

  async function market(coin) {
    const { universe } = await info.meta();
    const asset = universe.findIndex((u) => u.name === coin);
    if (asset < 0 || universe[asset].isDelisted) throw new Error(`Testnet Hyperliquid không có ${coin}`);
    const price = Number((await info.allMids())[coin]);
    if (!(price > 0)) throw new Error(`Chưa có giá ${coin} trên testnet`);
    return { asset, szDecimals: universe[asset].szDecimals, price };
  }

  async function state() {
    const data = await info.clearinghouseState({ user: wallet.user });
    account = { balance: Number(data.marginSummary.accountValue), free: Number(data.withdrawable) };
    return new Map(data.assetPositions.map((a) => [a.position.coin, Number(a.position.szi)]));
  }

  function today() {
    const day = new Date(now()).toDateString();
    const sameDay = (t) => t && new Date(t).toDateString() === day;
    const list = positions ?? [];
    return {
      count: list.filter((p) => sameDay(p.createdAt)).length,
      loss: -list.filter((p) => sameDay(p.closedAt) && p.pnl < 0).reduce((sum, p) => sum + p.pnl, 0),
    };
  }

  async function check({ coin, side, usdt, stopPercent, takePercent }) {
    if (!exchange) throw new Error('Chưa kết nối ví');
    await load();
    await refresh();
    const amount = Number(usdt);
    const stop = Number(stopPercent);
    const take = Number(takePercent);
    if (side !== 'long' && side !== 'short') throw new Error('Chọn Long hoặc Short');
    if (!(amount >= limits.minUsdt && amount <= limits.maxUsdt)) {
      throw new Error(`Vốn mỗi lệnh từ ${limits.minUsdt} đến ${limits.maxUsdt} USDC`);
    }
    if (!(stop >= 0.5 && stop <= 20)) throw new Error('Cắt lỗ từ 0,5% đến 20%');
    // Cắt lỗ phải khớp trước khi sàn thanh lý.
    if (stop * limits.leverage > 80) throw new Error(`Đòn bẩy ${limits.leverage}x thì cắt lỗ tối đa ${80 / limits.leverage}%`);
    if (!(take >= 0.5 && take <= 50)) throw new Error('Chốt lời từ 0,5% đến 50%');
    const { count, loss } = today();
    if (count >= limits.maxPerDay) throw new Error(`Đã đủ ${limits.maxPerDay} lệnh hôm nay`);
    if (loss >= limits.maxDailyLoss) throw new Error(`Đã lỗ quá ${limits.maxDailyLoss} USDC hôm nay, dừng vào lệnh`);
    const m = await market(coin);
    // Vị thế mở ngoài app cũng tính: gộp vào sẽ làm SL của app đóng nhầm cả phần kia.
    if (positions.some((p) => p.coin === coin && p.state !== 'closed') || (await state()).get(coin)) {
      throw new Error(`${coin} đang có vị thế`);
    }
    const long = side === 'long';
    return {
      coin, side, leverage: limits.leverage, usdt: amount, stopPercent: stop, takePercent: take, price: m.price,
      asset: m.asset, szDecimals: m.szDecimals,
      size: (Math.floor((amount / m.price) * 10 ** m.szDecimals) / 10 ** m.szDecimals).toFixed(m.szDecimals),
      stopPrice: roundPx(m.price * (1 + (long ? -stop : stop) / 100), m.szDecimals),
      takePrice: roundPx(m.price * (1 + (long ? take : -take) / 100), m.szDecimals),
    };
  }

  const finish = (p, data) => Object.assign(p, data, { state: 'closed', closedAt: now() });

  /** Tính lãi/lỗ từ các lần khớp thật trên sàn. Chưa thấy lần đóng thì đợi. */
  async function settle(p, result) {
    const fills = (await info.userFillsByTime({ user: wallet.user, startTime: p.createdAt - 1000 }))
      .filter((f) => f.coin === p.coin);
    const closing = fills.filter((f) => !f.dir.startsWith('Open'));
    if (!closing.length) {
      p.goneAt ??= now();
      if (now() - p.goneAt > 60_000) finish(p, { result: result ?? 'ngoai-app', pnl: null });
      return;
    }
    const pnl = closing.reduce((s, f) => s + Number(f.closedPnl), 0) - fills.reduce((s, f) => s + Number(f.fee), 0);
    const oid = closing[closing.length - 1].oid;
    finish(p, {
      result: result ?? (oid === p.slOid ? 'cat-lo' : oid === p.tpOid ? 'chot-loi' : 'ngoai-app'),
      pnl: Number(pnl.toFixed(4)),
    });
  }

  async function cancelLeftovers(p) {
    for (const o of [p.slOid, p.tpOid]) {
      if (o) await exchange.cancel({ cancels: [{ a: p.asset, o }] }).catch(() => {});
    }
  }

  /** Lệnh giới hạn IOC giá rộng = lệnh thị trường của Hyperliquid. */
  const ioc = (asset, buy, price, size, szDecimals, reduceOnly, c) => exchange.order({
    orders: [{
      a: asset, b: buy, p: roundPx(price * (buy ? 1 + (limits.slippagePercent / 100) : 1 - (limits.slippagePercent / 100)), szDecimals), s: size,
      r: reduceOnly, t: { limit: { tif: 'Ioc' } }, c,
    }],
    grouping: 'na',
  });

  async function flatten(p, result) {
    const size = (await state()).get(p.coin);
    if (size) {
      const m = await market(p.coin);
      try {
        await ioc(p.asset, size < 0, m.price, Math.abs(size).toFixed(m.szDecimals), m.szDecimals, true, cloid());
      } catch (e) {
        if (rejected(e)) throw new Error(`Sàn không đóng được: ${e.message}`);
      }
      if ((await state()).get(p.coin)) throw new Error(`${p.coin} chưa đóng hết, thử lại`);
    }
    await cancelLeftovers(p);
    await settle(p, result);
    if (p.state !== 'closed') finish(p, { result, pnl: null });
  }

  /** Đặt SL/TP trên sàn; chỉ coi là xong khi thấy SL nằm trong sổ lệnh chờ. */
  async function protect(p) {
    const long = p.side === 'long';
    const m = await market(p.coin);
    p.stopPrice = roundPx(p.entry * (1 + (long ? -p.stopPercent : p.stopPercent) / 100), m.szDecimals);
    p.takePrice = roundPx(p.entry * (1 + (long ? p.takePercent : -p.takePercent) / 100), m.szDecimals);
    const ids = { sl: cloid(), tp: cloid() };
    const leg = (tpsl, price) => ({
      a: p.asset, b: !long, s: p.size, r: true, c: ids[tpsl],
      p: roundPx(Number(price) * (long ? 1 - 5 * (limits.slippagePercent / 100) : 1 + 5 * (limits.slippagePercent / 100)), m.szDecimals),
      t: { trigger: { isMarket: true, triggerPx: price, tpsl } },
    });
    let failure = null;
    try {
      await exchange.order({ orders: [leg('sl', p.stopPrice), leg('tp', p.takePrice)], grouping: 'positionTpsl' });
    } catch (e) {
      failure = e;
    }
    const open = await info.frontendOpenOrders({ user: wallet.user });
    p.slOid = open.find((o) => o.cloid === ids.sl)?.oid ?? null;
    p.tpOid = open.find((o) => o.cloid === ids.tp)?.oid ?? null;
    if (!p.slOid) throw failure ?? new Error('Sàn không giữ lệnh cắt lỗ');
    p.state = 'open';
  }

  async function secure(p) {
    try {
      await protect(p);
      await save();
    } catch (e) {
      try {
        await flatten(p, 'huy-do-thieu-sl');
        await save();
      } catch {
        await save();
        onEvent('CẢNH BÁO: vị thế chưa có cắt lỗ', `${p.coin}: hãy bấm Đóng ngay`);
        throw new Error(`${p.coin} đang mở mà CHƯA CÓ CẮT LỖ và chưa đóng được. Bấm Đóng ngay.`);
      }
      throw new Error(`Không đặt được cắt lỗ (${e.message}); đã đóng vị thế`);
    }
  }

  async function open(input) {
    const plan = await check(input);
    try {
      await exchange.updateLeverage({ asset: plan.asset, isCross: false, leverage: plan.leverage });
    } catch (e) {
      throw new Error(`Không đặt được đòn bẩy ${plan.leverage}x nên không vào lệnh: ${e.message}`);
    }
    const p = {
      id: cloid(), coin: plan.coin, side: plan.side, asset: plan.asset, usdt: plan.usdt,
      stopPercent: plan.stopPercent, takePercent: plan.takePercent, state: 'opening', createdAt: now(),
    };
    positions.push(p);
    await save();   // ghi trước khi gửi: tắt máy giữa chừng vẫn còn dấu để dò lại
    let filled;
    try {
      const res = await ioc(plan.asset, plan.side === 'long', plan.price, plan.size, plan.szDecimals, false, p.id);
      filled = res.response.data.statuses[0].filled;
    } catch (e) {
      if (rejected(e)) {
        positions.splice(positions.indexOf(p), 1);
        await save();
        throw new Error(`Sàn từ chối: ${e.message}`);
      }
      throw new Error('Mất kết nối khi vào lệnh; app sẽ tự dò lại trên sàn');
    }
    Object.assign(p, { state: 'unprotected', entry: Number(filled.avgPx), size: filled.totalSz });
    await save();
    await secure(p);
  }

  async function syncOne(p, sizes) {
    if (p.state === 'opening') {
      const found = await info.orderStatus({ user: wallet.user, oid: p.id });
      const size = sizes.get(p.coin);
      if (found.status === 'unknownOid') positions.splice(positions.indexOf(p), 1);
      else if (!size) finish(p, { result: 'khong-khop', pnl: 0 });
      else {
        const m = await market(p.coin);
        const fills = await info.userFillsByTime({ user: wallet.user, startTime: p.createdAt - 1000 });
        const first = fills.find((f) => f.coin === p.coin && f.dir.startsWith('Open'));
        Object.assign(p, { state: 'unprotected', entry: Number(first?.px ?? m.price), size: Math.abs(size).toFixed(m.szDecimals) });
        await secure(p);
      }
      return;
    }
    if (!sizes.get(p.coin)) {
      await settle(p);
      if (p.state === 'closed') {
        await cancelLeftovers(p);
        onEvent(`Hyperliquid testnet: ${p.coin} đã đóng`, p.pnl == null ? '' : `${p.pnl >= 0 ? '+' : ''}${p.pnl.toFixed(2)} USDC`);
      }
      return;
    }
    if (p.state === 'open') {
      const orders = await info.frontendOpenOrders({ user: wallet.user });
      if (!orders.some((o) => o.oid === p.slOid)) {
        p.state = 'unprotected';
        onEvent('CẢNH BÁO: vị thế mất cắt lỗ', `${p.coin}: mở app để kiểm tra`);
      }
    }
  }

  async function sync() {
    if (!exchange) return;
    try {
      await load();
      const sizes = await state();
      for (const p of positions.filter((x) => x.state !== 'closed')) await syncOne(p, sizes);
      await save();
      error = null;
    } catch (e) {
      error = e.message;
    }
  }

  async function close(id) {
    await load();
    const p = positions.find((x) => x.id === id);
    if (!p || p.state === 'closed') throw new Error('Lệnh đã đóng');
    if (p.state === 'opening') throw new Error('Đang chờ sàn xác nhận, thử lại sau');
    try {
      await flatten(p, 'dong-tay');
    } finally {
      await save();
    }
  }

  return {
    /** Chỉ nhận key của API wallet: nó đặt lệnh được nhưng không rút tiền được. */
    connect: ({ privateKey }) => serial(async () => {
      const agent = walletFromKey(privateKey);
      const role = await info.userRole({ user: agent.address });
      if (role.role === 'user' || role.role === 'vault' || role.role === 'subAccount') {
        throw new Error('Đây là key của ví chính. Chỉ dùng key của API wallet (tạo trên trang Hyperliquid testnet).');
      }
      if (role.role !== 'agent') throw new Error('API wallet này chưa được ví chính uỷ quyền trên testnet');
      wallet = { agent: agent.address, user: role.data.user };
      exchange = exchangeFor(agent);
      await load();
      error = null;
      await sync();
    }),
    disconnect: () => serial(async () => { exchange = null; wallet = null; account = null; error = null; }),
    preview: (input) => serial(() => check(input)),
    open: (input) => serial(async () => {
      try { await open(input); } finally { if (exchange) await state().catch(() => {}); }
    }),
    close: (id) => serial(() => close(id)),
    closeAll: () => serial(async () => {
      await load();
      const failed = [];
      for (const p of positions.filter((x) => x.state !== 'closed')) {
        try { await close(p.id); } catch (e) { failed.push(`${p.coin}: ${e.message}`); }
      }
      if (failed.length) throw new Error(failed.join(' · '));
    }),
    sync: () => serial(sync),
    status: async () => {
      await load();
      await refresh();
      return {
        connected: Boolean(exchange), wallet, account, error, limits, today: today(),
        positions: positions.slice(-50).reverse(),
      };
    },
  };
}
