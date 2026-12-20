#!/usr/bin/env node
/**
 * 页面探查（只读）：给 AI 现场发现页面结构与网络接口用，不内置任何站点适配。
 *
 * 用法:
 *   node scripts/probe.mjs outline [--out probe-outline.json]   页面结构：输入控件/可点元素/表单/iframe + 推荐选择器 + 中心坐标
 *   node scripts/probe.mjs net [--seconds 15] [--out netlog.json] [--types XHR,Fetch]
 *                              [--reload] [--body 800]         监听网络请求（抓 XHR/Fetch 等接口），可附带响应体片段
 *   node scripts/probe.mjs storage [--out probe-storage.json] [--values]
 *                                                             localStorage / sessionStorage 的键（默认不含值）
 *   node scripts/probe.mjs frames                              列出 iframe / frame
 *
 * 说明:
 *   - 所有命令都只读页面；不会点击、不提交表单。
 *   - 目标页选择规则同 cdp.mjs（先 node scripts/cdp.mjs pick <id前缀>）。
 *   - 脱敏约定：本工具不内置任何具体站点的接口路径、参数名或选择器，都由使用者现场探查得到。
 */
import fs from "node:fs";
import { activeTarget, evalInPage, parseArgs } from "./lib.mjs";

const argv = process.argv.slice(2);
const cmd = argv[0];
const { flags, opts } = parseArgs(argv.slice(1));

if (!cmd || cmd === "help" || flags.has("help")) {
  console.log("用法: node scripts/probe.mjs outline|net|storage|frames [选项，见文件头]");
  process.exit(0);
}

const target = await activeTarget();

// ---------------------------------------------------------------- outline
const pickerSrc = `
  const uniq = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const selFor = (el) => {
    if (el.id && /^[A-Za-z][\\w:.-]*$/.test(el.id)) { const s = "#" + el.id; if (uniq(s)) return s; }
    const attrs = ["data-testid", "data-test", "name", "aria-label", "placeholder"];
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i]; const v = el.getAttribute(a);
      if (v && v.length <= 40) { const s = el.tagName.toLowerCase() + "[" + a + "=" + JSON.stringify(v) + "]"; if (uniq(s)) return s; }
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      const tag = cur.tagName.toLowerCase();
      if (cur.id && /^[A-Za-z][\\w:.-]*$/.test(cur.id)) { parts.unshift("#" + cur.id); break; }
      let idx = 1; let sib = cur;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) idx++;
      parts.unshift(tag + ":nth-of-type(" + idx + ")");
      const cand = parts.join(" > ");
      if (uniq(cand)) return cand;
      cur = cur.parentElement;
      if (parts.length > 7) break;
    }
    return parts.join(" > ");
  };
`;

