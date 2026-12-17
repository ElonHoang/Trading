// Luồng giá trực tiếp. Spot đi qua WebSocket công khai của Binance; mã chỉ có
// futures (HYPE) hỏi REST mỗi 5 giây. Chỉ đọc, không cần API key.

const WS_HOSTS = ['wss://stream.binance.com:9443', 'wss://data-stream.binance.vision'];
const INTERVALS = ['1h', '4h'];
const SILENCE_MS = 30_000;

export function createLiveFeed({ onPrice, onCandle }) {
  const spot = new Set();
  const futures = new Set();
  let ws = null;
  let host = 0;
  let lastMessageAt = 0;
  let restartTimer = null;
  let stopped = false;

  function restart(delay = 1000) {
    if (stopped || restartTimer) return;
    restartTimer = setTimeout(() => { restartTimer = null; connect(); }, delay);
  }

  function connect() {
    const old = ws;
    ws = null;
    old?.close();
    if (stopped || !spot.size) return;
    const streams = [...spot].flatMap((symbol) => {
      const s = symbol.toLowerCase();
      return [`${s}@miniTicker`, ...INTERVALS.map((i) => `${s}@kline_${i}`)];
    });
    const socket = new WebSocket(`${WS_HOSTS[host]}/stream?streams=${streams.join('/')}`);
    ws = socket;
    lastMessageAt = Date.now();
    socket.addEventListener('message', (event) => {
      if (ws !== socket) return;
      lastMessageAt = Date.now();
      const { data } = JSON.parse(event.data);
      if (data?.e === '24hrMiniTicker') {
        const price = Number(data.c);
        const open = Number(data.o);
        onPrice(data.s, { price, change24h: open ? ((price - open) / open) * 100 : null });
      } else if (data?.e === 'kline') {
        const k = data.k;
        onCandle(data.s, k.i, {
          openTime: k.t, high: Number(k.h), low: Number(k.l), close: Number(k.c),
        }, k.x);
      }
    });
    socket.addEventListener('close', () => {
      if (ws !== socket) return;
      ws = null;
      host = (host + 1) % WS_HOSTS.length;
      restart(5000);
    });
    socket.addEventListener('error', () => socket.close());
  }

  const lastOpen = new Map();
  async function pollFutures() {
    for (const symbol of futures) {
      for (const interval of INTERVALS) {
        try {
          const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=2`,
            { signal: AbortSignal.timeout(4000) });
          if (!res.ok) continue;
          const rows = (await res.json()).map((r) => ({
            openTime: r[0], high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
          }));
          const [previous, current] = rows;
          if (!current) continue;
          const key = `${symbol}|${interval}`;
          if (lastOpen.has(key) && lastOpen.get(key) !== current.openTime) {
            onCandle(symbol, interval, previous, true);
          }
          lastOpen.set(key, current.openTime);
          onCandle(symbol, interval, current, false);
          if (interval === '1h') onPrice(symbol, { price: current.close });
        } catch {
          // Mất mạng thì lượt sau hỏi lại; giá cũ tự bị đánh dấu là cũ.
        }
      }
    }
  }

  let polling = false;
  const pollTimer = setInterval(() => {
    if (polling || !futures.size) return;
    polling = true;
    pollFutures().finally(() => { polling = false; });
  }, 5000);
  // Kết nối treo mà không đóng (đổi mạng, máy ngủ) thì tự nối lại.
  const watchdog = setInterval(() => {
    if (ws && Date.now() - lastMessageAt > SILENCE_MS) connect();
  }, 10_000);

  return {
    watch(symbol, market) {
      const set = market === 'futures' ? futures : spot;
      if (set.has(symbol)) return;
      set.add(symbol);
      if (set === spot) restart();
    },
    stop() {
      stopped = true;
      clearInterval(pollTimer);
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
