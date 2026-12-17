// Ký lệnh Hyperliquid bằng key của API wallet (ví uỷ quyền). Chỉ hiện thực đúng
// phần EIP-712 mà lệnh giao dịch dùng tới; thư viện nhận nó như một ví viem.

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const unhex = (text) => Uint8Array.from(Buffer.from(text.replace(/^0x/, ''), 'hex'));
const join = (...parts) => Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))));
const word = (value) => unhex(BigInt(value).toString(16).padStart(64, '0'));

const DOMAIN = [
  { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
];

function hashStruct(type, fields, value) {
  const signature = `${type}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;
  return keccak_256(join(keccak_256(Buffer.from(signature)), ...fields.map(({ name, type: t }) => {
    if (t === 'string') return keccak_256(Buffer.from(value[name]));
    if (t === 'bytes32') return unhex(value[name]);
    if (t === 'address' || t.startsWith('uint')) return word(value[name]);
    throw new Error(`Không ký được kiểu ${t}`);
  })));
}

export function hashTypedData({ domain, types, primaryType, message }) {
  return keccak_256(join([0x19, 0x01], hashStruct('EIP712Domain', DOMAIN, domain),
    hashStruct(primaryType, types[primaryType], message)));
}

export function walletFromKey(privateKey) {
  const text = String(privateKey ?? '').trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(text)) throw new Error('Private key phải là 64 ký tự hex');
  const key = unhex(text);
  const address = `0x${hex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(-20))}`;
  return {
    address,
    async signTypedData(params) {
      const sig = secp256k1.sign(hashTypedData(params), key, { prehash: false, format: 'recovered' });
      return `0x${hex(sig.slice(1))}${(27 + sig[0]).toString(16)}`;
    },
  };
}
