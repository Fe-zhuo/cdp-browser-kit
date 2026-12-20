# 故障排查

## 启动

| 症状 | 原因 | 处理 |
|---|---|---|
| `端口 9333 已有调试实例在跑` | 上次启动的还没关 | 直接复用；要重开先关掉那个调试窗口，或换 `--port` |
| `启动后 20 秒内端口未就绪` | 浏览器被回收 / profile 被占用 / 启动参数冲突 | 看启动方式是否为 WMI；重试；或手动在终端执行 `"<edge路径>" --remote-debugging-port=9333 --user-data-dir="<空目录>"` |
| 启动方式显示“普通 spawn” | WMI 调用失败（权限、服务异常） | 端口通常也能起来；若命令结束后浏览器消失，改为在可见终端手动启动一次；`--no-wmi` 可主动走 spawn |
| 找不到 Edge / Chrome | 非默认安装路径 | 用 `--profile` 之外的方式手动启动浏览器，再直接跑 `cdp.mjs`；或把可执行文件加到 `launch.mjs` 的 `candidates()` |
| 想用 Chrome 但打印的是 msedge | 本机没装 Chrome，按“指定优先、另一个兜底”回退 | 正常行为；装好 Chrome 后重跑 |

## 静默模式

| 症状 | 处理 |
|---|---|
| `--silent` 后看不到窗口，没法登录 | 用 `--visible` 重开同 profile：`node scripts/launch.mjs --visible`；或在 PowerShell 里 `scripts/silence.ps1 -ProfileKey <profile目录名> -Show` 把窗口弄回来 |
| `hidden=0` / `no-match` | `-ProfileKey` 要能匹配命令行里的 `--user-data-dir` 路径片段（目录名即可）；且要求浏览器确实开了窗口 |
| `silence.ps1` 被杀软/策略拦截 | 忽略即可，`--window-position=-32000,-32000` 已经把窗口挪到屏幕外 |

## CDP 客户端

| 症状 | 原因 | 处理 |
|---|---|---|
| `端口 9333 上没有可用页面` | 浏览器没起，或没有 tab | 先 `launch.mjs`；`/json/list` 为空时用 `launch.mjs --port <同端口>` 复用并开新标签 |
| `eval` 返回 `undefined` | 表达式无返回值 | 用 `(() => { …; return x; })()` 或最后一行留表达式 |
| `eval` 报 `页面 JS 异常: SyntaxError` | shell 吃掉了引号/换行 | 用 `eval -f file.js`；或表达式用单引号包住、内部用双引号 |
| 想操作 iframe 里的元素，`eval` 找不到 | `querySelector` 不进 iframe | 先 `probe.mjs frames` 看 `sameOrigin`；同源用 `document.querySelector('<iframe选择器>').contentDocument.querySelector(...)`，跨域则换思路（见 playbook） |
| 点击没反应 | 坐标是视口坐标，元素在滚动区外或被遮挡 | `eval "document.querySelector('<sel>').scrollIntoView({block:'center'})"` 后重新 `outline` 取坐标；或先关闭遮罩 |
| `wait` 超时 | 选择器不对 / 内容异步慢 / 在 iframe | 重新 `outline`；加大 `--timeout`；`shot` 看实际页面 |
| Node 报 `WebSocket is not defined` | Node < 22 | 升级到 Node 22+（`node -v` 确认） |
| 报 `EBUSY` / 无法写状态文件 | 多用户共用临时目录 | 设 `CDP_STATE_DIR` 到自己的目录 |

## 探查

| 症状 | 原因 | 处理 |
|---|---|---|
| `probe net` 抓到 0 条 | 动作发生在监听窗口之外 / 数据是页面加载前就有的 / 用了 `--types` 过滤掉 | 用 `--reload` 重抓；或在看到“开始记录”后再操作；检查 `--types` |
| `bodySample` 为空 | 状态码 ≥300 / 类型在静态列表里 / 超过 40 个请求上限 | 去掉 `--types` 限制；对具体 URL 单独重放（在 `eval` 里 `fetch`） |
| `bodyBase64Encoded: true` | 响应是二进制/压缩内容 | 按二进制处理；文本接口可试 `fetch(url).then(r=>r.text())` 在页面里重放 |
| `storage` 看不到想要的 cookie | HttpOnly 不可见 | 用 `Network.getAllCookies`（需自写一小段 CDP 调用）或 DevTools Application 面板；不要把 cookie 值写进文件/仓库 |
| `outline` 里没有某些元素 | 元素在折叠区/懒加载/`display:none`/在 shadow DOM | 先触发展开；滚动到底；shadow DOM 需自行 `querySelector('…').shadowRoot` |

## 后处理

| 症状 | 处理 |
|---|---|
| `目标路径越出 output 目录` | `to` 模板里不要用 `..`；需要多层目录就直接写 `a/b/c` |
| `collect 0 个文件` | 检查 `input` 路径（相对配置文件目录）与 `include` glob：`*.pdf` 只匹配根层，嵌套要 `**/*.pdf` |
| zip 里中文名乱码 | 用本脚本生成的 zip（已设 UTF-8 标记）；第三方解压工具过老可能忽略该标记 |
| 想重跑但输出已存在 | `onConflict` 默认 `rename` 会生成 `-2`；要覆盖设 `"overwrite"`；`--dry-run` 先看计划 |
