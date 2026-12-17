// Hằng số và hàm dùng chung cho cả giao diện lẫn tiến trình chính. Viết dạng
// script thường (gán vào globalThis.Yii) để trang nạp bằng <script> và Node nạp
// bằng `import './renderer/common.js'`.

globalThis.Yii = Object.freeze({
  INFO_URL: 'https://api.hyperliquid.xyz/info',
  WS_URL: 'wss://api.hyperliquid.xyz/ws',
  /** Các khung Hyperliquid có, kèm độ dài tính bằng mili giây. */
  STEP: {
    '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3, '2h': 7200e3,
    '4h': 14400e3, '8h': 28800e3, '12h': 43200e3, '1d': 86400e3, '3d': 259200e3, '1w': 604800e3, '1M': 2592000e3,
  },
  /** "BTCUSDT" (cách app lưu mã) -> "BTC" (tên coin trên Hyperliquid). */
  coinOf: (symbol) => String(symbol).replace(/(USDT|USDC)$/, ''),

  // Giá trị mặc định, người dùng sửa được trong Cài đặt.
  TESTNET: { maxUsdt: 100, maxPerDay: 5, maxDailyLoss: 50, slippagePercent: 2, leverage: 1, defaultUsdt: 20 },
  WELCOME: {
    greeting: 'Chào bạn,',
    title: 'Mình là Yii',
    intro: 'Mình sẽ cùng bạn theo dõi thị trường, chỉ ra vùng mua bán và tập giao dịch bằng tiền ảo.',
    tips: [
      'Mỗi lệnh là một lần thử trong chuỗi xác suất, không phải lời tiên đoán.',
      'Đặt cắt lỗ trước khi vào lệnh, và không nới nó ra.',
      'Lỡ một kèo thì đợi kèo sau, đừng đuổi giá.',
      'Vừa thua xong không phải lý do để vào lệnh lớn hơn.',
      'Không có tín hiệu cũng là một quyết định đúng.',
    ].join('\n'),
    seconds: 7,
  },
});
