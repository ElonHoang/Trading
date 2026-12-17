const $ = (selector) => document.querySelector(selector);
const settingsForm = $('#settings');
const orderForm = $('#order');
let paused = false;
let formLoaded = false;
let current = null;
let selected = null;
let interval = null;      // null = theo khung của tín hiệu
let market = null;
let tokenData = null;     // { symbol, data }
const openGroups = new Set();
let draft = null;         // lệnh đang xem thử trong khung đặt lệnh
let draftTp = null;       // chốt lời đã kéo tay, null = theo tỉ lệ R
let focusKey = null;      // lệnh được bấm trong bảng
const order = { side: 'long', type: 'market', risk: 1.5 };

/** Tạo phần tử bằng textContent: dữ liệu từ mạng không bao giờ thành HTML. */
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const wrap = (tag, className, ...children) => {
  const node = el(tag, null, className);
  node.append(...children.filter(Boolean));
  return node;
};

const num = (v, digits = 6) => (v == null ? '—' : Number(v).toLocaleString('vi-VN', { maximumSignificantDigits: digits }));
const fixed = (v, d = 2) => Number(v).toLocaleString('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (v, unit = '') => (v == null ? '—' : `${v >= 0 ? '+' : ''}${fixed(v)}${unit}`);
const big = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 }));
const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'muted');
const time = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN') : '—');
const sideCell = (side) => (side === 'long' ? ['▲ MUA', 'up'] : side === 'short' ? ['▼ BÁN', 'down'] : ['Đứng ngoài', 'muted']);
const base = window.Yii.coinOf;
const errorText = (error) => error.message.replace(/^Error invoking remote method '\w+': Error: /, '');
const RESULT = {
  stopped: 'Cắt lỗ', trail: 'Cắt lỗ đã dời', breakeven: 'Về hoà vốn', target: 'Chạm TP cuối', expired: 'Hết hạn giữ', manual: 'Đóng tay',
};
const GROUPS = {
  cvd: 'CVD (mua/bán chủ động)', volume: 'Khối lượng', derivatives: 'OI + funding',
  positioning: 'Định vị đám đông', structure: 'Hỗ trợ/kháng cự', orderBook: 'Sổ lệnh',
  historicalPattern: 'Mẫu hình lịch sử',
};

const chart = window.createChart($('#chart'), $('#ohlc'), (price) => showOrder(price), dragLevel);
let toastTimer = null;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 4000);
}
let shownPosition = null; // lệnh đang được vẽ thành ô vị thế

/** Thả một đường sau khi kéo. */
function dragLevel(kind, value) {
  if (!orderForm.hidden && draft) {
    if (kind === 'target') draftTp = value;
    else orderForm.elements[kind === 'stop' ? 'stopLoss' : 'entry'].value = value;
    preview();
  } else if (shownPosition?.manual) {
    window.api.edit(shownPosition.id, { [kind]: value }).catch((error) => { toast(errorText(error)); renderChart(); });
  }
}
const row = () => current?.signals.find((r) => r.symbol === selected);
const line = (label, value, className) => wrap('div', 'row', el('span', label, 'muted'), el('b', value, className));
function meter(...parts) {
  const box = el('div', null, 'meter');
  for (const [percent, className] of parts) {
    const fill = el('i', null, className);
    fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    box.append(fill);
  }
  return box;
}

// ---------------- Dải mã và giá ----------------

function renderWatch() {
  if (!current.signals.some((r) => r.symbol === selected)) selected = current.signals[0]?.symbol ?? null;
  const scroll = $('#watch').scrollLeft;
  $('#watch').replaceChildren(...current.signals.map((r) => {
    const mark = r.side === 'long' ? '▲' : r.side === 'short' ? '▼' : '';
    const button = wrap('button', r.symbol === selected ? 'active' : '',
      el('span', `${mark} ${base(r.symbol)}`.trim(), r.side === 'none' ? '' : tone(r.side === 'long' ? 1 : -1)),
      el('small', `${r.score > 0 ? '+' : ''}${Math.round(r.score)}`, tone(r.score)));
    button.addEventListener('click', () => select(r.symbol));
    return button;
  }));
  $('#watch').scrollLeft = scroll;
}

