#!/usr/bin/env node
/**
 * 快速启动一个带调试端口（CDP）的独立浏览器。
 * 独立 profile，不碰日常浏览器的标签、登录态和扩展；profile 会保留，下次免登。
 *
 * 用法:
 *   node scripts/launch.mjs                        默认 Edge、端口 9333、可见窗口
 *   node scripts/launch.mjs --browser chrome
 *   node scripts/launch.mjs --port 9444 --profile D:/tmp/agent-profile
 *   node scripts/launch.mjs --url https://example.com
 *   node scripts/launch.mjs --silent               就绪后把窗口藏起来（长任务无人值守）
 *   node scripts/launch.mjs --config config/browser.example.json
 *
 * 选项（命令行优先于配置文件）:
 *   --port <n>        调试端口，默认 9333
 *   --browser <name>  edge | chrome，默认 edge（找不到再试 chrome）
 *   --profile <dir>   profile 目录，默认 <系统临时目录>/cdp-agent-profile
 *   --url <url>       启动后打开的页面，默认 about:blank
 *   --size <w,h>      窗口尺寸，默认 1280,800
 *   --visible         强制显示窗口（默认就是显示）
 *   --silent          就绪后隐藏窗口
 *   --timeout <s>     等待端口就绪的秒数，默认 20
 *   --no-wmi          Windows 下不用 WMI 脱离进程树（改走普通 spawn）
 *   --config <file>   JSON 配置文件（见 config/browser.example.json）
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const has = (k) => argv.includes("--" + k);
function opt(k, d = null) {
  const i = argv.indexOf("--" + k);
  if (i < 0) return d;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

let cfg = {};
const cfgPath = opt("config", null);
if (typeof cfgPath === "string") {
  const raw = fs.readFileSync(path.resolve(cfgPath), "utf8").replace(/^\uFEFF/, "");
  cfg = JSON.parse(raw);
}

const PORT = String(opt("port", cfg.port || 9333));
const BROWSER = String(opt("browser", cfg.browser || "edge")).toLowerCase();
const PROFILE = path.resolve(String(opt("profile", cfg.profile || path.join(os.tmpdir(), "cdp-agent-profile"))));
const START_URL = String(opt("url", cfg.startUrl || "about:blank"));
const SIZE = String(opt("size", cfg.windowSize || "1280,800"));
const WAIT_SEC = Number(opt("timeout", cfg.readyTimeoutSec || 20));
const SILENT = has("silent") || (cfg.silent === true && !has("visible"));
const NO_WMI = has("no-wmi");
const EXTRA = Array.isArray(cfg.extraArgs) ? cfg.extraArgs.map(String) : [];

function candidates() {
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    return [
      { name: "edge", path: path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe") },
      { name: "edge", path: path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe") },
      { name: "chrome", path: path.join(pf, "Google", "Chrome", "Application", "chrome.exe") },
      { name: "chrome", path: path.join(pf86, "Google", "Chrome", "Application", "chrome.exe") },
      { name: "chrome", path: path.join(local, "Google", "Chrome", "Application", "chrome.exe") },
    ];
  }
  if (process.platform === "darwin") {
    return [
      { name: "edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { name: "chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { name: "chrome", path: "/Applications/Chromium.app/Contents/MacOS/Chromium" },
    ];
  }
  return [
    { name: "edge", path: "/usr/bin/microsoft-edge" },
    { name: "chrome", path: "/usr/bin/google-chrome" },
    { name: "chrome", path: "/usr/bin/chromium" },
    { name: "chrome", path: "/usr/bin/chromium-browser" },
  ];
}

function findBrowser() {
  const all = candidates().filter((c) => fs.existsSync(c.path));
  const want = BROWSER === "chrome" ? "chrome" : "edge";
  const other = want === "edge" ? "chrome" : "edge";
  return all.find((c) => c.name === want) || all.find((c) => c.name === other) || null;
}

async function probePort() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

// 端口已有调试实例：直接复用，不重复起进程
const already = await probePort();
if (already) {
  console.log(`端口 ${PORT} 已有调试实例在跑：${already.Browser}`);
  console.log(`复用：http://127.0.0.1:${PORT}`);
  if (START_URL && START_URL !== "about:blank") {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(START_URL)}`, { method: "PUT" });
      if (r.ok) console.log("已在新标签打开：" + START_URL);
    } catch { /* 开标签失败不影响复用 */ }
  }
  process.exit(0);
}

const picked = findBrowser();
if (!picked) {
  console.error("找不到 Edge / Chrome。请手动用下面形式启动后重跑本命令：");
  console.error(`  <浏览器可执行文件> --remote-debugging-port=${PORT} --user-data-dir="${PROFILE}"`);
  process.exit(1);
}