if (cmd === "outline") {
  const expr = `(() => {
    ${pickerSrc}
    const MAX_FIELDS = 80, MAX_CLICK = 150, MAX_HEAD = 40;
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const s = getComputedStyle(el);
      if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
      return true;
    };
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const clean = (s, n) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, n);

    const headings = [];
    for (const el of document.querySelectorAll("h1, h2, h3, [role=heading]")) {
      if (headings.length >= MAX_HEAD) break;
      if (!isVisible(el)) continue;
      const t = clean(el.innerText, 60);
      if (t) headings.push({ tag: el.tagName.toLowerCase(), text: t });
    }

    const fields = [];
    const fsel = "input:not([type=hidden]), select, textarea, [contenteditable=''], [contenteditable=true], [role=textbox], [role=combobox], [role=searchbox]";
    for (const el of document.querySelectorAll(fsel)) {
      if (fields.length >= MAX_FIELDS) break;
      if (!isVisible(el)) continue;
      const labelled = el.getAttribute("aria-labelledby");
      const label = (el.labels && el.labels[0] && el.labels[0].innerText)
        || el.getAttribute("aria-label")
        || (labelled && document.getElementById(labelled) && document.getElementById(labelled).innerText)
        || el.getAttribute("placeholder") || "";
      const isChoice = el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio");
      fields.push({
        selector: selFor(el),
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") || "",
        name: el.getAttribute("name") || "",
        id: el.id || "",
        placeholder: el.getAttribute("placeholder") || "",
        label: clean(label, 40),
        required: !!el.required || el.getAttribute("aria-required") === "true",
        disabled: !!el.disabled,
        checked: isChoice ? !!el.checked : undefined,
        rect: rectOf(el),
      });
    }

    const clickables = [];
    const csel = "button, a[href], [role=button], [role=tab], [role=menuitem], [role=link], input[type=submit], input[type=button], input[type=reset], summary";
    for (const el of document.querySelectorAll(csel)) {
      if (clickables.length >= MAX_CLICK) break;
      if (!isVisible(el)) continue;
      const text = clean(el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title"), 40);
      const item = { selector: selFor(el), tag: el.tagName.toLowerCase(), text: text, disabled: !!el.disabled, rect: rectOf(el) };
      if (el.tagName === "A") item.href = (el.getAttribute("href") || "").slice(0, 140);
      clickables.push(item);
    }

    const iframes = [];
    for (const f of document.querySelectorAll("iframe")) {
      if (!isVisible(f)) continue;
      let sameOrigin = false;
      try { sameOrigin = !!f.contentDocument; } catch (e) { sameOrigin = false; }
      iframes.push({ selector: selFor(f), name: f.name || "", src: (f.getAttribute("src") || "").slice(0, 160), sameOrigin: sameOrigin, rect: rectOf(f) });
    }

    const forms = [];
    for (const f of document.querySelectorAll("form")) {
      if (forms.length >= 10) break;
      forms.push({
        selector: selFor(f),
        action: (f.getAttribute("action") || "").slice(0, 140),
        method: (f.getAttribute("method") || "get").toLowerCase(),
        fieldCount: f.querySelectorAll("input, select, textarea").length,
      });
    }

    return {
      url: location.href,
      title: document.title,
      viewport: { w: innerWidth, h: innerHeight },
      doc: { w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight },
      counts: {
        fields: fields.length, clickables: clickables.length, iframes: iframes.length,
        forms: document.querySelectorAll("form").length,
        links: document.querySelectorAll("a[href]").length,
        images: document.querySelectorAll("img").length,
        scripts: document.querySelectorAll("script").length,
      },
      headings: headings,
      fields: fields,
      clickables: clickables,
      iframes: iframes,
      forms: forms,
    };
  })()`;

  const data = await evalInPage(target, expr);
  const out = typeof opts.out === "string" ? opts.out : "probe-outline.json";
  fs.writeFileSync(out, JSON.stringify(data, null, 2), "utf8");

  console.log(`标题: ${data.title}`);
  console.log(`URL : ${data.url}`);
  console.log(`视口: ${data.viewport.w}x${data.viewport.h}  文档: ${data.doc.w}x${data.doc.h}`);
  console.log(`计数: 输入控件 ${data.counts.fields} / 可点元素 ${data.counts.clickables} / iframe ${data.counts.iframes} / 表单 ${data.counts.forms} / 链接 ${data.counts.links}`);
  if (data.headings.length) {
    console.log("\n--- 标题 ---");
    for (const h of data.headings.slice(0, 15)) console.log(`  <${h.tag}> ${h.text}`);
  }
  console.log(`\n--- 输入控件（${data.fields.length}）---`);
  data.fields.slice(0, 30).forEach((f, i) => {
    console.log(`  [${i}] ${f.selector}`);
    console.log(`      tag=${f.tag} type=${f.type || "-"} name=${f.name || "-"} label="${f.label}"${f.required ? " required" : ""} 中心=(${f.rect.x},${f.rect.y})`);
  });
  if (data.fields.length > 30) console.log(`  …其余 ${data.fields.length - 30} 条见 ${out}`);
  console.log(`\n--- 可点元素（${data.clickables.length}，只显示前 40）---`);
  data.clickables.slice(0, 40).forEach((c, i) => {
    console.log(`  [${i}] ${c.tag} "${c.text}" 中心=(${c.rect.x},${c.rect.y})  ${c.selector}`);
  });
  if (data.clickables.length > 40) console.log(`  …其余见 ${out}`);
  console.log(`\n完整结构已写入: ${out}`);
  process.exit(0);
}