function renderQuote() {
  const r = row();
  if (!r) return $('#quote').replaceChildren(el('span', current.scanning ? 'Đang quét lượt đầu…' : 'Chưa có dữ liệu', 'muted'));
  const lean = r.score >= 30 ? ['NGHIÊNG MUA', 'up'] : r.score <= -30 ? ['NGHIÊNG BÁN', 'down'] : ['TRUNG LẬP', 'muted'];
  return $('#quote').replaceChildren(
    el('b', `${base(r.symbol)}/USDC`),
    wrap('span', '', el('b', `$${num(r.price)} `), el('span', `(${signed(r.change24h, '%')})`, tone(r.change24h))),
    wrap('span', 'muted', el('span', 'KL 24h: '), el('b', `$${big(r.quoteVolume24h)}`)),
    wrap('span', '', el('span', 'Xu hướng: ', 'muted'), el('b', `${lean[0]} (${signed(Math.round(r.score)).replace(',00', '')})`, lean[1])),
  );
}

// ---------------- Biểu đồ ----------------

function renderChart() {
  const r = row();
  if (!r) return;
  const tf = interval ?? r.interval;
  // Các khung Hyperliquid có. 1M là tháng, 1m là phút.
  const all = Object.keys(window.Yii.STEP);
  $('#intervals').replaceChildren(...all.map((value) => {
    const button = el('button', value, value === tf ? 'active' : '');
    button.addEventListener('click', () => { interval = value; renderChart(); });
    return button;
  }));
  chart.show(r.symbol, r.market, tf);
  // Lệnh đang đặt thử > lệnh đang mở > kèo đề xuất; không có gì thì vẽ S/R.
  const draftHere = !orderForm.hidden && draft?.symbol === r.symbol ? draft : null;
  if (!$('#overlay').checked && !draftHere) return chart.setLevels([]);
  const mine = current.open.filter((p) => p.symbol === r.symbol);
  const position = mine.find((p) => p.key === focusKey) ?? mine[0];
  const calls = current.telegram.open.filter((c) => c.symbol === r.symbol);
  const call = calls.find((c) => c.key === focusKey) ?? (position ? null : calls.find((c) => !c.expired));
  const picked = calls.some((c) => c.key === focusKey) ? call : position ?? call;
  const plan = draftHere ?? picked ?? (r.plan && { ...r.plan, side: r.side });
  shownPosition = plan === position ? position : null;
  if (!plan) {
    return chart.setLevels([
      { value: r.support, color: '#16a679', label: 'Hỗ trợ' },
      { value: r.resistance, color: '#e5484d', label: 'Kháng cự' },
    ]);
  }
  const state = plan === draftHere ? 'Đặt thử' : plan === position
    ? (position.status === 'pending' ? 'Chờ khớp' : 'Đang mở') : plan === call ? 'Telegram' : 'Đề xuất';
  const tp1Hit = (plan === position || plan === call) && plan.hitTps.includes(plan.targets[0]?.label);
  const stop = tp1Hit ? Math[plan.side === 'long' ? 'max' : 'min'](plan.entry, plan.stopLoss) : plan.stopLoss;
  let handles = [];
  if (plan === draftHere) handles = draftHere.type === 'limit' ? ['stop', 'target', 'entry'] : ['stop', 'target'];
  else if (plan === position && position.manual) handles = position.status === 'pending' ? ['stop', 'target', 'entry'] : ['stop', 'target'];
  return chart.setLevels([], {
    side: plan.side,
    entry: plan.entry,
    stop,
    handles,
    targets: plan.targets.map((t) => t.price),
    from: (plan === position || plan === call) && plan.openedAt ? Date.parse(plan.openedAt) : null,
    title: `${plan.side === 'long' ? '▲ MUA' : '▼ BÁN'} · ${state}`,
  });
}

// ---------------- Dải lý do ----------------

let noteSummary = '';
let notesOpen = localStorage.getItem('notes') === '1';
function renderNoteToggle() {
  document.body.classList.toggle('notes', notesOpen);
  $('#noteToggle').textContent = notesOpen ? '▾ Thu gọn ghi chú' : `▸ Ghi chú lệnh: ${noteSummary}`;
}
$('#noteToggle').addEventListener('click', () => {
  notesOpen = !notesOpen;
  localStorage.setItem('notes', notesOpen ? '1' : '0');
  renderNoteToggle();
});

