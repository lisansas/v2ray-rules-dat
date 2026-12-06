#!/usr/bin/env node
// build.mjs — 生成 cn / cn-lite 两档 CN IP 规则集
// 每档输出 4 种格式，路径与原仓库一致（cn.list / cn.mrs / cn.yaml / classical/cn.list）
// 用法: node build.mjs [--dest DIR] [--check]
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseList, mergeRanges, subtractRanges, rangesToLines, countAddrs } from './lib/cidr.mjs';
import { encodeMrs, decodeMrs } from './lib/mrs.mjs';
import { SOURCES, TIERS, GUARDS, EXTRA_SOURCE } from './sources.mjs';

// 主源 + 直连例外源，统一按 key 拉取
const ALL_SOURCES = { ...SOURCES, ...EXTRA_SOURCE };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const DEST = path.resolve(process.cwd(), argOf('--dest', '.'));
// 报告/清单不写进发布目录，单独放（CI 里是 workspace 下的临时目录）
const REPORT_DIR = path.resolve(process.cwd(), argOf('--report', 'out'));
const CHECK_ONLY = argv.includes('--check');
const log = (...a) => console.log(...a);
const mib = (b) => (Number(b) / 1e6).toFixed(2) + 'M';
const sum16 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

async function fetchText(url, retries = 3) {
  let lastErr;
  for (let i = 1; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'rule-maintain/2.0' }, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } catch (e) {
      lastErr = e;
      log('  ! 第 ' + i + ' 次拉取失败: ' + e.message);
      if (i < retries) await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
  throw new Error('拉取失败 ' + url + ': ' + lastErr.message);
}

function loadSource(text, def) {
  const parsed = parseList(text);
  const lines = parsed.v4.length + parsed.v6.length;
  const invalidRatio = parsed.invalid.length / Math.max(1, parsed.invalid.length + lines);
  const floor = def.minLines ?? GUARDS.minSourceLines;
  if (lines < floor) throw new Error(def.id + ' 只有 ' + lines + ' 条有效记录，疑似上游异常');
  if (def.maxLines && lines > def.maxLines) throw new Error(def.id + ' 涨到 ' + lines + ' 条，超过上限 ' + def.maxLines + '，拒绝并入');
  if (invalidRatio > GUARDS.maxInvalidRatio) throw new Error(def.id + ' 无法解析行占 ' + (invalidRatio * 100).toFixed(2) + '%');
  return {
    id: def.id,
    lines,
    v4: mergeRanges(parsed.v4, 4),
    v6: mergeRanges(parsed.v6, 6),
  };
}

function renderFormats(ranges) {
  const lines = rangesToLines(ranges); // v4 升序，再 v6
  const list = lines.length ? lines.join('\n') + '\n' : '';
  const yaml = lines.length ? 'payload:\n' + lines.map(l => '    - ' + l).join('\n') + '\n' : 'payload:\n';
  const classical = lines.length
    ? lines.map(l => (l.includes(':') ? 'IP-CIDR6,' : 'IP-CIDR,') + l).join('\n') + '\n'
    : '';
  const mrs = encodeMrs(ranges, { count: lines.length });
  // 自检：刚编码的 mrs 必须能解回同一集合，否则绝不落盘
  const back = decodeMrs(mrs).ranges;
  if (back.length !== ranges.length || back.some((r, i) => r.v !== ranges[i].v || r.start !== ranges[i].start || r.end !== ranges[i].end)) {
    throw new Error('mrs 自检失败：编码结果与输入集合不一致');
  }
  return [
    { rel: 'cn.list', data: list },
    { rel: 'cn.mrs', data: mrs },
    { rel: 'cn.yaml', data: yaml },
    { rel: 'classical/cn.list', data: classical },
  ];
}

function bytesOf(data) { return typeof data === 'string' ? Buffer.byteLength(data) : data.length; }

async function writeAll(files) {
  // 两阶段落盘：先全部写 .tmp，再逐个 rename，尽量缩小半写窗口
  const staged = [];
  for (const f of files) {
    await fs.mkdir(path.dirname(f.abs), { recursive: true });
    const tmp = f.abs + '.tmp';
    await fs.writeFile(tmp, f.data);
    staged.push({ tmp, abs: f.abs });
  }
  for (const s of staged) await fs.rename(s.tmp, s.abs);
}

