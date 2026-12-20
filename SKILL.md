---
name: cdp-browser-kit
description: 调试浏览器工具箱（零依赖）。当任务需要接管已登录的网页、抓页面背后的接口、摸清页面元素与选择器、或把下载/导出一堆文件按规则整理成确定输出时使用：用独立 profile 启动带 CDP 端口（远程调试端口）的 Edge/Chrome，用极简 CDP 客户端做导航/求值/点击/输入/截图，用只读探查拿到页面结构（outline）、网络请求（netlog）、存储键名（storage），再用可配置的后处理把文件整理、合并、打包、出清单。触发词：调试浏览器、CDP、remote debugging、接管已登录页面、抓接口、netlog、探测页面元素、选择器、批量下载后整理文件、合并文本、打 zip、生成清单。
agent_created: true
---

# cdp-browser-kit

**一句话**：用`独立 profile + 调试端口`接管一个真实浏览器（保留登录态），只读摸清页面与接口，再按配置把结果整理成文件。

> 这是**脱敏版**：不内置任何具体站点的域名、接口路径、参数名、选择器或签名算法。这些必须由你在当前页面上用 `probe.mjs` 现场发现并写进自己的适配配置（模板见 `config/adapter.example.json`，字段填法见 `references/adapter-authoring.md`）。为什么这样设计见 `references/redaction.md`。

## 前置

- **Node.js ≥ 22**（脚本用了全局 `fetch` 与 `WebSocket`，无第三方依赖，不用 `npm install`）。
- 本机装有 Edge 或 Chrome（Windows / macOS / Linux 均可）。

## 工作流（严格按顺序）

### 第 1 步：启动调试浏览器

```bash
node scripts/launch.mjs                          # Edge 优先，端口 9333，独立 profile（临时目录下 cdp-agent-profile）
node scripts/launch.mjs --url https://example.com
node scripts/launch.mjs --browser chrome --port 9444 --profile D:/tmp/agent-profile
```

- 默认**可见窗口**：需要登录/扫码就在这个窗口里人工完成一次，登录态留在 profile，下次免登。
- `--silent`：就绪后把窗口藏起来（长任务无人值守用）；静默模式下无法人工登录。
- Windows 下自动走 WMI 启动以脱离进程树（否则命令一结束浏览器就被回收）；失败会退回普通 spawn 并提示。
- 端口已有实例会直接复用，不重复起进程。
- 配置文件：`config/browser.example.json`（`--config` 指定；命令行优先）。

### 第 2 步：确认目标页

```bash
node scripts/cdp.mjs targets          # ★ 为当前目标页
node scripts/cdp.mjs pick 9AE38781    # 多标签时切到要操作的那个
node scripts/cdp.mjs current          # 看当前目标的标题/URL/id
```

### 第 3 步：只读探查（不要先动手点）

```bash
node scripts/probe.mjs outline        # 写 probe-outline.json：标题、表单、输入控件、可点元素、iframe + 推荐选择器 + 中心坐标
node scripts/probe.mjs net --seconds 15 --reload --body 800   # 抓 XHR/Fetch 等请求，写 netlog.json
node scripts/probe.mjs storage        # 存储键名（默认不含值；--values 才输出值）
node scripts/probe.mjs frames         # iframe 列表
```

`net` 的两种用法：`--reload` 抓页面加载期的请求；或先开 `net --seconds 20`，同时在页面上**只做一次**动作（翻一页/点一次“加载更多”），看这次动作触发了哪个接口。`--body N` 会附带响应体前 N 个字符（最多 40 个请求）。

### 第 4 步：小步操作与验证（每步可回滚）

```bash
node scripts/cdp.mjs nav <url>
node scripts/cdp.mjs click 519 120         # 坐标来自 probe outline 的 rect 中心
node scripts/cdp.mjs type "关键词"          # 先 click 聚焦输入框再 type
node scripts/cdp.mjs key Enter
node scripts/cdp.mjs wait "#list li" --timeout 8000
node scripts/cdp.mjs text "#list"
node scripts/cdp.mjs eval "document.title"
node scripts/cdp.mjs eval -f checks.js
node scripts/cdp.mjs shot page.png [--full]
```

**先只读验证，再放大**：先用 `eval`/`text`/`shot` 确认页面状态符合预期；涉及提交、删除、付款、发消息的按钮不点，除非使用者明确授权并已确认对象。批量动作先跑 1–3 条，确认无误再放量。

### 第 5 步：把结果写成文件（可配置后处理）

```bash
node scripts/postprocess.mjs --config my.postprocess.json --dry-run   # 先看计划
node scripts/postprocess.mjs --config my.postprocess.json
```

配置示例 `config/postprocess.example.json`，支持 `collect`（扫描）/ `copy` / `move` / `concat`（合并文本）/ `zip` / `manifest`（md/csv 清单）。全部行为由参数决定，不写死任何路径。字段表与占位符见 `references/postprocess-schema.md`。

## 命令速查

| 脚本 | 作用 |
|---|---|
| `scripts/launch.mjs` | 起/复用调试浏览器（独立 profile、静默、WMI 脱离进程树） |
| `scripts/cdp.mjs` | targets/current/pick/eval/nav/shot/click/rclick/key/type/wait/text |
| `scripts/probe.mjs` | outline / net / storage / frames（只读） |
| `scripts/postprocess.mjs` | 配置驱动的文件整理与输出 |
| `scripts/silence.ps1` | Windows：隐藏/恢复调试窗口（`-Show` 恢复） |
| `scripts/lib.mjs` | 公共层：端口、目标选择、单次 CDP 调用 |

环境变量：`CDP_PORT`（默认 9333）、`CDP_TARGET_ID`（固定目标页前缀）、`CDP_STATE_DIR`（目标选择状态目录，默认 `<tmp>/cdp-kit`）。

## 硬性规则

1. **现场发现，不靠猜**：接口路径、参数名、选择器一律来自 `probe` 输出；写进适配配置时，没验证过的字段标 `<TODO 未验证>`，不要编一个“看起来对”的值。
2. **只操作自己的会话与自己有权访问的内容**；遵守目标站点的条款与版权，不把别人的账号/付费内容当公开数据批量搬运；不要绕过验证码、风控或访问控制——碰到就停，把情况交回使用者。
3. **探针产物不入库**：`probe-*.json`、`netlog.json` 可能含登录后的页面内容、接口响应甚至 cookie 名，已在 `.gitignore` 排除；`storage --values` 的输出更不要提交。
4. **一个动作一个验证**：点完/提交前截图或 `eval` 对照；页面结构与预期不符就停，重新 `outline`。
5. **保密**：不把使用者 profile 目录、本地绝对路径、个人数据写进仓库文件或模板。

## 什么时候别用本工具

- 目标站点提供官方 API 或导出功能 → 优先用官方途径。
- 只需要静态页面文本 → 直接 HTTP 抓取更省资源，不必起浏览器。
- 目标页面无需登录且为公开数据时，浏览器自动化通常仍然更慢更脆，先问一句是否值得。

## 故障排查

见 `references/troubleshooting.md`（Node 版本、端口占用、WMI 启动失败、静默后找不到窗口、iframe、直链过期等）。更完整的发现手法见 `references/discovery-playbook.md`。
