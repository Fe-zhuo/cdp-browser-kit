#!/usr/bin/env node
/**
 * 可配置的后处理：把「下载/采集/导出」得到的一堆文件，按 JSON 配置整理成确定性的文件输出。
 * 不绑定任何站点或业务，全部行为来自配置文件里的参数。
 *
 * 用法:
 *   node scripts/postprocess.mjs --config config/postprocess.example.json
 *   node scripts/postprocess.mjs --config my.json --input ./incoming --output ./out
 *   node scripts/postprocess.mjs --config my.json --dry-run       只打印计划，不落盘
 *
 * 配置（相对路径以配置文件所在目录为基准）:
 * {
 *   "input": "./incoming",
 *   "output": "./out",
 *   "steps": [ ...按顺序执行，见下... ]
 * }
 *
 * 步骤 op（include 省略时默认匹配全部；glob 规则：两个星号跨目录、单个星号不跨，问号配一个字符）:
 *   { "op": "collect", "include": ["<glob>"], "exclude": [] }
 *       扫描 input，得到当前文件集（按相对路径排序）。之后各步都在这个集合上做。
 *   { "op": "copy",  "to": "{ext}/{name}.{ext}", "include": ["<glob>"], "onConflict": "rename|overwrite|skip" }
 *   { "op": "move",  "to": "...", "include": ["<glob>"] }
 *       按模板输出到 output 下；to 以 "/" 结尾表示当目录（保留原文件名）。
 *   { "op": "concat", "to": "merged.md", "include": ["<glob>"], "title": "# 合集",
 *     "heading": "## {rel}", "separator": "\n\n" }
 *       把文本类文件按顺序拼成一个文件（默认跳过二进制）。
 *   { "op": "zip", "to": "bundle.zip", "include": ["<glob>"], "root": "" }
 *       打包成 zip（UTF-8 文件名，deflate/store 自动选，无第三方依赖）。
 *   { "op": "manifest", "to": "index.md|csv", "include": ["<glob>"],
 *     "columns": ["index","rel","size_kb","mtime"] }
 *       输出清单，支持 .md（表格）与 .csv（带 BOM，Excel 直接开）。
 *
 * 模板占位符（copy/move 的 to、concat 的 heading）:
 *   {name}  {ext}  {index}  {index:03}  {dir}  {rel}  {mtime}  {size_kb}
 *   {name} 不含扩展名，{ext} 不含点，{index} 从 1 起，{dir} 为相对目录。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const argv = process.argv.slice(2);
function opt(k, d = null) {
  const i = argv.indexOf("--" + k);
  if (i < 0) return d;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}
const DRY = argv.includes("--dry-run");
const cfgPath = opt("config");
if (typeof cfgPath !== "string") {
  console.error("用法: node scripts/postprocess.mjs --config <file.json> [--input dir] [--output dir] [--dry-run]");
  process.exit(1);
}

const cfgAbs = path.resolve(cfgPath);
const cfgDir = path.dirname(cfgAbs);
const cfg = JSON.parse(fs.readFileSync(cfgAbs, "utf8").replace(/^\uFEFF/, ""));
const inputDir = path.resolve(typeof opt("input") === "string" ? opt("input") : path.resolve(cfgDir, cfg.input || "./incoming"));
const outputDir = path.resolve(typeof opt("output") === "string" ? opt("output") : path.resolve(cfgDir, cfg.output || "./out"));
const steps = Array.isArray(cfg.steps) ? cfg.steps : [];
if (!steps.length) { console.error("配置里没有 steps"); process.exit(1); }
if (!fs.existsSync(inputDir)) { console.error("输入目录不存在: " + inputDir); process.exit(1); }

// ------------------------------------------------------------ glob
function globToRegExp(glob) {
  let g = String(glob).replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        if (g[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if ("\\^$.|+()[]{}".includes(c)) re += "\\" + c;
    else re += c;
  }
  return new RegExp("^" + re + "$");
}
function matcher(include, exclude) {
  const inc = (include && include.length ? include : ["**/*"]).map(globToRegExp);
  const exc = (exclude || []).map(globToRegExp);
  return (rel) => inc.some((r) => r.test(rel)) && !exc.some((r) => r.test(rel));
}