fs.mkdirSync(PROFILE, { recursive: true });

// 去掉与调试/采集无关、只会抢内存和后台连接的东西
const DEBLOAT = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-sync",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-breakpad",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
];
// 静默模式附加：不出声、不弹通知、窗口移出屏幕
const SILENT_FLAGS = [
  "--mute-audio",
  "--disable-notifications",
  "--noerrdialogs",
  "--disable-crash-reporter",
  "--disable-hang-monitor",
  "--disable-prompt-on-repost",
  "--disable-background-mode",
  "--window-position=-32000,-32000",
];

const browserArgs = [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  ...DEBLOAT,
  ...(SILENT ? SILENT_FLAGS : []),
  `--window-size=${SIZE}`,
  ...EXTRA,
  START_URL,
];

function quoteWinArg(s) {
  return /[\s"]/.test(s) ? '"' + s.replace(/"/g, '\\"') + '"' : s;
}

/**
 * Windows：从 Bash / PowerShell 直接 spawn 的浏览器会挂在作业对象下，
 * 命令一结束就被连带杀掉，端口随即 ECONNREFUSED。
 * 用 WMI Win32_Process.Create 启动可脱离进程树；失败再退回普通 spawn。
 */
function launchWin() {
  if (!NO_WMI) {
    try {
      const cmdLine = [picked.path, ...browserArgs].map(quoteWinArg).join(" ");
      const ps = `$r = ([wmiclass]'Win32_Process').Create('${cmdLine.replace(/'/g, "''")}'); Write-Output ("ReturnValue=" + $r.ReturnValue + " ProcessId=" + $r.ProcessId)`;
      const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
        encoding: "utf8",
        timeout: 20000,
        windowsHide: true,
      });
      if (/ReturnValue=0/.test(out)) return { via: "wmi", detail: out.trim() };
      return { via: "spawn", detail: "WMI 返回: " + out.trim().slice(0, 120) };
    } catch (e) {
      return { via: "spawn", detail: "WMI 调用异常: " + String(e.message).slice(0, 120) };
    }
  }
  return { via: "spawn", detail: "已指定 --no-wmi" };
}

console.log(`启动: ${picked.path} (${picked.name})`);
console.log(`profile: ${PROFILE}`);
console.log(`调试端口: ${PORT}`);

let launchInfo;
if (process.platform === "win32") {
  launchInfo = launchWin();
  if (launchInfo.via === "spawn") {
    spawn(picked.path, browserArgs, { detached: true, stdio: "ignore" }).unref();
    console.log("启动方式: 普通 spawn（" + String(launchInfo.detail || "").slice(0, 80) + "）；若端口连不上，请改用可见终端手动启动浏览器");
  } else {
    console.log("启动方式: WMI（已脱离进程树）");
  }
} else {
  spawn(picked.path, browserArgs, { detached: true, stdio: "ignore" }).unref();
  console.log("启动方式: 分离进程");
}

let info = null;
for (let i = 0; i < WAIT_SEC * 2; i++) {
  await new Promise((r) => setTimeout(r, 500));
  info = await probePort();
  if (info) break;
}
if (!info) {
  console.error(`启动后 ${WAIT_SEC} 秒内端口未就绪。可能被占用、浏览器拒绝启动，或进程被回收。`);
  process.exit(1);
}

// 静默模式：就绪后把窗口藏起来（只影响这个 profile 的进程）
let hiddenNote = "";
if (SILENT && process.platform === "win32") {
  try {
    const ps1 = path.join(__dirname, "silence.ps1");
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1, "-ProfileKey", path.basename(PROFILE)],
      { encoding: "utf8", timeout: 15000, windowsHide: true },
    );
    hiddenNote = out.trim();
  } catch (e) {
    hiddenNote = "隐藏失败: " + String(e.message).slice(0, 80);
  }
}

console.log("");
console.log(`已就绪：${info.Browser}`);
console.log(`CDP 地址：http://127.0.0.1:${PORT}`);
console.log(SILENT ? `模式：静默（窗口已隐藏 ${hiddenNote}）。要看界面：同 profile 加 --visible 重启，或跑 silence.ps1 -Show` : "模式：可见窗口");
console.log("");
console.log("下一步：");
console.log(`  node scripts/cdp.mjs targets            # 看当前页面`);
console.log(`  node scripts/probe.mjs outline          # 看页面结构（元素/选择器/坐标）`);
if (SILENT) console.log("  静默模式下无法人工登录：要扫码/输密码请先 --visible，登录态会保存在 profile 里。");
