# dsh-library-sources

国内图书馆 **开放 / 免版权** 书籍源的可持续采集与索引项目。按周自动巡检各目标源可用性、更新索引、标记需要调整的采集方式，并将索引同步给 [dsh-books-plugin](https://github.com/KunWu1980/dsh-books-plugin) 的「在线图书馆」，让插件可以从单一国图扩展到多馆切换。

> 长期目标：把「链接图书馆」从一次性接入，变成可维护、可验证、可扩展的基础设施。

## 原则与边界

- **只收录公开、匿名、免版权（公版）资源**：古籍、民国文献、地方志等。
- **不批量下载、不落盘、不再分发**；仅做在线浏览与索引。
- **版权书不收录**：当代阅文合作电子书虽有匿名接口，但属版权内容，明确排除。
- **诚实标记**：每个源都标注 `status`（active/candidate）、`access`、`adapter` 是否就绪、`license`、`rightsNote`、`effort`（接入难度）。

## 目录结构

```
sources/*.json      每个图书馆源一条记录（人工维护，PR 更新）
status.json         最近一次周度巡检结果（自动生成，勿手改）
dist/sources.json   供插件消费的扁平索引（自动生成）
scripts/probe.mjs   周度可用性探测（Node 内置 fetch，零依赖）
scripts/build-index.mjs  合并源数据 + 巡检结果 → dist/sources.json
.github/workflows/weekly-probe.yml  每周一 UTC 01:00 自动巡检并提交
```

## 源记录 schema

见 [`sources/nlc.json`](sources/nlc.json) 等。关键字段：

| 字段 | 含义 |
| --- | --- |
| `id` | 唯一标识，与文件名一致 |
| `status` | `active`（已接入插件）/ `candidate`（候补）/ `blocked`（不可接入） |
| `access` | `anonymous` / `reader-card` / `intranet-only` |
| `capabilities` | search / browse / page-image / ocr-text / fulltext / metadata / link |
| `adapter` | `builtin:<name>`（插件已内置）/ `none`（待实现） |
| `adapterNote` | 技术形态、API 端点、签名/鉴权要点 |
| `probe` | `{method,url,params|body,expectStatus,expectBody}` 供周检使用 |
| `license` / `rightsNote` | 版权边界 |
| `effort` | 预估接入人日 |

## 当前源清单（30 源 · 7 已接入）

| id | 地区 | 类别 | 状态 | 适配器 |
| --- | --- | --- | --- | --- |
| nlc | 全国 | 民国地方文献 | active | 内置 nlc.js |
| guangdong | 广东 | 古籍/华侨报刊 | active | 内置 gd.js |
| shaanxi | 陕西 | 古籍/方志/民国报纸 | active | 内置 sx.js |
| jiangsu | 江苏 | 古籍 | active | 内置 js.js |
| hunan | 湖南 | 古籍 | active | 内置 hn.js |
| baotu | 广东 | 清末民初画报 | active | 内置 bt.js |
| qinhai | 青海 | 方志/地方史志 | active | 内置 qh.js |
| sichuan | 四川 | 古籍 | candidate | 超星(wisweb) SSR，参数加密，无法匿名直连 |
| yunnan | 云南 | 古籍/地方文献 | candidate | 需读者账号（mainSearch 拒绝匿名 JSON，阅读有登录守卫） |
| chongqing | 重庆 | 古籍 | candidate | 需读者账号（无匿名入口） |
| gansu | 甘肃 | 古籍书目 | candidate | 超星 wisdom 书目层开放，全文需账号 |
| shanghai | 上海 | 书目元数据 | candidate | 开放数据接口，全文需读者证 |
| henan | 河南 | 音视频/综合 | candidate | API 已下线（/api/public/henan/* 404），需重新逆向 |
| hubei | 湖北 | 综合 | candidate | 书目匿名、全文 SSO |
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
| jilin | 吉林 | 门户/综合 | candidate | 门户不可达（本机 DNS/超时） |
| anhui | 安徽 | 门户/综合 | candidate | 门户不可达（本机 DNS/超时） |
| jiangxi | 江西 | 门户/综合 | candidate | 门户不可达（DNS 解析失败） |
| shandong | 山东 | 门户/综合 | candidate | 门户不可达（DNS 解析失败） |
| guangxi | 广西 | 门户/综合 | candidate | 门户不可达（DNS 解析失败） |
| xizang | 西藏 | 门户/综合 | candidate | 门户不可达（DNS 解析失败） |

> 状态解释：`active` = 插件已内置适配器、可直接多馆切换；`candidate` = 源已登记、周检正常、适配器待实现或受限于鉴权/加密（`adapterNote` 给出了技术要点）。`access=registration/unknown` 的候选源通常仅门户可达或需读者证。

## 使用方法

```bash
node scripts/probe.mjs                  # 巡检全部源，写 status.json
node scripts/probe.mjs --only nlc       # 只巡检某源
node scripts/build-index.mjs            # 生成 dist/sources.json
```

## 与插件同步

插件 `nlc.js` 已是第一个 `builtin:nlc` 适配器。后续新增源的实现方式：
1. 在插件 `nlc.js`（或新的 `sources.js`）实现该源的 catalog/search/page/image 适配；
2. 本项目把源 `status` 改为 `active`、`adapter` 改为 `builtin:<name>`；
3. 插件读取本项目 `dist/sources.json`（通过 GitHub raw / jsDelivr），在线图书馆 tab 显示可切换的多馆列表。

## 许可

MIT。索引数据来自各馆公开页面，版权归各馆/原权利人所有；本项目不持有任何书籍内容。
