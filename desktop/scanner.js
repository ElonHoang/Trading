// Vòng quét của app: dùng lại nguyên monitor + engine của repo, chỉ thay phần
// thông báo Telegram bằng sổ giả lập. KHÔNG có đường nào đặt lệnh thật.
//
// Phải đặt process.env.TRADING_DATA_DIR TRƯỚC khi import module này.

import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { analyze } from './core/src/analysis/engine.js';
import { buildContext } from './core/src/analysis/context.js';
import { buildSetup, buildProjections, buildLimitPlan } from './core/src/analysis/setup.js';
import { applyActiveTuning, readAutoRetuneState } from './core/src/analysis/auto-retune.js';
import { loadStrategy, DATA_DIR } from './core/src/config.js';
import { resolveSymbol, fetchFuturesSymbols, fetchCandlesSince } from './core/src/data/binance.js';
import { assertAllowedTradeSymbol, automaticTradeTargets, tradeSymbols } from './core/src/data/trading-universe.js';
import { readMonitorState, saveMonitorState } from './core/src/data/monitor-state.js';
import { readOpenCalls } from './core/src/data/open-calls.js';
import { loadModel } from './core/src/ml/model-store.js';
import { createMonitor } from './core/src/telegram/monitor.js';
import { emptyAccount, syncAccount, summary, returnPercent, bySymbol, balanceCurve } from './paper.js';
import { fetchTelegram } from './telegram.js';
import { createLiveFeed, touchesLevel } from './live.js';
import { createOrder, stepOrder, closeOrder, editOrder } from './manual.js';
import { marketOverview, tokenIntel } from './intel.js';
import { readJson, writeJson, createQueue } from './common.js';
import './renderer/common.js';

// Giữ khớp với CALL_INTERVALS trong src/telegram/alerts-once.js và bot.js.
const CALL_INTERVALS = ['4h', '1h'];
const CANDLES = 300;

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ACCOUNT_FILE = path.join(DATA_DIR, 'paper-account.json');
const MANUAL_FILE = path.join(DATA_DIR, 'manual-orders.json');
const STATE_FILES = ['manual-orders.json', 'paper-account.json', 'open-calls.json', 'monitor-state.json', 'auto-retune.json'];

async function defaultSettings() {
  const s = await loadStrategy();
  return {
    startingBalance: 1000,
    amount: s.dailyReview?.assumedCapitalPerTradeUsd ?? 200,
    minAbsScore: s.alerts?.minAbsScore ?? 35,
    pollSeconds: s.alerts?.pollSeconds ?? 300,
    symbols: tradeSymbols(s),
    notifications: true,
    // Khung 1h kiểm thử cho kỳ vọng âm (xem CLAUDE.md), nên mặc định chỉ vào lệnh 4h.
    only4h: true,
    autoStart: false,
    // Bản clone repo trạng thái của runner; để trống là tắt đồng bộ.
    telegramDir: existsSync(path.join(os.homedir(), 'Trading-state')) ? path.join(os.homedir(), 'Trading-state') : '',
    extraCoins: '',
    testnet: { ...globalThis.Yii.TESTNET },
    welcome: { ...globalThis.Yii.WELCOME },
  };
}

export async function readSettings() {
  const base = await defaultSettings();
  const saved = await readJson(SETTINGS_FILE, {});
  return {
    ...base,
    ...saved,
    testnet: { ...base.testnet, ...saved.testnet },
    welcome: { ...base.welcome, ...saved.welcome },
  };
}

/** "pepe, avax" -> ["PEPEUSDT", "AVAXUSDT"]. */
const parseCoins = (text) => [...new Set(String(text ?? '').split(/[\s,;]+/).filter(Boolean)
  .map((c) => `${globalThis.Yii.coinOf(c.toUpperCase())}USDT`))];

/** Danh sách gốc của chiến lược cộng các mã người dùng tự thêm. */
export const allSymbols = (strategy, settings) => [...new Set([...tradeSymbols(strategy), ...parseCoins(settings.extraCoins)])];