function renderRationale() {
  const r = row();
  if (!r) return $('#rationale').replaceChildren();
  const dir = r.score >= 0 ? 1 : -1;
  const reasons = r.groups
    .filter((g) => !g.skipped && Math.sign(g.value) === dir)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, 2)
    .map((g) => `${GROUPS[g.key] ?? g.key}: ${(g.reasons.find((t) => t.includes('→')) ?? g.reasons[0]).split('→')[0].trim()}`);
  const trigger = r.plan ? reasons : [r.note || 'Chưa đủ điều kiện vào lệnh.', ...reasons.slice(0, 1)];
  noteSummary = trigger[0] ?? '';
  renderNoteToggle();

  let reward;
  if (r.plan) {
    const risk = Math.abs(r.plan.entry - r.plan.stopLoss);
    const last = r.plan.targets[r.plan.targets.length - 1];
    reward = [
      `SL ${num(r.plan.stopLoss)} (rủi ro ${fixed((risk / r.plan.entry) * 100)}%)`,
      `TP ${r.plan.targets.map((t) => num(t.price)).join(' / ')}`,
      `R:R từ 1:${fixed(Math.abs(r.plan.targets[0].price - r.plan.entry) / risk)} đến 1:${fixed(Math.abs(last.price - r.plan.entry) / risk)}`,
    ];
  } else reward = [`Hỗ trợ gần nhất ${num(r.support)}`, `Kháng cự gần nhất ${num(r.resistance)}`, 'Chưa có kèo nên chưa tính R:R.'];

  const manage = [
    'TP1: chốt 50%, SL về giá vào.',
    `Bot giữ tối đa ${r.maxHoldBars} nến ${r.interval}.`,
    'Không nới SL, không gỡ lệnh.',
  ];
  return $('#rationale').replaceChildren(...[
    ['01 / ĐIỀU KIỆN KÍCH HOẠT', trigger], ['02 / RỦI RO & LỢI NHUẬN', reward], ['03 / QUẢN LÝ LỆNH', manage],
  ].map(([title, texts]) => wrap('div', 'card', el('h3', title), ...texts.map((t) => el('p', t)))));
}

// ---------------- Cột bối cảnh ----------------

function renderMacro() {
  const box = $('#macro');
  if (!market) return box.replaceChildren(el('p', 'Đang tải…', 'muted'));
  const fg = market.fearGreed;
  const mood = fg == null ? '—' : fg >= 75 ? 'Tham lam tột độ' : fg >= 55 ? 'Tham lam'
    : fg > 45 ? 'Trung tính' : fg > 25 ? 'Sợ hãi' : 'Sợ hãi tột độ';
  const btc = current?.signals.find((r) => r.symbol === 'BTCUSDT');
  return box.replaceChildren(...[
    line('Tâm lý (Fear & Greed)', fg == null ? '—' : `${mood} (${fg}/100)`),
    fg == null ? null : meter([fg, fg >= 50 ? 'g' : 'r']),
    line('Tỉ trọng BTC', market.btcDominance == null ? '—' : `${fixed(market.btcDominance)}%`),
    line('Vốn hoá toàn thị trường 24h', signed(market.marketCapChange24h, '%'), tone(market.marketCapChange24h)),
    btc ? line('BTC 24h', signed(btc.change24h, '%'), tone(btc.change24h)) : null,
    el('p', 'Lãi suất Fed: chưa có nguồn miễn phí.', 'muted'),
  ].filter(Boolean));
}