async function main() {
  log('== 拉取数据源 ==');
  const src = {};
  for (const [key, def] of Object.entries(ALL_SOURCES)) {
    log('  → ' + def.id);
    src[key] = loadSource(await fetchText(def.url), def);
    log('    ' + def.id + ': ' + src[key].lines + ' 行（v4 ' + src[key].v4.length + ' 段 / v6 ' + src[key].v6.length + ' 段）');
  }

  log('== 分档合并 ==');
  const built = {};
  for (const [tier, def] of Object.entries(TIERS)) {
    const v4 = mergeRanges(def.sources.flatMap(k => src[k].v4), 4);
    const v6 = mergeRanges(def.sources.flatMap(k => src[k].v6), 6);
    const addrs = countAddrs(v4);
    if (addrs < BigInt(GUARDS.minAddrs) || addrs > BigInt(GUARDS.maxAddrs)) {
      throw new Error(tier + ' IPv4 覆盖 ' + mib(addrs) + ' 越界 [' + mib(GUARDS.minAddrs) + ', ' + mib(GUARDS.maxAddrs) + ']');
    }
    if (v4.length + v6.length > GUARDS.maxRanges) throw new Error(tier + ' 区间数超限');
    built[tier] = { v4, v6, addrs, ranges: [...v4, ...v6] };
    log('  ' + tier.padEnd(8) + ' v4 ' + String(v4.length).padStart(5) + ' 段 / ' + mib(addrs) + '  v6 ' + v6.length + ' 段  →  ' + def.outDir);
  }

  // 硬性不变量：cn 必须是 cn-lite 的超集
  if (built['cn'] && built['cn-lite']) {
    for (const v of ['v4', 'v6']) {
      const missing = subtractRanges(built['cn-lite'][v], built['cn'][v]);
      if (missing.length) throw new Error('cn 不是 cn-lite 的超集：v' + v.slice(1) + ' 少了 ' + missing.length + ' 段');
    }
    log('  超集校验通过：cn ⊇ cn-lite');
  }

  // 生成文件内容（含 mrs 自检）
  const files = [];
  const manifest = { generatedAt: new Date().toISOString(), sources: {}, tiers: {} };
  for (const [key, s] of Object.entries(src)) manifest.sources[key] = { id: s.id, lines: s.lines };
  for (const [tier, def] of Object.entries(TIERS)) {
    const outs = renderFormats(built[tier].ranges);
    manifest.tiers[tier] = { outDir: def.outDir, v4Ranges: built[tier].v4.length, v6Ranges: built[tier].v6.length, addrs: Number(built[tier].addrs), files: {} };
    for (const o of outs) {
      const abs = path.join(DEST, def.outDir, o.rel);
      files.push({ abs, data: o.data });
      manifest.tiers[tier].files[o.rel] = { bytes: bytesOf(o.data), sha256: sum16(o.data) };
    }
  }

  // cn 与 cn-lite 的差集（只做说明用，不发布）
  const diffV4 = built['cn'] && built['cn-lite'] ? subtractRanges(built['cn'].v4, built['cn-lite'].v4) : [];
  const reviewText = ['# cn 相对 cn-lite 多出的段（cn 独有），仅供核对', ...rangesToLines(diffV4), ''].join('\n');
  files.push({ abs: path.join(REPORT_DIR, 'review.list'), data: reviewText });

  // 漂移检查（读上一次 manifest）
  let prev = null;
  try { prev = JSON.parse(await fs.readFile(path.join(REPORT_DIR, 'manifest.json'), 'utf8')); } catch {}
  const drift = {};
  for (const tier of Object.keys(TIERS)) {
    const before = prev?.tiers?.[tier]?.addrs ?? 0;
    drift[tier] = before ? ((manifest.tiers[tier].addrs - before) / before) * 100 : 0;
    if (Math.abs(drift[tier]) > GUARDS.maxDriftPct) log('  ⚠ ' + tier + ' 覆盖率相对上次变化 ' + drift[tier].toFixed(2) + '%');
  }

  if (CHECK_ONLY) {
    log('== --check 模式，未写入任何文件 ==');
  } else {
    log('== 落盘 ==');
    const report = [
      '# 构建报告',
      '',
      '- 时间: ' + manifest.generatedAt,
      '- 目标目录: ' + DEST,
      '',
      '## 数据源',
      '',
      '| 源 | 行数 |',
      '| --- | --- |',
      ...Object.entries(src).map(([k, s]) => '| ' + s.id + ' | ' + s.lines + ' |'),
      '',
      '## 分档',
      '',
      '| 档 | 输出目录 | v4 段 | IPv4 覆盖 | v6 段 | 相对上次 |',
      '| --- | --- | --- | --- | --- | --- |',
      ...Object.entries(TIERS).map(([t, def]) => '| ' + t + ' | ' + def.outDir + ' | ' + manifest.tiers[t].v4Ranges + ' | ' + mib(manifest.tiers[t].addrs) + ' | ' + manifest.tiers[t].v6Ranges + ' | ' + (drift[t] ? drift[t].toFixed(2) + '%' : '-') + ' |'),
      '',
      '## 文件',
      '',
      '| 档 | 文件 | 字节 | sha256(前16) |',
      '| --- | --- | --- | --- |',
      ...Object.entries(manifest.tiers).flatMap(([t, m]) => Object.entries(m.files).map(([rel, f]) => '| ' + t + ' | ' + rel + ' | ' + f.bytes + ' | ' + f.sha256 + ' |')),
      '',
      '## 附加',
      '',
      '- cn 相对 cn-lite 多出的段: ' + reviewText.split('\n').filter(l => l && !l.startsWith('#')).length + ' 条 → review.list（与本报告同目录）',
      '- faas-cn 的 ' + (src.F ? src.F.lines : 0) + ' 条 /32 已并入两档（直连例外）',
      '',
    ].join('\n');
    files.push({ abs: path.join(REPORT_DIR, 'report.md'), data: report });
    files.push({ abs: path.join(REPORT_DIR, 'manifest.json'), data: JSON.stringify(manifest, null, 2) + '\n' });
    await writeAll(files);
    for (const f of files) log('  ' + path.relative(process.cwd(), f.abs) + '  ' + bytesOf(f.data) + 'B');
    log('');
    log(report);
  }
  log('== 完成 ==');
}

export const done = main().catch(e => { console.error('构建失败: ' + e.message); process.exitCode = 1; });
