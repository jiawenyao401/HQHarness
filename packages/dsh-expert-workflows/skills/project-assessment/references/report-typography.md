# 项目研判报告排版规范（公文排版 · 必读）

本文件规定项目研判报告最终 `.docx` 交付物的公文排版要求。所有项目研判报告必须按本规范生成 `.docx`，不得另立排版规则。

---

## 一、页面设置

| 项目 | 值 |
|------|----|
| 页边距（上） | 3.7 cm |
| 页边距（下） | 3.5 cm |
| 页边距（左） | 2.8 cm |
| 页边距（右） | 2.6 cm |
| 文档网格 | `linesAndChars`，`linePitch=312` |
| 行距 | **固定 30.3 磅**（`w:line=606, w:lineRule=exact`），**全文统一** |
| 段间距 | 段前段后均为 0，无额外间距 |
| 对齐方式 | **两端对齐**（`JUSTIFY`） |
| 首行缩进 | 正文 32 磅（约 2 字符），标题不缩进 |

---

## 二、字体规范（eastAsia）

| 元素 | 字体（eastAsia） | 字号 | 加粗 | 备注 |
|------|-----------------|:----:|:----:|------|
| 文档标题 | 方正公文小标宋 | 二号（22 pt） | 否 | 居中 |
| **一级标题**（一、二、…） | **方正公文黑体** | **三号（16 pt）** | **不加粗** | ⚠️ 与默认相反 |
| 二级标题（（一）（二）…） | 方正公文楷体 | 三号（16 pt） | 否 | — |
| 三级标题 | 方正公文仿宋 | 三号（16 pt） | 否 | 首行缩进 |
| **正文** | **方正公文仿宋** | **三号（16 pt）** | 否 | 首行缩进 |
| **阿拉伯数字** | **宋体** | **三号（16 pt）** | **不加粗** | ⚠️ 必须独立 run |
| **英文字母** | **方正公文小标宋** | **三号（16 pt）** | **不加粗** | 不是 Times New Roman |
| **标点符号** | **宋体** | **三号（16 pt）** | **加粗** | ⚠️ 必须独立 run；六角括号〔〕除外用仿宋 |
| 六角括号〔〕 | 方正公文仿宋 | 三号（16 pt） | 否 | 例外，不加粗 |

**引号规范**：报告文本中**严禁**出现直双引号 `"`（U+0022）和直单引号 `'`（U+0027），所有引号必须经 `normalize_quotes()` 转为中文弯引号 `"` `"` / `'` `'`（按出现顺序交替配对）。

---

## 三、混排字体处理（核心难点）

同一段包含中文 + 数字 + 英文 + 标点时，必须**按字符类型拆分为多个独立 run**：

| 字符类型 | eastAsia | fn | bold | 示例 |
|---------|---------|----|:----:|------|
| 中文字符 | 按段落类型（正文 = 仿宋 / 一级 = 黑体 / 二级 = 楷体） | 方正公文小标宋 | 否 | `公司成立于` |
| 阿拉伯数字 | 宋体 | 宋体 | 否 | `2024`、`5,137` |
| 英文字母 | 方正公文小标宋 | 方正公文小标宋 | 否 | `ReID`、`IPO`、`Market` |
| 标点符号 | 宋体 | 宋体 | **是** | `。、，；：？！""''（）【】—…·` |
| 六角括号〔〕 | 方正公文仿宋 | 方正公文小标宋 | 否 | `〔2026〕`（**例外**，不加粗） |

中文 / 数字 / 英文 / 标点 **不得混在同一 run 内**；数字的 `eastAsia` 和 `font.name` 都必须设为宋体，否则会被前一个 run 的字体覆盖。

---

## 四、python-docx 模板

所有工具函数已统一封装在 [`scripts/report_typography.py`](../scripts/report_typography.py)，不再在本规范中复制 Python 源码。生成报告前确认当前业务解释器已安装 `python-docx`（缺失时报告运行依赖缺口，不自行联网安装），并确认 Word / WPS 已安装方正公文系列字体（否则会 fallback 到默认字体造成排版走样）。

调用骨架（详细实现见脚本）：

```python
import sys
sys.path.insert(0, "<skill_dir>/scripts")
from report_typography import (
    set_page, set_ls, mk_run, mk_body,
    mk_h1, mk_h2, mk_p, fmt_all, normalize_quotes,
)
from docx import Document

doc = Document()
set_page(doc)

mk_h1(doc, "一、研判结论")
mk_p(doc, "正文段落（纯中文，方正公文仿宋三号）。")

# 混排正文：按字符类型分段传入
mk_body(doc, [
    ("目标公司",  "方正公文仿宋", "方正公文小标宋", False),
    ("2024",     "宋体",        "宋体",          False),
    ("年营收",   "方正公文仿宋", "方正公文小标宋", False),
    ("5,137",    "宋体",        "宋体",          False),
    ("万元。",   "宋体",        "宋体",          True),  # 标点加粗
])

fmt_all(doc)                          # 全文统一格式化
doc.save("项目研判报告_<项目简称>_<YYYYMMDD>.docx")
```

