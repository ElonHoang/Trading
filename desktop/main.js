// Tiến trình chính của app. Đóng cửa sổ chỉ ẩn xuống khay hệ thống để vòng quét
// vẫn chạy; thoát hẳn bằng menu ở biểu tượng khay.

import { app, BrowserWindow, ipcMain, Menu, Tray, Notification, nativeImage, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let win = null;
let tray = null;
let quitting = false;

function show() {
  win?.show();
  win?.focus();
}

const icon = () => nativeImage.createFromPath(path.join(here, 'icon.png'));

/**
 * Tự mở cùng Windows, cho bản đã đóng gói. Bản portable giải nén ra thư mục tạm
 * nên phải đăng ký đường dẫn file gốc; bản cài đặt thì dùng chính exe đang chạy.
 */
function applyAutoStart({ autoStart }) {
  const exe = process.env.PORTABLE_EXECUTABLE_FILE ?? (app.isPackaged ? process.execPath : null);
  if (exe) app.setLoginItemSettings({ openAtLogin: Boolean(autoStart), path: exe, args: ['--hidden'] });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; });

  app.whenReady().then(async () => {
    app.setAppUserModelId('local.trading.gialap');
    process.env.TRADING_DATA_DIR = path.join(app.getPath('userData'), 'data');
    // Import sau khi đặt biến môi trường: lõi đọc nó ngay lúc nạp module.
    const { createScanner, readSettings } = await import('./scanner.js');
    const { setupHyperliquid } = await import('./hl-ipc.js');
    setupHyperliquid(() => win, readSettings);

    const scanner = createScanner({
      notify: async (title, body) => {
        if ((await readSettings()).notifications) new Notification({ title, body }).show();
      },
      onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('changed'); },
      onLive: (data) => { if (win && !win.isDestroyed()) win.webContents.send('live', data); },
    });
    app.on('will-quit', () => scanner.stop());

    ipcMain.handle('view', () => scanner.view());
    ipcMain.handle('market', () => scanner.market());
    ipcMain.handle('token', (_e, symbol) => scanner.token(symbol));
    ipcMain.handle('preview', (_e, input) => scanner.previewOrder(input));
    ipcMain.handle('order', (_e, input) => scanner.placeOrder(input));
    ipcMain.handle('close', (_e, id) => scanner.closeOrder(id));
    ipcMain.handle('edit', (_e, id, changes) => scanner.editOrder(id, changes));
    ipcMain.handle('scan', () => { scanner.scan(); });
    ipcMain.handle('pause', (_e, value) => scanner.setPaused(value));
    ipcMain.handle('save', async (_e, input) => {
      await scanner.updateSettings(input);
      applyAutoStart(await readSettings());
    });
    ipcMain.handle('reset', async () => {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Huỷ', 'Xoá và làm lại'],
        defaultId: 0,
        cancelId: 0,
        message: 'Xoá toàn bộ lệnh giả lập và lịch sử?',
        detail: 'Không khôi phục được.',
      });
      if (response === 1) await scanner.reset();
    });

    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1040,
      height: 650,
      minWidth: 920,
      minHeight: 580,
      useContentSize: true,
      title: 'Yii',
      icon: icon(),
      backgroundColor: '#f7f7f4',
      // Tự mở cùng Windows thì nằm im ở khay.
      show: !process.argv.includes('--hidden'),
      webPreferences: { preload: path.join(here, 'preload.cjs') },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('close', (event) => {
      if (!quitting) {
        event.preventDefault();
        win.hide();
      }
    });
    await win.loadFile(path.join(here, 'renderer', 'index.html'));

    tray = new Tray(icon().resize({ width: 16, height: 16 }));
    tray.setToolTip('Yii — đang theo dõi');
    tray.on('click', show);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Mở', click: show },
      { label: 'Quét ngay', click: () => scanner.scan() },
      { label: 'Thoát', click: () => app.quit() },
    ]));

    applyAutoStart(await readSettings());
    await scanner.start();
  }).catch((error) => {
    dialog.showErrorBox('Không khởi động được app', error.stack ?? error.message);
    app.quit();
  });
}
