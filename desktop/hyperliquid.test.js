import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHyperliquid, roundPx } from './hyperliquid.js';
import './renderer/common.js';
import { walletFromKey } from './hl-wallet.js';

const KEY = `0x${'11'.repeat(32)}`;
const reject = () => Object.assign(new Error('từ chối'), { name: 'ApiRequestError' });

/** Sàn giả giữ một vị thế SOL và sổ lệnh chờ. */
async function fakeExchange({ slFails = false, role = 'agent' } = {}) {
  const sent = [];
  let size = 0;
  let resting = [];
  let fills = [];
  const clients = {
    info: {
      userRole: async () => ({ role, data: { user: '0xchinh' } }),
      meta: async () => ({ universe: [{ name: 'SOL', szDecimals: 2 }] }),
      allMids: async () => ({ SOL: '100' }),
      clearinghouseState: async () => ({
        marginSummary: { accountValue: '1000' }, withdrawable: '900',
        assetPositions: size ? [{ position: { coin: 'SOL', szi: String(size) } }] : [],
      }),
      frontendOpenOrders: async () => resting,
      userFillsByTime: async () => fills,
      orderStatus: async () => ({ status: 'order' }),
    },
    exchangeFor: () => ({
      updateLeverage: async (x) => { sent.push({ leverage: x }); },
      cancel: async () => {},
      order: async ({ orders, grouping }) => {
        sent.push({ orders, grouping });
        if (grouping === 'positionTpsl') {
          if (slFails) throw reject();
          resting = orders.map((o, i) => ({ coin: 'SOL', cloid: o.c, oid: i + 1 }));
          return {};
        }
        const [o] = orders;
        const delta = (o.b ? 1 : -1) * Number(o.s);
        fills.push({ coin: 'SOL', dir: o.r ? 'Close Long' : 'Open Long', px: '100', closedPnl: o.r ? '-1' : '0', fee: '0.1', oid: 9 });
        size = Number((size + delta).toFixed(2));
        return { response: { data: { statuses: [{ filled: { avgPx: '100', totalSz: o.s } }] } } };
      },
    }),
  };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yii-'));
  const hl = createHyperliquid({ file: path.join(dir, 'hl.json'), clients });
  return { hl, sent };
}

const order = { coin: 'SOL', side: 'short', usdt: 50, stopPercent: 4, takePercent: 6 };

test('giá làm tròn 5 chữ số có nghĩa; địa chỉ suy ra từ key', () => {
  assert.equal(roundPx(45728.55, 5), '45729');
  assert.equal(roundPx(0.123456, 0), '0.12346');
  assert.equal(walletFromKey(KEY).address, '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a');
  assert.throws(() => walletFromKey('abc'), /64 ký tự/);
});

test('từ chối key ví chính', async () => {
  const { hl } = await fakeExchange({ role: 'user' });
  await assert.rejects(hl.connect({ privateKey: KEY }), /ví chính/);
});

test('Short: đòn bẩy 1x, vào lệnh, SL trên, TP dưới; đóng tay', async () => {
  const { hl, sent } = await fakeExchange();
  await hl.connect({ privateKey: KEY });
  await hl.open(order);
  assert.deepEqual(sent[0].leverage, { asset: 0, isCross: false, leverage: 1 });
  assert.equal(sent[1].orders[0].b, false);
  assert.deepEqual(sent[2].orders.map((o) => [o.b, o.r, o.t.trigger.triggerPx]), [[true, true, '104'], [true, true, '94']]);
  await assert.rejects(hl.open(order), /đang có vị thế/);
  const [p] = (await hl.status()).positions;
  assert.equal(p.state, 'open');
  await hl.close(p.id);
  const [closed] = (await hl.status()).positions;
  assert.deepEqual([closed.state, closed.result, closed.pnl], ['closed', 'dong-tay', -1.2]);
});

test('không đặt được SL thì đóng ngay', async () => {
  const { hl, sent } = await fakeExchange({ slFails: true });
  await hl.connect({ privateKey: KEY });
  await assert.rejects(hl.open(order), /đã đóng vị thế/);
  assert.equal(sent.at(-1).orders[0].r, true);
  assert.equal((await hl.status()).positions[0].state, 'closed');
});