// ---------------------------------------------------------------- storage
if (cmd === "storage") {
  const data = await evalInPage(target, `(() => {
    const dump = (st) => { const o = {}; for (let i = 0; i < st.length; i++) { const k = st.key(i); o[k] = st.getItem(k); } return o; };
    return { origin: location.origin, url: location.href, localStorage: dump(localStorage), sessionStorage: dump(sessionStorage), cookie: document.cookie };
  })()`);
  const withValues = flags.has("values");
  const shape = (obj) => {
    const o = {};
    for (const [k, v] of Object.entries(obj)) o[k] = withValues ? String(v).slice(0, 300) : `<${String(v).length} chars>`;
    return o;
  };
  const cookieNames = String(data.cookie || "").split(";").map((s) => s.trim().split("=")[0]).filter(Boolean);
  const report = {
    origin: data.origin,
    url: data.url,
    localStorage: shape(data.localStorage),
    sessionStorage: shape(data.sessionStorage),
    cookieNames: cookieNames,
    cookieValues: withValues ? data.cookie.slice(0, 600) : undefined,
    note: withValues ? "含值，注意不要提交到仓库" : "默认只显示长度；加 --values 才输出值",
  };
  const out = typeof opts.out === "string" ? opts.out : "probe-storage.json";
  fs.writeFileSync(out, JSON.stringify(report, null, 2), "utf8");
  console.log(`origin: ${report.origin}`);
  console.log(`localStorage 键（${Object.keys(report.localStorage).length}）:`);
  for (const [k, v] of Object.entries(report.localStorage)) console.log(`  ${k} = ${v}`);
  console.log(`sessionStorage 键（${Object.keys(report.sessionStorage).length}）:`);
  for (const [k, v] of Object.entries(report.sessionStorage)) console.log(`  ${k} = ${v}`);
  console.log(`cookie 名（${cookieNames.length}，仅非 HttpOnly 可见）: ${cookieNames.join(", ") || "-"}`);
  console.log(`已写入: ${out}（${report.note}）`);
  process.exit(0);
}

// ---------------------------------------------------------------- frames
if (cmd === "frames") {
  const list = await evalInPage(target, `(() => {
    ${pickerSrc}
    return Array.from(document.querySelectorAll("iframe, frame")).map((f) => {
      let sameOrigin = false;
      try { sameOrigin = !!f.contentDocument; } catch (e) { sameOrigin = false; }
      const r = f.getBoundingClientRect();
      return { selector: selFor(f), name: f.name || "", src: (f.getAttribute("src") || "").slice(0, 160), sameOrigin: sameOrigin, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } };
    });
  })()`);
  if (!list.length) console.log("页面里没有 iframe / frame");
  list.forEach((f, i) => console.log(`[${i}] name=${f.name || "-"} sameOrigin=${f.sameOrigin} src=${f.src || "(空)"}\n     ${f.selector}`));
  process.exit(0);
}