function renderFlow() {
  const r = row();
  if (!r) return $('#flow').replaceChildren();
  const depth = r.bidValue != null && r.askValue != null ? r.bidValue / (r.bidValue + r.askValue) * 100 : null;
  const nodes = [
    line('Funding rate', r.fundingRate == null ? '—' : `${fixed(r.fundingRate, 4)}%`),
    line('Open interest (~2,3 ngày)', signed(r.oiChange, '%'), tone(r.oiChange)),
    line('Khối lượng nến', `${fixed(r.volumeRatio)}x trung bình`),
    line('Sổ lệnh Mua / Bán', depth == null ? '—' : `${fixed(depth, 0)}% / ${fixed(100 - depth, 0)}%`),
    depth == null ? null : meter([depth, 'g'], [100 - depth, 'r']),
    line(`Điểm ${r.interval} (bot cần ±${r.minScore})`, `${signed(Math.round(r.score)).replace(',00', '')} · đồng thuận ${r.consensus == null ? '—' : `${Math.round(r.consensus)}%`}`, tone(r.score)),
  ].filter(Boolean);
  for (const g of [...r.groups].sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0))) {
    const item = el('details');
    item.open = openGroups.has(g.key);
    item.addEventListener('toggle', () => openGroups[item.open ? 'add' : 'delete'](g.key));
    item.append(
      wrap('summary', '', el('span', GROUPS[g.key] ?? g.key),
        g.skipped ? el('b', 'bỏ qua', 'muted') : el('b', signed(g.value), tone(g.value))),
      wrap('ul', '', ...g.reasons.map((reason) => el('li', reason))),
    );
    nodes.push(item);
  }
  nodes.push(el('p', 'CVD, định vị, % OI: Binance · còn lại: Hyperliquid', 'muted'));
  return $('#flow').replaceChildren(...nodes);
}

function renderToken() {
  const box = $('#token');
  if (!tokenData || tokenData.symbol !== selected) return box.replaceChildren(el('p', 'Đang tải…', 'muted'));
  const t = tokenData.data;
  if (!t) return box.replaceChildren(el('p', 'Không lấy được dữ liệu token.', 'muted'));
  return box.replaceChildren(...[
    line(t.name ?? base(selected), t.rank ? `Hạng vốn hoá #${t.rank}` : '—'),
    line('Vốn hoá', t.marketCapUsd == null ? '—' : `$${big(t.marketCapUsd)}`),
    line('Đang lưu hành', t.circulatingSupply == null ? '—' : `${big(t.circulatingSupply)} (${t.circulatingPercent == null ? '—' : `${fixed(t.circulatingPercent, 1)}%`})`),
    line('FDV / vốn hoá', t.fdvToMarketCap == null ? '—' : `${fixed(t.fdvToMarketCap)}x`),
    line('Giá 7 ngày', signed(t.change7d, '%'), tone(t.change7d)),
    el('p', 'Lịch mở khoá token: chưa có nguồn miễn phí.', 'muted'),
    ...t.warnings.map((w) => el('p', `⚠ ${w}`, 'down')),
    ...t.supports.map((s) => el('p', `✓ ${s}`, 'up')),
    wrap('ul', 'plain', ...t.news.map((n) => el('li', `• ${n.title} (${n.source})`,
      n.tone === 'negative' ? 'down' : n.tone === 'positive' ? 'up' : ''))),
  ]);
}

async function loadToken(symbol) {
  if (!symbol || tokenData?.symbol === symbol) return;
  tokenData = { symbol, data: null, loading: true };
  $('#token').replaceChildren(el('p', 'Đang tải…', 'muted'));
  const data = await window.api.token(symbol).catch(() => null);
  if (tokenData.symbol !== symbol) return;
  tokenData = { symbol, data };
  renderToken();
}

async function loadMarket() {
  market = await window.api.market().catch(() => null);
  if (current) renderMacro();
}

function renderMarket() {
  renderWatch();
  renderQuote();
  renderChart();
  renderRationale();
  renderMacro();
  renderFlow();
  loadToken(selected);
}

function select(symbol, key = null) {
  selected = symbol;
  focusKey = key;
  interval = null;
  orderForm.hidden = true;
  renderMarket();
}

// ---------------- Đặt lệnh giả lập ----------------

const orderInput = () => ({
  symbol: selected,
  market: row()?.market,
  side: order.side,
  type: order.type,
  entry: orderForm.elements.entry.value,
  stopLoss: orderForm.elements.stopLoss.value,
  riskPercent: order.risk,
  takeProfit: draftTp,
});

