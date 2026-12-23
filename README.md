# dsh-library-sources

国内图书馆 **开放 / 免版权** 书籍源的可持续采集与索引项目。按周巡检各目标源可用性、更新索引、标记需要调整的采集方式，并将索引同步给 [dsh-books-plugin](https://github.com/KunWu1980/dsh-books-plugin) 的「在线图书馆」，让插件可以从单一国图扩展到多馆切换。

> 长期目标：把「链接图书馆」从一次性接入，变成可维护、可验证、可扩展的基础设施。

## 原则与边界

- **只收录公开、匿名、免版权（公版）资源**：古籍、民国文献、地方志等。
- **不批量下载、不落盘、不再分发**；仅做在线浏览与索引。
- **版权书不收录**：当代阅文合作电子书虽有匿名接口，但属版权内容，明确排除。
- **诚实标记**：每个源都标注 `status`（active/candidate）、`access`、`adapter` 是否就绪、`license`、`rightsNote`、`effort`（接入难度或接入状态）。
- **健康信号区分视角**：国内本机巡检是权威来源；GitHub Actions 海外 runner 的结果只作辅助，不参与故障告警和连续失败计数。

## 目录结构

```
sources/*.json             每个图书馆源一条记录（唯一手工维护的源数据）
status.json                国内网络（cn-local）的权威巡检结果，勿手改
status-ci.json             GitHub Actions 海外巡检结果，仅作辅助，勿手改
probe-history.json         cn-local 权威历史，最近 10 条/源
dist/sources.json          供插件消费的生成索引，勿手改；用 build-index.mjs 重建
scripts/probe.mjs          可用性探测（Node 内置 fetch，零依赖）
scripts/build-index.mjs    合并源数据 + 巡检结果 → dist/sources.json
scripts/validate.mjs       校验源记录 schema、README 数量与源表
scripts/probe-local.ps1    Windows 每周本机巡检：校验 → 探测 → 构建 → 提交推送
scripts/lib/core.mjs       校验、streak、索引构建等纯函数
test/*.test.mjs            node:test 单元/集成测试
.github/workflows/weekly-probe.yml  每周一 UTC 01:00 的海外视角巡检并提交
.github/workflows/validate.yml      push / PR 校验与生成物一致性检查
```

## 源记录 schema

见 [`sources/nlc.json`](sources/nlc.json) 等；`node scripts/validate.mjs` 会强制检查关键约束。

| 字段 | 含义 |
| --- | --- |
| `id` | 唯一标识，仅小写字母/数字/连字符，与文件名一致 |
| `status` | `active`（已接入插件，必须有 `builtin:*` 适配器）/ `candidate`（候补）/ `blocked`（不可接入） |
| `access` | `anonymous`（匿名）/ `registration`（需注册）/ `account`（需读者账号）/ `sso`（走 SSO）/ `unknown`（待确认） |
| `capabilities` | `search` / `browse` / `metadata` / `page-image` / `ocr-text` / `fulltext` / `read` |
| `adapter` | `builtin:<name>`（插件已内置）/ `none`（待实现或非 active） |
| `adapterNote` | 技术形态、API 端点、签名/鉴权要点 |
| `description` / `nameEn` | 中文说明与英文名 |
| `license` / `rightsNote` | 版权与使用边界 |
| `effort` | 预估接入人日；已接入的写“已接入（…，日期）” |
| `probe` | `{method,url,body,headers,expectStatus,expectBody,insecureTls}` 供周检使用；`expectBody` 在响应前 256 KiB 内做子串检查 |
| `addedAt` | 首次登记日期 `YYYY-MM-DD` |

`probe.insecureTls` 默认关闭；仅当某个老站点明确需要跳过 TLS 证书校验时才可在该源显式设为 `true`。

## 当前源清单（31 源 · 10 已接入）

| id | 地区 | 类别 | 状态 | 适配器 |
| --- | --- | --- | --- | --- |
| nlc | 全国 | 民国地方文献 | active | 内置 nlc.js |
| jiangsu | 江苏 | 古籍 | active | 内置 js.js |
| guangdong | 广东 | 古籍/华侨报刊 | active | 内置 gd.js |
| shaanxi | 陕西 | 古籍/方志/民国报纸 | active | 内置 sx.js |
| baotu | 广东 | 清末民初画报 | active | 内置 bt.js |
| qinhai | 青海 | 方志/地方史志 | active | 内置 qh.js |
| nlc-guji | 全国 | 古籍 | active | 内置 guji.js |
| hunan | 湖南 | 古籍 | active | 内置 hn.js |
| hubei | 湖北 | 地方志/年鉴/文史资料 | active | 内置 hubei.js |
| gansu | 甘肃 | 古籍/地方志/戏曲剧本 | active | 内置 gansu.js |
| sichuan | 四川 | 古籍 | candidate | 超星(wisweb) SSR，参数加密，无法匿名直连 |
| yunnan | 云南 | 古籍/地方文献 | candidate | 需读者账号（mainSearch 拒绝匿名 JSON，阅读有登录守卫） |
| chongqing | 重庆 | 古籍 | candidate | 需读者账号（无匿名入口） |
| shanghai | 上海 | 书目元数据 | candidate | 开放数据接口，全文需读者证 |
| henan | 河南 | 音视频/综合 | candidate | API 已下线（/api/public/henan/* 404），需重新逆向 |
| hebei | 河北 | 门户/综合 | candidate | 门户可达，全文需读者证 |
| neimenggu | 内蒙古 | 门户/综合 | candidate | 门户可达，全文需读者证 |
| liaoning | 辽宁 | 门户/综合 | candidate | 门户可达，全文需读者证 |
| heilongjiang | 黑龙江 | 门户/综合 | candidate | 门户可达 |
| zhejiang | 浙江 | 门户/综合 | candidate | 门户可达，数字资源需读者证 |
| fujian | 福建 | 门户/综合 | candidate | 门户可达，经 interlibSSO 馆内免登录 |
| hainan | 海南 | 门户/综合 | candidate | 门户可达，核心资源走 SSO |
| guizhou | 贵州 | 门户/综合 | candidate | 门户可达，晚清期刊等限馆内 |
| ningxia | 宁夏 | 门户/综合 | candidate | 门户可达（资源少） |
| shanxi | 山西 | 门户/综合 | candidate | 门户 502（2026-11-28 实测） |
| jilin | 吉林 | 门户/综合 | candidate | 门户地址调整中（需读者证） |
| anhui | 安徽 | 门户/综合 | candidate | 本机入口不可达，备用入口可达 |
| jiangxi | 江西 | 门户/综合 | candidate | 门户可达，全文需读者账号 |
| shandong | 山东 | 门户/综合 | candidate | 备用入口可达，全文需读者账号 |
| guangxi | 广西 | 门户/综合 | candidate | 备用入口可达，全文需读者账号 |
| xizang | 西藏 | 门户/综合 | candidate | 备用入口可达，全文需读者账号 |

> 状态解释：`active` = 插件已内置适配器、可直接多馆切换；`candidate` = 源已登记、适配器待实现或受限于鉴权/加密（`adapterNote` 给出了技术要点）。

## 使用方法

```bash
node scripts/validate.mjs                 # 校验 sources、README 表与数量
node --test                               # 运行单元/集成测试
node scripts/probe.mjs --timeout 25000 --concurrency 4   # 本机权威巡检（cn-local）
node scripts/probe.mjs --only nlc         # 只巡检某源；会合并保留其它源的健康结果
node scripts/build-index.mjs              # 生成 dist/sources.json
node scripts/build-index.mjs --check      # 只检查 dist 是否与源数据一致，不写入
```

`probe.mjs` 的 vantage 规则：

- 本机默认 `cn-local` → 写 `status.json` 与 `probe-history.json`，用于权威健康与 `okStreak`。
- GitHub Actions 默认 `github-actions` → 写 `status-ci.json`，不会覆盖 `status.json` 或权威历史。
- 可用 `--vantage <label>` 显式覆盖；`--min-ok <n>` 在成功数过低时拒绝写入（防止本机断网时把所有源误记为故障）。

`build-index.mjs` 的输出是确定性的：`updatedAt` / `fetchedAt` 取已包含巡检数据的最新时间，不会因为单纯重建索引而变化，因此 `--check` 可直接用于 CI 门禁。

## 周度巡检

- **权威视角（国内网络）**：Windows 上可每周运行 `scripts/probe-local.ps1`。它会依次执行校验、测试、探测、构建、提交并推送；日志写到 `.git/dsh-library-probe.log`。可用 Windows 任务计划程序注册为每周一次（示例设置见脚本头部注释）。本机未开机或离线时不会运行，`--min-ok 3` 会拒绝在明显断网时写入结果。
- **辅助视角（GitHub Actions）**：`weekly-probe.yml` 每周一 UTC 01:00 在海外 runner 探测并写入 `status-ci.json`，只作为“海外可达”参考，不覆盖权威状态。
- 插件和索引的 `health` 字段始终是 `cn-local` 结果；若存在海外样本，会另存于 `health.overseas`。

## 与插件同步

当前 `dsh-books-plugin` 已内置 **10 个适配器**：`nlc`、`guangdong`、`shaanxi`、`jiangsu`、`hunan`、`baotu`、`qinhai`、`nlc-guji`、`hubei`、`gansu`。新增源的流程：

1. 在插件中实现该源的 catalog/search/page/image 适配器；
2. 更新本项目 `sources/<id>.json`（`status: active`、`adapter: builtin:<name>`、更准确的备注与健康探针），运行 `node scripts/build-index.mjs`；
3. 插件通过 GitHub raw 拉取 `dist/sources.json`（远程 → 本地缓存 → 内置基线），在线图书馆 tab 显示可切换的多馆列表。

请勿直接手改 `dist/sources.json`；CI 的 `validate.yml` 会执行 `build-index.mjs --check`，发现生成物与 `sources/*.json` 不一致会直接失败。

## 许可

MIT。索引数据来自各馆公开页面，版权归各馆/原权利人所有；本项目不持有任何书籍内容。