// ------------------------------------------------------------ 扫描
function walk(dir) {
  const out = [];
  const visit = (abs, relDir) => {
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const a = path.join(abs, e.name);
      const r = relDir ? relDir + "/" + e.name : e.name;
      if (e.isDirectory()) visit(a, r);
      else if (e.isFile()) {
        const st = fs.statSync(a);
        const extMatch = /\.([^.]+)$/.exec(e.name);
        const ext = extMatch ? extMatch[1] : "";
        out.push({
          rel: r, abs: a, name: e.name,
          base: ext ? e.name.slice(0, -(ext.length + 1)) : e.name,
          ext, extLower: ext.toLowerCase(),
          dir: relDir || "", size: st.size, mtime: st.mtime,
        });
      }
    }
  };
  visit(dir, "");
  return out;
}

let files = [];
let seq = 0;

// ------------------------------------------------------------ 模板
function fmtTime(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function render(tpl, rec, idx) {
  return String(tpl).replace(/\{(\w+)(?::(\d+))?\}/g, (m, key, pad) => {
    let v;
    switch (key) {
      case "name": v = rec.base; break;
      case "ext": v = rec.ext; break;
      case "dir": v = rec.dir; break;
      case "rel": v = rec.rel; break;
      case "index": v = String(idx); break;
      case "mtime": v = fmtTime(rec.mtime); break;
      case "size_kb": v = (rec.size / 1024).toFixed(1); break;
      default: return m;
    }
    return pad ? v.padStart(Number(pad), "0") : v;
  });
}
function safeTarget(relTarget) {
  const abs = path.resolve(outputDir, relTarget);
  const root = outputDir.endsWith(path.sep) ? outputDir : outputDir + path.sep;
  if (abs !== outputDir && !abs.startsWith(root)) throw new Error("目标路径越出 output 目录: " + relTarget);
  return abs;
}
function uniqueDest(abs, policy) {
  if (!fs.existsSync(abs)) return abs;
  if (policy === "overwrite") return abs;
  if (policy === "skip") return null;
  const dir = path.dirname(abs);
  const ext = path.extname(abs);
  const stem = abs.slice(0, abs.length - ext.length);
  for (let n = 2; n < 10000; n++) {
    const cand = `${stem}-${n}${ext}`;
    if (!fs.existsSync(cand)) return cand;
  }
  throw new Error("同名文件过多: " + abs);
}

// ------------------------------------------------------------ zip
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(d) {
  const time = ((d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)) & 0xffff;
  const date = (((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  return { time, date };
}
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name.replace(/\\/g, "/"), "utf8");
    const data = e.data;
    const crc = crc32(data);
    let comp = zlib.deflateRawSync(data, { level: 6 });
    let method = 8;
    if (comp.length >= data.length) { comp = data; method = 0; }
    const { time, date } = dosDateTime(e.mtime || new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12); cd.writeUInt16LE(date, 14); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt16LE(0, 30); cd.writeUInt16LE(0, 32); cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36); cd.writeUInt32LE(0, 38); cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, cdBuf, eocd]);
}

