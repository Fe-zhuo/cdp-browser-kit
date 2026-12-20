#!/usr/bin/env node
/**
 * 极简 CDP 客户端：操作已开启调试端口的 Edge/Chrome。
 *
 * 用法:
 *   node scripts/cdp.mjs targets                    列出所有页面（★ 为当前目标）
 *   node scripts/cdp.mjs current                    打印当前目标页的标题/URL/id
 *   node scripts/cdp.mjs pick <targetId 前缀>       切换当前目标页
 *   node scripts/cdp.mjs eval "<JS 表达式>"         在目标页执行 JS，打印结果
 *   node scripts/cdp.mjs eval -f script.js          执行文件里的 JS
 *   node scripts/cdp.mjs nav <url>                  目标页跳转
 *   node scripts/cdp.mjs shot [out.png] [--full]    截图（--full 为整页长图）
 *   node scripts/cdp.mjs click <x> <y> [dbl]        鼠标左键点击（页面 CSS 像素坐标）
 *   node scripts/cdp.mjs rclick <x> <y>             鼠标右键
 *   node scripts/cdp.mjs key <Enter|Escape|Tab|...> 按键
 *   node scripts/cdp.mjs type <文本...>             向当前焦点输入文本
 *   node scripts/cdp.mjs wait <css选择器> [--timeout 15000]
 *   node scripts/cdp.mjs text <css选择器>           取元素 innerText
 *
 * 环境变量: CDP_PORT（默认 9333）。坐标可来自 `node scripts/probe.mjs outline` 的 rect 中心。
 */
import fs from "node:fs";
import { activeTarget, evalInPage, http, pages, parseArgs, pickTarget, send, setPicked } from "./lib.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0];
const tail = argv.slice(1);
const { flags, opts, rest } = parseArgs(tail);

function usage() {
  console.log("用法: node scripts/cdp.mjs targets|current|pick|eval|nav|shot|click|rclick|key|type|wait|text ...");
  console.log("详见文件头注释或 README。");
}

if (!cmd || cmd === "help" || flags.has("help")) { usage(); process.exit(0); }

if (cmd === "targets") {
  const list = await pages();
  const active = pickTarget(list);
  if (!list.length) console.log("（没有页面，先 node scripts/launch.mjs）");
  for (const t of list) {
    const mark = t === active ? "★" : " ";
    console.log(`${mark} ${t.id.slice(0, 8)}  ${(t.title || "").slice(0, 40).padEnd(42)} ${(t.url || "").slice(0, 90)}`);
  }
  process.exit(0);
}

if (cmd === "pick") {
  const list = await pages();
  const hit = list.find((t) => t.id.startsWith(rest[0] || ""));
  if (!hit) { console.error("找不到该 target"); process.exit(1); }
  setPicked(hit.id);
  console.log("已切换:", hit.title, "\n", hit.url);
  process.exit(0);
}

const target = await activeTarget();
const ws = target.webSocketDebuggerUrl;

if (cmd === "current") {
  console.log(JSON.stringify({ id: target.id, title: target.title, url: target.url }, null, 2));
}

if (cmd === "eval") {
  let expr;
  const fi = rest.indexOf("-f");
  if (fi >= 0 && rest[fi + 1]) expr = fs.readFileSync(rest[fi + 1], "utf8");
  else expr = rest.join(" ");
  if (!expr) { console.error("eval 需要 JS 表达式，或 -f <文件>"); process.exit(1); }
  const v = await evalInPage(target, expr);
  console.log(typeof v === "string" ? v : JSON.stringify(v, null, 1));
}

if (cmd === "nav") {
  if (!rest[0]) { console.error("nav 需要 URL"); process.exit(1); }
  await send(ws, "Page.navigate", { url: rest[0] });
  console.log("已导航:", rest[0]);
}

if (cmd === "shot") {
  const out = rest[0] || "cdp-shot.png";
  let params = { format: "png" };
  if (flags.has("full")) {
    await send(ws, "Page.enable").catch(() => {});
    const m = await send(ws, "Page.getLayoutMetrics");
    const size = m.cssContentSize || m.contentSize;
    const width = Math.max(1, Math.min(4000, Math.ceil(size.width)));
    const height = Math.max(1, Math.min(20000, Math.ceil(size.height)));
    params = { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } };
  }
  const r = await send(ws, "Page.captureScreenshot", params, 60000);
  fs.writeFileSync(out, Buffer.from(r.data, "base64"));
  console.log("已保存", out);
}

if (cmd === "click" || cmd === "rclick") {
  const x = Number(rest[0]), y = Number(rest[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) { console.error("需要数字坐标 x y"); process.exit(1); }
  const button = cmd === "rclick" ? "right" : "left";
  const dbl = cmd === "click" && rest[2] === "dbl";
  await send(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", clickCount: 0 });
  const press = async (count) => {
    await send(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: count });
    await send(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: count });
  };
  await press(1);
  if (dbl) { await new Promise((r) => setTimeout(r, 60)); await press(2); }
  console.log(cmd === "rclick" ? `已右键 ${x},${y}` : `已点击 ${x},${y}${dbl ? "（双击）" : ""}`);
}

if (cmd === "key") {
  const map = {
    Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, Space: 32,
    ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39,
    PageDown: 34, PageUp: 33, Home: 36, End: 35,
  };
  const k = rest[0];
  if (!(k in map)) { console.error("支持: " + Object.keys(map).join(" ")); process.exit(1); }
  const base = { key: k, code: k === "Space" ? "Space" : k, windowsVirtualKeyCode: map[k], nativeVirtualKeyCode: map[k] };
  const text = k === "Enter" ? "\r" : k === "Space" ? " " : undefined;
  await send(ws, "Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
  await send(ws, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
  console.log("已按键", k);
}

if (cmd === "type") {
  const text = rest.join(" ");
  if (!text) { console.error("type 需要文本"); process.exit(1); }
  await send(ws, "Input.insertText", { text });
  console.log(`已输入 ${text.length} 字符`);
}

if (cmd === "text") {
  const sel = rest[0];
  if (!sel) { console.error("text 需要 CSS 选择器"); process.exit(1); }
  const v = await evalInPage(target, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.innerText : null; })()`);
  console.log(v === null ? "(未找到元素)" : v);
}

if (cmd === "wait") {
  const sel = rest[0];
  if (!sel) { console.error("wait 需要 CSS 选择器"); process.exit(1); }
  const timeout = Number(opts.timeout || 15000);
  const t0 = Date.now();
  let ok = false;
  while (Date.now() - t0 < timeout) {
    ok = await evalInPage(target, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false);
    if (ok) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log(ok ? `已出现（${Date.now() - t0}ms）: ${sel}` : `超时 ${timeout}ms 未出现: ${sel}`);
  process.exit(ok ? 0 : 2);
}
