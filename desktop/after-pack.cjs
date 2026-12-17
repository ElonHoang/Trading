// Bỏ thư viện đồ hoạ 3D (WebGPU/Vulkan) của Electron: app chỉ vẽ canvas 2D.
const fs = require('node:fs');
const path = require('node:path');

exports.default = async ({ appOutDir }) => {
  for (const file of ['dxcompiler.dll', 'dxil.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll']) {
    fs.rmSync(path.join(appOutDir, file), { force: true });
  }
};