/** Kiểm tra giá trị người dùng nhập; sai thì báo lỗi thay vì lưu. */
export async function saveSettings(input) {
  const base = await defaultSettings();
  const number = (value, min, max, label) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} phải từ ${min} đến ${max}`);
    return n;
  };
  const old = await readSettings();
  const extra = parseCoins(input.extraCoins);
  for (const symbol of extra) await resolveSymbol(symbol);   // báo lỗi nếu sàn không có
  const added = extra.filter((s) => !parseCoins(old.extraCoins).includes(s));
  const symbols = [...new Set([...base.symbols, ...extra])]
    .filter((s) => (input.symbols ?? []).includes(s) || added.includes(s));
  if (!symbols.length) throw new Error('Phải chọn ít nhất một mã');
  const t = { ...old.testnet, ...input.testnet };
  const w = { ...old.welcome, ...input.welcome };
  const settings = {
    startingBalance: number(input.startingBalance, 10, 1e9, 'Vốn ban đầu'),
    amount: number(input.amount, 1, 1e9, 'Vốn mỗi lệnh'),
    minAbsScore: number(input.minAbsScore, 0, 100, 'Điểm tối thiểu'),
    pollSeconds: number(input.pollSeconds, 60, 3600, 'Chu kỳ quét (giây)'),
    symbols,
    notifications: Boolean(input.notifications),
    only4h: Boolean(input.only4h),
    autoStart: Boolean(input.autoStart),
    telegramDir: String(input.telegramDir ?? '').trim(),
    extraCoins: extra.map(globalThis.Yii.coinOf).join(', '),
    testnet: {
      maxUsdt: number(t.maxUsdt, 12, 10000, 'Vốn tối đa mỗi lệnh testnet'),
      maxPerDay: number(t.maxPerDay, 1, 100, 'Số lệnh testnet mỗi ngày'),
      maxDailyLoss: number(t.maxDailyLoss, 1, 100000, 'Mức lỗ dừng trong ngày'),
      slippagePercent: number(t.slippagePercent, 0.1, 5, 'Trượt giá cho phép (%)'),
      leverage: Math.round(number(t.leverage, 1, 5, 'Đòn bẩy')),
      defaultUsdt: number(t.defaultUsdt, 12, 10000, 'Vốn điền sẵn'),
    },
    welcome: {
      greeting: String(w.greeting).trim().slice(0, 60),
      title: String(w.title).trim().slice(0, 40),
      intro: String(w.intro).trim().slice(0, 200),
      tips: String(w.tips).trim().slice(0, 1000),
      seconds: number(w.seconds, 0, 30, 'Thời gian màn chào (giây)'),
    },
  };
  if (settings.telegramDir && !existsSync(path.join(settings.telegramDir, '.git'))) {
    throw new Error('Thư mục Trading-state phải là một bản git clone');
  }
  await writeJson(SETTINGS_FILE, settings);
  return settings;
}

const keyOf = (p) => p.id ?? `${p.symbol}|${p.openedAtCandle}`;

export function createScanner({ notify = () => {}, onChange = () => {}, onLive = () => {} } = {}) {
  const signals = new Map();   // symbol -> dòng hiển thị
  const logs = [];
  let lastScanAt = null;
  let scanning = false;
  let timer = null;
  let paused = false;
  // Mọi thao tác ghi sổ xếp hàng một, để "đặt lại" không chen giữa lượt quét.
  const enqueue = createQueue();

  const log = (message) => {
    logs.unshift(`${new Date().toLocaleTimeString('vi-VN')} ${message}`);
    logs.length = Math.min(logs.length, 100);
  };

  // ---------------- Kèo của bot Telegram (chỉ đọc) ----------------
  let telegram = { open: [], closed: [], error: null, at: null };
  let seen = null;           // kèo đã biết, để chỉ báo kèo MỚI
  let telegramBusy = false;

  async function syncTelegram() {
    if (telegramBusy) return;
    telegramBusy = true;
    try {
      const { telegramDir } = await readSettings();
      if (!telegramDir) telegram = { open: [], closed: [], error: null, at: null };
      else {
        const strategy = await loadStrategy();
        telegram = await fetchTelegram(telegramDir, {
          partialFraction: strategy.risk?.partialFraction,
          feePercent: strategy.dailyReview?.feePercent,
        });
        const keys = telegram.open.map((c) => c.key);
        for (const c of telegram.open) {
          if (seen && !seen.has(c.key)) {
            notify('Kèo Telegram mới', `${c.side === 'long' ? '▲ MUA' : '▼ BÁN'} ${c.symbol} ${c.interval} tại ${c.entry}`);
          }
          live.watch(c.symbol, signals.get(c.symbol)?.market);
        }
        seen = new Set(keys);
      }
    } catch (error) {
      telegram = { ...telegram, error: error.message };
      log(`Đồng bộ Telegram: ${error.message}`);
    } finally {
      telegramBusy = false;
      onChange();
    }
  }
  const telegramTimer = setInterval(syncTelegram, 5 * 60e3);

  // ---------------- Giá trực tiếp ----------------
  const prices = new Map();    // symbol -> { price, change24h, at }
  const running = new Map();   // symbol|interval -> nến đang chạy
  let openPositions = [];
  let fees = {};
  let quickOnly = false;       // lượt này chỉ soát kèo đang mở
  let wanted = null;           // 'full' | 'quick' đang chờ chạy
  let wantedTimer = null;
  const touchedAt = new Map();

  /** Gom nhiều sự kiện sát nhau (nhiều mã đóng nến cùng lúc) thành một lượt. */
  function requestScan(kind, delay) {
    if (paused) return;
    if (wanted !== 'full') wanted = kind;
    clearTimeout(wantedTimer);
    wantedTimer = setTimeout(() => {
      if (scanning) return requestScan(wanted, 3000);
      const next = wanted;
      wanted = null;
      return scan({ quick: next === 'quick' });
    }, delay);
  }

  // ---------------- Lệnh tự đặt ----------------
  // Có hàng đợi riêng để khớp giá không phải chờ lượt quét (mất cả phút).
  let manual = null;           // { id: lệnh }
  const manualQueue = createQueue((error) => log(`Lệnh tự đặt: ${error.message}`));
  const onManual = (job) => manualQueue(async () => {
    if (!manual) manual = await readJson(MANUAL_FILE, {});
    return job();
  });
  const saveManual = () => writeJson(MANUAL_FILE, manual);
  const active = () => Object.values(manual ?? {}).filter((p) => p.status === 'open' || p.status === 'pending');

  async function orderFees() {
    const strategy = await loadStrategy();
    return { partialFraction: strategy.risk?.partialFraction, feePercent: strategy.dailyReview?.feePercent };
  }

  function announce(event, p) {
    if (event === 'filled') notify('Khớp lệnh chờ giả lập', `${p.symbol} tại ${p.entry}`);
    if (event === 'progress') notify('Chạm chốt lời', `${p.symbol}: ${p.hitTps.join(', ')}`);
    if (event === 'closed') notify('Đóng lệnh giả lập', `${p.symbol}: ${p.pnlUsd >= 0 ? '+' : ''}${p.pnlUsd} USD`);
  }

  function matchPrice(symbol, price) {
    if (!active().some((p) => p.symbol === symbol)) return;
    onManual(async () => {
      const fee = await orderFees();
      let changed = false;
      for (const p of active().filter((x) => x.symbol === symbol)) {
        // Còn đang dò lại quá khứ thì không nhảy cóc qua giá hiện tại.
        if (Date.now() - p.checkedAt > 90_000) continue;
        const event = stepOrder(p, { high: price, low: price }, fee);
        if (Date.now() - p.checkedAt > 30_000 || event) changed = true;
        p.checkedAt = Date.now();
        if (event) { announce(event, p); onChange(); }
      }
      if (changed) await saveManual();
    }).catch(() => {});
  }

  /** Dò nến 1 phút cho quãng app tắt, máy ngủ hoặc mất mạng. */
  let catchingUp = false;
  function catchUp() {
    if (catchingUp) return;
    catchingUp = true;
    onManual(async () => {
      const fee = await orderFees();
      let changed = false;
      for (const p of active()) {
        live.watch(p.symbol, p.market);
        if (Date.now() - p.checkedAt <= 90_000) continue;
        while (Date.now() - p.checkedAt > 90_000 && (p.status === 'open' || p.status === 'pending')) {
          const rows = await fetchCandlesSince(p.symbol, '1m', p.checkedAt, 1000);
          if (!rows.length) break;
          for (const row of rows) {
            const event = stepOrder(p, { high: row.high, low: row.low }, fee, row.openTime);
            if (event) announce(event, p);
          }
          const next = Math.min(Date.now(), rows[rows.length - 1].openTime + 60_000);
          if (next <= p.checkedAt) break;
          p.checkedAt = next;
          changed = true;
        }
        if (changed) p.checkedAt = Math.max(p.checkedAt, Date.now() - 60_000);
      }
      if (changed) { await saveManual(); onChange(); }
    }).catch(() => {}).finally(() => { catchingUp = false; });
  }

  async function orderContext(symbol) {
    const settings = await readSettings();
    const account = await loadAccount();
    const { balance, free } = summary({
      startingBalance: account.startingBalance ?? settings.startingBalance,
      positions: { ...account.positions, ...manual },
    });
    const tick = prices.get(symbol);
    const strategy = await loadStrategy();
    return {
      price: tick && Date.now() - tick.at < 20_000 ? tick.price : null,
      balance,
      free,
      takeProfitR: strategy.risk?.takeProfitR,
    };
  }

  const live = createLiveFeed({
    onPrice(symbol, tick) {
      prices.set(symbol, { ...prices.get(symbol), ...tick, at: Date.now() });
      matchPrice(symbol, tick.price);
      const hit = openPositions.some((p) => p.symbol === symbol && touchesLevel(p, tick.price));
      if (hit && Date.now() - (touchedAt.get(symbol) ?? 0) > 30_000) {
        touchedAt.set(symbol, Date.now());
        requestScan('quick', 500);
      }
    },
    onCandle(symbol, interval, candle, closed) {
      if (closed) requestScan('full', 8000);
      else running.set(`${symbol}|${interval}`, candle);
    },
  });

  /** Nến đang chạy chỉ dùng để soát SL/TP của kèo đã mở, không dùng để chấm điểm. */
  function appendRunningCandle(snapshot) {
    const candle = running.get(`${snapshot.symbol}|${snapshot.interval}`);
    const s = snapshot.series;
    if (!candle || !s?.time?.length || candle.openTime <= s.time[s.time.length - 1]) return;
    for (const [key, value] of [['time', candle.openTime], ['high', candle.high],
      ['low', candle.low], ['close', candle.close]]) s[key].push(value);
  }

  async function scanStrategy() {
    const settings = await readSettings();
    const tuned = applyActiveTuning(await loadStrategy(), await readAutoRetuneState());
    return {
      ...tuned,
      // Whitelist giữ nguyên (chỉ cộng mã tự thêm) để kèo đang mở của mã vừa bỏ chọn vẫn được theo dõi.
      alerts: { ...tuned.alerts, minAbsScore: settings.minAbsScore, tradeSymbols: allSymbols(tuned, settings) },
      autoRetune: { ...tuned.autoRetune, enabled: false, autoApply: false, historyLimit: 5000 },
    };
  }

  async function evaluateOn(symbolInput, interval, strategy) {
    const symbol = await resolveSymbol(symbolInput);
    assertAllowedTradeSymbol(symbol, strategy);
    const storedModel = await loadModel(symbol, interval).catch(() => null);
    const snapshot = await analyze(symbol, interval, strategy, {
      storedModel, includeSeries: true, seriesBars: CANDLES,
    });
    const consensusPercent = strategy.thresholds?.consensusPercent ?? null;
    const dry = buildSetup(snapshot, null, { consensusPercent });
    const context = dry.side === 'none' ? null : await buildContext(snapshot.symbol).catch(() => null);
    return {
      snapshot,
      setup: context ? buildSetup(snapshot, context, { consensusPercent }) : dry,
      projections: buildProjections(snapshot, strategy.risk),
      limitPlan: buildLimitPlan(snapshot, strategy.risk),
    };
  }

  async function evaluate({ symbol, interval }) {
    const strategy = await scanStrategy();
    let result = null;
    let failure = null;
    const { only4h } = await readSettings();
    // Kèo đã mở vẫn được soát ở đúng khung của nó (`interval`).
    for (const tf of interval ? [interval] : only4h ? ['4h'] : CALL_INTERVALS) {
      try {
        const next = await evaluateOn(symbol, tf, strategy);
        if (next.setup.side !== 'none') { result = next; break; }
        if (!result || Math.abs(next.snapshot.combined.score) > Math.abs(result.snapshot.combined.score)) {
          result = next;
        }
      } catch (error) {
        failure = error;
      }
    }
    if (!result) throw failure ?? new Error('Không phân tích được khung nào');
    const { snapshot, setup } = result;
    live.watch(snapshot.symbol, snapshot.market);
    if (interval) appendRunningCandle(snapshot);
    signals.set(snapshot.symbol, {
      change24h: snapshot.price.change24hPercent,
      market: snapshot.market,
      minScore: strategy.alerts.minAbsScore,
      plan: setup.side === 'none' || Math.abs(snapshot.combined.score) < strategy.alerts.minAbsScore
        ? null
        : { entry: setup.entry, stopLoss: setup.stopLoss, targets: setup.targets },
      support: snapshot.structure.support[0]?.price ?? null,
      resistance: snapshot.structure.resistance[0]?.price ?? null,
      groups: Object.entries(snapshot.rules.breakdown)
        .filter(([, g]) => g.weight > 0)
        .map(([key, g]) => ({
          key,
          weight: g.weight,
          skipped: Boolean(g.skipped),
          value: g.contributionPct,
          reasons: g.reasons,
        })),
      blockers: setup.blockers ?? [],
      quoteVolume24h: snapshot.price.quoteVolume24h,
      fundingRate: snapshot.derivatives?.fundingRatePercent ?? null,
      oiChange: snapshot.derivatives?.openInterestChangePct ?? null,
      bidValue: snapshot.orderBook?.bidValue ?? null,
      askValue: snapshot.orderBook?.askValue ?? null,
      volumeRatio: snapshot.indicators.volumeRatio,
      stopPercent: strategy.risk?.slPercent ?? 4,
      maxHoldBars: strategy.alerts?.maxHoldBars ?? 96,
      symbol: snapshot.symbol,
      interval: snapshot.interval,
      price: snapshot.price.live,
      score: snapshot.combined.score,
      side: Math.abs(snapshot.combined.score) >= strategy.alerts.minAbsScore ? setup.side : 'none',
      consensus: setup.consensus?.percent ?? null,
      note: setup.blockers?.[0]
        ?? (setup.side !== 'none' && Math.abs(snapshot.combined.score) < strategy.alerts.minAbsScore
          ? 'Điểm dưới mức tối thiểu' : ''),
    });
    return result;
  }

  const monitor = createMonitor({
    loadStrategy: scanStrategy,
    stateStore: { load: readMonitorState, save: saveMonitorState },
    log,
    listTargets: async () => {
      // Monitor tự thêm các kèo đang mở, nên trả rỗng là chỉ soát chúng.
      if (quickOnly) return [];
      const strategy = await scanStrategy();
      const { symbols } = await readSettings();
      const futures = strategy.alerts?.requireFutures === false
        ? null
        : await fetchFuturesSymbols().catch(() => null);
      return automaticTradeTargets(strategy, { futures }).filter((t) => symbols.includes(t.symbol));
    },
    evaluate,
    notify: async (payload) => {
      if (payload.kind === 'progress') {
        notify('Chạm chốt lời', `${payload.call.symbol}: ${payload.hitTps.join(', ')}`);
      }
    },
  });

  async function loadAccount() {
    const settings = await readSettings();
    return readJson(ACCOUNT_FILE, emptyAccount(settings.startingBalance));
  }

  async function sync() {
    const settings = await readSettings();
    const strategy = await loadStrategy();
    const account = await loadAccount();
    const events = syncAccount(account, {
      open: Object.values(await readOpenCalls()),
      // Nến đang chạy có giờ đóng ở tương lai, ghi giờ phát hiện thay vào.
      closed: ((await readAutoRetuneState()).trades ?? []).map((t) => (
        Date.parse(t.closedAt) > Date.now() ? { ...t, closedAt: new Date().toISOString() } : t)),
      amount: settings.amount,
      partialFraction: strategy.risk?.partialFraction,
      feePercent: strategy.dailyReview?.feePercent,
      others: await onManual(() => manual),
    });
    await writeJson(ACCOUNT_FILE, account);
    fees = { partialFraction: strategy.risk?.partialFraction, feePercent: strategy.dailyReview?.feePercent };
    openPositions = Object.values(account.positions).filter((p) => p.status === 'open');
    for (const p of openPositions) live.watch(p.symbol, signals.get(p.symbol)?.market);
    for (const { kind, position: p } of events) {
      const side = p.side === 'long' ? '▲ MUA' : '▼ BÁN';
      if (kind === 'opened') notify('Mở lệnh giả lập', `${side} ${p.symbol} ${p.interval} tại ${p.entry}`);
      if (kind === 'skipped') notify('Bỏ qua tín hiệu', `${p.symbol}: không đủ vốn giả lập`);
      if (kind === 'closed') notify('Đóng lệnh giả lập', `${p.symbol}: ${p.pnlUsd >= 0 ? '+' : ''}${p.pnlUsd} USD`);
    }
  }

  function scan({ quick = false } = {}) {
    if (scanning) return Promise.resolve();
    scanning = true;
    onChange();
    return enqueue(async () => {
      quickOnly = quick;
      await monitor.tick();
      await sync();
      if (!quick) lastScanAt = new Date().toISOString();
    })
      .catch((error) => log(`Lượt quét lỗi: ${error.message}`))
      .finally(() => { scanning = false; onChange(); });
  }

  async function schedule() {
    clearInterval(timer);
    timer = null;
    if (paused) return;
    const { pollSeconds } = await readSettings();
    timer = setInterval(scan, pollSeconds * 1000);
  }

  /** Giá và lãi/lỗ tạm tính, gửi cho giao diện mỗi giây. */
  function liveData() {
    let floating = 0;
    const holding = [...openPositions, ...active().filter((p) => p.status === 'open')];
    const open = holding.map((p) => {
      const price = prices.get(p.symbol)?.price ?? signals.get(p.symbol)?.price ?? null;
      const pnlPercent = price ? returnPercent(p, price, p.hitTps, fees) : null;
      floating += pnlPercent == null ? 0 : (p.amount * pnlPercent) / 100;
      return { key: keyOf(p), symbol: p.symbol, price, pnlPercent };
    });
    const newest = Math.max(0, ...[...prices.values()].map((v) => v.at));
    return {
      prices: Object.fromEntries(prices),
      open,
      floating,
      connected: Date.now() - newest < 15_000,
    };
  }
  const pulse = setInterval(() => onLive(liveData()), 1000);
  const recovery = setInterval(catchUp, 30_000);

  return {
    scan: () => { syncTelegram(); return scan(); },
    async start() { catchUp(); await schedule(); syncTelegram(); scan(); },
    editOrder: (id, changes) => onManual(async () => {
      const p = manual[id];
      if (!p) throw new Error('Không tìm thấy lệnh');
      if (Date.now() - p.checkedAt > 90_000) throw new Error('Đang dò lại giá cũ, thử lại sau một lát');
      const tick = prices.get(p.symbol);
      const strategy = await loadStrategy();
      // Sửa trên bản sao để lỗi giữa chừng không để lại lệnh dở dang.
      const next = editOrder(structuredClone(p), changes,
        tick && Date.now() - tick.at < 20_000 ? tick.price : null, strategy.risk?.takeProfitR);
      manual[id] = next;
      await saveManual();
      onChange();
    }),
    market: () => marketOverview(),
    token: (symbol) => tokenIntel(symbol),
    /** Tính thử khối lượng, chưa lưu gì. */
    previewOrder: (input) => onManual(async () => createOrder(input, await orderContext(input.symbol))),
    placeOrder: (input) => onManual(async () => {
      assertAllowedTradeSymbol(input.symbol, await scanStrategy());
      const position = createOrder(input, await orderContext(input.symbol));
      manual[position.id] = position;
      live.watch(position.symbol, position.market);
      await saveManual();
      onChange();
      return position;
    }),
    closeOrder: (id) => onManual(async () => {
      const p = manual[id];
      if (!p) return;
      const tick = prices.get(p.symbol);
      const event = closeOrder(p, tick && Date.now() - tick.at < 20_000 ? tick.price : null, await orderFees());
      await saveManual();
      if (event) announce(event, p);
      onChange();
    }),
    stop() { clearInterval(timer); clearTimeout(wantedTimer); clearInterval(pulse); clearInterval(recovery); clearInterval(telegramTimer); live.stop(); },
    async setPaused(value) {
      paused = Boolean(value);
      await schedule();
      if (!paused) scan();
      onChange();
    },
    async updateSettings(input) {
      await saveSettings(input);
      await schedule();
      syncTelegram();
      onChange();
    },
    /** Xoá sổ giả lập, kèo đang mở và lịch sử. Cài đặt được giữ lại. */
    reset() {
      return enqueue(() => onManual(async () => {
        for (const file of STATE_FILES) await rm(path.join(DATA_DIR, file), { force: true });
        manual = {};
        signals.clear();
        openPositions = [];
        onChange();
      }));
    },
    async view() {
      const account = await loadAccount();
      const strategy = await loadStrategy();
      fees = { partialFraction: strategy.risk?.partialFraction, feePercent: strategy.dailyReview?.feePercent };
      const all = { ...account.positions, ...(await onManual(() => manual)) };
      const positions = Object.values(all);
      const done = positions.filter((p) => p.status === 'closed');
      return {
        telegram: { open: telegram.open, error: telegram.error, at: telegram.at },
        stats: {
          bot: bySymbol(done.filter((p) => !p.manual)),
          manual: bySymbol(done.filter((p) => p.manual)),
          telegram: bySymbol(telegram.closed),
        },
        curve: balanceCurve(account.startingBalance, done),
        scanning,
        paused,
        lastScanAt,
        summary: summary({ ...account, positions: all }),
        live: liveData(),
        signals: [...signals.values()].sort((a, b) => Math.abs(b.score) - Math.abs(a.score)),
        open: positions.filter((p) => p.status === 'open' || p.status === 'pending').map((p) => {
          const price = prices.get(p.symbol)?.price ?? signals.get(p.symbol)?.price ?? null;
          const pnlPercent = price && p.status === 'open' ? returnPercent(p, price, p.hitTps, fees) : null;
          return { ...p, key: keyOf(p), price, pnlPercent };
        }),
        closed: positions.filter((p) => p.status === 'closed')
          .sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt))),
        logs,
        settings: await readSettings(),
        allSymbols: allSymbols(strategy, await readSettings()),
      };
    },
  };
}
