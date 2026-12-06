// sources.mjs — 数据源、分档、守门阈值。改这一个文件就能改维护行为。

export const SOURCES = {
  // 厂商级 IP 库融合口径（cn-lite 的基础）
  A: {
    id: 'xishang0128',
    url: 'https://raw.githubusercontent.com/xishang0128/geoip/release/cn.txt',
    note: '厂商库融合口径，精炼稳定，最细 /24',
  },
  // BGP 自采，按大陆 ASN 归集（补厂商库的 /8 盲区）
  B: {
    id: 'dh-geo',
    url: 'https://raw.githubusercontent.com/DH-Teams/DH-Geo_AS_IP_CN/main/Geo_AS_IP_CN_All.txt',
    note: 'BGP 路由表自采，客观事实口径',
  },
  // ip2location 口径（cn 在 cn-lite 之上补的覆盖）
  C: {
    id: 'xream-ip2location',
    url: 'https://raw.githubusercontent.com/lisansas/v2ray-rules-dat/meta/geo/geoip/cn.list',
    note: '覆盖最广，含归属争议段（Apple 17/8、阿里云海外 43.64/11 等）',
  },
};

// 分档：cn-lite 是保守档，cn 是 cn-lite 的超集（构建时会强制校验这一点）
export const TIERS = {
  'cn-lite': {
    sources: ['A', 'B', 'F'],
    outDir: 'geo-lite/geoip',
    desc: '保守档：厂商库 + BGP 自采，两票制',
  },
  cn: {
    sources: ['A', 'B', 'C', 'F'],
    outDir: 'geo/geoip',
    desc: '全量档：在 cn-lite 之上并入 ip2location 口径',
  },
};

export const GUARDS = {
  minAddrs: 250e6,      // 每档 IPv4 覆盖下限
  maxAddrs: 500e6,      // 上限（超过说明混进了整段私有/保留网）
  maxRanges: 20000,     // 合并区间数上限
  minSourceLines: 500,  // 每个源的有效行下限（个别源可在 SOURCES 里用 minLines 覆盖）
  maxInvalidRatio: 0.01,
  maxDriftPct: 1.5,     // 相对上次构建的覆盖率漂移告警阈值 %
};

// 直连例外：FaaS（Vercel / Netlify / CF Pages）在中国大陆的边缘 IP。
// 不属于「CN 归属」，但漏掉就会走代理变慢，所以按最小代价并入两档：
//   · 只有十几条 /32，对表的体量无影响；
//   · 有上限守门（涨过 200 条就拒绝并入），防止上游把它变成一张大表。
export const EXTRA_SOURCE = {
  F: {
    id: 'faas-cn',
    url: 'https://raw.githubusercontent.com/echs-top/proxy/main/list/ip/enhanced-FaaS-in-China.list',
    note: '上游 xingpingcn/enhanced-FaaS-in-China，FaaS 中国边缘 IP',
    minLines: 5,
    maxLines: 200,
  },
};
