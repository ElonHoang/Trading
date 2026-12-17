import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyAccount, returnPercent, summary, syncAccount } from './paper.js';

const call = {
  symbol: 'BTCUSDT', interval: '4h', side: 'long', entry: 100, stopLoss: 96,
  targets: [{ label: 'TP1', price: 103 }, { label: 'TP2', price: 106 }, { label: 'TP3', price: 109 }],
  openedAtCandle: 1, openedAt: '2026-01-01T00:00:00.000Z', tpHit: [],
};
const fees = { partialFraction: 0.5, feePercent: 0.06 };
const close = (status, lastPrice, hitTps) => ({ ...call, closedAt: 'x', result: { status, lastPrice, hitTps } });

test('dính SL trước TP1 thua trọn', () => {
  assert.equal(returnPercent(call, 96, [], fees), -4.06);
});

test('chốt TP1 rồi về entry', () => {
  assert.equal(returnPercent(call, 100, ['TP1'], fees), 1.44);
});

test('chạm TP cuối vẫn giữ phần đã chốt ở TP1', () => {
  assert.equal(returnPercent(call, 109, ['TP1', 'TP2', 'TP3'], fees), 5.94);
});

test('short lãi khi giá giảm', () => {
  const short = { ...call, side: 'short', targets: [{ label: 'TP1', price: 97 }] };
  assert.equal(returnPercent(short, 104, [], fees), -4.06);
});

test('mở rồi đóng chỉ ghi một lần', () => {
  const account = emptyAccount(1000);
  const args = { amount: 200, ...fees };
  assert.equal(syncAccount(account, { open: [call], closed: [], ...args })[0].kind, 'opened');
  assert.equal(summary(account).free, 800);
  const done = close('stopped', 96, []);
  assert.equal(syncAccount(account, { open: [], closed: [done], ...args }).length, 1);
  assert.equal(syncAccount(account, { open: [], closed: [done], ...args }).length, 0);
  assert.equal(summary(account).balance, 991.88);
  assert.equal(summary(account).losses, 1);
});

test('hết vốn thì bỏ qua lệnh', () => {
  const account = emptyAccount(100);
  const events = syncAccount(account, { open: [call], closed: [], amount: 200, ...fees });
  assert.equal(events[0].kind, 'skipped');
  assert.equal(summary(account).openCount, 0);
});
