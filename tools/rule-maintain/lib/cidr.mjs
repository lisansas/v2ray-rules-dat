// lib/cidr.mjs — IPv4/IPv6 CIDR 区间运算（无依赖）
// 全部用 BigInt 表示地址；v4 落在 [0, 2^32)，v6 落在 [0, 2^128)。

const V4 = 4, V6 = 6;

export function addrToBigInt(s) {
  const str = s.trim();
  if (!str.includes(':')) {
    const p = str.split('.');
    if (p.length !== 4) return null;
    let n = 0n;
    for (const part of p) {
      const x = Number(part);
      if (!Number.isInteger(x) || x < 0 || x > 255) return null;
      n = (n << 8n) | BigInt(x);
    }
    return { v: V4, n };
  }
  let str6 = str;
  // 处理内嵌 v4 尾巴，如 ::ffff:1.2.3.4
  const lastColon = str6.lastIndexOf(':');
  const tail = str6.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = addrToBigInt(tail);
    if (!v4) return null;
    const hi = (v4.n >> 16n).toString(16);
    const lo = (v4.n & 0xffffn).toString(16);
    str6 = str6.slice(0, lastColon + 1) + hi + ':' + lo;
  }
  const [head, rest] = str6.split('::');
  const headParts = head ? head.split(':').filter(Boolean) : [];
  const restParts = rest !== undefined ? rest.split(':').filter(Boolean) : [];
  let groups;
  if (rest === undefined) {
    groups = headParts;
    if (groups.length !== 8) return null;
  } else {
    const fill = 8 - headParts.length - restParts.length;
    if (fill < 0) return null;
    groups = [...headParts, ...Array(fill).fill('0'), ...restParts];
  }
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return { v: V6, n };
}

export function bigIntToV4(n) {
  return [Number((n >> 24n) & 255n), Number((n >> 16n) & 255n), Number((n >> 8n) & 255n), Number(n & 255n)].join('.');
}

export function bigIntToV6(n) {
  const g = [];
  for (let i = 0; i < 8; i++) g.push(((n >> BigInt((7 - i) * 16)) & 0xffffn).toString(16));
  return compressV6(g);
}

function compressV6(groups) {
  let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === '0') {
      if (curStart < 0) { curStart = i; curLen = 0; }
      curLen++;
      if (curLen > bestLen) { bestLen = curLen; bestStart = curStart; }
    } else { curStart = -1; curLen = 0; }
  }
  if (bestLen < 2) return groups.join(':');
  const left = groups.slice(0, bestStart).join(':');
  const right = groups.slice(bestStart + bestLen).join(':');
  return left + '::' + right;
}

export function addrType(n) { return n.v; }

export function parseCidr(s) {
  const str = s.trim().replace(/^IP-CIDR6?,/i, '').replace(/,.*$/, '');
  const slash = str.indexOf('/');
  if (slash < 0) return null;
  const addr = addrToBigInt(str.slice(0, slash));
  const prefix = Number(str.slice(slash + 1));
  if (!addr) return null;
  const bits = addr.v === V4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  const size = 1n << BigInt(bits - prefix);
  const start = (addr.n / size) * size;
  return { v: addr.v, start, end: start + size - 1n, prefix };
}

export function parseList(text) {
  const out = { v4: [], v6: [], invalid: [] };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const r = parseCidr(line);
    if (!r) { out.invalid.push(line); continue; }
    (r.v === V4 ? out.v4 : out.v6).push(r);
  }
  return out;
}

function normalize(list) {
  const s = list.slice().sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
  const out = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + 1n) { if (r.end > last.end) last.end = r.end; }
    else out.push({ v: r.v, start: r.start, end: r.end });
  }
  return out;
}

export function mergeRanges(ranges, v) {
  return normalize(ranges.filter(r => r.v === v).map(r => ({ v, start: r.start, end: r.end })));
}

export function subtractRanges(a, b) {
  const out = [];
  let j = 0;
  for (const r of a) {
    let cur = r.start;
    let k = j;
    while (k < b.length && b[k].end < cur) k++;
    j = k;
    while (k < b.length && b[k].start <= r.end) {
      if (b[k].start > cur) out.push({ v: r.v, start: cur, end: b[k].start - 1n });
      if (b[k].end + 1n > cur) cur = b[k].end + 1n;
      if (cur > r.end) break;
      k++;
    }
    if (cur <= r.end) out.push({ v: r.v, start: cur, end: r.end });
  }
  return out;
}

export function intersectRanges(a, b) {
  const out = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const s = a[i].start > b[j].start ? a[i].start : b[j].start;
    const e = a[i].end < b[j].end ? a[i].end : b[j].end;
    if (s <= e) out.push({ v: a[i].v, start: s, end: e });
    if (a[i].end < b[j].end) i++; else j++;
  }
  return out;
}

export function rangeToCidrs(range) {
  const bits = range.v === V4 ? 32 : 128;
  const res = [];
  let cur = range.start;
  while (cur <= range.end) {
    let p = bits;
    while (p > 0) {
      const size = 1n << BigInt(bits - p + 1);
      if (cur % size === 0n && cur + size - 1n <= range.end) p--;
      else break;
    }
    const size = 1n << BigInt(bits - p);
    res.push((range.v === V4 ? bigIntToV4(cur) : bigIntToV6(cur)) + '/' + p);
    cur += size;
  }
  return res;
}

export function rangesToLines(ranges) {
  const lines = [];
  for (const v of [V4, V6]) for (const r of ranges.filter(x => x.v === v)) lines.push(...rangeToCidrs(r));
  return lines;
}

export function countAddrs(ranges) {
  let t = 0n;
  for (const r of ranges) t += r.end - r.start + 1n;
  return t;
}

export function toMib(n) { return Number(n) / 1048576; }

export const CIDR_V4 = V4, CIDR_V6 = V6;
