# 项目规则

供人和 AI 协作者共用。违反这些约定的改动不要直接提交。

## 1. 仓库与协作方式

- **一切都在本仓库（`lisansas/v2ray-rules-dat`，fork）里运行**：构建、提交、发布全部在这里完成。
- **不向上游提交 PR**（`CHIZI-0618/v2ray-rules-dat`、`Loyalsoldier/v2ray-rules-dat`）。上游只作为数据/代码参考。
- 本仓库**直接提交到 `master`，不开 PR**。需要评审时用 issue 或本地 diff 沟通。
- 分支除 `master` 外，`release` / `sing` / `meta` 是自动生成的发布分支，由 workflow 强推维护，**不要手动往里面提交**。

## 2. 发布模型（不要改）

- `run.yml` 每天构建后 `git push -f` 强推三条孤儿分支：`release`、`sing`、`meta`。
- `meta` 分支上的这些路径是外部用户的稳定引用地址，**路径、文件名、格式都不能变**：

```
geo-lite/geoip/cn.{list,mrs,yaml}          ← cn-lite 档（保守）
geo-lite/geoip/classical/cn.list
geo/geoip/cn.{list,mrs,yaml}               ← cn 档（全量）
geo/geoip/classical/cn.list
```

- **切档只改引用 URL**（`geo-lite/geoip` ↔ `geo/geoip`），provider 模板、`behavior: ipcidr`、`format: mrs` 都不变。

## 3. cn / cn-lite 的定义

| 档 | 组成 |
| --- | --- |
| `cn-lite` | xishang0128/geoip ∪ DH-Teams/DH-Geo_AS_IP_CN ∪ faas-cn（17 条 /32 直连例外） |
| `cn` | 上一行 ∪ ip2location（ip2location.geoip.dat 口径） |

硬约束：**`cn` 必须是 `cn-lite` 的超集**，构建时校验，缺一段即失败。

合成工具在 `tools/rule-maintain/`，改数据源或档位只动 `tools/rule-maintain/sources.mjs`。

## 4. 变更要求

- 改 `run.yml` **只新增 step**，不动既有 step 的顺序和发布逻辑；`Overlay cn / cn-lite` 必须保持在 geo / geo-lite 转换之后、`Convert asn` 之前。
- cn overlay 必须**先构建到 `$RUNNER_TEMP` 再落进 `meta-rule`**，校验不过就不覆盖，且保持 `continue-on-error`：上游抖动不允许拖垮当天所有类别的发布。
- 只覆盖 `cn.*` 这 8 个文件，`asn/`、`geosite/`、`jp`、`apple`、`google` 等一律不碰。
- ⚠️ `run.yml` 的第一个 `Checkout` 拉的是 **MetaCubeX/meta-rules-dat**，不是本仓库；任何要用本仓库文件的步骤都必须先 `actions/checkout` 到 `self/`，再用 `self/...` 路径访问。
- `continue-on-error: true` 会把失败显示成 success（靠 annotation 才看得见），所以 overlay 之后必须有可核验的结果（step summary / meta 分支字节数），不能只看绿勾。
- 改 `tools/rule-maintain/` 后必须本地跑通 `node build.mjs --check` 与 `node verify.mjs`，并在 commit message 里写清产物变化（段数 / 覆盖地址数）。

## 5. 安全

- 不要把 token、订阅地址、节点信息写进仓库。
- `.mrs` 由 `tools/rule-maintain/lib/mrs.mjs` 自实现，改动它必须用官方 `.mrs` 做字节级比对后再提交。