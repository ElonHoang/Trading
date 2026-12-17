// Nối Hyperliquid testnet với giao diện. Key chỉ nằm ở tiến trình chính, lưu mã
// hoá bằng safeStorage của Windows và không bao giờ gửi ngược ra cửa sổ.

import { app, ipcMain, dialog, safeStorage, Notification } from 'electron';
import { readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHyperliquid } from './hyperliquid.js';

export function setupHyperliquid(getWindow, readSettings) {
  const keyFile = path.join(app.getPath('userData'), 'hl-key.bin');
  const hl = createHyperliquid({
    file: path.join(app.getPath('userData'), 'data', 'hyperliquid-orders.json'),
    onEvent: (title, body) => new Notification({ title, body }).show(),
    getLimits: async () => (await readSettings()).testnet,
  });
  // Bản Binance Testnet đã gỡ: xoá key cũ còn lưu trên máy.
  rm(path.join(app.getPath('userData'), 'testnet-key.bin'), { force: true }).catch(() => {});

  const confirm = async (message, detail, ok) => (await dialog.showMessageBox(getWindow(), {
    type: 'question', buttons: ['Huỷ', ok], defaultId: 0, cancelId: 0, message, detail,
  })).response === 1;

  ipcMain.handle('hl-status', () => hl.status());
  ipcMain.handle('hl-connect', async (_e, input) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Máy này không mã hoá được key nên app không lưu');
    await hl.connect(input);
    await writeFile(keyFile, safeStorage.encryptString(input.privateKey.trim()));
  });
  ipcMain.handle('hl-disconnect', async () => {
    await hl.disconnect();
    await rm(keyFile, { force: true });
  });
  ipcMain.handle('hl-open', async (_e, input) => {
    const p = await hl.preview(input);
    const side = p.side === 'long' ? 'LONG (mua)' : 'SHORT (bán)';
    const agreed = await confirm(`${side} ${p.coin} trên TESTNET (tiền thử)?`,
      `Giá trị ${p.usdt} USDC (${p.size} ${p.coin}), giá khoảng ${p.price}\nĐòn bẩy ${p.leverage}x, isolated\nCắt lỗ ${p.stopPrice} (${p.stopPercent}%)\nChốt lời ${p.takePrice} (${p.takePercent}%)\nSL/TP tính lại theo giá khớp thật.`,
      'Vào lệnh');
    if (!agreed) return false;
    await hl.open(input);
    return true;
  });
  ipcMain.handle('hl-close', (_e, id) => hl.close(id));
  ipcMain.handle('hl-close-all', async () => {
    if (await confirm('Đóng hết vị thế testnet?', 'Đóng theo giá thị trường và huỷ SL/TP.', 'Đóng hết')) await hl.closeAll();
  });

  const timer = setInterval(() => hl.sync(), 15_000);
  app.on('will-quit', () => clearInterval(timer));

  // Kết nối lại bằng key đã lưu; lỗi thì người dùng nhập lại trong tab.
  readFile(keyFile)
    .then((data) => hl.connect({ privateKey: safeStorage.decryptString(data) }))
    .catch(() => {});
}