工具函数清单（具体签名见 [`scripts/report_typography.py`](../scripts/report_typography.py)）：

| 函数 | 作用 |
|------|------|
| `set_page(doc)` | 页面设置（页边距 / 文档网格） |
| `set_ls(p)` | 行距（固定 30.3 磅）+ 段间距为 0 |
| `mk_run(p, text, ea, fn, sz, bd)` | 单个 run 添加（混排字体） |
| `mk_body(doc, segments)` | 混排正文（按字符类型分段） |
| `mk_h1(doc, text)` | 一级标题：方正公文黑体，不加粗 |
| `mk_h2(doc, text)` | 二级标题：方正公文楷体 |
| `mk_p(doc, text)` | 纯中文正文（方正公文仿宋） |
| `fmt_all(doc)` | 全文统一格式化 |
| `normalize_quotes(text)` | 直引号 → 中文弯引号 |

---

## 五、引号规范化（必做）

构建段落前，所有文本（正文、标题、表格）**统一调用** `normalize_quotes()`（实现见 [`scripts/report_typography.py`](../scripts/report_typography.py)）：

```python
from report_typography import normalize_quotes
text = normalize_quotes('原文中的"直引号"会被转为"弯引号"。')
```

---

## 六、生成流程（强制顺序）

1. **先构建内容**：按 [report-template.md](report-template.md) 章节顺序，用 `mk_h1` / `mk_h2` / `mk_p` / `mk_body` 把段落写入 `Document()`。
2. **统一规范化**：写完所有内容后调用 `normalize_quotes(text)` 对每一段原始字符串预先替换（已在 `mk_*` 入口接入即可）。
3. **统一格式化**：调用 `fmt_all(doc)` 把已有段落按规则刷一遍字体、行距、缩进。
4. **保存 `.docx`**：`doc.save('项目研判报告_<项目简称>_<YYYYMMDD>.docx')`。
5. **未提供材料清单**（不入报告）：`.docx` 输出后，以对话消息形式单独发送一份《企业目前未提供的材料清单》（纯文本 + ✅ / ❌ 标记，按章节对照）。

---

## 七、注意事项

1. **一级标题不加粗**——方正公文黑体默认是加粗的，显式 `bold = False`。
2. **数字必须独立 run**——`eastAsia` 与 `font.name` 都设为宋体；混在仿宋 run 里会被覆盖。
3. **英文用小标宋**——不是 Times New Roman，也不是宋体。
4. **标点必须加粗独立 run**——但六角括号〔〕例外，用仿宋、不加粗。
5. **引号必须规范化**——严禁直双引号，必须用中文弯引号。
6. **行距全文一致**——固定 30.3 磅，不得有的有间距有的没有。
7. **段间距均为 0**——无额外段前段后。
8. **先构建内容再统一格式化**——避免边写边排导致逻辑混乱。
9. **表格单元格也要遵循相同规则**——混排字体 + 两端对齐。
10. **方正公文系列字体需事先安装**——否则 Word / WPS 会 fallback 到默认字体。

---

## 八、股权穿透树状图渲染为图片插入 `.docx`（强制）

按主 SKILL 「股权穿透树状图展示规范」要求，股权穿透章节必须以**图片形式**插入 `.docx`，**禁止**用 Unicode 框线字符在 Word 段落里手绘。

### 8.0 严禁出现在最终报告中的内容

最终 `.docx` 报告正文、表格、图注、图例、节点标签中**一律不得**出现以下内容：

- `QCC-EQ-*` / `QCC-SH-*` / `QCC-RISK-*` / `QCC-EXEC-*` / `QCC-HIST-*` / `QCC-OPS-*` / `QCC-ID-*` / `QCC-FIN-*` / `QCC-EX-*` / `QCC-REL-*` 等全部证据编号前缀及其取值；
- 「证据ID」「证据编号」「证据表」「详见证据表」等元数据描述及其对应关系（"X 字段 → QCC-XXX" 这种指向关系）；
- 任何 `qcc <server> <tool>` 命令代码、`--searchKey` / `--personName` / `--role` 等参数名、`mcp__qcc-*` 字段名。

### 8.1 数据结构（输入）

把从 `qcc` 取到的股东 / 持股平台 / 间接层整理为树状结构 `EquityNode`（实现见 [`scripts/render_equity_tree.py`](../scripts/render_equity_tree.py)）：

