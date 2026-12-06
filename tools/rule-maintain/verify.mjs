#!/usr/bin/env node
// verify.mjs — 发布产物自检：四种格式互相等价、分档包含关系成立、没有重叠
// 用法: node verify.mjs [--dest DIR]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseList, mergeRanges, intersectRanges, countAddrs, subtractRanges } from './lib/cidr.mjs';
import { decodeMrs } from './lib/mrs.mjs';
import { TIERS, GUARDS } from './sources.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const i = argv.indexOf('--dest');
const DEST = path.resolve(process.cwd(), i >= 0 ? argv[i + 1] : '.');
const problems = [];
const notes = [];
const fail = (m) => problems.push(m);

function rangesOfV4(lines) { return mergeRanges(parseList(lines.join('\n')).v4, 4); }

async function readTier(tier, def) {
  const dir = path.join(DEST, def.outDir);
  const read = (p) => fs.readFile(path.join(dir, p), 'utf8');
  const result = { tier, dir, formats: {} };
  try {
    const listText = await read('cn.list');
    const parsed = parseList(listText);
    const ranges = [...mergeRanges(parsed.v4, 4), ...mergeRanges(parsed.v6, 6)];
    let rawSum = 0n;
    for (const r of [...parsed.v4, ...parsed.v6]) rawSum += r.end - r.start + 1n;
    const mergedSum = countAddrs(parsed.v4) + countAddrs(parsed.v6);
    if (rawSum !== mergedSum) fail(tier + '/cn.list 有重叠段');
    result.formats['cn.list'] = ranges;
    result.addrs = countAddrs(ranges.filter(r => r.v === 4));
    result.v4 = ranges.filter(r => r.v === 4);
    result.v6 = ranges.filter(r => r.v === 6);
  } catch (e) { fail(tier + '/cn.list 读取失败: ' + e.message); }

  try {
    result.mrs = decodeMrs(await fs.readFile(path.join(dir, 'cn.mrs')));
    result.formats['cn.mrs'] = result.mrs.ranges;
  } catch (e) { fail(tier + '/cn.mrs 解码失败: ' + e.message); }

  try {
    const y = await read('cn.yaml');
    const lines = y.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines[0] !== 'payload:') fail(tier + '/cn.yaml 首行不是 payload:');
    const entries = lines.slice(1).map(l => l.replace(/^-\s*/, ''));
    const wrong = entries.filter(l => !/^[0-9a-fA-F.:]+\/\d+$/.test(l));
    if (wrong.length) fail(tier + '/cn.yaml 有 ' + wrong.length + ' 条格式不对，例如 ' + wrong[0]);
    result.formats['cn.yaml'] = mergeFormats(entries);
  } catch (e) { fail(tier + '/cn.yaml 读取失败: ' + e.message); }

  try {
    const c = await read(path.join('classical', 'cn.list'));
    const lines = c.split('\n').map(l => l.trim()).filter(Boolean);
    const bad = lines.filter(l => !/^IP-CIDR6?,/.test(l));
    if (bad.length) fail(tier + '/classical/cn.list 有 ' + bad.length + ' 条不是 IP-CIDR 规则');
    const norm = lines.map(l => l.replace(/^IP-CIDR6?,/, ''));
    result.formats['classical/cn.list'] = mergeFormats(norm);
  } catch (e) { fail(tier + '/classical/cn.list 读取失败: ' + e.message); }

  return result;
}

function mergeFormats(lines) {
  const parsed = parseList(lines.join('\n'));
  return [...mergeRanges(parsed.v4, 4), ...mergeRanges(parsed.v6, 6)];
}

function sameSet(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((r, k) => r.v === b[k].v && r.start === b[k].start && r.end === b[k].end);
}

async function main() {
  const tiers = {};
  for (const [t, def] of Object.entries(TIERS)) tiers[t] = await readTier(t, def);

  for (const tr of Object.values(tiers)) {
    const base = tr.formats['cn.list'];
    if (!base) continue;
    for (const [name, rs] of Object.entries(tr.formats)) {
      if (name === 'cn.list') continue;
      if (!sameSet(base, rs)) fail(tr.tier + ': ' + name + ' 与 cn.list 内容不一致');
    }
    if (tr.mrs && tr.mrs.count !== base.length) notes.push(tr.tier + ': cn.mrs 记录数 ' + tr.mrs.count + '（按 CIDR 行数）');
  }

  if (tiers.cn && tiers['cn-lite']) {
    const missV4 = subtractRanges(tiers['cn-lite'].v4, tiers.cn.v4);
    if (missV4.length) fail('cn 不是 cn-lite 的超集，v4 少 ' + missV4.length + ' 段');
    const missV6 = subtractRanges(tiers['cn-lite'].v6, tiers.cn.v6);
    if (missV6.length) fail('cn 不是 cn-lite 的超集，v6 少 ' + missV6.length + ' 段');
  }

  for (const tr of Object.values(tiers)) {
    if (tr.addrs == null) continue;
    if (tr.addrs < BigInt(GUARDS.minAddrs) || tr.addrs > BigInt(GUARDS.maxAddrs)) fail(tr.tier + ' IPv4 覆盖越界: ' + tr.addrs);
  }

  console.log('== 校验结果 ==');
  for (const tr of Object.values(tiers)) {
    const fmts = Object.keys(tr.formats).join(' / ');
    console.log('  ' + tr.tier.padEnd(8) + ' v4 ' + String(tr.v4 ? tr.v4.length : 0).padStart(5) + ' 段  ' + (tr.addrs ? (Number(tr.addrs) / 1e6).toFixed(2) + 'M' : '-') + '  v6 ' + (tr.v6 ? tr.v6.length : 0) + ' 段   格式: ' + fmts);
  }
  for (const n of notes) console.log('  · ' + n);
  if (problems.length) {
    console.log('');
    console.log('FAIL:');
    for (const p of problems) console.log('  ✗ ' + p);
    process.exitCode = 1;
    return false;
  }
  console.log('');
  console.log('PASS');
  return true;
}

export const done = main().catch(e => { console.error('校验异常: ' + e.message); process.exitCode = 1; });
