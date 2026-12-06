# 落地方式（不需要你手改 run.yml）

## 一句话

`drop-in/` 里就是成品：`run.yml` 已经改好，工具已经放在它需要的路径下。把 `drop-in/` 的内容覆盖到仓库根目录即可。

```bash
# 在仓库根目录执行
cp -r /path/to/rule-maintain/drop-in/. .
```

得到的改动只有两处：

```
新增  tools/rule-maintain/{build.mjs,sources.mjs,verify.mjs,lib/,README.md,INTEGRATION.md}
修改  .github/workflows/run.yml      ← 只新增 26 行，其余 403 行逐行未变（见 DIFF.txt）
```

`DIFF.txt` 就是那段新增内容的 patch，可以对着 GitHub 的 diff 视图核对。

## 为什么会跑不进第二个 workflow

你现有的 `run.yml` 最后是：

```yaml
- name: Git push assets to "meta-rule" branch
  run: |
    cd meta-rule || exit 1
    git init
    git checkout -b meta
    git add .
    git commit -m "Released on ${{ env.BUILDTIME }}"
    git push -f -u origin meta      # 整条孤儿分支强推
```

每次从空仓库重建整条 `meta` 分支再强推。所以第二 workflow 往 `meta` 写的东西会在下一次被抹掉。并进 `run.yml` 才是唯一稳的做法，而且发布模型、URL、commit message 全部保持原样。

## 插进去的那一步做了什么

位置：`Convert geo-lite to meta-rule-set` 之后、`Convert asn` 之前。此时 `meta-rule/geo/geoip/` 和 `meta-rule/geo-lite/geoip/` 已经由你的转换器生成。

```yaml
      - name: Overlay cn / cn-lite (merged sources)
        id: cn_overlay
        continue-on-error: true
        run: |
          set -e
          STAGE="$RUNNER_TEMP/cn-out"
          node tools/rule-maintain/build.mjs --dest "$STAGE" --report "$RUNNER_TEMP/cn-report"
          node tools/rule-maintain/verify.mjs --dest "$STAGE"
          for tier_dir in geo geo-lite; do
            mkdir -p "meta-rule/$tier_dir/geoip/classical"
            cp "$STAGE/$tier_dir/geoip/cn.list" "$STAGE/$tier_dir/geoip/cn.mrs" "$STAGE/$tier_dir/geoip/cn.yaml" "meta-rule/$tier_dir/geoip/"
            cp "$STAGE/$tier_dir/geoip/classical/cn.list" "meta-rule/$tier_dir/geoip/classical/"
          done
          cat "$RUNNER_TEMP/cn-report/report.md" >> "$GITHUB_STEP_SUMMARY"
```

要点：

1. **先建到 `$RUNNER_TEMP` 再落进 `meta-rule`**：构建或校验失败时，`meta-rule` 里的 cn.* 仍是转换器版本，不会发布半成品；
2. **只覆盖 8 个文件**：`geo{, -lite}/geoip/cn.{list,mrs,yaml}` + 各自的 `classical/cn.list`。`asn/`、`geosite/`、`jp`、`apple`、`google`… 一概不碰；
3. **`continue-on-error`**：合并失败不会拖累其它类别的每日发布，但会留一条 `::warning::` 并在 Step Summary 里看不到报告——你能看到异常；
4. 报告写进 `$RUNNER_TEMP/cn-report`，不进分支；同时 `cat` 到 `$GITHUB_STEP_SUMMARY`，跑完直接在 job 页面看覆盖率。

## 想调成「严格模式」

把 `continue-on-error: true` 删掉即可：合并失败则整条流水线失败，当天不发布任何类别（宁可全部不更新，也不要 cn 走回未合并版本）。

## 想让报告也进分支

把 `--report` 指到 `meta-rule/cn-report`：

```yaml
          node tools/rule-maintain/build.mjs --dest "$STAGE" --report meta-rule/cn-report
```

每次的 `report.md` / `manifest.json` / `review.list` 会随 meta 分支一起发布，当审计记录用。

## 本地先验一遍

```bash
cd tools/rule-maintain
node build.mjs --dest /tmp/cn-out --report /tmp/cn-report
node verify.mjs --dest /tmp/cn-out
cat /tmp/cn-report/report.md
```
