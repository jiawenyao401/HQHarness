"""股权穿透树状图渲染为图片并插入 .docx（强制 · 不可绕过）

按主 SKILL 「股权穿透树状图展示规范」与 report-typography.md §8 要求，
所有股权穿透章节必须以 PNG 形式插入 `.docx`，禁止用 Unicode 框线字符
在 Word 段落里手绘，禁止只输出表格。

用法：

    from render_equity_tree import (
        EquityNode,
        render_equity_tree_png,
        insert_tree_image,
        build_docx_with_tree,
    )

    # 1. 按 qcc 返回数据构造树
    root = EquityNode(
        name="张三",
        nature="controller",
    )
    target = EquityNode(
        name="目标公司有限公司",
        ratio="47.6955%",
        nature="target",
    )
    root.add_child(target)
    target.add_child(EquityNode(name="直接持股 A 平台", ratio="20.0000%", nature="direct"))

    # 2. 渲染 PNG
    png = render_equity_tree_png(
        root,
        out_png="report_assets/equity_tree_3.0-a.png",
        title="实控人 → 目标公司股权穿透主干图",
    )

    # 3. 插入到 .docx（已有 docx 文档时）
    from docx import Document
    doc = Document()
    insert_tree_image(doc, png, "实控人 → 目标公司股权穿透主干图")
    doc.save("report.docx")

依赖：
    - graphviz（首选，pip install graphviz + 系统安装 graphviz 二进制）
    - matplotlib（fallback，节点 ≤ 12 时使用）
    - python-docx（用于插入 docx）
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
from dataclasses import dataclass, field
from typing import List, Optional


from _runtime_dependencies import activate_generation_dependencies

activate_generation_dependencies(__file__)

# ---------- 数据结构 ----------

# Vertices have identity: equal labels may represent different branches, and the
# matplotlib layout indexes mutable nodes without hashing their child lists.
@dataclass(eq=False)
class EquityNode:
    """股权穿透树节点；不进入 .docx 的字段以 _ 开头。"""
    name: str
    nature: str = "direct"   # controller / target / direct / indirect / platform
    ratio: str = ""          # 持股比例（原值字符串，如 "47.6955%"）
    note: str = ""           # 折叠说明 / ⚠警告 / 截断说明
    children: List["EquityNode"] = field(default_factory=list)
    _evidence_id: str = ""   # 内部追溯用，绝不进入报告节点文字或表格

    def add_child(self, child: "EquityNode") -> "EquityNode":
        self.children.append(child)
        return child


# ---------- 中文字体回退 ----------

_CJK_FONT_CANDIDATES = [
    "Microsoft YaHei", "SimHei", "PingFang SC",
    "Noto Sans CJK JP", "Noto Sans CJK SC", "WenQuanYi Zen Hei",
]


def _pick_cjk_font() -> str:
    installed = set()
    try:
        inventory = subprocess.run(
            ["fc-list", "--format=%{family}\n"],
            check=True, capture_output=True, text=True, timeout=5,
        )
        installed.update(
            name.strip()
            for line in inventory.stdout.splitlines()
            for name in line.split(",")
        )
    except (OSError, subprocess.SubprocessError):
        pass
    for cand in _CJK_FONT_CANDIDATES:
        if cand in installed:
            return cand

    # Fontconfig is not available on every platform; inspect the fallback's
    # actual font inventory rather than selecting an uninstalled family.
    try:
        from matplotlib import font_manager
        installed = {font.name for font in font_manager.fontManager.ttflist}
    except ImportError:
        installed = set()
    for cand in _CJK_FONT_CANDIDATES:
        if cand in installed:
            return cand
    raise RuntimeError("No supported Chinese font is installed")


_NATURE_ZH = {
    "controller": "实际控制人",
    "target":     "目标公司",
    "direct":     "直接持股",
    "indirect":   "间接持股",
    "platform":   "持股平台",
}


def _nature_zh(nature: str) -> str:
    return _NATURE_ZH.get(nature, nature)


def _label_of(node: EquityNode) -> str:
    parts = [node.name]
    if node.ratio:
        parts.append(f"{node.ratio}　{_nature_zh(node.nature)}")
    else:
        parts.append(_nature_zh(node.nature))
    if node.note:
        parts.append(node.note)
    return "\n".join(parts)


# ---------- 元数据落盘（旁路文件，不进 docx） ----------

def _dump_meta(out_png: str, root: EquityNode) -> str:
    """把每个节点的 _evidence_id 落盘到 <png>.meta.json，仅作内部追溯。"""
    meta_path = out_png + ".meta.json"

    def walk(node: EquityNode) -> dict:
        return {
            "name": node.name,
            "nature": node.nature,
            "ratio": node.ratio,
            "evidence_id": node._evidence_id,
            "note": node.note,
            "children": [walk(c) for c in node.children],
        }

    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(walk(root), f, ensure_ascii=False, indent=2)
    return meta_path


# ---------- graphviz 渲染（首选） ----------

def _have_graphviz() -> bool:
    if shutil.which("dot") is None:
        return False
    try:
        import graphviz  # noqa: F401
        return True
    except Exception:
        return False


def _add_dot_node(g, node: EquityNode, node_id: str) -> None:
    style_map = {
        "controller": {"shape": "box", "style": "filled,rounded",   "fillcolor": "#fde7c2", "color": "#b35900"},
        "target":     {"shape": "box", "style": "filled,rounded,bold", "fillcolor": "#cfe5ff", "color": "#1f3a5f"},
        "platform":   {"shape": "box", "style": "filled,rounded",   "fillcolor": "#eaf2fb", "color": "#1f3a5f"},
        "direct":     {"shape": "box", "style": "filled,rounded",   "fillcolor": "#f3f6fa", "color": "#5a6f87"},
        "indirect":   {"shape": "box", "style": "filled,rounded",   "fillcolor": "#f3f6fa", "color": "#5a6f87"},
    }
    s = style_map.get(node.nature, style_map["direct"])
    cjk = _pick_cjk_font()
    g.node(
        node_id,
        _label_of(node),
        shape=s["shape"], style=s["style"],
        fillcolor=s["fillcolor"], color=s["color"],
        fontname=cjk, fontsize="11",
    )
    for i, ch in enumerate(node.children):
        cid = f"{node_id}_{i}"
        _add_dot_node(g, ch, cid)
        edge_label = ch.ratio if ch.ratio else ""
        g.edge(
            node_id, cid,
            label=edge_label,
            fontname=cjk, fontsize="10",
            color="#5a6f87", arrowsize="0.8",
        )


def _render_graphviz(root: EquityNode, out_png: str, title: str = "") -> str:
    from graphviz import Digraph

    os.makedirs(os.path.dirname(out_png) or ".", exist_ok=True)
    cjk = _pick_cjk_font()
    g = Digraph(
        "equity_tree",
        format="png",
        graph_attr={
            "rankdir": "TB",
            "splines": "ortho",     # 直线直角连线，自动避让节点
            "nodesep": "0.35",
            "ranksep": "0.55",
            "bgcolor": "white",
            "fontname": cjk,
            "label": title if title else "",
            "labelloc": "t",
            "pad": "0.3",
            "margin": "0",
        },
        node_attr={"fontname": cjk},
        edge_attr={"fontname": cjk},
    )
    _add_dot_node(g, root, "root")
    stem = os.path.splitext(out_png)[0]
    g.render(stem, cleanup=True)
    # graphviz 会生成 <stem>，并自动加 .png 后缀
    produced = stem + ".png"
    if produced != out_png:
        # 用户可能指定了不同的文件名，做一次移动
        if os.path.exists(out_png):
            os.remove(out_png)
        shutil.move(produced, out_png)
    return out_png


# ---------- matplotlib fallback（节点 ≤ 12 时） ----------

def _render_matplotlib(root: EquityNode, out_png: str, title: str = "") -> str:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import FancyBboxPatch
    from matplotlib.backends.backend_agg import RendererAgg
    from matplotlib.font_manager import FontProperties

    os.makedirs(os.path.dirname(out_png) or ".", exist_ok=True)
    cjk = _pick_cjk_font()
    plt.rcParams["font.family"] = [cjk, "DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False

    # Coordinates are physical inches: scaling to the mandatory 14.5 cm Word
    # width must not turn a wide branching tree into microscopic text.
    fig_w, font_pt = 6.0, 9.0
    measurer = RendererAgg(1200, 200, 200)
    font = FontProperties(family=[cjk, "DejaVu Sans"], size=font_pt)
    effective_font = font_pt * (14.5 / 2.54) / fig_w
    positions, depths, spans, labels = {}, {}, {}, {}

    def leaves(node):
        return sum(leaves(child) for child in node.children) or 1

    count = leaves(root)
    if count > 10:
        raise ValueError("Tree is too dense; split into readable subtrees")
    slot = 5.8 / count

    def wrap(text, capacity):
        lines, line = [], ""
        max_pixels = capacity * font_pt * 200 / 72
        for char in text:
            width = measurer.get_text_width_height_descent(line + char, font, False)[0] if char != "\n" else 0
            if char == "\n" or (line and width > max_pixels):
                lines.append(line)
                line = ""
            if char != "\n":
                line += char
        if line:
            lines.append(line)
        return "\n".join(lines)

    def place(node, start=0, depth=0):
        span = leaves(node)
        width = min(3.7, span * slot - 0.035)
        capacity = (width - 0.09) * 72 / font_pt
        name = wrap(node.name, capacity)
        label = "\n".join(wrap(part, capacity) for part in _label_of(node).splitlines())
        height = len(label.splitlines()) * font_pt * 1.35 / 72 + 0.13
        positions[node] = (0.1 + (start + span / 2) * slot, 0)
        depths[node], spans[node], labels[node] = depth, (width, height), (name, label)
        for child in node.children:
            place(child, start, depth + 1)
            start += leaves(child)

    place(root)
    row_heights = {depth: max(spans[node][1] for node in spans if depths[node] == depth)
                   for depth in set(depths.values())}
    heading = wrap(title, 30)
    header_h = 0.2 + 0.22 * len(heading.splitlines()) if title else 0.15
    fig_h = header_h + sum(row_heights.values()) + 0.45 * (len(row_heights) - 1) + 0.15
    if fig_h * (14.5 / fig_w) > 20.5:
        raise ValueError("Tree exceeds a printed page; split into readable subtrees")
    top = fig_h - header_h
    for depth in sorted(row_heights):
        for node in positions:
            if depths[node] == depth:
                positions[node] = (positions[node][0], top - row_heights[depth] / 2)
        top -= row_heights[depth] + 0.45
    fig, ax = plt.subplots(figsize=(fig_w, fig_h), dpi=200)
    fig.subplots_adjust(left=0, right=1, top=1, bottom=0)
    ax.set_xlim(0, fig_w)
    ax.set_ylim(0, fig_h)
    ax.set_axis_off()
    if title:
        ax.text(fig_w / 2, fig_h - 0.08, heading, ha="center", va="top", fontsize=12)

    color_map = {
        "controller": ("#fde7c2", "#b35900"),
        "target":     ("#cfe5ff", "#1f3a5f"),
        "platform":   ("#eaf2fb", "#1f3a5f"),
        "direct":     ("#f3f6fa", "#5a6f87"),
        "indirect":   ("#f3f6fa", "#5a6f87"),
    }
    # 连线（先画，让节点框压在连线上方）
    for parent in positions:
        for child in parent.children:
            x1, y1 = positions[parent]
            x2, y2 = positions[child]
            bottom, child_top = y1 - spans[parent][1] / 2, y2 + spans[child][1] / 2
            middle = (bottom + child_top) / 2
            ax.plot([x1, x1, x2], [bottom, middle, middle], color="#5a6f87", lw=0.9, zorder=1)
            ax.annotate("", xy=(x2, child_top), xytext=(x2, middle),
                        arrowprops=dict(arrowstyle="->", color="#5a6f87", lw=0.9), zorder=1)

    # 节点框（在上层）
    drawn = []
    for node, (x, y) in positions.items():
        node_w, node_h = spans[node]
        fc, ec = color_map.get(node.nature, ("#f3f6fa", "#5a6f87"))
        box = FancyBboxPatch(
            (x - node_w / 2, y - node_h / 2), node_w, node_h,
            boxstyle="round,pad=0.005,rounding_size=0.025",
            linewidth=1.2, edgecolor=ec, facecolor=fc, zorder=3,
        )
        ax.add_patch(box)
        text = ax.text(x, y, labels[node][1], ha="center", va="center",
                       fontsize=font_pt, linespacing=1.25, zorder=4)
        drawn.append((node, box, text))

    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    qa_nodes = []
    for node, box, text in drawn:
        bounds, ink = box.get_window_extent(renderer), text.get_window_extent(renderer)
        if not (bounds.x0 <= ink.x0 + 1 and bounds.x1 >= ink.x1 - 1
                and bounds.y0 <= ink.y0 + 1 and bounds.y1 >= ink.y1 - 1):
            plt.close(fig)
            raise ValueError(f"Node text exceeds its box; split tree: {node.name}")
        qa_nodes.append({"name": node.name, "display_name": labels[node][0],
                         "label": labels[node][1], "text_bounds": list(ink.bounds),
                         "box_bounds": list(bounds.bounds)})
    fig.savefig(out_png, dpi=200, facecolor="white")
    with open(out_png + ".layout.json", "w", encoding="utf-8") as handle:
        json.dump({"effective_font_pt": effective_font, "print_width_cm": 14.5,
                   "text_inside_boxes": True, "nodes": qa_nodes}, handle, ensure_ascii=False, indent=2)
    plt.close(fig)
    return out_png


# ---------- 入口：渲染 ----------

def render_equity_tree_png(
    root: EquityNode,
    out_png: str,
    title: str = "",
    prefer: str = "graphviz",
) -> str:
    """渲染股权穿透树为 PNG，返回 PNG 路径。

    prefer: "graphviz"（首选） / "matplotlib" / "auto"
    """
    prefer = prefer.lower()
    if prefer not in ("graphviz", "matplotlib", "auto"):
        raise ValueError("Unknown rendering backend")
    used = prefer
    if prefer == "auto":
        used = "graphviz" if _have_graphviz() else "matplotlib"

    if used == "graphviz" and _have_graphviz():
        try:
            png = _render_graphviz(root, out_png, title=title)
            _dump_meta(out_png, root)
            return png
        except Exception as exc:
            # 静默降级到 matplotlib
            print(f"[render_equity_tree_png] graphviz failed ({exc!r}); falling back to matplotlib")
            used = "matplotlib"

    png = _render_matplotlib(root, out_png, title=title)
    _dump_meta(out_png, root)
    return png


# ---------- 插入 .docx ----------

def insert_tree_image(
    doc,
    png_path: str,
    caption: str,
    width_cm: float = 14.5,
    wrap: str = "square",
):
    """把渲染好的 PNG 插入 .docx，并在图片下方紧跟一行图注。

    参数：
        doc       : Document 实例
        png_path  : PNG 文件路径
        caption   : 图注文字
        width_cm  : 图片宽度（厘米），默认 14.5（适应 A4 正文区）
        wrap      : 图片环绕方式
            - "inline"  嵌入型（python-docx 默认，文字与图片不在同一行）
            - "square"  四周型（文字环绕图片四周，图片与下方图注同段）
            - "tight"   紧密型
            - "through" 穿越型
            - "topbottom" 上下型（仅在图片上下留白）

    关键：
        1. 图片段与图注段必须 first_line_indent=0、space_before=space_after=0，
           避免继承正文缩进导致图片与图注 / 后续正文错位（"图片被文字覆盖"根因）。
        2. 四周型环绕时图片段与图注段合并到同一段：图片作为浮动对象，
           图注紧随其后渲染在同一段，避免"图片单独成段被压扁显示"。
    """
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.shared import Cm, Pt
    from docx.oxml.ns import qn

    if wrap == "inline":
        # 嵌入型：图片段与图注段相互独立
        # 1. 图片段（居中、独立段）
        p_img = doc.add_paragraph()
        p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_img.paragraph_format.first_line_indent = Pt(0)
        p_img.paragraph_format.space_before = Pt(0)
        p_img.paragraph_format.space_after = Pt(0)
        _set_line_spacing(p_img)
        r_img = p_img.add_run()
        r_img.add_picture(png_path, width=Cm(width_cm))

        # 2. 图注段（宋体小三号 · 居中）
        p_cap = doc.add_paragraph()
        p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_cap.paragraph_format.first_line_indent = Pt(0)
        p_cap.paragraph_format.space_before = Pt(0)
        p_cap.paragraph_format.space_after = Pt(0)
        _set_line_spacing(p_cap)
        r_cap = p_cap.add_run(caption)
        r_cap.font.size = Pt(12)
        r_cap.font.name = "宋体"
        r_cap._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    else:
        # 浮动型（四周 / 紧密 / 穿越 / 上下）：图片与图注合并到同一段
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        _set_line_spacing(p)

        # 1. 图片 run（居中）
        r_img = p.add_run()
        r_img.add_picture(png_path, width=Cm(width_cm))

        # 2. 把图片 run 升级为浮动对象，wrap=<wrap>
        _set_image_wrap(r_img, wrap)

        # 3. 图注 run（宋体小三号 · 居中）
        r_cap = p.add_run(caption)
        r_cap.font.size = Pt(12)
        r_cap.font.name = "宋体"
        r_cap._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")


# 浮动型环绕的 wrap 名 → w:wrapXxx 元素名
_WRAP_TAG = {
    "square":    "wrapSquare",      # 四周型
    "tight":     "wrapTight",       # 紧密型
    "through":   "wrapThrough",     # 穿越型
    "topbottom": "wrapTopAndBottom",# 上下型
}


def _set_image_wrap(run, wrap: str) -> None:
    """把 inline 图片 run 升级为浮动对象，按 wrap 设置环绕方式。

    实现要点：
      1. 找到 <w:r> 内的 <w:drawing>；
      2. 在 <w:drawing> 内追加 <wp:anchor> 替换默认 <wp:inline>；
      3. anchor 内追加 <wp:wrapSquare|wrapTight|...>；
      4. 把图片的尺寸从 inline 拷贝到 anchor，并设置
         behindDoc=0（前景）/ allowOverlap=1（允许重叠）/ distT/distB/distL/distR
         控制图片上下左右的留白。
    """
    from docx.oxml.ns import qn, nsmap
    from docx.oxml import parse_xml, register_element_cls
    from lxml import etree

    wrap_tag = _WRAP_TAG.get(wrap, "wrapSquare")
    W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"

    # 找到该 run 内的 drawing → inline
    drawing = run._element.find(qn("w:drawing"))
    if drawing is None:
        return
    inline = drawing.find(f"{{{WP}}}inline")
    if inline is None:
        return  # 已经是 anchor，跳过

    # 拷贝尺寸 / 文档属性 / 图形
    extent = inline.find(f"{{{WP}}}extent")
    docPr = inline.find(f"{{{WP}}}docPr")
    cNvGraphicFramePr = inline.find(f"{{{WP}}}cNvGraphicFramePr")
    graphic = inline.find("{%s}graphic" % "http://schemas.openxmlformats.org/drawingml/2006/main")

    cx = extent.get("cx") if extent is not None else "5486400"
    cy = extent.get("cy") if extent is not None else "3200400"

    # 构建 anchor：相对页面 margin 居中（positionH=CENTER / positionV=paragraph）
    anchor_xml = f"""
    <wp:anchor xmlns:wp="{WP}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
               distT="0" distB="0" distL="114300" distR="114300"
               simplePos="0" relativeHeight="251660288" behindDoc="0" locked="0"
               layoutInCell="1" allowOverlap="1">
      <wp:simplePos x="0" y="0"/>
      <wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>
      <wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>
      <wp:extent cx="{cx}" cy="{cy}"/>
      <wp:effectExtent l="0" t="0" r="0" b="0"/>
      <wp:wrap{wrap_tag[4:]} wrapText="bothSides"/>
    """

    # 拷贝 docPr / cNvGraphicFramePr / graphic
    parts = [anchor_xml]
    if docPr is not None:
        parts.append(etree.tostring(docPr, encoding="unicode"))
    if cNvGraphicFramePr is not None:
        parts.append(etree.tostring(cNvGraphicFramePr, encoding="unicode"))
    if graphic is not None:
        parts.append(etree.tostring(graphic, encoding="unicode"))
    parts.append("</wp:anchor>")

    anchor_el = etree.fromstring("".join(parts))

    # 用 anchor 替换 inline
    drawing.remove(inline)
    drawing.append(anchor_el)


def _set_line_spacing(p):
    """行距 30.3 磅（w:line=606, w:lineRule=exact），与 report-typography.md 一致。"""
    from docx.oxml.ns import qn
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls
    pPr = p._p.get_or_add_pPr()
    sp = pPr.find(qn("w:spacing"))
    if sp is None:
        sp = parse_xml(f'<w:spacing {nsdecls("w")}/>')
        pPr.append(sp)
    sp.set(qn("w:line"), "606")
    sp.set(qn("w:lineRule"), "exact")
    sp.set(qn("w:before"), "0")
    sp.set(qn("w:after"), "0")


# ---------- 自检：CLI 调用 ----------

def _self_check(out_dir: str) -> None:
    """用一份样例树渲染 PNG，并尝试生成最小 docx；输出校验报告。"""
    os.makedirs(out_dir, exist_ok=True)

    root = EquityNode(name="张三", nature="controller")
    target = EquityNode(name="目标公司有限公司", ratio="47.6955%", nature="target")
    root.add_child(target)
    target.add_child(EquityNode(name="直接持股 A 平台", ratio="20.0000%", nature="direct"))
    target.add_child(EquityNode(name="间接持股 B 平台",
                                ratio="15.0000%", nature="platform",
                                note="⚠ 接口未给间接层"))
    png_path = os.path.join(out_dir, "equity_tree_self_check.png")
    render_equity_tree_png(root, png_path, title="自检样例  实控人 → 目标公司股权穿透主干图")

    assert os.path.exists(png_path), f"PNG 未生成：{png_path}"
    size = os.path.getsize(png_path)
    assert size > 1024, f"PNG 过小（{size} 字节），可能渲染失败"

    # 尝试生成最小 docx
    try:
        from docx import Document
        doc = Document()
        # 自检同时验证 inline 与 square 两种环绕
        for w in ("inline", "square"):
            insert_tree_image(doc, png_path, f"图 X  自检样例（{w}）", wrap=w)
        docx_path = os.path.join(out_dir, "equity_tree_self_check.docx")
        doc.save(docx_path)
        assert os.path.exists(docx_path), "docx 未生成"
        print(f"[OK] PNG: {png_path} ({size} bytes)")
        print(f"[OK] DOCX: {docx_path}")
    except ImportError:
        print(f"[OK] PNG: {png_path} ({size} bytes)")
        print("[SKIP] python-docx 未安装，未生成 docx")


def main():
    ap = argparse.ArgumentParser(description="股权穿透树渲染 / 自检")
    sub = ap.add_subparsers(dest="cmd")

    p_chk = sub.add_parser("self-check", help="渲染样例树并输出 PNG / docx 自检产物")
    p_chk.add_argument("--out-dir", default="./report_assets", help="输出目录")

    args = ap.parse_args()
    if args.cmd == "self-check":
        _self_check(args.out_dir)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
