# 后处理配置 schema（postprocess.mjs）

一句话：**输入目录 + 一串步骤 = 确定的输出目录**。所有行为来自配置，不写死任何业务。

```bash
node scripts/postprocess.mjs --config my.json [--input dir] [--output dir] [--dry-run]
```

- 相对路径以**配置文件所在目录**为基准；`--input/--output` 覆盖时以当前工作目录为基准。
- `--dry-run` 只打印计划，不写任何文件、不建目录。

## 顶层

```json
{
  "input": "./incoming",
  "output": "./out",
  "steps": [ /* 按顺序执行 */ ]
}
```

步骤在同一个“当前文件集”上依次执行：

- `collect` 扫描 `input` 得到当前集合（按相对路径排序，跳过 `.git` 与 `node_modules`）。
- `copy` / `move` / `zip` / `manifest` 读取当前集合，不改变它（`move` 会把已移走的文件从集合里去掉）。
- `concat` 读取当前集合里的文本文件，写出一个新文件，不改变集合。

## 通用参数

| 参数 | 说明 |
|---|---|
| `include` | glob 数组，默认匹配全部。`**` 跨目录，`*` 不跨目录，`?` 匹配一个字符 |
| `exclude` | glob 数组，优先级高于 `include` |
| `to` | 输出相对路径（相对 `output`）；以 `/` 结尾表示“目录 + 保留原文件名”；不允许 `..` 越出 `output` |
| `onConflict` | 目标已存在时：`rename`（默认，加 `-2`、`-3`…）/ `overwrite` / `skip` |

### 模板占位符（用于 `to` 与 `concat.heading`）

| 占位符 | 含义 | 例 |
|---|---|---|
| `{name}` | 文件名（不含扩展名） | `讲义1` |
| `{ext}` | 扩展名（不含点，原大小写） | `pdf` |
| `{index}` | 本次步骤内的 1 起序号；`{index:03}` 左侧补零 | `007` |
| `{rel}` | 相对 `input` 的路径（`/` 分隔） | `课件/第一讲/第二章.pdf` |
| `{dir}` | 相对目录（根目录为空串） | `课件/第一讲` |
| `{mtime}` | 修改时间 `YYYY-MM-DD HH:mm` | `2026-12-20 20:44` |
| `{size_kb}` | 大小（KB，一位小数） | `12.3` |

未识别的占位符原样保留。

## 步骤一览

### `collect`

```json
{ "op": "collect", "include": ["**/*"], "exclude": ["**/~$*", "**/.DS_Store"] }
```

### `copy` / `move`

```json
{ "op": "copy", "to": "{ext}/{name}.{ext}", "onConflict": "rename" }
{ "op": "move", "to": "archived/", "include": ["**/*.pdf"] }
```

`move` 是复制后删除源文件（跨设备安全）。目标不存在时自动建目录。

### `concat`

```json
{ "op": "concat", "include": ["**/*.md", "**/*.txt"], "to": "merged.md",
  "title": "合并稿", "heading": "## {rel}", "separator": "\n\n" }
```

- 只拼文本类文件：常见文本扩展名（`txt md markdown csv tsv json jsonl html xml yml yaml log js ts css py srt vtt tex rst ini conf`）或“无扩展名且前 2KB 无 NUL 字节”；其余跳过。`"allText": true` 可强制全部按文本读。
- `title` 可省略；`heading` 设为 `""` 时不加小标题；`separator` 默认两个换行。
- 按当前集合顺序拼接（即相对路径排序）。

### `zip`

```json
{ "op": "zip", "include": ["**/*"], "to": "bundle.zip", "root": "files" }
```

- 包内路径 = `root + "/" + rel`（`root` 可省略）。
- 自带 zip 实现：UTF-8 文件名标记（bit 11）、每文件自动选 deflate 或 store、CRC32 校验、无第三方依赖。

### `manifest`

```json
{ "op": "manifest", "include": ["**/*"], "to": "index.md",
  "columns": ["index", "rel", "ext", "size", "size_kb", "mtime"] }
```

- 输出 `.md` 为 Markdown 表格；其他（建议 `.csv`）为 CSV（UTF-8 带 BOM，Excel 直接打开；含 `"`、`,`、换行的字段自动转义）。
- 可用列：`index`（#）、`rel`（相对路径）、`name`（文件名）、`ext`（类型）、`size`（字节）、`size_kb`（大小 KB）、`mtime`（修改时间）。默认 `["index","rel","size_kb","mtime"]`。

## 完整示例（见 `config/postprocess.example.json`）

输入：

```
incoming/
├── 讲义1.pdf
├── 杂记 中文.txt
├── notes/a.md, notes/b.md
└── 课件/第一讲/第二章.pdf
```

步骤：`collect`（排除临时文件）→ `copy` 按 `{ext}/{name}.{ext}` 分类 → `concat` 合并 md/txt → `zip` 打包 → `manifest` 出 `index.md`。

输出：

```
out/
├── md/, txt/, pdf/…      # 分类副本
├── merged.md             # 合并稿
├── bundle.zip            # 包内带 files/ 顶层目录
└── index.md              # 清单表格
```

## 已知边界

- 不保留空目录；不跟随符号链接；不处理 NTFS 权限/ADS。
- zip 不支持加密与 ZIP64（单文件 >4GB 或总条目 >65535 不适用）。
- `collect` 每次都从磁盘重扫；步骤顺序即语义，改变顺序会改变结果。
