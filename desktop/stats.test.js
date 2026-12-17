import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summary } from './paper.js';

const closed = (result, pnlUsd, extra = {}) => ({ status: 'closed', result, pnlUsd, hitTps: [], amount: 100, ...extra });

test('tách thống kê bot và lệnh tự đặt, đóng tay lỗ tính là thua', () => {
  const s = summary({
    startingBalance: 1000,
    positions: {
      a: closed('breakeven', 3, { hitTps: ['TP1'] }),
      b: closed('stopped', -8),
      c: closed('manual', -5, { manual: true }),
      d: closed('manual', 2, { manual: true }),
      e: closed('expired', -1),
    },
  });
  assert.deepEqual([s.bot.wins, s.bot.losses, s.bot.pnlUsd], [1, 1, -6]);
  assert.deepEqual([s.manual.wins, s.manual.losses, s.manual.pnlUsd], [1, 1, -3]);
  assert.equal(s.winRate, 50);
});
