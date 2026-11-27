"""Render model-authored, source-linked assessment JSON without generated code.

The renderer formats and validates; it does not supply business conclusions.
Snapshot mode deliberately cannot assert a live personnel risk verification.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

from _runtime_dependencies import activate_generation_dependencies

activate_generation_dependencies(__file__)

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt

from render_equity_tree import EquityNode, insert_tree_image, render_equity_tree_png
from report_typography import fmt_all, mk_h1, mk_run, normalize_quotes, set_ls, set_page

CHAPTERS = {
    "scope": "研判范围、限制和主体锚定",
    "ownership": "主体身份、股权、实控人与核心人员快照",
    "compliance": "主体及核心人员合规门槛",
    "history": "历史沿革、治理稳定性和历史风险",
    "claims": "项目主张核验台账",
    "technology": "产品、技术与知识产权",
    "commercialization": "客户、商业化与收入质量",
    "team": "团队、组织与关联关系",
    "industry": "行业需求、市场空间与政策",
    "competition": "竞品地图与项目相对位置",
    "gaps": "证据冲突、信息缺口和待补材料",
    "interview": "管理层访谈问题",
    "conditions": "推进条件、尽调重点和下一步",
    "sources": "完整证据索引与数据来源",
}

VERIFICATION_AREAS = {
    "registration": "工商主体", "ownership": "股权穿透",
    "judicial": "司法风险", "bp_visual": "BP图表",
}


def _verification_limits(data, entries, root):
    """Keep incomplete checks visible and reject unconditional success claims.

    Older saved inputs remain renderable, but omitted verification metadata is
    unknown, never an implicit successful check. This is a consistency gate;
    semantic assessment of the underlying business evidence stays with the model.
    """
    checks = data.get("verification", {})
    if not isinstance(checks, dict) or set(checks) - set(VERIFICATION_AREAS):
        raise ValueError("Invalid verification areas")
    evidence = {entry["id"]: entry for entry in entries}
    limits = []
    for area, label in VERIFICATION_AREAS.items():
        check = checks.get(area, {"status": "unverified"})
        if not isinstance(check, dict) or check.get("status") not in {
            "verified", "unverified", "failed", "not_provided", "not_applicable"
        }:
            raise ValueError(f"Invalid verification status: {area}")
        if check["status"] == "verified":
            refs = check.get("evidence_ids")
            if not isinstance(refs, list) or not refs or any(ref not in evidence for ref in refs):
                raise ValueError(f"Verified {area} requires indexed evidence")
            for ref in refs:
                text = (root / evidence[ref]["filename"]).read_text(encoding="utf-8")
                try:
                    record = json.loads(text)
                except ValueError:
                    record = None
                def failed(value):
                    if isinstance(value, dict):
                        title = value.get("title", value.get("page_title", ""))
                        return (value.get("isError") is True or bool(value.get("error"))
                                or value.get("success") is False
                                or (isinstance(title, str) and re.search(
                                    r"^(?:会员登录|用户登录|登录|sign in|login)(?:$|[\s|—-])", title.strip(), re.I))
                                or any(failed(item) for item in value.values()))
                    if isinstance(value, str) and value.lstrip().startswith(("{", "[")):
                        try:
                            return failed(json.loads(value))
                        except ValueError:
                            return False
                    return isinstance(value, list) and any(failed(item) for item in value)
                if failed(record) or re.search(r"<title[^>]*>\s*(?:会员登录|用户登录|登录|Sign in|Login)", text, re.I):
                    raise ValueError(f"Failed or login-page evidence cannot verify {area}: {ref}")
        else:
            reason = check.get("reason", "未提供可核验证据")
            _required(reason, f"{area} limitation")
            limits.append(f"{label}：{reason}")
    if data.get("personnel_live_verified") is not True:
        limits.append("人员风险未实时核验")
    if limits:
        def strings(value):
            if isinstance(value, str):
                yield value
            elif isinstance(value, dict):
                for key, item in value.items():
                    if key not in {"verification", "evidence_descriptions"}:
                        yield from strings(item)
            elif isinstance(value, list):
                for item in value:
                    yield from strings(item)
        for text in strings(data):
            for clause in re.split(r"[。；;\n]", text):
                for match in re.finditer(r"证据链充分|证据链完整|核验已完成|全部核验完成|已完成全部核验", clause):
                    prefix = clause[:match.start()].rstrip("“\"「 ")
                    if not re.search(r"(?:禁止|不得|不能|不应|并非|无法)(?:声称|宣称|认定|确认|称)?$", prefix):
                        raise ValueError("核验门禁：仍有未核验事项，禁止声称核验全部完成或证据链充分")
    return limits


def _required(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Missing {label}")
    return value


def _validate(data, root):
    mode = data.get("source_mode", "recorded_snapshot")
    if mode not in {"recorded_snapshot", "current_run"}:
        raise ValueError("Unknown evidence source mode")
    entries = json.loads((root / "index.json").read_text(encoding="utf-8"))["entries"]
    ids = set()
    for entry in entries:
        if entry["id"] in ids:
            raise ValueError("Duplicate evidence id")
        ids.add(entry["id"])
        path = (root / entry["filename"]).resolve()
        if not path.is_relative_to(root.resolve()):
            raise ValueError("Evidence path escapes root")
        if hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError("Evidence hash mismatch")
        if mode == "current_run":
            try:
                record = json.loads(path.read_text(encoding="utf-8"))
            except (ValueError, UnicodeError) as error:
                raise ValueError("Missing native tool result evidence") from error
            if (entry.get("capture_origin") != "native_tool_result"
                    or entry.get("source_mode") != "current_run"
                    or not isinstance(record, dict)
                    or not record.get("tool_name") or not record.get("session_id")
                    or not record.get("tool_call_id") or not record.get("captured_at_utc")
                    or not record.get("result")):
                raise ValueError("Missing native tool result evidence")
            pairs = (("session_id", "source_run"), ("tool_call_id", "tool_call_id"),
                     ("tool_name", "tool_name"), ("captured_at_utc", "result_saved_at_utc"),
                     ("turn_id", "turn_id"), ("api_request_id", "api_request_id"))
            if any(record.get(left) != entry.get(right) for left, right in pairs):
                raise ValueError("Native evidence provenance mismatch")
        _required(entry["source_run"], "source run")
        _required(entry["result_saved_at_utc"], "saved time")
        _required(data["evidence_descriptions"].get(entry["id"]), "evidence description")
    if data.get("personnel_live_verified") is not False:
        raise ValueError("快照模式：人员未实时核验，禁止冒称成功")
    for key in ("project_name", "assessment_date"):
        _required(data.get(key), key)
    for key in ("name", "uscc"):
        _required(data["anchor"].get(key), key)
    sections = data["sections"]
    if len(sections) != 14 or {section["key"] for section in sections} != set(CHAPTERS):
        raise ValueError("Exactly 14 distinct chapters required")
    for key in ("recommendation", "compliance", "business", "competition"):
        _required(data["summary"].get(key), key)
    for key in ("reasons", "actions"):
        values = data["summary"].get(key)
        if not isinstance(values, list) or not 1 <= len(values) <= 3:
            raise ValueError(f"Invalid summary {key}")
        for value in values:
            _required(value, key)
            if len(value) > 28:
                raise ValueError(f"One-page summary {key} must be concise (<=28 characters)")
    for section in sections:
        if not section.get("paragraphs"):
            raise ValueError("Every chapter requires model-authored analysis")
        for paragraph in section["paragraphs"]:
            _required(paragraph.get("text"), "paragraph text")
        for table in section.get("tables", []):
            headers = table.get("headers", [])
            if not headers or not all(isinstance(header, str) and header.strip() for header in headers):
                raise ValueError("Table requires nonempty headers")
            if any(len(row) != len(headers) for row in table.get("rows", [])):
                raise ValueError("Table row columns must equal header columns")
    for field in ("claims", "shareholders", "competitors"):
        if not data.get(field):
            raise ValueError(f"Missing {field}")
    claim_ids = [claim["id"] for claim in data["claims"]]
    if len(set(claim_ids)) != len(claim_ids):
        raise ValueError("Duplicate project claims")

    def check_refs(value):
        if isinstance(value, dict):
            if "evidence_ids" in value and set(value["evidence_ids"]) - ids:
                raise ValueError("Unknown evidence reference")
            for item in value.values():
                check_refs(item)
        elif isinstance(value, list):
            for item in value:
                check_refs(item)
    check_refs(data)
    _verification_limits(data, entries, root)
    for holder in data["shareholders"]:
        _required(holder.get("name"), "shareholder name")
        _required(holder.get("ratio"), "shareholder raw ratio")
        if not holder.get("evidence_ids"):
            raise ValueError("Shareholder requires evidence")
        if holder["name"] == data["controller"]["name"] and holder["ratio"] != data["controller"]["direct_ratio"]:
            raise ValueError("Controller direct ratio conflicts with original shareholder ratio")
    # If the source is the QCC all-holder table, enforce the complete original
    # names and raw percentages, rather than permitting selected top holders.
    for entry in entries:
        if "shareholder" in entry["filename"]:
            raw = (root / entry["filename"]).read_text(encoding="utf-8")
            rows = re.findall(r"^\|\s*([^|]+?)\s*\|\s*([\d.]+%)\s*\|", raw, re.M)
            actual = {(holder["name"], holder["ratio"]) for holder in data["shareholders"]}
            if rows and set(rows) != actual:
                raise ValueError("Shareholder list must equal full original names and raw ratios")
    return entries


def _mixed(paragraph, text):
    for part in re.findall(r"[0-9]+|[A-Za-z]+|[^0-9A-Za-z]", normalize_quotes(text)):
        if part.isdigit():
            ea, fn, bold = "宋体", "宋体", False
        elif part.isascii() and part.isalpha():
            ea, fn, bold = "方正公文小标宋", "方正公文小标宋", False
        elif part in "，。；：！？（）《》“”‘’、%":
            ea, fn, bold = "宋体", "宋体", True
        else:
            ea, fn, bold = "方正公文仿宋", "方正公文小标宋", False
        mk_run(paragraph, part, ea=ea, fn=fn, bd=bold)


def render_report(data, evidence_root, output):
    root, output = Path(evidence_root), Path(output)
    entries = _validate(data, root)
    numbers = {entry["id"]: index + 1 for index, entry in enumerate(entries)}
    rounds = {}
    for entry in entries:
        key = (entry["source_run"], entry.get("turn_id"))
        if key not in rounds:
            rounds[key] = len(rounds) + 1
    assets = output.parent / (output.stem + "_assets")
    assets.mkdir(parents=True, exist_ok=True)
    doc = Document()
    set_page(doc)
    doc.sections[0].page_width, doc.sections[0].page_height = Cm(21), Cm(29.7)
    body_paragraphs, image_paragraphs, captions = [], [], []

    def cite(refs):
        return "".join(f"〔资料{numbers[ref]}〕" for ref in refs)

    def body(text, refs=()):
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        p.paragraph_format.first_line_indent = Pt(32)
        set_ls(p)
        _mixed(p, text + cite(refs))
        body_paragraphs.append(p)
        return p

    def table(headers, rows):
        if len(headers) > 4:
            # Wide matrices become labelled record cards, not tiny type or
            # vertical one-character columns. Every original value survives.
            rows = [[row[0], "\n".join(f"{header}：{value}" for header, value in zip(headers, row))]
                    for row in rows]
            headers = [headers[0], "全部字段明细"]
        t = doc.add_table(rows=1, cols=len(headers))
        t.style = "Table Grid"
        t.autofit = False
        widths = [Cm(3.2), Cm(12.4)] if len(headers) == 2 else [Cm(15.6 / len(headers))] * len(headers)
        for column, width in zip(t.columns, widths):
            column.width = width
        t.rows[0]._tr.get_or_add_trPr().append(OxmlElement("w:tblHeader"))
        for cell, text in zip(t.rows[0].cells, headers):
            _mixed(cell.paragraphs[0], text)
            set_ls(cell.paragraphs[0])
            cell.paragraphs[0].paragraph_format.keep_with_next = True
        for row in rows:
            cells = t.add_row().cells
            for cell, text, width in zip(cells, row, widths):
                cell.width = width
                for index, line in enumerate(str(text).split("\n")):
                    paragraph = cell.paragraphs[0] if index == 0 else cell.add_paragraph()
                    _mixed(paragraph, line)
                    set_ls(paragraph)
            trpr = cells[0]._tc.getparent().get_or_add_trPr()
            trpr.append(OxmlElement("w:cantSplit"))

    def image(tree, filename, caption):
        png = assets / filename
        render_equity_tree_png(tree, str(png), title=caption, prefer="matplotlib")
        insert_tree_image(doc, str(png), caption, wrap="inline")
        image_paragraphs.append(doc.paragraphs[-2])
        captions.append(doc.paragraphs[-1])

    title = doc.add_paragraph("项目研判：" + data["project_name"])
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.first_line_indent = Pt(0)
    current = data.get("source_mode") == "current_run"
    if data.get("test_only"):
        body("验收案例｜仅使用公开资料，不代表真实企业拟融资或投资承诺。" if data.get("case_materials") == "public_only" else "隔离测试｜虚构项目材料，不代表真实企业拟融资或经营主张。")
    body("研判日期：" + data["assessment_date"])
    limits = _verification_limits(data, entries, root)
    if limits:
        body("核验边界（不代表全面核验完成）：" + "；".join(limits))
    summary = data["summary"]
    body("建议：" + summary["recommendation"] + "；主体：" + summary["compliance"])
    body("业务真实性：" + summary["business"] + "；竞争力：" + summary["competition"])
    for index, reason in enumerate(summary["reasons"], 1):
        body(f"理由{index}：{reason}")
    for index, action in enumerate(summary["actions"], 1):
        body(f"行动{index}：{action}")
    body("本案例使用已保存的真实查询结果；来源轮次和保存时间见附录，人员风险核验边界见正文。" if current else "人员未实时核验；引用同日历史真实查询快照，不是本轮实时检索。")
    sections = {section["key"]: section for section in data["sections"]}
    for chapter, (key, heading) in enumerate(CHAPTERS.items(), 1):
        mk_h1(doc, f"{chapter}、{heading}")
        doc.paragraphs[-1].paragraph_format.page_break_before = True
        if key == "scope" and data.get("limitations"):
            body(data["limitations"])
        for paragraph in sections[key]["paragraphs"]:
            body(paragraph["text"], paragraph.get("evidence_ids", []))
        for item in sections[key].get("tables", []):
            table(item["headers"], item["rows"])
            if item.get("evidence_ids"):
                body("资料依据：", item["evidence_ids"])
        if key == "ownership":
            controller = data["controller"]
            tree = EquityNode(controller["name"], nature="controller", note=controller["note"])
            tree.add_child(EquityNode(data["anchor"]["name"], nature="target", ratio=controller["direct_ratio"],
                                      note="仅展示直接持股；未核验的间接路径不推算"))
            image(tree, "controller.png", "实际控制人与目标公司主干图")
            body("控制权资料：", controller["evidence_ids"])
            holders = data["shareholders"]
            table(["全量直接股东", "原始比例", "资料"],
                  [[h["name"], h["ratio"], cite(h["evidence_ids"])] for h in holders])
            for start in range(0, len(holders), 6):
                tree = EquityNode(data["anchor"]["name"], nature="target")
                for h in holders[start:start + 6]:
                    tree.add_child(EquityNode(h["name"], ratio=h["ratio"]))
                image(tree, f"shareholders-{start // 6 + 1}.png", f"全量直接股东分图{start // 6 + 1}")
        elif key == "claims":
            for claim in data["claims"]:
                body(f"{claim['id']}｜{claim['statement']}｜{claim['status']}：{claim['conclusion']}", claim["evidence_ids"])
        elif key == "competition":
            for competitor in data["competitors"]:
                body(competitor["name"] + "：" + competitor["finding"], competitor["evidence_ids"])
        elif key == "sources":
            for entry in entries:
                body(f"资料{numbers[entry['id']]}：{data['evidence_descriptions'][entry['id']]}；"
                     f"来源：{'已保存真实查询，查询轮次' + str(rounds[(entry['source_run'], entry.get('turn_id'))]) if current else '已保存真实查询快照'}；保存时间：{entry['result_saved_at_utc']}。"
                     + ("" if current else "非本轮实时成功。"))
            body("数据截止：" + data["assessment_date"] + "。人员未实时核验；未覆盖项目保持待核验。公开零记录不等于没有风险。")
            body("本报告为投前辅助研判，不替代法律、财务、技术或现场尽调。")
    # Mandatory common formatter, followed by narrowly scoped restoration:
    # headings keep its formatting; mixed runs and inline picture leading must
    # not be erased by body normalization.
    fmt_all(doc)
    for p in body_paragraphs:
        text = p.text
        for run in list(p.runs):
            p._p.remove(run._r)
        _mixed(p, text)
    for p in image_paragraphs:
        p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.SINGLE
        p.paragraph_format.line_spacing = 1
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.keep_with_next = True
    for p in captions:
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Pt(0)
        for run in p.runs:
            run.font.size, run.font.name = Pt(12), "宋体"
            run._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.first_line_indent = Pt(0)
    for run in title.runs:
        run.font.size, run.font.name = Pt(22), "方正公文小标宋"
        run._element.rPr.rFonts.set(qn("w:eastAsia"), "方正公文小标宋")
    doc.save(output)
    trace = {"evidence": entries, "personnel_live_verified": False,
             "source_mode": data.get("source_mode", "recorded_snapshot"), "model_analysis": data,
             "output_sha256": hashlib.sha256(output.read_bytes()).hexdigest()}
    Path(str(output) + ".trace.json").write_text(json.dumps(trace, ensure_ascii=False, indent=2), encoding="utf-8")
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--evidence-root", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    result = render_report(json.loads(Path(args.input).read_text(encoding="utf-8")), args.evidence_root, args.output)
    print(json.dumps({"output": str(result), "sha256": hashlib.sha256(result.read_bytes()).hexdigest()}, ensure_ascii=False))
