import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, editOrder, stepOrder } from './manual.js';
import { bySymbol, balanceCurve } from './paper.js';
import { parseTelegram } from './telegram.js';

const ctx = { price: 100, balance: 1000, free: 1000, now: 1 };
const order = { symbol: 'SOLUSDT', side: 'long', type: 'market', stopLoss: 96, riskPercent: 1 };
const fees = { partialFraction: 0.5, feePercent: 0 };

test('kéo TP giữ tỉ lệ các mốc', () => {
  const p = createOrder({ ...order, takeProfit: 118 }, ctx);
  assert.deepEqual(p.targets.map((t) => t.price), [106, 112, 118]);
});

test('lệnh đã khớp chỉ được siết SL; SL trong vùng lãi ghi là đã dời', () => {
  const p = createOrder(order, ctx);
  assert.throws(() => editOrder(p, { stop: 95 }, 100), /không được nới/);
  editOrder(p, { stop: 101 }, 102);
  assert.equal(stepOrder(p, { high: 101, low: 101 }, fees), 'closed');
  assert.deepEqual([p.result, p.pnlPercent], ['trail', 1]);
});

test('lệnh chờ đổi được giá vào', () => {
  const p = createOrder({ ...order, type: 'limit', entry: 98, stopLoss: 94 }, ctx);
  editOrder(p, { entry: 97 }, 100);
  assert.equal(p.entry, 97);
  assert.throws(() => editOrder(p, { entry: 101 }, 100), /chưa khớp/);
});

test('thống kê theo mã và đường số dư', () => {
  const closed = [
    { symbol: 'B', hitTps: [], result: 'stopped', pnlUsd: -5, closedAt: '2' },
    { symbol: 'A', hitTps: ['TP1'], result: 'target', pnlUsd: 10, closedAt: '1' },
  ];
  assert.deepEqual(bySymbol(closed).map((g) => [g.symbol, g.wins, g.losses]), [['A', 1, 0], ['B', 0, 1]]);
  assert.deepEqual(balanceCurve(100, closed), [100, 110, 105]);
});

test('kèo Telegram: bỏ id chat, đánh dấu quá hạn', () => {
  const call = {
    symbol: 'BTCUSDT', interval: '4h', side: 'long', entry: 100, stopLoss: 96,
    targets: [{ label: 'TP1', price: 103 }], openedAtCandle: 1, openedAt: '2026-01-01T00:00:00Z', messages: { 1: 2 },
  };
  const { open, closed } = parseTelegram({ BTCUSDT: call },
    { trades: [{ ...call, result: { status: 'stopped', hitTps: [], lastPrice: 96 } }] }, fees, Date.parse('2026-02-01'));
  assert.equal(open[0].expired, true);
  assert.equal('messages' in open[0], false);
  assert.equal(closed[0].pnlUsd, -8);
});
