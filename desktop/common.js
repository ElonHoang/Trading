// Tiện ích dùng chung của tiến trình chính: đọc/ghi JSON và hàng đợi thao tác.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    // File hỏng thì dừng, không âm thầm ghi đè bằng sổ trống.
    throw new Error(`Không đọc được ${path.basename(file)}: ${error.message}`);
  }
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** Hàng đợi: các việc đưa vào chạy lần lượt, việc lỗi không chặn việc sau. */
export function createQueue(onError = () => {}) {
  let tail = Promise.resolve();
  return (job) => {
    const next = tail.then(job);
    tail = next.catch(onError);
    return next;
  };
}
