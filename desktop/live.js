// Luồng giá trực tiếp qua WebSocket công khai của Hyperliquid. Chỉ đọc.

const INTERVALS = ['1h', '4h'];
const SILENCE_MS = 30_000;

import './renderer/common.js';

const { INFO_URL, WS_URL, coinOf } = globalThis.Yii;

/** Đăng ký một mã sàn không có thì Hyperliquid ngắt CẢ kết nối, nên phải lọc trước. */
let listed = null;
async function listedCoins() {
  listed ??= fetch(INFO_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"meta"}',
    signal: AbortSignal.timeout(10_000),
  }).then((res) => res.json()).then((meta) => new Set(meta.universe.filter((u) => !u.isDelisted).map((u) => u.name)))
    .catch((error) => { listed = null; throw error; });
  return listed;
}

export function createLiveFeed({ onPrice, onCandle }) {
  const symbols = new Set();
  const last = new Map();     // symbol|interval -> nến đang chạy
  let ws = null;
  let lastMessageAt = 0;
  let restartTimer = null;
  let stopped = false;

  function restart(delay = 1000) {
    if (stopped || restartTimer) return;
    restartTimer = setTimeout(() => { restartTimer = null; connect(); }, delay);
  }

  function subscribe(socket, symbol, coins) {
    const coin = coinOf(symbol);
    if (!coins.has(coin)) return;
    const send = (subscription) => socket.send(JSON.stringify({ method: 'subscribe', subscription }));
    send({ type: 'activeAssetCtx', coin });
    for (const interval of INTERVALS) send({ type: 'candle', coin, interval });
  }

  async function connect() {
    let coins;
    try {
      coins = await listedCoins();
    } catch {
      return restart(5000);
    }
    const old = ws;
    ws = null;
    old?.close();
    if (stopped || !symbols.size) return;
    const socket = new WebSocket(WS_URL);
    ws = socket;
    lastMessageAt = Date.now();
    socket.addEventListener('open', () => symbols.forEach((s) => subscribe(socket, s, coins)));
    socket.addEventListener('message', (event) => {
      if (ws !== socket) return;
      lastMessageAt = Date.now();
      const { channel, data } = JSON.parse(event.data);
      if (channel === 'activeAssetCtx') {
        const price = Number(data.ctx.midPx ?? data.ctx.markPx);
        const open = Number(data.ctx.prevDayPx);
        onPrice(`${data.coin}USDT`, { price, change24h: open ? ((price - open) / open) * 100 : null });
      } else if (channel === 'candle') {
        const symbol = `${data.s}USDT`;
        const key = `${symbol}|${data.i}`;
        const candle = { openTime: data.t, high: Number(data.h), low: Number(data.l), close: Number(data.c) };
        const previous = last.get(key);
        // Hyperliquid không gắn cờ "đã đóng": nến mới xuất hiện nghĩa là nến trước đã đóng.
        if (previous && candle.openTime > previous.openTime) onCandle(symbol, data.i, previous, true);
        last.set(key, candle);
        onCandle(symbol, data.i, candle, false);
      }
    });
    socket.addEventListener('close', () => {
      if (ws !== socket) return;
      ws = null;
      restart(5000);
    });
    socket.addEventListener('error', () => socket.close());
  }

  // Máy chủ đóng kết nối im lặng quá 60 giây; kết nối treo thì tự nối lại.
  const watchdog = setInterval(() => {
    if (!ws) return;
    if (Date.now() - lastMessageAt > SILENCE_MS) connect();
    else if (ws.readyState === WebSocket.OPEN) ws.send('{"method":"ping"}');
  }, 10_000);

  return {
    watch(symbol) {
      if (symbols.has(symbol)) return;
      symbols.add(symbol);
      const socket = ws;
      if (socket?.readyState === WebSocket.OPEN) listedCoins().then((coins) => subscribe(socket, symbol, coins)).catch(() => {});
      else restart();
    },
    stop() {
      stopped = true;
      clearInterval(watchdog);
      clearTimeout(restartTimer);
      ws?.close();
    },
  };
}

/** Giá đã chạm SL (hoặc entry sau TP1) hay mốc TP kế tiếp chưa. */
export function touchesLevel(position, price) {
  const long = position.side === 'long';
  const tp1 = position.targets?.[0];
  const stop = tp1 && position.hitTps.includes(tp1.label) ? position.entry : position.stopLoss;
  if (long ? price <= stop : price >= stop) return true;
  const next = position.targets?.find((t) => !position.hitTps.includes(t.label));
  return Boolean(next) && (long ? price >= next.price : price <= next.price);
}
