# 适配模板怎么填（adapter.example.json 逐字段说明）

`config/adapter.example.json` 是一张**空表**：所有 `<TODO …>` 都要用 `probe` 的实测结果填。
本文件解释每个字段“填什么、从哪来、怎么算验证过”。

> 原则：**没验证过的字段标 `<TODO 未验证>`，不要编。** 宁可让使用者补一步，也不要给出一个看起来对的接口。

---

## 顶层

| 字段 | 填什么 | 从哪来 |
|---|---|---|
| `site` | 站点名称（给自己看的） | 页面标题 / 使用者说明 |
| `origin` | 协议+域名，如 `https://example.com` | `cdp.mjs current` 的 url 取 origin |

## `login`

| 字段 | 填什么 | 怎么验证 |
|---|---|---|
| `required` | 是否必须登录才能看到目标内容 | 退出登录（或换新 profile）看内容是否消失 |
| `check` | 一个“已登录才存在”的元素选择器，或一个“未登录会跳到登录页”的 URL 特征 | `cdp.mjs eval "!!document.querySelector('<sel>')"` → `true`；换新 profile 打开应为 `false` 或跳转 |
| `howTo` | 固定写人工登录流程即可 | — |

## `list`（列表/目录）

| 字段 | 填什么 | 从哪来 |
|---|---|---|
| `mode` | `xhr-json` 或 `dom-scroll` | 第 3 步的三类判断：netlog 里有列表接口选前者，没有选后者 |
| `endpoint` | 列表接口 URL（**去掉**签名/时间戳/随机数等易变参数后剩下的稳定部分） | `netlog.json` 的 `requests[]`，`type` 为 XHR/Fetch 且响应里有条目数组的那条 |
| `method` | `GET` / `POST` | 同上 `method` |
| `params` | 每个参数名 → 含义/取值来源（页码、条数、目录 id、关键词…） | `url` 的 query 与 `postData`；把每个参数试改一次看响应怎么变（只读接口再试） |
| `itemsPath` | 响应 JSON 里“条目数组”的路径，如 `data.list` | 在 `bodySample` 里顺着花括号数；`eval` 取 `j.data.list.length` 验证 |
| `pageParam` / `sizeParam` / `pageSize` | 分页参数名与每页条数 | 改页码/条数发一次请求，看返回条数与是否重复 |
| `lastPageRule` | 怎么判断最后一页（如“返回条数 < pageSize”“total 字段”“下一页按钮 disabled”） | 翻到接近末尾实测 |

`item`（条目里的字段映射）：

| 字段 | 填什么 | 怎么验证 |
|---|---|---|
| `id` | 唯一标识的键名（用于去重与断点续跑） | 同一页内两两不同，翻页后不重复 |
| `name` | 显示名称的键名 | 与页面显示的文字对得上 |
| `size` | 大小的键名（确认单位：字节还是 KB） | 随便取一个条目，看数值与页面显示是否同一量级 |
| `isDir` | 目录标识的键名与“是目录”的取值 | 找一个已知目录、一个已知文件分别对照 |

## `detail`

只有“列表里没有全部信息、要点进去看”时才需要填；与 `list` 同构（`endpoint` + `itemsPath`）。若与 `list` 同一个接口，写 `"same"`。

## `download`

| 字段 | 填什么 | 怎么验证 |
|---|---|---|
| `mode` | `api-link`（接口返回链接）或 `ui-click`（只能点 UI） | 看 netlog 里点击“下载”时有没有返回 URL 的响应；有=前者；没有、浏览器直接开始下载=后者 |
| `endpoint` | 返回链接的接口（含必要参数名） | netlog 里那条；只记稳定的部分 |
| `linkPath` | 响应里链接的字段路径（如 `data.url`） | `bodySample` 里看到 `https://…` 开头的值所在路径 |
| `expires` | 有效期/是否一次性/过期后怎么重新取 | 拿一条链接等几分钟再访问，或重新请求看链接是否变化 |

> 链接里通常带签名参数，**不要把整条样例链接写进配置**——只写字段路径与参数名。

## `ui`

`selectors`：把需要点的东西起个名字（`search` / `nextPage` / `selectAll` / `download`…）→ 填 `probe outline` 给出的 `selector`。
- 验证：`cdp.mjs wait "<sel>" --timeout 5000` 能等到；`cdp.mjs click` 用对应 `rect` 中心坐标能点中。
- 动态列表里的元素：每次动作前重新 `outline` 或改用“文字包含”的定位思路，不要死记第 N 个。

## `rate`

| 字段 | 含义 | 建议 |
|---|---|---|
| `minDelayMs` / `maxDelayMs` | 两次动作/两次请求之间的随机等待 | 先给 1500–4000；观察是否出现限流再加长 |
| `maxRetries` | 单条失败重试次数 | ≤ 2；失败先看样本，不要原地狂试 |
| `stopOn` | 触发即停的信号（验证码页、限流提示、登录跳转、结构不符） | 用真实遇到的特征文字或 URL 特征，写成你自己的清单 |

---

## 填完的自检

- [ ] 每个 `<TODO>` 都被替换；没验证的不留“看起来对”的值。
- [ ] `login.check` 在已登录 profile 为真、在干净 profile 为假。
- [ ] `list` 小批跑 1 页能对上页面显示；翻到第二页不重复、不丢。
- [ ] `item` 四个字段各抽 2 条对照过页面。
- [ ] `download` 拿到的文件能打开、大小与页面显示一致。
- [ ] 配置文件里没有 cookie、没有完整签名 URL、没有个人数据。
