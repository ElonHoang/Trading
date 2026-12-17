// Đọc kèo của bot Telegram từ bản clone repo trạng thái. CHỈ ĐỌC: `git fetch`
// rồi đọc thẳng từ nhánh trên máy chủ, không đụng tới file trong thư mục đó.
// Không giữ token nào: dùng đăng nhập git sẵn có của máy.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { returnPercent } from './paper.js';

const WINDOWS_GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
const HOUR = 3_600_000;
const CAPITAL = 200;

function git(dir, args) {
  const exe = existsSync(WINDOWS_GIT) ? WINDOWS_GIT : 'git';
  return new Promise((resolve, reject) => {
    execFile(exe, ['-C', dir, ...args], {
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      // Không bao giờ bật cửa sổ hỏi mật khẩu từ vòng quét chạy ngầm.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

const hours = (interval) => parseFloat(interval) * ({ m: 1 / 60, h: 1, d: 24 }[interval.slice(-1)] ?? 1);

/** Chỉ lấy trường cần hiển thị; file gốc còn có id chat, không đưa ra giao diện. */
export function parseTelegram(openCalls, retune, fees, now = Date.now(), maxHoldBars = 96) {
  const pick = (c) => ({
    key: `tg|${c.symbol}|${c.openedAtCandle}`,
    symbol: c.symbol,
    interval: c.interval,
    side: c.side,
    entry: c.entry,
    stopLoss: c.stopLoss,
    targets: c.targets,
    openedAt: c.openedAt,
  });
  const open = Object.values(openCalls ?? {}).map((c) => ({
    ...pick(c),
    hitTps: c.tpHit ?? [],
    expired: now - Date.parse(c.openedAt) > maxHoldBars * hours(c.interval) * HOUR,
  }));
  const closed = (retune?.trades ?? []).filter((t) => t.targets && t.result).map((t) => {
    const hitTps = t.result.hitTps ?? [];
    const pnlPercent = returnPercent(t, t.result.lastPrice, hitTps, fees);
    return {
      ...pick(t), hitTps, closedAt: t.closedAt, result: t.result.status,
      pnlPercent, pnlUsd: Number(((CAPITAL * pnlPercent) / 100).toFixed(2)),
    };
  });
  return { open, closed };
}

export async function fetchTelegram(dir, fees) {
  let error = null;
  try {
    await git(dir, ['fetch', '--quiet', 'origin']);
  } catch {
    error = 'Không tải được bản mới, đang hiện dữ liệu lần trước';
  }
  const read = async (file) => JSON.parse(await git(dir, ['show', `origin/HEAD:data/${file}`]));
  const [openCalls, retune, committed] = await Promise.all([
    read('open-calls.json'),
    read('auto-retune.json').catch(() => null),
    git(dir, ['log', '-1', '--format=%cI', 'origin/HEAD']),
  ]);
  // `at` là giờ runner ghi trạng thái lần cuối, không phải giờ app đọc.
  return { ...parseTelegram(openCalls, retune, fees), error, at: committed.trim() };
}
