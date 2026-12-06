// lib/mrs.mjs — mihomo MRS (MRSv1) 编解码，纯 Node 实现（需要 Node >= 22 的 zlib zstd）
// 格式来源：mihomo rules/provider/mrs_converter.go / mrs_reader.go / component/cidr/ipcidr_set_bin.go
//   zstd( MRS\x01 | behavior(1B) | count(i64BE) | extraLen(i64BE) | extra | cidrPayload )
//   cidrPayload = version(1B=1) | rangeCount(i64BE) | { from(16B) | to(16B) }
//   IPv4 用 IPv4-mapped 的 16 字节形式（::ffff:a.b.c.d）
import zlib from 'node:zlib';

export const BEHAVIOR = { domain: 0, ipcidr: 1, classical: 2 };
export const MRS_MAGIC = Buffer.from([0x4d, 0x52, 0x53, 0x01]);

function addrBytes(n, v) {
  const buf = Buffer.alloc(16);
  if (v === 4) {
    buf[10] = 0xff; buf[11] = 0xff;
    let x = n;
    for (let i = 15; i >= 12; i--) { buf[i] = Number(x & 0xffn); x >>= 8n; }
  } else {
    let x = n;
    for (let i = 15; i >= 0; i--) { buf[i] = Number(x & 0xffn); x >>= 8n; }
  }
  return buf;
}

function bytesAddr(buf) {
  const isV4Mapped = buf.subarray(0, 10).every(b => b === 0) && buf[10] === 0xff && buf[11] === 0xff;
  let n = 0n;
  if (isV4Mapped) {
    for (let i = 12; i < 16; i++) n = (n << 8n) | BigInt(buf[i]);
    return { v: 4, n };
  }
  for (let i = 0; i < 16; i++) n = (n << 8n) | BigInt(buf[i]);
  return { v: 6, n };
}

function i64(n) {
  const b = Buffer.alloc(8);
  b.writeBigInt64BE(BigInt(n));
  return b;
}

/** ranges: [{ v, start, end }]（已合并、已排序），count: 输入 CIDR 行数 */
export function encodeMrs(ranges, { behavior = BEHAVIOR.ipcidr, count = ranges.length } = {}) {
  const v4 = ranges.filter(r => r.v === 4);
  const v6 = ranges.filter(r => r.v === 6);
  const ordered = [...v4, ...v6];
  const parts = [MRS_MAGIC, Buffer.from([behavior]), i64(count), i64(0)];
  parts.push(Buffer.from([1]), i64(ordered.length));
  for (const r of ordered) {
    parts.push(addrBytes(r.start, r.v), addrBytes(r.end, r.v));
  }
  const raw = Buffer.concat(parts);
  return zlib.zstdCompressSync(raw);
}

export function decodeMrs(buf) {
  const raw = zlib.zstdDecompressSync(buf);
  if (!raw.subarray(0, 4).equals(MRS_MAGIC)) throw new Error('bad magic');
  const behavior = raw[4];
  const count = Number(raw.readBigInt64BE(5));
  const extraLen = Number(raw.readBigInt64BE(13));
  let off = 21 + extraLen;
  if (raw[off] !== 1) throw new Error('bad cidr version');
  const rangeCount = Number(raw.readBigInt64BE(off + 1));
  off += 9;
  const ranges = [];
  for (let i = 0; i < rangeCount; i++) {
    const from = bytesAddr(raw.subarray(off, off + 16));
    const to = bytesAddr(raw.subarray(off + 16, off + 32));
    off += 32;
    ranges.push({ v: from.v, start: from.n, end: to.n });
  }
  return { behavior, count, ranges, trailing: raw.length - off };
}
