# cdp-browser-kit

零依赖的**调试浏览器工具箱**：快速起一个带 CDP 调试端口的独立浏览器（保留登录态），用极简客户端导航/求值/点击/截图，用只读探查拿到页面结构与接口，最后按 JSON 配置把文件整理成确定的输出。

> **这个仓库是脱敏版。** 源自作者日常采集/整理脚本里**通用的那层**：启动器、CDP 客户端、探查器、后处理。针对具体站点的接口路径、参数名、DOM 选择器、枚举值、签名细节全部移除——它们必须由使用者（或使用者的 AI）在**自己的登录会话里**用 `probe` 现场发现。见 [`references/redaction.md`](./references/redaction.md)。

## 为什么值得单独做一个仓库

写浏览器自动化每次都要重新解决同样四件事：

1. **起一个不碰日常浏览器的调试实例**（独立 profile、可见/静默、Windows 下命令结束不被回收）；
2. **连上去做最小动作**（导航、求值、点击、输入、等待、截图、整页长图）；
3. **看清页面与接口**（元素+选择器+坐标、XHR/Fetch 请求与响应片段、存储键名、iframe）；
4. **把拿到的一堆文件变成确定输出**（按规则归档、合并文本、打 zip、出清单）。

这四件事与具体站点无关。站点相关的部分（选择器、接口、参数）每次都不一样，而且写死在仓库里既容易过期又有版权/条款风险——所以它们被有意留空，交给现场发现。

## 环境

- **Node.js ≥ 22**（用到全局 `fetch`、`WebSocket`；无第三方依赖，不需要 `npm install`）
- 本机装有 Edge 或 Chrome（Windows / macOS / Linux）

## 快速开始

```bash
# 1. 起调试浏览器（可见窗口；登录一次后 profile 记住登录态）
node scripts/launch.mjs --url https://example.com

# 2. 看目标页
node scripts/cdp.mjs targets

# 3. 只读探查：页面结构 / 接口 / 存储键 / iframe
node scripts/probe.mjs outline
node scripts/probe.mjs net --seconds 15 --reload --body 800
node scripts/probe.mjs storage
node scripts/probe.mjs frames

# 4. 小步操作（坐标来自 outline 的 rect 中心）
node scripts/cdp.mjs click 519 120
node scripts/cdp.mjs wait "#list li" --timeout 8000
node scripts/cdp.mjs text "#list"
node scripts/cdp.mjs shot page.png --full

# 5. 可配置后处理（先 dry-run 看计划）
node scripts/postprocess.mjs --config config/postprocess.example.json --dry-run
node scripts/postprocess.mjs --config config/postprocess.example.json
```

更多用法见 [`SKILL.md`](./SKILL.md)（给 AI 的工作流与硬性规则）与 `references/`。

## 目录

```
cdp-browser-kit/
├── SKILL.md                          # 给 AI 的完整工作流（可作为 Agent Skill 安装）
├── scripts/
│   ├── launch.mjs                    # 起/复用调试浏览器（独立 profile、静默、WMI 脱离进程树）
│   ├── cdp.mjs                       # 极简 CDP 客户端
│   ├── probe.mjs                     # 只读探查：outline / net / storage / frames
│   ├── postprocess.mjs               # 配置驱动的文件整理与输出
│   ├── lib.mjs                       # 公共层
│   └── silence.ps1                   # Windows 隐藏/恢复调试窗口
├── config/
│   ├── browser.example.json          # 启动器配置示例
│   ├── postprocess.example.json      # 后处理配置示例
│   └── adapter.example.json          # 站点适配模板：全是 <TODO>，等你的 AI 现场补齐
└── references/
    ├── discovery-playbook.md         # 五步现场发现法（怎么找接口/选择器、怎么判断能否直接调）
    ├── adapter-authoring.md          # 适配模板逐字段怎么填、怎么验收
    ├── redaction.md                  # 哪些被脱敏、为什么、怎么自己补
    ├── postprocess-schema.md         # 后处理配置完整 schema 与占位符
    └── troubleshooting.md            # 常见故障
```

## 四个脚本能做什么

| 脚本 | 能力 |
|---|---|
| `launch.mjs` | 按平台找 Edge/Chrome；独立 `--user-data-dir`；端口已有实例则复用；可见或 `--silent` 隐藏；Windows 用 WMI `Win32_Process.Create` 启动避开进程树回收；最多 20 秒等端口就绪 |
| `cdp.mjs` | `targets / current / pick / eval（含 -f 文件）/ nav / shot（--full 整页）/ click / rclick / key / type / wait / text` |
| `probe.mjs` | `outline`（表单/输入控件/可点元素/iframe/表单 + 唯一选择器 + 中心坐标）、`net`（Network 域监听，记录 method/url/status/postData/响应体前 N 字，可 `--reload`）、`storage`（localStorage/sessionStorage 键名，`--values` 才出值）、`frames` |
| `postprocess.mjs` | `collect / copy / move / concat / zip / manifest`；模板占位符 `{name} {ext} {index:03} {rel} {dir} {mtime} {size_kb}`；`--dry-run` 只打印计划；zip 自带实现、UTF-8 文件名 |

## 脱敏对照

| 原来有 | 现在 |
|---|---|
| 具体站点的列表/导出/下载接口路径与参数名 | 无；用 `probe net` 在你自己的会话里抓 |
| 具体站点的 DOM 选择器、题型/状态枚举码 | 无；用 `probe outline` 现拿 |
| 签名/直链算法细节 | 无；笔记只保留方法论（见 `discovery-playbook.md` 的“三类数据来源”判断） |
| 批量流程里的站点专用脚本 | 移除；只留通用工具 + `adapter.example.json` 空模板 |
| 真实姓名/学号/学校/本机路径 | 干净；示例均为占位（`example.com`、`示例条目`） |

## 边界与提醒

- 工具只提供**通用能力**。怎么用、对哪个站点用、是否被允许，由使用者判断：只处理自己有权访问的内容，遵守目标站点条款与当地法律；不绕过验证码、风控或访问控制。
- `probe` 输出可能包含登录后的页面内容与接口响应（可能还有 cookie 名），已用 `.gitignore` 排除；`storage --values` 的输出不要提交到任何仓库。
- 不保证对任意站点开箱即用——站点改版后接口/选择器会变，这正是要“现场发现”的原因。

## License

MIT © 2026 Fe-zhuo and contributors