/** SL mặc định cách giá vào đúng khoảng của chiến lược. */
function defaultStop() {
  const entry = Number(orderForm.elements.entry.value);
  const percent = (row()?.stopPercent ?? 4) / 100;
  if (entry > 0) orderForm.elements.stopLoss.value = Number((entry * (order.side === 'long' ? 1 - percent : 1 + percent)).toPrecision(6));
}

let previewId = 0;
async function preview() {
  for (const [box, key] of [['#side', 'side'], ['#type', 'type'], ['#risk', 'risk']]) {
    document.querySelectorAll(`${box} button`).forEach((b) => b.classList.toggle('active', b.dataset.v === String(order[key])));
  }
  $('#submit').className = order.side;
  orderForm.elements.entry.disabled = order.type === 'market';
  const mine = ++previewId;
  try {
    const p = await window.api.preview(orderInput());
    if (mine !== previewId) return;
    draft = p;
    renderChart();
    $('#targets').textContent = p.targets.map((t) => `${t.label} ${num(t.price)}`).join(' · ');
    $('#size').textContent = `Khối lượng: ${num(p.quantity, 5)} ${base(selected)} (~$${fixed(p.amount)}) · Rủi ro: $${fixed(p.riskUsd)}`
      + (p.capped ? ' · đã giảm vì thiếu vốn trống' : '');
    $('#size').className = '';
    $('#submit').textContent = `${order.type === 'limit' ? 'ĐẶT LỆNH CHỜ' : 'VÀO LỆNH'} ${order.side === 'long' ? 'MUA' : 'BÁN'}`;
    $('#submit').disabled = false;
  } catch (error) {
    if (mine !== previewId) return;
    draft = null;
    renderChart();
    $('#targets').textContent = '';
    $('#size').textContent = errorText(error);
    $('#size').className = 'down';
    $('#submit').disabled = true;
  }
}

/** Mở khung đặt lệnh; bấm vào biểu đồ thì giá đó thành giá lệnh chờ. */
function showOrder(clicked) {
  const r = row();
  if (!r) return;
  const price = clicked ?? r.plan?.entry ?? r.price;
  if (orderForm.hidden) order.side = r.score < 0 ? 'short' : 'long';
  if (clicked) {
    order.type = 'limit';
    order.side = clicked < r.price ? 'long' : 'short';
  } else order.type = 'market';
  orderForm.elements.entry.value = Number(Number(price).toPrecision(6));
  draftTp = null;
  defaultStop();
  $('#orderTitle').textContent = `⚡ Lệnh giả lập · ${base(r.symbol)}/USDC`;
  orderForm.hidden = false;
  preview();
}

$('#openOrder').addEventListener('click', () => showOrder());
$('#zoomIn').addEventListener('click', () => chart.zoom(0.8));
$('#zoomOut').addEventListener('click', () => chart.zoom(1.25));
function fullChart(on) {
  document.body.classList.toggle('full', on);
  $('#fullChart').textContent = on ? '✕' : '⛶';
}
$('#fullChart').addEventListener('click', () => fullChart(!document.body.classList.contains('full')));
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') fullChart(false); });
document.querySelectorAll('nav [data-tab]').forEach((b) => b.addEventListener('click', () => fullChart(false)));
$('#closeForm').addEventListener('click', () => { orderForm.hidden = true; renderChart(); });
for (const [box, key] of [['#side', 'side'], ['#type', 'type'], ['#risk', 'risk']]) {
  $(box).addEventListener('click', (event) => {
    const value = event.target.dataset.v;
    if (!value) return;
    order[key] = key === 'risk' ? Number(value) : value;
    if (key === 'type' && value === 'market') orderForm.elements.entry.value = row().price;
    if (key !== 'risk') { draftTp = null; defaultStop(); }
    preview();
  });
}
orderForm.elements.riskCustom.addEventListener('input', (event) => {
  if (Number(event.target.value) > 0) order.risk = Number(event.target.value);
});
orderForm.addEventListener('input', preview);
orderForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#submit').disabled = true;
  try {
    await window.api.order(orderInput());
    orderForm.hidden = true;
    renderChart();
  } catch (error) {
    $('#size').textContent = errorText(error);
    $('#size').className = 'down';
  }
});

// ---------------- Bảng lệnh, cài đặt ----------------