```python
from render_equity_tree import EquityNode

@dataclass
class EquityNode:
    name: str                 # 主体名（实控人 / 平台 / 目标公司 / 股东）
    ratio: str                # 持股比例（原值字符串，如 "47.6955%"），空字符串表示无持股数字
    nature: str               # 节点性质：实控人 / 直接 / 间接 / 目标公司
    note: str = ""            # 折叠说明 / 截断说明 / 接口未给间接层警告
    children: List["EquityNode"] = field(default_factory=list)
```

### 8.2 渲染为 PNG（强制使用 `graphviz`，禁止手画坐标避免文字覆盖节点）

**为什么必须用 graphviz**：自绘 `matplotlib` 树状布局在节点增多时（每层 ≥ 3 个节点）极易出现节点框互相覆盖 / 子节点压到父节点文字 / 连线穿过节点文字等问题。`graphviz` 内置 `dot` 布局算法，自动避让节点、计算留白，是股权穿透图的标准工具。

#### 8.2.1 安装

```bash
pip install graphviz            # Python 绑定
# macOS
brew install graphviz           # 或
# Ubuntu/Debian
sudo apt-get install -y graphviz
# Windows：安装 Graphviz 后将 bin 加到 PATH
```

#### 8.2.2 渲染函数（核心）

渲染实现集中在 [`scripts/render_equity_tree.py`](../scripts/render_equity_tree.py)，提供 `render_equity_tree_png(root, out_png, title, prefer)`。调用骨架：

```python
from render_equity_tree import render_equity_tree_png

png = render_equity_tree_png(
    root,
    out_png="<报告名>_assets/equity_tree_3.0-a.png",
    title="实控人 → 目标公司股权穿透主干图",
    prefer="graphviz",  # graphviz / matplotlib / auto
)
```

> 关键点：
> 1. `splines=ortho` + `nodesep=0.35` + `ranksep=0.55` 是避让覆盖的关键，dot 会先布局节点再画线，绝不会出现「文字被节点框覆盖」。
> 2. 节点标签纯业务语言，不出现证据编号。
> 3. 节点配色按 `nature` 区分（实控人 / 目标公司 / 直接 / 间接 / 平台），不靠颜色传达"哪个是哪个"，主要靠文字 `实际控制人 / 目标公司 / 直接持股 / 间接持股 / 持股平台` 区分。

#### 8.2.3 备选方案：`matplotlib` 简化版（节点 ≤ 12 时可用）

节点极少（≤ 12 个）且无法安装 graphviz 时，`render_equity_tree_png()` 自动回退到内置 `matplotlib` 递归树布局（`prefer="matplotlib"` 或 `prefer="auto"`），无需自行实现。

### 8.3 插入 `.docx`

调用 [`scripts/render_equity_tree.py`](../scripts/render_equity_tree.py) 的 `insert_tree_image()`：

```python
from render_equity_tree import insert_tree_image

insert_tree_image(
    doc,
    png,
    "实控人 → 目标公司股权穿透主干图",
    width_cm=14.5,
    wrap="square",   # 四周型环绕（默认）；可选 "square" / "tight" / "through" / "topbottom" / "inline"
)
```

> 关键点：
> 1. 图片段和图注段**强制 `first_line_indent = 0`**。若继承默认正文缩进 32 磅，Word 会按文本流把图注与图片错位排版，看起来像"图片被文字覆盖"。
> 2. **环绕方式默认 `wrap="square"`（四周型）**：图片作为浮动对象插入到段落，与图注合并到同一段，相对页面 margin 居中、按 `relativeFrom="paragraph"` 锚定到当前段。这样图片可按原宽度（默认 14.5 cm）完整显示，**避免嵌入型（inline）下图片被压缩 / 截断**。
> 3. 若需嵌入型（每张图独立成段、占满一行），显式传 `wrap="inline"`。

### 8.4 调用顺序（强制）

```
1. 按 qcc 返回的股东 / 实控人 / 持股平台数据 → 构造 EquityNode 树
2. render_equity_tree_png(root, "<报告名>_assets/equity_tree_3.0-a.png", title="实控人 → 目标公司股权穿透主干图")
3. insert_tree_image(doc, png_path, "实控人 → 目标公司股权穿透主干图")
4. 紧随其后写明细表（股权穿透明细表，按层级展开）
5. 页面宽展示不下时再调用 render_equity_tree_png() 拆为主干图 + 子树图，重复 2-4
```

### 8.5 依赖与降级

- **首选 `graphviz`**（`pip install graphviz` + 系统安装 Graphviz 二进制）；若节点极少（≤ 12）且无法安装，再用 §8.2.3 的 `matplotlib` 简化版。
- 两者均不可用时降级为 `Pillow` 手绘 PNG，仍要求输出图片而非 Unicode 字符；**不允许**直接退回 Unicode 框线字符段落。
- 字体回退顺序：`Microsoft YaHei` → `SimHei` → `PingFang SC` → `Noto Sans CJK SC` → `WenQuanYi Zen Hei`（最后一项中文可能成方框，需提醒用户安装中文字体）。