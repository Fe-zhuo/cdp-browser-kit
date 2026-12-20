/**
 * cdp-browser-kit 公共层：端口、目标页选择、单次 CDP 调用。
 * 所有请求只连 127.0.0.1，不走系统代理。环境变量：
 *   CDP_PORT       调试端口（默认 9333）
 *   CDP_TARGET_ID  固定目标页 id 前缀（覆盖状态文件里的选择）
 *   CDP_STATE_DIR  状态目录（默认 <tmp>/cdp-kit）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PORT = String(process.env.CDP_PORT || "9333");
export const BASE = `http://127.0.0.1:${PORT}`;
const STATE_DIR = process.env.CDP_STATE_DIR || path.join(os.tmpdir(), "cdp-kit");
const STATE_FILE = path.join(STATE_DIR, `target-${PORT}`);

/** 调 CDP 的 HTTP 接口（/json/list、/json/version、/json/new…） */
export async function http(p, method = "GET") {
  const r = await fetch(BASE + p, { method });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t; }
}

export async function pages() {
  const list = await http("/json/list");
  return (Array.isArray(list) ? list : []).filter((t) => t.type === "page");
}

/** 优先用固定/上次 pick 的目标；否则挑第一个非 about: 的页面 */
export function pickTarget(list) {
  const forced = process.env.CDP_TARGET_ID;
  if (forced) {
    const hit = list.find((t) => t.id.startsWith(forced));
    if (hit) return hit;
  }
  if (fs.existsSync(STATE_FILE)) {
    const id = fs.readFileSync(STATE_FILE, "utf8").trim();
    const hit = list.find((t) => t.id.startsWith(id));
    if (hit) return hit;
  }
  return list.find((t) => !t.url.startsWith("about:")) || list[0];
}

export function setPicked(id) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, id, "utf8");
}

export async function activeTarget() {
  const list = await pages();
  const t = pickTarget(list);
  if (!t) throw new Error(`端口 ${PORT} 上没有可用页面（先用 node scripts/launch.mjs 启动调试浏览器）`);
  return t;
}

/** 连上页面 WS，发一条命令等结果后断开 */
export function send(wsUrl, method, params = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch {} ; reject(new Error("CDP 超时 " + method)); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id, method, params }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (msg.error) reject(new Error(JSON.stringify(msg.error).slice(0, 300)));
      else resolve(msg.result);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("WS 连接失败：" + wsUrl)); };
  });
}

/** 在页面里求值并取回 JSON 值；页面异常直接抛出 */
export async function evalInPage(target, expression, timeoutMs = 60000) {
  const r = await send(target.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, timeoutMs);
  if (r?.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error("页面 JS 异常: " + (d.exception?.description || d.text || JSON.stringify(d)).slice(0, 400));
  }
  return r?.result?.value;
}

/** 解析 `--key value` / `--flag` 参数 */
export function parseArgs(argv) {
  const flags = new Set();
  const opts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v !== undefined && !v.startsWith("--")) { opts[k] = v; i++; }
      else flags.add(k);
    } else rest.push(a);
  }
  return { flags, opts, rest };
}

export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
