import { test } from 'node:test';
import assert from 'node:assert/strict';
import { touchesLevel } from './live.js';

const long = {
  side: 'long', entry: 100, stopLoss: 96, hitTps: [],
  targets: [{ label: 'TP1', price: 103 }, { label: 'TP2', price: 106 }],
};

test('chạm SL hoặc TP kế tiếp', () => {
  assert.equal(touchesLevel(long, 100), false);
  assert.equal(touchesLevel(long, 96), true);
  assert.equal(touchesLevel(long, 103), true);
});

test('sau TP1 thì SL nằm ở entry', () => {
  const after = { ...long, hitTps: ['TP1'] };
  assert.equal(touchesLevel(after, 103), false);
  assert.equal(touchesLevel(after, 100), true);
  assert.equal(touchesLevel(after, 106), true);
});

test('lệnh short đảo chiều so sánh', () => {
  const short = { side: 'short', entry: 100, stopLoss: 104, hitTps: [], targets: [{ label: 'TP1', price: 97 }] };
  assert.equal(touchesLevel(short, 100), false);
  assert.equal(touchesLevel(short, 104), true);
  assert.equal(touchesLevel(short, 97), true);
});
