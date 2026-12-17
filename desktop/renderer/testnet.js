// Tab Testnet: ví và lệnh trên sàn thử Hyperliquid. Dùng chung hàm của renderer.js.
(() => {
  const STATE = { opening: 'Đang chờ sàn', unprotected: '⚠ CHƯA CÓ CẮT LỖ', open: 'Đang mở', closed: 'Đã đóng' };
  const RESULTS = {
    'cat-lo': 'Cắt lỗ', 'chot-loi': 'Chốt lời', 'dong-tay': 'Đóng tay', 'ngoai-app': 'Đóng ngoài app',
    'huy-do-thieu-sl': 'Đóng vì không đặt được SL', 'khong-khop': 'Không khớp',
  };
  const form = $('#tnOrder');
  let busy = false;

  async function run(task, done = '') {
    if (busy) return;
    busy = true;
    $('#tnMessage').textContent = 'Đang gửi lên sàn thử…';
    try {
      const result = await task();
      $('#tnMessage').textContent = result === false ? '' : done;
    } catch (error) {
      $('#tnMessage').textContent = `⚠ ${errorText(error)}`;
    }
    busy = false;
    await render();
  }

  /** Điền chiều và % theo kèo đề xuất của mã đang chọn, không có thì theo chiến lược. */
  function prefill() {
    const row = current?.signals.find((r) => r.symbol === form.symbol.value);
    const plan = row?.plan;
    const percent = (v) => Number((Math.abs(v - plan.entry) / plan.entry * 100).toFixed(2));
    if (plan) form.side.value = row.side === 'short' ? 'short' : 'long';
    form.stopPercent.value = plan ? percent(plan.stopLoss) : 4;
    form.takePercent.value = plan ? percent(plan.targets[0].price) : 3;
  }

  async function render() {
    if (!$('#testnet').classList.contains('active')) return;
    const s = await window.api.hl.status();
    $('#tnConnect').hidden = s.connected;
    $('#tnTrade').hidden = !s.connected;
    if (current && [...form.symbol.options].map((o) => o.value).join() !== current.settings.symbols.join()) {
      form.symbol.replaceChildren(...current.settings.symbols.map((symbol) => {
        const option = el('option', window.Yii.coinOf(symbol));
        option.value = symbol;
        return option;
      }));
      form.usdt.value = current.settings.testnet.defaultUsdt;
      prefill();
    }
    $('#tnWallet').replaceChildren(...(s.wallet ? [
      el('b', `Ví: ${s.wallet.user}`), el('span', ` (ký bằng API wallet ${s.wallet.agent.slice(0, 8)}…)`, 'muted'),
    ] : []));
    $('#tnSummary').textContent = `Tài khoản: ${s.account ? fixed(s.account.balance) : '—'} USDC · `
      + `Rút được: ${s.account ? fixed(s.account.free) : '—'} USDC · `
      + `Hôm nay ${s.today.count}/${s.limits.maxPerDay} lệnh, lỗ ${fixed(s.today.loss)}/${s.limits.maxDailyLoss} · `
      + `${s.limits.minUsdt}–${s.limits.maxUsdt} USDC/lệnh, đòn bẩy ${s.limits.leverage}x${s.error ? ` · ⚠ ${s.error}` : ''}`;
    table('#tnPositions', ['Mã', 'Chiều', 'Trạng thái', 'Giá vào', 'Số lượng', 'Cắt lỗ', 'Chốt lời', 'Lãi/lỗ (USDC)', ''],
      s.positions.map((p) => {
        let action = '';
        if (s.connected && (p.state === 'open' || p.state === 'unprotected')) {
          action = el('button', 'Đóng');
          action.addEventListener('click', () => run(() => window.api.hl.close(p.id), 'Đã đóng.'));
        }
        return [p.coin, sideCell(p.side), p.state === 'closed' ? RESULTS[p.result] ?? p.result : STATE[p.state],
          p.entry ? num(p.entry) : '—', p.size ?? '—', p.stopPrice ?? '—', p.takePrice ?? '—',
          p.pnl == null ? '—' : [signed(p.pnl), tone(p.pnl)], action];
      }),
      'Chưa có lệnh testnet nào.');
  }

  $('#tnConnect').addEventListener('submit', (event) => {
    event.preventDefault();
    const f = event.target;
    const input = { privateKey: f.privateKey.value };
    run(async () => {
      await window.api.hl.connect(input);
      f.reset();
    }, 'Đã kết nối ví testnet.');
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(() => window.api.hl.open({
      coin: window.Yii.coinOf(form.symbol.value), side: form.side.value, usdt: form.usdt.value,
      stopPercent: form.stopPercent.value, takePercent: form.takePercent.value,
    }), 'Đã vào lệnh và đặt SL/TP trên sàn thử.');
  });
  form.symbol.addEventListener('change', prefill);
  $('#tnCloseAll').addEventListener('click', () => run(() => window.api.hl.closeAll()));
  $('#tnDisconnect').addEventListener('click', () => run(() => window.api.hl.disconnect(), 'Đã xoá key khỏi máy.'));
  document.querySelector('nav [data-tab=testnet]').addEventListener('click', () => setTimeout(render));
  setInterval(render, 5000);
})();