// ---------------------------------------------------------------- net
if (cmd === "net") {
  const seconds = Math.max(1, Number(opts.seconds || 15));
  const out = typeof opts.out === "string" ? opts.out : "netlog.json";
  const typeFilter = typeof opts.types === "string" ? opts.types.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) : null;
  const bodyMax = Number(opts.body || 0);
  const maxUrl = Number(opts.maxUrl || 240);
  const skipBody = /^(image|font|stylesheet|script|media|manifest|texttrack|ping)$/i;
  const records = new Map();
  const bodyJobs = [];
  let bodyCount = 0;

  const session = await new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let seq = 0;
    const pending = new Map();
    const handlers = new Map();
    const timer = (p, ms, tag) => setTimeout(() => { pending.delete(p); p.reject(new Error("超时 " + tag)); }, ms);
    ws.onopen = () => {
      const api = {
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const id = ++seq;
            const p = { res, rej };
            pending.set(id, p);
            ws.send(JSON.stringify({ id, method, params }));
            timer(p, 20000, method);
          });
        },
        on(method, fn) { handlers.set(method, fn); },
        close() { try { ws.close(); } catch {} },
      };
      resolve(api);
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error).slice(0, 200))); else p.res(m.result);
      } else if (m.method && handlers.has(m.method)) handlers.get(m.method)(m.params);
    };
    ws.onerror = () => reject(new Error("WS 连接失败"));
  });

  session.on("Network.requestWillBeSent", (p) => {
    const type = p.type || "Other";
    if (typeFilter && !typeFilter.includes(type.toLowerCase())) return;
    const rec = {
      id: p.requestId, type,
      method: p.request.method, url: p.request.url,
      postData: p.request.postData ? String(p.request.postData).slice(0, 800) : undefined,
      hasPostData: p.request.hasPostData || undefined,
    };
    records.set(p.requestId, rec);
  });
  session.on("Network.responseReceived", (p) => {
    const rec = records.get(p.requestId);
    if (!rec) return;
    rec.status = p.response.status;
    rec.mime = p.response.mimeType;
  });
  session.on("Network.loadingFailed", (p) => {
    const rec = records.get(p.requestId);
    if (rec) { rec.failed = p.errorText || "failed"; if (p.blockedReason) rec.blockedReason = p.blockedReason; }
  });
  session.on("Network.loadingFinished", (p) => {
    if (bodyMax <= 0) return;
    const rec = records.get(p.requestId);
    if (!rec || bodyCount >= 40) return;
    if (rec.failed || skipBody.test(rec.type) || (rec.status && rec.status >= 300)) return;
    bodyCount++;
    bodyJobs.push(
      session.send("Network.getResponseBody", { requestId: p.requestId })
        .then((r) => { rec.bodySample = String(r.body || "").slice(0, bodyMax); if (r.base64Encoded) rec.bodyBase64 = true; })
        .catch(() => {}),
    );
  });

  await session.send("Network.enable");
  if (flags.has("reload")) {
    await session.send("Page.enable").catch(() => {});
    await session.send("Page.reload").catch(() => {});
    console.log("已触发刷新，开始记录…");
  }
  console.log(`开始记录网络请求 ${seconds} 秒（现在可以操作页面；Ctrl+C 可提前结束）…`);
  await new Promise((r) => setTimeout(r, seconds * 1000));

  // 给收尾中的请求一点时间
  await new Promise((r) => setTimeout(r, 800));
  await Promise.allSettled(bodyJobs);
  session.close();

  const list = Array.from(records.values()).map((r) => ({ ...r, url: r.url.length > maxUrl ? r.url.slice(0, maxUrl) + "…" : r.url }));
  const summary = {
    capturedAt: new Date().toISOString(),
    seconds,
    total: list.length,
    byType: list.reduce((acc, r) => { acc[r.type] = (acc[r.type] || 0) + 1; return acc; }, {}),
    requests: list,
  };
  fs.writeFileSync(out, JSON.stringify(summary, null, 2), "utf8");

  const interesting = list.filter((r) => !skipBody.test(r.type));
  console.log(`\n共 ${list.length} 条（${Object.entries(summary.byType).map(([k, v]) => `${k}:${v}`).join(" ")}）`);
  console.log(`以下显示 ${interesting.length} 条非静态资源请求：`);
  for (const r of interesting) {
    const st = r.failed ? `ERR ${r.failed}` : (r.status || "…");
    console.log(`  [${r.type}] ${st} ${r.method} ${r.url}`);
    if (r.postData) console.log(`      post: ${r.postData.replace(/\s+/g, " ").slice(0, 200)}`);
    if (r.bodySample) console.log(`      resp: ${r.bodySample.replace(/\s+/g, " ").slice(0, 220)}`);
  }
  console.log(`\n完整记录已写入: ${out}`);
  process.exit(0);
}

console.error("未知子命令: " + cmd + "（支持 outline / net / storage / frames）");
process.exit(1);