function table(target, headers, rows, empty) {
  const box = $(target);
  if (!rows.length) return box.replaceChildren(el('p', empty, 'empty muted'));
  const head = wrap('tr', '', ...headers.map((h) => el('th', h)));
  return box.replaceChildren(wrap('table', '', head, ...rows.map((cells) => wrap('tr', '', ...cells.map((cell) => {
    if (cell instanceof Node) return wrap('td', '', cell);
    return Array.isArray(cell) ? el('td', cell[0], cell[1]) : el('td', cell);
  })))));
}

function liveCell(key, text, className = '') {
  const node = el('span', text, className);
  node.dataset.live = key;
  return node;
}

/** Bấm một dòng để xem ô vị thế của lệnh đó trên biểu đồ. */
function clickRows(target, list) {
  document.querySelectorAll(`${target} tr`).forEach((tr, i) => {
    if (!i) return;
    const p = list[i - 1];
    tr.className = 'pick';
    tr.addEventListener('click', () => {
      if (!current.signals.some((r) => r.symbol === p.symbol)) return toast(`${p.symbol} không nằm trong danh sách mã đang theo dõi`);
      orderForm.hidden = true;
      document.querySelector('nav [data-tab=market]').click();
      return select(p.symbol, p.key);
    });
  });
}

/** Đường số dư và bảng thắng/thua theo từng mã. */
function renderStats() {
  const curve = current.curve;
  const box = $('#curve');
  if (curve.length < 2) box.replaceChildren(el('p', 'Chưa có lệnh đóng nên chưa có đường số dư.', 'muted'));
  else {
    const min = Math.min(...curve);
    const span = Math.max(...curve) - min || 1;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    const path = document.createElementNS(svg.namespaceURI, 'polyline');
    path.setAttribute('points', curve.map((v, i) => `${(i / (curve.length - 1)) * 1000},${95 - ((v - min) / span) * 90}`).join(' '));
    path.setAttribute('class', curve[curve.length - 1] >= curve[0] ? 'up' : 'down');
    svg.append(path);
    box.replaceChildren(el('p', `Số dư: $${fixed(curve[0])} → $${fixed(curve[curve.length - 1])} sau ${curve.length - 1} lệnh`), svg);
  }
  const sources = ['bot', 'manual', 'telegram'].map((name) => new Map(current.stats[name].map((g) => [g.symbol, g])));
  const symbols = [...new Set(sources.flatMap((m) => [...m.keys()]))].sort();
  const cell = (g) => (g ? [`${g.wins}T/${g.losses}B · ${signed(g.pnlUsd, ' $')}`, tone(g.pnlUsd)] : ['—', 'muted']);
  table('#stats', ['Mã', 'Bot trong app', 'Bạn tự đặt', 'Kèo Telegram (200$/lệnh)'],
    symbols.map((s) => [s, ...sources.map((m) => cell(m.get(s)))]), 'Chưa có số liệu.');
}

