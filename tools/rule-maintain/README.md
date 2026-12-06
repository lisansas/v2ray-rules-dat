# rule-maintain — cn / cn-lite 两档 CN IP 规则（发布到 meta 分支）

每天定时合成两档「大陆直连」CN IP 规则，发布到 `meta` 分支的原有路径上，**引用侧一行都不用改**。输出形态与原来的 meta 分支完全一致：每档四份等价文件。

## 切档 = 只改一行 url

lite 与非 lite 的区别只有引用路径，provider 模板、behavior、format 全都一样：

```yaml
# lite 档（保守）
  cn_ip:
    <<: *ip
    url: "https://github.com/lisansas/v2ray-rules-dat/raw/refs/heads/meta/geo-lite/geoip/cn.mrs"

# 非 lite 档（全量）
  cn_ip:
    <<: *ip
    url: "https://github.com/lisansas/v2ray-rules-dat/raw/refs/heads/meta/geo/geoip/cn.mrs"
```

唯一的语义变化：现在 `cn` 是 `cn-lite` 的**严格超集**（构建时硬校验），所以「lite 判直连的地址，全量档一定也判直连」。以前两档是两个不同 IP 库各自的结果，互相都有盲区。

## 两档怎么来的

| 档 | 组成 | v4 段 | IPv4 覆盖 | v6 段 |
| --- | --- | --- | --- | --- |
| `cn-lite` | xishang0128 ∪ DH-Geo ∪ faas-cn | 4317 | **346.16M** | 2111 |
| `cn` | `cn-lite` ∪ ip2location(xream) | 4628 | **352.31M** | 9681 |

- 原来 `cn-lite` 只有 xishang0128 一家；现在并入 DH-Geo 的 BGP 自采数据（+3.21M，补 31 个 /8，其中 `8/8` 原本是 0 覆盖）。
- 原来 `cn` 只有 ip2location；现在先取 `cn-lite` 再并 ip2location（+1.72M），差额完整写在报告目录的 `review.list` 里。
- DH-Geo 原来只是 `release` 分支上一个孤立的 `cn-ip.mrs`，现在进了正式的两档。
- 另并入 17 条 **FaaS 直连例外**（Vercel / Netlify / CF Pages 在中国大陆的边缘 IP）。它不算「CN 归属」，但漏掉就会走代理变慢；只有十几条 /32，对体积无影响（`cn.mrs` +18 字节），并且设了硬上限——上游涨过 200 条就拒绝并入，防止它变成一张大表。

## 产物（路径与方法同原版）

| 文件 | 内容 | provider 配置 |
| --- | --- | --- |
| `cn.list` | 纯 CIDR、无注释 | `behavior: ipcidr` + `format: text` |
| `cn.mrs` | MRSv1 二进制 | `behavior: ipcidr` + `format: mrs` |
| `cn.yaml` | `payload:` + 缩进列表 | 本地 file provider |
| `classical/cn.list` | `IP-CIDR,x` / `IP-CIDR6,x` | `behavior: classical` + `format: text` |

两档分别位于 `geo-lite/geoip/` 和 `geo/geoip/`，文件名都是 `cn.*`。

## 怎么落地

**不用手改 workflow。** `drop-in/` 就是成品：

```
drop-in/.github/workflows/run.yml          ← 你的 run.yml 改好的版本（只新增 26 行，其余 403 行逐行未变）
drop-in/tools/rule-maintain/               ← 构建工具，放在它被引用的路径上
drop-in/DIFF.txt                           ← 那 26 行的 patch，方便对着 GitHub diff 核对
```

在仓库根目录执行一条命令即可：

```bash
cp -r /path/to/rule-maintain/drop-in/. .
```

为什么必须并进 `run.yml` 而不是另开 workflow：你的 `run.yml` 最后是 `git push -f` **整条孤儿 meta 分支**，第二个 workflow 写进去的东西下一次就会被抹掉。细节与备选方案见 **[INTEGRATION.md](./INTEGRATION.md)**。

插入的那一步只覆盖转换器刚生成的 8 个 `cn.*` 文件（`geo{, -lite}/geoip/cn.{list,mrs,yaml}` + `classical/cn.list`），`asn/`、`geosite/`、`jp`、`apple`… 一概不碰；它先在 `$RUNNER_TEMP` 里构建并校验，通过后才落进 `meta-rule`，失败则保留转换器版本并留一条 warning。

### 守门

`sources.mjs` 的 `GUARDS`：每档 IPv4 覆盖 250M～500M、区间数 < 20000、每个源有效行下限（faas-cn 为 5～200）、无法解析行 < 1%、相对上次覆盖率漂移 > 1.5% 告警。任一条不满足 → 构建失败 → 已发布文件保持原样。

## 本地运行

```bash
node build.mjs --dest dist --report dist/out   # 写到 dist/，报告进 dist/out/
node verify.mjs --dest dist                    # 校验 dist/
node build.mjs --check                         # 只拉取、合并、守门，不写文件
```

零依赖，Node >= 22（用内置 zstd）。

## `.mrs` 是怎么来的

`lib/mrs.mjs` 是 MRSv1 的自实现，格式取自内核源码（`rules/provider/mrs_converter.go`、`mrs_reader.go`、`component/cidr/ipcidr_set_bin.go`）：

```
zstd( "MRS\x01" | behavior(1B) | count(i64BE) | extraLen(i64BE) | extra | cidrPayload )
cidrPayload = version(1B=1) | rangeCount(i64BE) | { from(16B) | to(16B) }   # IPv4 用 IPv4-mapped 形式
```

验证：解码 6 个官方已发布 `.mrs` 后用同源文本重编码，**解压后的裸载荷与官方逐字节相同**；CI 里还有一步用官方内核二进制反向导入做终检。

## 维护手册

- 加/换源、加减档：改 `sources.mjs` 的 `SOURCES` / `TIERS`；
- 调阈值：改 `GUARDS`；
- 回滚：`git revert` meta 分支上对应那次提交，或把 url 指到旧 commit；
- 想固定版本：引用时用 commit sha 替代 `meta`，确认无问题再前进。

## 数据来源与许可

[xishang0128/geoip](https://github.com/xishang0128/geoip)、[DH-Teams/DH-Geo_AS_IP_CN](https://github.com/DH-Teams/DH-Geo_AS_IP_CN)、[lisansas/v2ray-rules-dat](https://github.com/lisansas/v2ray-rules-dat)（ip2location 口径）、[enhanced-FaaS-in-China](https://github.com/xingpingcn/enhanced-FaaS-in-China)、[MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo)。各上游许可不同，再分发前请自行确认并保留出处。
