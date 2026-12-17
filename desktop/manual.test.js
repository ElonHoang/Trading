import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, stepOrder, closeOrder } from './manual.js';

const ctx = { price: 100, balance: 1000, free: 1000, now: 1 };
const order = { symbol: 'SOLUSDT', side: 'long', type: 'market', stopLoss: 96, riskPercent: 1 };
const fees = { partialFraction: 0.5, feePercent: 0 };
const at = (p) => ({ high: p, low: p });

test('khối lượng theo rủi ro: SL thì mất đúng 1% số dư', () => {
  const p = createOrder(order, ctx);
  assert.equal(p.amount, 250);
  assert.equal(p.riskUsd, 10);
  assert.deepEqual(p.targets.map((t) => t.price), [103, 106, 109]);
  assert.equal(stepOrder(p, at(96), fees, 2), 'closed');
  assert.equal(p.pnlUsd, -10);
});

test('vốn trống không đủ thì giảm khối lượng', () => {
  const p = createOrder(order, { ...ctx, free: 100 });
  assert.equal(p.amount, 100);
  assert.equal(p.capped, true);
});

test('lệnh chờ chỉ khớp khi giá chạm', () => {
  const p = createOrder({ ...order, type: 'limit', entry: 98, stopLoss: 94 }, ctx);
  assert.equal(stepOrder(p, at(99), fees), null);
  assert.equal(stepOrder(p, at(98), fees), 'filled');
  assert.equal(p.status, 'open');
});

test('TP1 rồi về entry là hoà vốn phần còn lại', () => {
  const p = createOrder(order, ctx);
  assert.equal(stepOrder(p, at(103), fees), 'progress');
  assert.equal(stepOrder(p, at(100), fees), 'closed');
  assert.equal(p.result, 'breakeven');
  assert.equal(p.pnlPercent, 1.5);
});

test('một nến chạm cả SL và TP tính là SL', () => {
  const p = createOrder(order, ctx);
  stepOrder(p, { high: 110, low: 95 }, fees);
  assert.equal(p.result, 'stopped');
});

test('chặn giá sai phía', () => {
  assert.throws(() => createOrder({ ...order, stopLoss: 101 }, ctx), /thấp hơn/);
  assert.throws(() => createOrder({ ...order, type: 'limit', entry: 101 }, ctx), /DƯỚI/);
});

test('đóng tay và huỷ lệnh chờ', () => {
  const p = createOrder(order, ctx);
  closeOrder(p, 102, fees);
  assert.equal(p.pnlUsd, 5);
  const waiting = createOrder({ ...order, type: 'limit', entry: 98, stopLoss: 94 }, ctx);
  assert.equal(closeOrder(waiting, 100, fees), 'cancelled');
});