// ------------------------------------------------------------ 文本判定
const TEXT_EXT = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "html", "htm", "xml", "yml", "yaml", "log", "js", "ts", "css", "py", "srt", "vtt", "tex", "rst", "ini", "conf"]);
function looksText(rec) {
  if (TEXT_EXT.has(rec.extLower)) return true;
  if (rec.extLower) return false;
  try {
    const fd = fs.openSync(rec.abs, "r");
    const buf = Buffer.alloc(Math.min(2048, rec.size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return !buf.includes(0);
  } catch { return false; }
}

// ------------------------------------------------------------ 步骤执行
function subset(step) {
  const m = matcher(step.include, step.exclude);
  return files.filter((f) => m(f.rel));
}

function ensureDirFor(abs) {
  if (DRY) return;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
}

function writeOut(abs, bufOrStr) {
  if (DRY) return;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bufOrStr);
}

function csvEscape(v) {
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

const MANIFEST_COLS = {
  index: { label: "#", get: (r, i) => String(i + 1) },
  rel: { label: "相对路径", get: (r) => r.rel },
  name: { label: "文件名", get: (r) => r.name },
  ext: { label: "类型", get: (r) => r.extLower },
  size: { label: "字节", get: (r) => String(r.size) },
  size_kb: { label: "大小(KB)", get: (r) => (r.size / 1024).toFixed(1) },
  mtime: { label: "修改时间", get: (r) => fmtTime(r.mtime) },
};

for (const step of steps) {
  seq++;
  const op = step.op;
  if (op === "collect") {
    const m = matcher(step.include, step.exclude);
    files = walk(inputDir).filter((f) => m(f.rel));
    console.log(`[${seq}] collect  ${files.length} 个文件  (${path.relative(process.cwd(), inputDir) || "."})`);
    continue;
  }

  if (op === "copy" || op === "move") {
    const policy = ["rename", "overwrite", "skip"].includes(step.onConflict) ? step.onConflict : "rename";
    const list = subset(step);
    let done = 0, skipped = 0;
    const details = [];
    list.forEach((rec, i) => {
      const idx = i + 1;
      let rel = render(step.to, rec, idx);
      if (rel.endsWith("/")) rel += rec.name;
      let abs = safeTarget(rel);
      if (!DRY) abs = uniqueDest(abs, policy);
      if (abs === null) { skipped++; return; }
      if (!DRY) {
        ensureDirFor(abs);
        fs.copyFileSync(rec.abs, abs);
        if (op === "move") fs.unlinkSync(rec.abs);
      }
      done++;
      if (DRY && list.length <= 20) details.push(`      ${rec.rel} -> ${path.relative(outputDir, abs)}`);
    });
    console.log(`[${seq}] ${op}  ${done} 个${skipped ? `，跳过 ${skipped}` : ""}${DRY ? "（dry-run）" : ""}`);
    for (const d of details) console.log(d);
    if (op === "move") files = files.filter((f) => fs.existsSync(f.abs) || DRY);
    continue;
  }

  if (op === "concat") {
    const list = subset(step).filter((f) => (step.allText === true ? true : looksText(f)));
    const sep = typeof step.separator === "string" ? step.separator : "\n\n";
    const heading = step.heading === undefined ? "## {rel}" : step.heading;
    const parts = [];
    if (step.title) parts.push("# " + step.title);
    list.forEach((rec, i) => {
      const body = fs.readFileSync(rec.abs, "utf8");
      if (heading) parts.push(render(heading, rec, i + 1) + "\n\n" + body.trimEnd());
      else parts.push(body.trimEnd());
    });
    const text = parts.join(sep) + "\n";
    const abs = safeTarget(step.to || "merged.md");
    writeOut(abs, text);
    console.log(`[${seq}] concat  ${list.length} 个文件 -> ${path.relative(outputDir, abs)}  (${text.length} 字符)${DRY ? "（dry-run）" : ""}`);
    continue;
  }

  if (op === "zip") {
    const list = subset(step);
    const root = typeof step.root === "string" ? step.root.replace(/^\/+|\/+$/g, "") : "";
    const entries = list.map((rec) => ({ name: (root ? root + "/" : "") + rec.rel, data: fs.readFileSync(rec.abs), mtime: rec.mtime }));
    const abs = safeTarget(step.to || "bundle.zip");
    const buf = DRY ? Buffer.alloc(0) : buildZip(entries);
    if (!DRY) writeOut(abs, buf);
    console.log(`[${seq}] zip  ${entries.length} 个文件 -> ${path.relative(outputDir, abs)}  (${(buf.length / 1024).toFixed(1)} KB)${DRY ? "（dry-run）" : ""}`);
    continue;
  }

  if (op === "manifest") {
    const list = subset(step);
    const cols = (Array.isArray(step.columns) && step.columns.length ? step.columns : ["index", "rel", "size_kb", "mtime"]).filter((c) => MANIFEST_COLS[c]);
    if (!cols.length) throw new Error("manifest 没有合法 columns（可用: " + Object.keys(MANIFEST_COLS).join(",") + "）");
    const rows = list.map((rec, i) => cols.map((c) => MANIFEST_COLS[c].get(rec, i)));
    const to = step.to || "index.md";
    const abs = safeTarget(to);
    let out;
    if (/\.md$/i.test(to)) {
      const header = "| " + cols.map((c) => MANIFEST_COLS[c].label).join(" | ") + " |";
      const divider = "| " + cols.map(() => "---").join(" | ") + " |";
      const body = rows.map((r) => "| " + r.map((v) => String(v).replace(/\|/g, "\\|")).join(" | ") + " |");
      out = [header, divider, ...body].join("\n") + "\n";
    } else {
      const lines = [cols.map((c) => csvEscape(MANIFEST_COLS[c].label)).join(","), ...rows.map((r) => r.map(csvEscape).join(","))];
      out = "\uFEFF" + lines.join("\r\n") + "\r\n";
    }
    writeOut(abs, out);
    console.log(`[${seq}] manifest  ${list.length} 行 -> ${path.relative(outputDir, abs)}${DRY ? "（dry-run）" : ""}`);
    continue;
  }

  throw new Error(`未知 op: ${op}（支持 collect / copy / move / concat / zip / manifest）`);
}

console.log(DRY ? "dry-run 完成：没有写任何文件。" : `完成：输出目录 ${outputDir}`);
