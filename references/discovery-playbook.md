# 现场发现手册（Discovery Playbook）

目标：面对一个**没见过的、已登录的页面**，在 10 分钟内弄清：能拿到什么数据、从哪拿、哪些只能点 UI、哪些不能碰。
本手册只讲方法与判断依据，不含任何具体站点的配方。

---

## 第 0 步 · 准备

```bash
node scripts/launch.mjs --visible --url <入口页>
# 在弹出的窗口人工登录一次；profile 在临时目录，下次同一 --profile 免登
node scripts/cdp.mjs targets
```

- 多标签时永远先 `targets` 看 ★ 是不是你要操作的那个；不是就 `pick <id 前缀>`。
- 静默模式（`--silent`）下窗口被藏起来了，**不能登录**；登录请用可见模式，登录后再静默跑长任务。

## 第 1 步 · 只读清点（outline）

```bash
node scripts/probe.mjs outline
```

读 `probe-outline.json`，先看四样：

| 看什么 | 用来判断 |
|---|---|
| `counts` / `forms` | 是表单驱动、列表驱动还是图形交互 |
| `fields[]` | 有没有搜索框/筛选器（后续分页或批量常要用）；`selector` 能不能直接用 |
| `clickables[]` | “下一页 / 加载更多 / 全选 / 导出 / 下载”这类按钮在不在、`disabled` 吗 |
| `iframes[]` | 内容是否在 iframe 里。在的话，普通 `eval` 查不到里面，要单独处理（见排错） |

注意：`selector` 是“当前页面此刻唯一”的选择器，动态列表里的第 N 个按钮，翻页后可能变；批量时优先用文字/属性定位，或在每次动作前重新 `outline`。

## 第 2 步 · 抓接口（net）

两种起手式：

```bash
# A. 页面加载就会拉数据：刷新一次，抓加载期请求
node scripts/probe.mjs net --seconds 10 --reload --body 800 --out netlog.json

# B. 数据要操作才出来：先开监听，再在页面上只做一个动作（点一次“下一页”/滚动到底/点一次“加载更多”）
node scripts/probe.mjs net --seconds 20 --body 800 --out netlog.json
node scripts/cdp.mjs click <x> <y>        # 另一条命令里只点一次
```

读 `netlog.json`：

- 只看 `type` 为 `XHR / Fetch` 的（脚本默认把其余类型折叠在 `requests` 里）。
- `status`：200 为主；`401/403` 是未登录或没权限；`4xx/5xx` 记下来，别猜。
- `postData`：POST 的请求体，参数名与结构都在这里。
- `bodySample`（`--body N`）：响应体的前 N 个字符——找数组在哪一层（`itemsPath`）、条目里哪个字段是 id / 名称 / 大小 / 是否目录。
- 对照法：**页面上显示的一个值**，去 `bodySample` 里找它，找到它的键名，就知道“显示字段 ↔ 接口字段”的映射。

## 第 3 步 · 判断三类数据来源（决定后面怎么写）

| 类型 | 特征 | 怎么验证 | 做法 |
|---|---|---|---|
| **A. 可直接调用的接口** | 普通 XHR/Fetch；参数是业务参数（页码、关键词、id）；带不带 cookie 都能在页面上下文里重放 | 在 `eval` 里用页面里的 `fetch` 发一次同样的请求，看响应与 netlog 一致 | 自己写循环调用 + 延迟 |
| **B. 需页面上下文的接口** | URL 里带时间戳/签名/token；参数来自页面变量；必须从页面内 fetch | 把 URL 换个时间重放：签名错会 4xx；在页面 `eval` 里现取现发可以成功 | 只能“打开页面 → 点按钮/等页面自己发 → 从 netlog 或页面变量里拿结果” |
| **C. 纯 UI 渲染（DOM 驱动）** | 没有对应的 XHR/Fetch，数据在 HTML 里（服务端渲染或前端拼装） | netlog 里找不到数据来源 | 从 DOM 读：`cdp.mjs eval` 批量提取 `textContent`/`href`；批量靠点按钮或滚动 |

**判定顺序**：先找 A；A 不成立看 B 的迹象（签名/一次性 token/页面变量）；都没有就是 C。
**不要**把 B 硬改成 A（算签名=绕过前端保护，且会随改版烂）；也不要把 C 当 A 找。

### 下载 / 导出的常见形态（只讲判断）

- 响应里直接有直链（`Content-Type` 是 JSON，某个字段是 http(s) URL）：**往往有时效**（几分钟到一小时），拿到就下，别存着。
- 点击后浏览器开始下载、没有可重放的响应：节点在浏览器的默认下载目录里，用 `postprocess.mjs` 去整理。
- 前端现算签名才能下载：属于 B 或“只能点按钮”，按 UI 路径做，一次一个，记录成功/失败。

## 第 4 步 · 最小动作 + 只读验证

每做一步，用一次只读手段验证：

```bash
node scripts/cdp.mjs click 519 120        # 坐标来自 outline 的 rect 中心
node scripts/cdp.mjs wait "#list li" --timeout 8000
node scripts/cdp.mjs text "#list"
node scripts/cdp.mjs shot after-click.png
```

- 新内容出来了 → 再 `outline` 一次，看结构有没有变（分页按钮可能换了位置/id）。
- 没出来 → 先 `shot` 看有没有弹窗/验证码/登录过期；再 `eval` 看有没有报错。
- **不点**：提交、删除、付款、发送、授权、注销——除非使用者明确要求并确认了对象。

## 第 5 步 · 小批放量 + 熔断

1. 先只处理 3 条，逐条核对结果（数量、字段、文件大小）。
2. 设置节奏：`minDelayMs` / `maxDelayMs` 随机等待；`maxRetries` ≤ 2。
3. 设 `stopOn`：出现验证码/限流/登录失效/结构不符预期 → **立刻停**，保留现场（截图 + 当前页 URL + 已完成清单）。
4. 记录断点（已完成的 id 列表），重跑时跳过已完成的。
5. 失败不立刻重试同一个对象；先看失败样本再决定。

## 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `eval` 拿不到 iframe 里的内容 | iframe 是独立文档 | `probe frames` 看 `sameOrigin`；同源可进 `contentDocument`，跨域只能 `pick`/另开标签或用 netlog |
| 点击坐标没反应 | 元素在滚动区外 / 被遮挡 / 坐标是视口坐标 | 先 `eval` 滚到可见 `el.scrollIntoView({block:'center'})`，重新 `outline` 取坐标 |
| SPA 切路由后还停在旧页面 | 单页应用不换 target | `eval location.href` 确认；必要时 `nav` 整页跳转 |
| 请求参数缺一个就 4xx | 漏了必填参数/请求头 | 对照 netlog 的 `postData` 与 `headers`（netlog 只存了 method/url/postData，需要更多时看 DevTools） |
| 直链下载 403 | 直链过期或绑定了会话 | 重新取直链；下载时带上同一会话（`.mjs` 里在页面上下文 fetch 或直接用浏览器下载） |
| 端口 `ECONNREFUSED` | 浏览器被回收或没起来 | 重跑 `launch.mjs`；看它打印的启动方式是否 WMI |
| 监听窗口里什么都没抓到 | 动作发生在 `Network.enable` 之前/之后超时 | 先确认看到“开始记录”输出后再操作；`--seconds` 给够；或直接用 `--reload` |

## 交付时写清楚

- 用了哪种数据来源（A/B/C）与依据；
- 哪些字段来自实测、哪些是推断（标“未验证”）；
- 批量处理了多少、成功/失败多少、失败原因样本；
- 本次用到的选择器/接口是否依赖登录态、是否会过期。
