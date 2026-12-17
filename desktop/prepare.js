// Chép lõi phân tích của repo vào desktop/core để đóng gói cùng app.
// Không sửa trong core/: thư mục này bị xoá và chép lại mỗi lần chạy.

import { cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = path.join(here, 'core');

await rm(core, { recursive: true, force: true });
for (const dir of ['src', 'config', 'models']) {
  await cp(path.join(here, '..', dir), path.join(core, dir), { recursive: true });
}
