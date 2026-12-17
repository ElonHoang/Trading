// Biểu đồ nến realtime vẽ bằng canvas, dữ liệu lấy thẳng từ API công khai của
// Hyperliquid. Chỉ để XEM: điểm và tín hiệu vẫn tính trên nến đã đóng ở lõi.
//
// Kéo để xem quá khứ, lăn chuột để phóng to, nháy đúp để về nến mới nhất.

(() => {
  const { INFO_URL, WS_URL, STEP, coinOf } = window.Yii;
  const COLOR = {
    up: '#16a679', down: '#e5484d', grid: '#e8e8e3', text: '#4b5563', price: '#2563eb', fg: '#ffffff',
  };
  const PAD_RIGHT = 74;
  const BARS = 60;      // số nến nhìn thấy mặc định
  const MARGIN = 6;     // ô trống bên phải nến cuối

  /** Bước giá tròn (1, 2, 2,5, 5 × 10ⁿ) cho khoảng 5 vạch lưới. */
  const niceStep = (range) => {
    const unit = 10 ** Math.floor(Math.log10(range / 5));
    return unit * [1, 2, 2.5, 5, 10].find((m) => m * unit >= range / 5);
  };
  const PAD_BOTTOM = 18;

  const price = (v) => Number(v).toLocaleString('vi-VN', { maximumSignificantDigits: 6 });
  const toCandle = (k) => ({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });

  window.createChart = (canvas, info, onPick, onDrag) => {
    const ctx = canvas.getContext('2d');
    let candles = [];
    let levels = [];
    // Ô vị thế kiểu TradingView: { side, entry, stop, targets[], from, title }
    let box = null;
    const FUTURE = 30;    // số ô nến trống bên phải dành cho ô vị thế
    let toPrice = null;
    let handleAt = null;  // toạ độ y -> tên đường đang nằm dưới chuột
    let grab = null;      // đang kéo: { kind, value, scale }   // đổi toạ độ y của lần vẽ gần nhất ra giá
    let key = '';
    let version = 0;      // tăng mỗi lần đổi mã/khung để bỏ kết quả của lần cũ
    let ws = null;
    let timer = null;
    let visible = BARS;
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

    async function klines(coin, interval, limit) {
      const res = await fetch(INFO_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'candleSnapshot',
          req: { coin, interval, startTime: Date.now() - limit * STEP[interval], endTime: Date.now() },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error('Không tải được nến từ Hyperliquid');
      return (await res.json()).map(toCandle);
    }

    function close() {
      clearTimeout(timer);
      const old = ws;
      ws = null;
      old?.close();
    }

    async function load(symbol, interval) {
      close();
      const mine = ++version;
      const coin = coinOf(symbol);
      const retry = (ms) => { timer = setTimeout(() => load(symbol, interval), ms); };
      try {
        const history = await klines(coin, interval, 600);
        if (mine !== version) return;
        candles = history;
        redraw();
      } catch (error) {
        if (mine !== version) return;
        info.textContent = error.message;
        retry(5000);
        return;
      }
      const socket = new WebSocket(WS_URL);
      ws = socket;
      let last = Date.now();
      socket.addEventListener('open', () => socket.send(JSON.stringify({
        method: 'subscribe', subscription: { type: 'candle', coin, interval },
      })));
      socket.addEventListener('message', (event) => {
        if (mine !== version) return;
        last = Date.now();
        const { channel, data } = JSON.parse(event.data);
        if (channel === 'candle') merge(toCandle(data));
      });
      // Giữ kết nối; đứt hoặc im lặng quá lâu thì tải lại cả lịch sử để không hổng nến.
      const watch = () => {
        if (mine !== version) return;
        if (socket.readyState > WebSocket.OPEN || Date.now() - last > 45_000) return load(symbol, interval);
        if (socket.readyState === WebSocket.OPEN) socket.send('{"method":"ping"}');
        timer = setTimeout(watch, 10_000);
      };
      timer = setTimeout(watch, 10_000);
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
      // Ô vị thế phải thấy trọn, trừ khi quá xa làm nến bẹt (khung rất nhỏ).
      if (box) {
        for (const value of [box.entry, box.stop, box.targets[box.targets.length - 1]]) {
          if (value > min - range * 3 && value < max + range * 3) {
            min = Math.min(min, value);
            max = Math.max(max, value);
          }
        }
      }
      for (const l of levels) {
        if (l.value > min - range && l.value < max + range) {
          min = Math.min(min, l.value);
          max = Math.max(max, l.value);
        }
      }
      const pad = (max - min || range) * 0.06;
      min -= pad;
      max += pad;
      const future = Math.round(offset) ? 0 : box ? FUTURE : MARGIN;
      const step = plotW / (visible + future);
      const right = plotW - future * step;   // mép phải của nến cuối
      const x = (i) => right - (shown.length - i - 0.5) * step;
      // Đang kéo thì giữ nguyên thang giá, nếu không đường sẽ chạy trốn con trỏ.
      if (grab) ({ min, max } = grab.scale);
      const y = (v) => ((max - v) / (max - min)) * priceH;

      toPrice = (py) => (py <= priceH ? max - (py / priceH) * (max - min) : null);
      ctx.strokeStyle = COLOR.grid;
      ctx.fillStyle = COLOR.text;
      ctx.lineWidth = 1;
      const tick = niceStep(max - min);
      for (let value = Math.ceil(min / tick) * tick; value <= max; value += tick) {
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
        if (x(i) <= 40) continue;
        ctx.fillText(text, x(i), height - 8);
        const xx = Math.round(x(i)) + 0.5;
        ctx.beginPath(); ctx.moveTo(xx, 0); ctx.lineTo(xx, plotH); ctx.stroke();
      }
      ctx.textAlign = 'left';

      for (const l of levels) {
        ctx.globalAlpha = 0.1;
        ctx.fillStyle = l.color;
        ctx.fillRect(0, y(l.value) - 6, plotW, 12);
        ctx.globalAlpha = 1;
      }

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

      handleAt = null;
      if (box) {
        const b = dragged(box);
        drawBox(b, { shown, x, y, step, plotW, priceH });
        const values = { stop: b.stop, target: b.targets[b.targets.length - 1], entry: b.entry };
        handleAt = (px, py) => {
          const hit = (b.handles ?? []).find((kind) => Math.abs(y(values[kind]) - py) <= 7);
          return hit && px < plotW ? { kind: hit, value: values[hit], scale: { min, max } } : null;
        };
      }

      const last = candles[candles.length - 1];
      const taken = [];   // vị trí các nhãn đã đặt, để không đè lên nhau
      const tag = (value, color, label) => {
        const yy = y(value);
        if (yy < 0 || yy > priceH) return;
        ctx.strokeStyle = color;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.setLineDash([]);
        const away = value >= last.close ? -1 : 1;   // mức cao đẩy lên, mức thấp đẩy xuống
        let ty = yy;
        while (taken.some((t) => Math.abs(t - ty) < 18)) ty += away;
        taken.push(ty);
        ctx.fillStyle = color;
        ctx.fillRect(plotW, ty - 8, PAD_RIGHT, 16);
        ctx.fillStyle = '#fff';
        ctx.fillText(price(value), plotW + 6, ty);
        if (label) {
          const text = `${label} ${price(value)}`;
          ctx.fillStyle = color;
          ctx.fillRect(4, ty - 8, ctx.measureText(text).width + 10, 16);
          ctx.fillStyle = '#fff';
          ctx.fillText(text, 9, ty);
        }
      };
      tag(last.close, last.close >= last.open ? COLOR.up : COLOR.down);
      for (const l of levels) tag(l.value, l.color, l.label);

      let focus = last;
      if (mouse && mouse.x < plotW && mouse.y < plotH) {
        const i = Math.floor((mouse.x - (right - shown.length * step)) / step);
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

    /** Ô vị thế kèm giá trị đang kéo dở. */
    function dragged(b) {
      if (!grab) return b;
      if (grab.kind === 'stop') return { ...b, stop: grab.value };
      if (grab.kind === 'entry') return { ...b, entry: grab.value };
      const scale = (grab.value - b.entry) / (b.targets[b.targets.length - 1] - b.entry);
      return { ...b, targets: b.targets.map((t) => b.entry + (t - b.entry) * scale) };
    }

    /** Vùng xanh là phần lãi, vùng đỏ là phần lỗ; lệnh bán thì xanh nằm dưới. */
    function drawBox(b, { shown, x, y, step, plotW, priceH }) {
      // Bắt đầu từ nến mở lệnh; lệnh chưa mở thì từ nến hiện tại.
      let start = shown.length - 1;
      if (b.from) while (start > 0 && shown[start].time > b.from) start -= 1;
      const left = Math.max(0, Math.min(x(start) - step / 2, plotW - 170));
      const width = plotW - left;
      const clamp = (v) => Math.max(0, Math.min(priceH, y(v)));
      const area = (from, to, color) => {
        ctx.fillStyle = color;
        ctx.fillRect(left, Math.min(clamp(from), clamp(to)), width, Math.abs(clamp(from) - clamp(to)));
      };
      const rule = (value, color, dash = []) => {
        ctx.strokeStyle = color;
        ctx.setLineDash(dash);
        ctx.beginPath(); ctx.moveTo(left, y(value)); ctx.lineTo(plotW, y(value)); ctx.stroke();
        ctx.setLineDash([]);
      };
      const last = b.targets[b.targets.length - 1];
      area(b.entry, last, 'rgba(22, 166, 121, 0.22)');
      area(b.entry, b.stop, 'rgba(229, 72, 77, 0.22)');
      b.targets.slice(0, -1).forEach((t) => rule(t, COLOR.up, [3, 3]));
      rule(last, COLOR.up);
      rule(b.stop, COLOR.down);
      rule(b.entry, '#6b7280');

      const percent = (v) => `${(Math.abs(v - b.entry) / b.entry * 100).toFixed(2)}%`;
      const label = (text, value, color, below) => {
        const w = ctx.measureText(text).width + 8;
        const cx = Math.max(w / 2, Math.min(plotW - w / 2, left + width / 2));
        const cy = Math.max(9, Math.min(priceH - 9, y(value) + (below ? 8 : -8)));
        ctx.fillStyle = color;
        ctx.fillRect(cx - w / 2, cy - 7, w, 14);
        ctx.fillStyle = '#fff';
        ctx.fillText(text, cx - w / 2 + 4, cy);
      };
      // Chữ trên ô nhỏ hơn phần còn lại để không che nến.
      ctx.font = '10.5px "Segoe UI", sans-serif';
      const long = b.side === 'long';
      const risk = Math.abs(b.entry - b.stop);
      label(`TP ${price(last)} (+${percent(last)})`, last, COLOR.up, !long);
      // SL đã dời về giá vào thì không còn vùng đỏ.
      if (risk) label(`SL ${price(b.stop)} (−${percent(b.stop)})`, b.stop, COLOR.down, long);
      // Nhãn vị thế nằm trong ô, chỗ chưa có nến nên không che biểu đồ.
      label(`${b.title}${risk ? ` · R:R ${(Math.abs(last - b.entry) / risk).toFixed(2)}` : ''}`, b.entry, '#374151', long);
      ctx.font = '12.5px "Segoe UI", sans-serif';
    }

    const zoom = (factor) => {
      visible = Math.max(20, Math.min(400, Math.round(visible * factor)));
      redraw();
    };
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      zoom(event.deltaY > 0 ? 1.15 : 0.87);
    }, { passive: false });
    canvas.addEventListener('pointerdown', (event) => {
      grab = handleAt?.(event.offsetX, event.offsetY) ?? null;
      if (grab) return canvas.setPointerCapture(event.pointerId);
      drag = { x: event.offsetX, y: event.offsetY, offset };
      canvas.setPointerCapture(event.pointerId);
    });
    // Bấm (không kéo) vào biểu đồ = chọn giá để đặt lệnh giả lập.
    canvas.addEventListener('pointerup', (event) => {
      if (grab) {
        const { kind, value } = grab;
        grab = null;
        redraw();
        return onDrag?.(kind, Number(value.toPrecision(6)));
      }
      const clicked = drag && Math.hypot(event.offsetX - drag.x, event.offsetY - drag.y) < 4;
      drag = null;
      const value = clicked && toPrice ? toPrice(event.offsetY) : null;
      if (value) onPick?.(Number(value.toPrecision(6)));
    });
    canvas.addEventListener('pointermove', (event) => {
      mouse = { x: event.offsetX, y: event.offsetY };
      if (grab) {
        const value = toPrice?.(Math.max(0, event.offsetY));
        if (value > 0) grab.value = value;
      }
      canvas.style.cursor = grab || handleAt?.(event.offsetX, event.offsetY) ? 'ns-resize' : '';
      if (drag) offset = drag.offset + (event.offsetX - drag.x) / ((canvas.clientWidth - PAD_RIGHT) / visible);
      redraw();
    });
    canvas.addEventListener('pointerleave', () => { mouse = null; redraw(); });
    canvas.addEventListener('dblclick', () => { offset = 0; visible = BARS; redraw(); });
    new ResizeObserver(redraw).observe(canvas);

    return {
      zoom,
      show(symbol, market, interval) {
        const next = `${symbol}|${market}|${interval}`;
        if (next === key) return;
        key = next;
        candles = [];
        offset = 0;
        info.textContent = '';
        redraw();
        load(symbol, interval);
      },
      setLevels(list, position = null) {
        levels = list.filter((l) => Number.isFinite(l.value));
        // Có ô vị thế thì phóng gần lại cho ô đủ to; chỉ đổi lúc ô hiện/mất để giữ mức zoom người dùng.
        if (!box !== !position) visible = position ? 55 : BARS;
        box = position;
        redraw();
      },
    };
  };
})();
