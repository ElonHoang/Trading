// Biểu đồ nến realtime vẽ bằng canvas, dữ liệu lấy thẳng từ API công khai của
// Binance. Chỉ để XEM: điểm và tín hiệu vẫn tính trên nến đã đóng ở lõi.
//
// Kéo để xem quá khứ, lăn chuột để phóng to, nháy đúp để về nến mới nhất.

(() => {
  const REST = {
    spot: ['https://data-api.binance.vision/api/v3/klines', 'https://api.binance.com/api/v3/klines'],
    futures: ['https://fapi.binance.com/fapi/v1/klines'],
  };
  const WS = ['wss://stream.binance.com:9443/ws', 'wss://data-stream.binance.vision/ws'];
  const COLOR = {
    up: '#16a679', down: '#e5484d', grid: '#e8e8e3', text: '#4b5563', price: '#2563eb', fg: '#ffffff',
  };
  const PAD_RIGHT = 74;
  const PAD_BOTTOM = 18;

  const price = (v) => Number(v).toLocaleString('vi-VN', { maximumSignificantDigits: 6 });
  const toCandle = (r) => ({ time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] });

  window.createChart = (canvas, info, onPick) => {
    const ctx = canvas.getContext('2d');
    let candles = [];
    let levels = [];
    let zone = null;      // vùng vào lệnh { low, high, label }
    let toPrice = null;   // đổi toạ độ y của lần vẽ gần nhất ra giá
    let key = '';
    let version = 0;      // tăng mỗi lần đổi mã/khung để bỏ kết quả của lần cũ
    let ws = null;
    let timer = null;
    let wsHost = 0;
    let visible = 90;
    let offset = 0;       // số nến lùi về quá khứ
    let mouse = null;
    let drag = null;
    let frame = 0;

    const redraw = () => { frame ||= requestAnimationFrame(draw); };

    function merge(candle) {
      const last = candles[candles.length - 1];
      if (!last || candle.time > last.time) {
        candles.push(candle);
        if (offset) offset += 1;   // đang xem quá khứ thì giữ nguyên chỗ
        if (candles.length > 1500) candles.shift();
      } else if (candle.time === last.time) candles[candles.length - 1] = candle;
      redraw();
    }

    async function klines(market, symbol, interval, limit) {
      for (const url of REST[market]) {
        try {
          const res = await fetch(`${url}?symbol=${symbol}&interval=${interval}&limit=${limit}`,
            { signal: AbortSignal.timeout(8000) });
          if (res.ok) return (await res.json()).map(toCandle);
        } catch { /* thử máy chủ kế tiếp */ }
      }
      throw new Error('Không tải được nến từ Binance');
    }

    function close() {
      clearTimeout(timer);
      const old = ws;
      ws = null;
      old?.close();
    }

    async function load(symbol, market, interval) {
      close();
      const mine = ++version;
      const retry = (ms) => { timer = setTimeout(() => load(symbol, market, interval), ms); };
      try {
        const history = await klines(market, symbol, interval, 600);
        if (mine !== version) return;
        candles = history;
        redraw();
      } catch (error) {
        if (mine !== version) return;
        info.textContent = error.message;
        retry(5000);
        return;
      }
      if (market === 'futures') {
        // Mã chỉ có futures: hỏi REST mỗi 2 giây.
        const poll = async () => {
          try {
            const rows = await klines(market, symbol, interval, 2);
            if (mine !== version) return;
            rows.forEach(merge);
          } catch { /* lượt sau hỏi lại */ }
          if (mine === version) timer = setTimeout(poll, 2000);
        };
        timer = setTimeout(poll, 2000);
        return;
      }
      const socket = new WebSocket(`${WS[wsHost]}/${symbol.toLowerCase()}@kline_${interval}`);
      ws = socket;
      let last = Date.now();
      socket.addEventListener('message', (event) => {
        if (mine !== version) return;
        last = Date.now();
        const k = JSON.parse(event.data).k;
        if (k) merge({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      });
      // Đứt hoặc im lặng quá lâu thì tải lại cả lịch sử để không hổng nến.
      const watch = () => {
        if (mine !== version) return;
        if (socket.readyState > WebSocket.OPEN || Date.now() - last > 30_000) {
          wsHost = (wsHost + 1) % WS.length;
          load(symbol, market, interval);
        } else timer = setTimeout(watch, 5000);
      };
      timer = setTimeout(watch, 5000);
    }

    function draw() {
      frame = 0;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.font = '12.5px "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle';
      if (!candles.length) {
        ctx.fillStyle = COLOR.text;
        ctx.fillText('Đang tải biểu đồ…', 10, 20);
        return;
      }

      offset = Math.max(0, Math.min(offset, candles.length - 10));
      const end = candles.length - Math.round(offset);
      const shown = candles.slice(Math.max(0, end - visible), end);
      const plotW = width - PAD_RIGHT;
      const plotH = height - PAD_BOTTOM;
      const volH = plotH * 0.18;
      const priceH = plotH - volH - 6;
      let min = Math.min(...shown.map((c) => c.low));
      let max = Math.max(...shown.map((c) => c.high));
      // Mức Entry/SL/TP ở gần thì nới khung cho thấy, ở quá xa thì không ép nến bẹt.
      const range = max - min || max * 0.01;
      for (const l of levels) {
        if (l.value > min - range && l.value < max + range) {
          min = Math.min(min, l.value);
          max = Math.max(max, l.value);
        }
      }
      const pad = (max - min || range) * 0.06;
      min -= pad;
      max += pad;
      const step = plotW / visible;
      const x = (i) => plotW - (shown.length - i - 0.5) * step;
      const y = (v) => ((max - v) / (max - min)) * priceH;

      toPrice = (py) => (py <= priceH ? max - (py / priceH) * (max - min) : null);
      if (zone && zone.high > min && zone.low < max) {
        const top = Math.max(0, y(zone.high));
        ctx.fillStyle = 'rgba(37, 99, 235, 0.12)';
        ctx.fillRect(0, top, plotW, Math.max(2, Math.min(priceH, y(zone.low)) - top));
        ctx.fillStyle = COLOR.price;
        ctx.fillText(zone.label, 4, Math.min(priceH - 8, y(zone.low) + 9));
      }

      ctx.strokeStyle = COLOR.grid;
      ctx.fillStyle = COLOR.text;
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const value = max - ((max - min) * i) / 4;
        const yy = Math.round(y(value)) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.fillText(price(value), plotW + 6, Math.max(6, yy));
      }

      const gap = shown.length > 1 ? shown[1].time - shown[0].time : 60_000;
      const format = gap < 60_000 ? { hour: '2-digit', minute: '2-digit', second: '2-digit' }
        : gap < 86_400_000 ? { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }
          : gap < 7 * 86_400_000 ? { day: '2-digit', month: '2-digit', year: '2-digit' }
            : { month: '2-digit', year: 'numeric' };
      const every = Math.max(1, Math.round(110 / step));
      ctx.textAlign = 'center';
      for (let i = shown.length - 1; i >= 0; i -= every) {
        const date = new Date(shown[i].time);
        const text = date.toLocaleString('vi-VN', format);
        if (x(i) > 40) ctx.fillText(text, x(i), height - 8);
      }
      ctx.textAlign = 'left';

      const maxVolume = Math.max(...shown.map((c) => c.volume)) || 1;
      const body = Math.max(1, step * 0.7);
      shown.forEach((c, i) => {
        const color = c.close >= c.open ? COLOR.up : COLOR.down;
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.beginPath(); ctx.moveTo(x(i), y(c.high)); ctx.lineTo(x(i), y(c.low)); ctx.stroke();
        const top = y(Math.max(c.open, c.close));
        ctx.fillRect(x(i) - body / 2, top, body, Math.max(1, y(Math.min(c.open, c.close)) - top));
        const vh = (c.volume / maxVolume) * volH;
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x(i) - body / 2, plotH - vh, body, vh);
        ctx.globalAlpha = 1;
      });

      const tag = (value, color, label) => {
        const yy = y(value);
        if (yy < 0 || yy > priceH) return;
        ctx.strokeStyle = color;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.fillRect(plotW, yy - 8, PAD_RIGHT, 16);
        ctx.fillStyle = '#fff';
        ctx.fillText(price(value), plotW + 6, yy);
        if (label) {
          ctx.fillStyle = color;
          ctx.fillText(label, 4, yy - 7);
        }
      };
      for (const l of levels) tag(l.value, l.color, l.label);
      const last = candles[candles.length - 1];
      tag(last.close, last.close >= last.open ? COLOR.up : COLOR.down);

      let focus = last;
      if (mouse && mouse.x < plotW && mouse.y < plotH) {
        const i = Math.floor((mouse.x - (plotW - shown.length * step)) / step);
        if (shown[i]) focus = shown[i];
        ctx.strokeStyle = COLOR.text;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(x(Math.max(0, Math.min(shown.length - 1, i))), 0);
        ctx.lineTo(x(Math.max(0, Math.min(shown.length - 1, i))), plotH);
        ctx.moveTo(0, mouse.y); ctx.lineTo(plotW, mouse.y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (mouse.y <= priceH) {
          ctx.fillStyle = '#374151';
          ctx.fillRect(plotW, mouse.y - 8, PAD_RIGHT, 16);
          ctx.fillStyle = COLOR.fg;
          ctx.fillText(price(max - (mouse.y / priceH) * (max - min)), plotW + 6, mouse.y);
        }
      }
      const change = ((focus.close - focus.open) / focus.open) * 100;
      info.textContent = `Mở ${price(focus.open)}  Cao ${price(focus.high)}  Thấp ${price(focus.low)}  `
        + `Đóng ${price(focus.close)}  ${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
      info.className = change >= 0 ? 'up' : 'down';
    }

    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      visible = Math.max(20, Math.min(400, Math.round(visible * (event.deltaY > 0 ? 1.15 : 0.87))));
      redraw();
    }, { passive: false });
    canvas.addEventListener('pointerdown', (event) => {
      drag = { x: event.offsetX, y: event.offsetY, offset };
      canvas.setPointerCapture(event.pointerId);
    });
    // Bấm (không kéo) vào biểu đồ = chọn giá để đặt lệnh giả lập.
    canvas.addEventListener('pointerup', (event) => {
      const clicked = drag && Math.hypot(event.offsetX - drag.x, event.offsetY - drag.y) < 4;
      drag = null;
      const value = clicked && toPrice ? toPrice(event.offsetY) : null;
      if (value) onPick?.(Number(value.toPrecision(6)));
    });
    canvas.addEventListener('pointermove', (event) => {
      mouse = { x: event.offsetX, y: event.offsetY };
      if (drag) offset = drag.offset + (event.offsetX - drag.x) / ((canvas.clientWidth - PAD_RIGHT) / visible);
      redraw();
    });
    canvas.addEventListener('pointerleave', () => { mouse = null; redraw(); });
    canvas.addEventListener('dblclick', () => { offset = 0; visible = 90; redraw(); });
    new ResizeObserver(redraw).observe(canvas);

    return {
      show(symbol, market, interval) {
        const next = `${symbol}|${market}|${interval}`;
        if (next === key) return;
        key = next;
        candles = [];
        offset = 0;
        info.textContent = '';
        redraw();
        load(symbol, market, interval);
      },
      setLevels(list, area = null) {
        levels = list.filter((l) => Number.isFinite(l.value));
        zone = area;
        redraw();
      },
    };
  };
})();