function renderTables() {
  table('#openApp', ['Mã', 'Chiều', 'Trạng thái', 'Giá vào', 'Giá', 'SL gốc', 'TP', 'Vốn', 'Tạm tính', ''],
    current.open.map((p) => {
      const button = el('button', p.status === 'pending' ? 'Huỷ' : 'Đóng');
      button.addEventListener('click', (event) => { event.stopPropagation(); window.api.close(p.id); });
      return [`${p.symbol} ${p.interval}`, sideCell(p.side),
        p.status === 'pending' ? 'Chờ khớp' : p.hitTps.length ? `Đã chạm ${p.hitTps.join(', ')}` : 'Đang mở',
        num(p.entry), liveCell(`price:${p.key}`, num(p.price)), num(p.stopLoss),
        p.targets.map((t) => num(t.price)).join(' / '), `$${fixed(p.amount)}`,
        liveCell(`pnl:${p.key}`, signed(p.pnlPercent, '%'), tone(p.pnlPercent)),
        p.manual ? button : el('span', 'Bot quản lý', 'muted')];
    }),
    'Chưa có lệnh nào đang mở.');
  clickRows('#openApp', current.open);
  const calls = [...current.telegram.open].sort((a, b) => String(b.openedAt).localeCompare(String(a.openedAt)));
  table('#openTelegram', ['Mã', 'Chiều', 'Trạng thái', 'Giá vào', 'SL', 'TP', 'Mở lúc'],
    calls.map((c) => [`${c.symbol} ${c.interval}`, sideCell(c.side),
      c.expired ? 'Quá hạn giữ' : c.hitTps.length ? `Đã chạm ${c.hitTps.join(', ')}` : 'Đang mở',
      num(c.entry), num(c.stopLoss), c.targets.map((t) => num(t.price)).join(' / '), time(c.openedAt)]),
    current.settings.telegramDir ? 'Bot Telegram không có kèo nào đang mở.' : 'Chưa đặt thư mục Trading-state trong Cài đặt.');
  clickRows('#openTelegram', calls);
  $('#telegramNote').textContent = current.telegram.error
    ? `⚠ ${current.telegram.error}` : current.telegram.at ? `Bot cập nhật lúc ${time(current.telegram.at)}` : '';
  renderStats();
  table('#closed', ['Đóng lúc', 'Mã', 'Chiều', 'Giá vào', 'Giá ra', 'Kết quả', 'Lãi/lỗ'],
    current.closed.map((p) => [time(p.closedAt), `${p.symbol} ${p.interval}`, sideCell(p.side), num(p.entry),
      num(p.exit), RESULT[p.result] ?? p.result,
      [`${signed(p.pnlUsd, ' USD')} (${signed(p.pnlPercent, '%')})`, tone(p.pnlUsd)]]),
    'Chưa có lệnh nào đóng.');
}

function fillForm() {
  const s = current.settings;
  for (const name of ['startingBalance', 'amount', 'minAbsScore', 'pollSeconds', 'telegramDir', 'extraCoins']) settingsForm.elements[name].value = s[name];
  for (const [prefix, group] of [['tn_', s.testnet], ['wc_', s.welcome]]) {
    for (const [key, value] of Object.entries(group)) settingsForm.elements[prefix + key].value = value;
  }
  for (const name of ['notifications', 'only4h', 'autoStart']) settingsForm.elements[name].checked = s[name];
  $('#symbols').replaceChildren(...current.allSymbols.map((symbol) => {
    const box = el('input');
    box.type = 'checkbox';
    box.value = symbol;
    box.checked = s.symbols.includes(symbol);
    return wrap('label', 'check', box, el('span', symbol));
  }));
  formLoaded = true;
}

const rate = (g) => (g.winRate == null ? '—' : `${g.winRate}% (${g.wins}T/${g.losses}B)`);

function renderAccount() {
  const s = current.summary;
  const item = (label, value, className, id) => {
    const strong = el('b', value, className);
    if (id) strong.id = id;
    return wrap('span', '', el('span', `${label}: `, 'muted'), strong);
  };
  $('#cards').replaceChildren(
    item('Số dư ảo', `$${fixed(s.balance)}`),
    item('Đã chốt', signed(s.pnlUsd, ' $'), tone(s.pnlUsd)),
    item('Tạm tính', signed(current.live.floating, ' $'), tone(current.live.floating), 'floating'),
    item('Vốn trống', `$${fixed(s.free)}`),
    item('Mở/đóng', `${s.openCount}/${s.closedCount}`),
    item('Bot thắng', rate(s.bot)),
    item('Bạn thắng', rate(s.manual)),
  );
}

async function render() {
  current = await window.api.view();
  paused = current.paused;
  $('#pause').textContent = paused ? 'Chạy tiếp' : 'Tạm dừng';
  $('#scan').disabled = current.scanning;
  $('#status').textContent = current.scanning ? 'Đang quét…'
    : paused ? 'Đã tạm dừng'
      : current.lastScanAt ? `Quét lúc ${new Date(current.lastScanAt).toLocaleTimeString('vi-VN')}` : 'Đang theo dõi';
  renderAccount();
  renderMarket();
  renderTables();
  applyLive(current.live);
  if (!formLoaded) fillForm();
}

