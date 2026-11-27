"""项目研判报告排版工具函数（强制 · 不可绕过）

按 references/report-typography.md 规范集中实现如下工具，生成报告前
`pip install python-docx`，并确认 Word / WPS 已安装方正公文系列字体。

公开 API：
    set_page(doc)                  # 页面设置（页边距 / 文档网格）
    set_ls(p)                      # 行距（固定 30.3 磅）+ 段间距为 0
    mk_run(p, text, ea, fn, sz, bd) # 单个 run 添加（混排字体）
    mk_body(doc, segments)         # 混排正文（按字符类型分段）
    mk_h1(doc, text)               # 一级标题：方正公文黑体，不加粗
    mk_h2(doc, text)               # 二级标题：方正公文楷体
    mk_p(doc, text)                # 纯中文正文（方正公文仿宋）
    fmt_all(doc)                   # 全文统一格式化
    normalize_quotes(text)         # 直引号 → 中文弯引号
"""

from __future__ import annotations

from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Pt


# 1. 页面设置
def set_page(doc):
    s = doc.sections[0]
    s.top_margin = Cm(3.7)
    s.bottom_margin = Cm(3.5)
    s.left_margin = Cm(2.8)
    s.right_margin = Cm(2.6)
    g = parse_xml(f'<w:docGrid {nsdecls("w")} w:type="linesAndChars" w:linePitch="312"/>')
    s._sectPr.append(g)


# 2. 行距（全文统一调用，固定 30.3 磅）+ 段间距为 0
def set_ls(p):
    pPr = p._p.get_or_add_pPr()
    sp = pPr.find(qn("w:spacing"))
    if sp is None:
        sp = parse_xml(f'<w:spacing {nsdecls("w")}/>')
        pPr.append(sp)
    sp.set(qn("w:line"), "606")
    sp.set(qn("w:lineRule"), "exact")
    sp.set(qn("w:before"), "0")
    sp.set(qn("w:after"), "0")


# 3. 单个 run 添加（混排字体）
def mk_run(p, text, ea="方正公文仿宋", fn="方正公文小标宋", sz=16, bd=False):
    r = p.add_run(text)
    r.font.size = Pt(sz)
    r.font.name = fn
    r._element.rPr.rFonts.set(qn("w:eastAsia"), ea)
    if bd:
        r.bold = True


# 4. 混排正文（按字符类型分段传入）
def mk_body(doc, segments):
    """segments: [(text, ea, fn, bold), ...]"""
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.paragraph_format.first_line_indent = Pt(32)
    set_ls(p)
    for text, ea, fn, bd in segments:
        mk_run(p, text, ea, fn, bd=bd)


# 5. 一级标题：方正公文黑体，不加粗
def mk_h1(doc, text):
    p = doc.add_paragraph()
    p.style = doc.styles["Heading 1"]
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    set_ls(p)
    r = p.add_run(text)
    r.font.size = Pt(16)
    r.font.name = "方正公文黑体"
    r._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文黑体")
    r.bold = False  # 关键：不加粗


# 6. 二级标题：方正公文楷体
def mk_h2(doc, text):
    p = doc.add_paragraph()
    p.style = doc.styles["Heading 2"]
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    set_ls(p)
    r = p.add_run(text)
    r.font.size = Pt(16)
    r.font.name = "方正公文楷体"
    r._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文楷体")


# 7. 正文（纯中文，不混排）
def mk_p(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.paragraph_format.first_line_indent = Pt(32)
    set_ls(p)
    mk_run(p, text)


# 8. 全文统一格式化（处理已经写好的段落）
def fmt_all(doc):
    for p in doc.paragraphs:
        t = "".join(r.text for r in p.runs).strip()
        if not t:
            continue
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        set_ls(p)
        sn = p.style.name
        if sn == "Heading 1":
            for r in p.runs:
                r.font.size = Pt(16)
                r.font.name = "方正公文黑体"
                r._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文黑体")
                r.bold = False
        elif sn == "Heading 2":
            for r in p.runs:
                r.font.size = Pt(16)
                r.font.name = "方正公文楷体"
                r._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文楷体")
        elif sn == "Heading 3":
            p.paragraph_format.first_line_indent = Pt(32)
            for r in p.runs:
                r.font.size = Pt(16)
                r.font.name = "方正公文小标宋"
                r._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文仿宋")
        else:
            p.paragraph_format.first_line_indent = Pt(32)
            for r in p.runs:
                r.font.size = Pt(16)
                r.font.name = "方正公文小标宋"
                r._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文仿宋")
    for t in doc.tables:
        for row in t.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY


# 9. 引号规范化：直引号 → 中文弯引号（按出现顺序交替配对）
def normalize_quotes(text):
    """将直引号转为中文弯引号（按出现顺序交替配对）"""
    result = []
    dq_open = True  # True = 左双引号 \u201c, False = 右双引号 \u201d
    sq_open = True  # 左单引号 \u2018, 右单引号 \u2019
    for ch in text:
        if ch == '"':
            result.append("\u201c" if dq_open else "\u201d")
            dq_open = not dq_open
        elif ch == "'":
            result.append("\u2018" if sq_open else "\u2019")
            sq_open = not sq_open
        else:
            result.append(ch)
    return "".join(result)