// Mỗi giây chỉ đổi chữ, không dựng lại nút để bấm chuột không bị hụt.
function applyLive(data) {
  if (!current) return;
  current.live = data;
  $('#feed').textContent = data.connected ? '● Trực tiếp' : '○ Mất kết nối giá';
  $('#feed').className = data.connected ? 'up' : 'muted';
  for (const r of current.signals) {
    const tick = data.prices[r.symbol];
    if (!tick) continue;
    r.price = tick.price;
    if (tick.change24h != null) r.change24h = tick.change24h;
  }
  if (row()) renderQuote();
  for (const p of data.open) {
    for (const [key, text, className] of [
      [`price:${p.key}`, num(p.price), ''], [`pnl:${p.key}`, signed(p.pnlPercent, '%'), tone(p.pnlPercent)],
    ]) {
      const node = document.querySelector(`[data-live="${key}"]`);
      if (node) { node.textContent = text; node.className = className; }
    }
  }
  const floating = $('#floating');
  if (floating) {
    floating.textContent = signed(data.floating, ' $');
    floating.className = tone(data.floating);
  }
}

document.querySelector('nav').addEventListener('click', (event) => {
  const tab = event.target.dataset.tab;
  if (!tab) return;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b === event.target));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === tab));
});

$('#intelTabs').addEventListener('click', (event) => {
  const panel = event.target.dataset.panel;
  if (!panel) return;
  document.querySelectorAll('#intelTabs button').forEach((b) => b.classList.toggle('active', b === event.target));
  for (const id of ['macro', 'flow', 'token']) $(`#${id}`).hidden = id !== panel;
});
$('#overlay').addEventListener('change', renderChart);
$('#scan').addEventListener('click', () => window.api.scan());
$('#pause').addEventListener('click', () => window.api.pause(!paused));
$('#reset').addEventListener('click', () => window.api.reset());

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const f = settingsForm.elements;
  const group = (prefix) => Object.fromEntries([...f].filter((i) => i.name.startsWith(prefix))
    .map((i) => [i.name.slice(prefix.length), i.value]));
  try {
    await window.api.save({
      startingBalance: f.startingBalance.value,
      amount: f.amount.value,
      minAbsScore: f.minAbsScore.value,
      pollSeconds: f.pollSeconds.value,
      notifications: f.notifications.checked,
      only4h: f.only4h.checked,
      autoStart: f.autoStart.checked,
      telegramDir: f.telegramDir.value,
      extraCoins: f.extraCoins.value,
      testnet: group('tn_'),
      welcome: group('wc_'),
      symbols: [...document.querySelectorAll('#symbols input:checked')].map((i) => i.value),
    });
    $('#message').textContent = 'Đã lưu.';
    formLoaded = false;   // dựng lại để hiện mã vừa thêm
    render();
  } catch (error) {
    $('#message').textContent = errorText(error);
  }
});

window.api.onChange(render);
window.api.onLive(applyLive);
loadMarket();
setInterval(loadMarket, 10 * 60e3);
render();

// ---------------- Màn chào ----------------
function closeWelcome() {
  const box = $('#welcome');
  if (!box || box.classList.contains('bye')) return;
  box.classList.add('bye');
  setTimeout(() => box.remove(), 500);
}

(async () => {
  $('#enter').addEventListener('click', closeWelcome);
  const view = await window.api.view();
  const w = view.settings.welcome;
  if (!Number(w.seconds)) return $('#welcome').remove();
  $('#hello').textContent = w.greeting;
  $('#welcome .brand').textContent = w.title;
  $('#intro').textContent = w.intro;
  const tips = w.tips.split('\n').filter(Boolean);
  $('#tip').textContent = tips.length ? `“${tips[Math.floor(Math.random() * tips.length)]}”` : '';
  $('#welcome .load i').style.animationDuration = `${w.seconds}s`;
  $('#welcomeStats').replaceChildren(...[
    ['Số dư ảo', `$${fixed(view.summary.balance)}`],
    ['Lệnh đang mở', String(view.summary.openCount)],
    ['Mã theo dõi', String(view.settings.symbols.length)],
  ].map(([label, value]) => wrap('div', '', el('b', value), el('span', label))));
  document.addEventListener('keydown', closeWelcome, { once: true });
  return setTimeout(closeWelcome, w.seconds * 1000);
})();
