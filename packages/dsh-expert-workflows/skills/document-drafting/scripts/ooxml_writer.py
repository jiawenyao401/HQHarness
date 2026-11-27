from __future__ import annotations

import io
import os
import re
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from template_contract import inspect_docx


W_URI = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_URI = "http://www.w3.org/XML/1998/namespace"
MC_URI = "http://schemas.openxmlformats.org/markup-compatibility/2006"
W = f"{{{W_URI}}}"
XML = f"{{{XML_URI}}}"
MC = f"{{{MC_URI}}}"
FINANCIAL_HEADER_RE = re.compile(r"^(?P<year>\d{4})年(?:/[^/]+)?$")
CUSTOMER_HEADER_RE = re.compile(
    r"^(?P<year>\d{4})年销售金额(?:（[^）]+）)?$"
)
FINANCING_HEADERS = [
    "时  间",
    "轮  次",
    "投  资  人",
    "投前估值/投资金额",
    "特殊条款",
]


def _collect_namespaces(xml_bytes):
    result = {}
    for _, item in ET.iterparse(io.BytesIO(xml_bytes), events=("start-ns",)):
        prefix, uri = item
        result[prefix or ""] = uri
    return result


def _serialize_document(root, original_namespaces):
    for prefix, uri in original_namespaces.items():
        if prefix not in {"xml", "xmlns"}:
            try:
                ET.register_namespace(prefix, uri)
            except ValueError:
                pass
    data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    declaration_end = data.find(b"?>")
    root_start = data.find(b"<", declaration_end + 2)
    root_end = data.find(b">", root_start)
    root_tag = data[root_start:root_end]
    for prefix in root.attrib.get(MC + "Ignorable", "").split():
        marker = f"xmlns:{prefix}=".encode("ascii")
        if marker in root_tag:
            continue
        uri = original_namespaces.get(prefix)
        if not uri:
            raise ValueError(f"无法恢复 Word 命名空间前缀：{prefix}")
        declaration = f' xmlns:{prefix}="{uri}"'.encode("utf-8")
        data = data[:root_end] + declaration + data[root_end:]
        root_end += len(declaration)
        root_tag += declaration
    parsed_namespaces = _collect_namespaces(data)
    missing = [
        prefix
        for prefix in root.attrib.get(MC + "Ignorable", "").split()
        if prefix not in parsed_namespaces
    ]
    if missing:
        raise ValueError("Word 命名空间声明缺失：" + "、".join(missing))
    ET.fromstring(data)
    return data


def _paragraph_text(paragraph):
    return "".join(node.text or "" for node in paragraph.iter(W + "t"))


def _replace_token(paragraph, token, value):
    if not token:
        raise ValueError("占位符不能为空")
    replacement = "" if value is None else str(value)
    if token in replacement:
        raise ValueError("替换内容不能包含正在替换的占位符")
    replacements = 0
    occurrences = _paragraph_text(paragraph).count(token)
    for _ in range(occurrences):
        nodes = list(paragraph.iter(W + "t"))
        texts = [node.text or "" for node in nodes]
        full = "".join(texts)
        start = full.find(token)
        if start < 0:
            return replacements
        end = start + len(token)
        offsets = []
        cursor = 0
        for text in texts:
            offsets.append((cursor, cursor + len(text)))
            cursor += len(text)
        first_index = next(
            (index for index, (left, right) in enumerate(offsets) if left <= start < right),
            None,
        )
        last_index = next(
            (index for index, (left, right) in enumerate(offsets) if left < end <= right),
            None,
        )
        if first_index is None or last_index is None:
            raise ValueError(f"无法跨 Word run 定位占位符：{token}")
        first_start = offsets[first_index][0]
        last_start = offsets[last_index][0]
        prefix = texts[first_index][: start - first_start]
        suffix = texts[last_index][end - last_start :]
        nodes[first_index].text = prefix + ("" if value is None else str(value)) + suffix
        if nodes[first_index].text[:1].isspace() or nodes[first_index].text[
            -1:
        ].isspace():
            nodes[first_index].set(XML + "space", "preserve")
        for index in range(first_index + 1, last_index + 1):
            nodes[index].text = ""
        replacements += 1
    return replacements


def _replace_values(root, values):
    replacements = 0
    for paragraph in root.iter(W + "p"):
        if "{{" not in _paragraph_text(paragraph):
            continue
        for token, value in values.items():
            if token in _paragraph_text(paragraph):
                replacements += _replace_token(paragraph, token, value)
    return replacements


def _expand_control_characters(root):
    for run in root.iter(W + "r"):
        children = list(run)
        for node in children:
            if node.tag != W + "t" or not node.text:
                continue
            text = node.text.replace("\r\n", "\n").replace("\r", "\n")
            if "\n" not in text and "\t" not in text:
                continue
            index = list(run).index(node)
            run.remove(node)
            parts = re.split(r"(\n|\t)", text)
            for part in parts:
                if part == "\n":
                    created = ET.Element(W + "br")
                elif part == "\t":
                    created = ET.Element(W + "tab")
                else:
                    created = ET.Element(W + "t")
                    created.text = part
                    if part[:1].isspace() or part[-1:].isspace():
                        created.set(XML + "space", "preserve")
                run.insert(index, created)
                index += 1


def _cell_text(cell):
    return "".join(node.text or "" for node in cell.iter(W + "t")).strip()


def _set_cell_text(cell, value):
    nodes = list(cell.iter(W + "t"))
    if not nodes:
        paragraph = cell.find(W + "p")
        if paragraph is None:
            paragraph = ET.SubElement(cell, W + "p")
        run = ET.SubElement(paragraph, W + "r")
        nodes = [ET.SubElement(run, W + "t")]
    nodes[0].text = "" if value is None else str(value)
    if nodes[0].text[:1].isspace() or nodes[0].text[-1:].isspace():
        nodes[0].set(XML + "space", "preserve")
    for node in nodes[1:]:
        node.text = ""


def _update_financial_headers(root, periods, amount_unit):
    changed = 0
    year_map = periods["financial_slot_map"]
    for cell in root.iter(W + "tc"):
        text = _cell_text(cell)
        match = FINANCIAL_HEADER_RE.fullmatch(text)
        if not match:
            continue
        source_year = int(match.group("year"))
        if source_year not in year_map:
            continue
        suffix = f"/{amount_unit}" if "/" in text else ""
        _set_cell_text(cell, f"{year_map[source_year]}年{suffix}")
        changed += 1
    return changed


def _fill_financing_table(root, financing_rounds, manage):
    if not manage:
        return 0
    for table in root.iter(W + "tbl"):
        rows = table.findall(W + "tr")
        if not rows:
            continue
        header_cells = rows[0].findall(W + "tc")
        if [_cell_text(cell) for cell in header_cells[:5]] != FINANCING_HEADERS:
            continue
        capacity = len(rows) - 1
        if len(financing_rounds) > capacity:
            raise ValueError(f"融资轮次最多可填 {capacity} 条")
        for row in rows[1:]:
            for cell in row.findall(W + "tc"):
                _set_cell_text(cell, "")
        for row, data in zip(rows[1:], financing_rounds):
            cells = row.findall(W + "tc")
            for cell, key in zip(
                cells, ("time", "round", "investor", "valuation", "terms")
            ):
                _set_cell_text(cell, data.get(key, ""))
        return len(financing_rounds)
    raise ValueError("真实 DOCX 中未找到融资历史表")


def _fill_customer_table(root, yearly_customers, periods, amount_unit, manage):
    if not manage:
        return 0
    found = 0
    year_map = periods["customer_slot_map"]
    for table in root.iter(W + "tbl"):
        rows = table.findall(W + "tr")
        row_index = 0
        while row_index < len(rows):
            cells = rows[row_index].findall(W + "tc")
            if len(cells) < 3:
                row_index += 1
                continue
            match = CUSTOMER_HEADER_RE.fullmatch(_cell_text(cells[2]))
            if not match:
                row_index += 1
                continue
            source_year = int(match.group("year"))
            if source_year not in year_map:
                row_index += 1
                continue
            target_year = year_map[source_year]
            config = yearly_customers.get(str(target_year)) or yearly_customers.get(
                target_year, {}
            )
            customers = config.get("customers", [])
            if len(customers) > 10:
                raise ValueError(f"{target_year}年客户最多可填 10 条")
            _set_cell_text(
                cells[2], f"{target_year}年销售金额（{amount_unit}）"
            )
            data_start = row_index + 2
            if data_start + 11 >= len(rows):
                raise ValueError("真实 DOCX 客户表行数不足")
            for offset in range(10):
                for cell in rows[data_start + offset].findall(W + "tc"):
                    _set_cell_text(cell, "")
            for offset, customer in enumerate(customers):
                data_cells = rows[data_start + offset].findall(W + "tc")
                _set_cell_text(data_cells[0], customer.get("company", ""))
                _set_cell_text(data_cells[1], customer.get("product", ""))
                _set_cell_text(data_cells[2], customer.get("amount", ""))
            total_cells = rows[data_start + 10].findall(W + "tc")
            annual_cells = rows[data_start + 11].findall(W + "tc")
            _set_cell_text(total_cells[2], config.get("top10_total", ""))
            _set_cell_text(annual_cells[0], f"{target_year} 年合并收入合计")
            _set_cell_text(annual_cells[2], config.get("annual_total", ""))
            found += 1
            row_index = data_start + 12
    if found != len(year_map):
        raise ValueError(
            f"真实 DOCX 应包含 {len(year_map)} 个客户年度区块，实际找到 {found} 个"
        )
    return found


def _property_snapshot(root):
    tags = [W + "rPr", W + "pPr", W + "tblPr", W + "trPr", W + "tcPr"]
    return {
        tag: [ET.tostring(node, encoding="utf-8") for node in root.iter(tag)]
        for tag in tags
    }


def _validate_output(path, allow_residual):
    with zipfile.ZipFile(path, "r") as archive:
        bad_member = archive.testzip()
        if bad_member:
            raise ValueError(f"DOCX ZIP 部件损坏：{bad_member}")
        xml_bytes = archive.read("word/document.xml")
        root = ET.fromstring(xml_bytes)
        namespaces = _collect_namespaces(xml_bytes)
        missing = [
            prefix
            for prefix in root.attrib.get(MC + "Ignorable", "").split()
            if prefix not in namespaces
        ]
        if missing:
            raise ValueError("DOCX 命名空间不完整：" + "、".join(missing))
    inspection = inspect_docx(path)
    if inspection["tokens"] and not allow_residual:
        raise ValueError(
            f"正式成稿仍残留 {len(inspection['tokens'])} 个唯一占位符："
            + "、".join(inspection["tokens"])
        )
    return inspection


def render_docx(
    source_path,
    output_path,
    values,
    periods,
    tables,
    amount_unit,
    manage_financing=False,
    manage_customers=False,
    allow_residual=True,
):
    source_path = Path(source_path)
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=".draft-", suffix=".docx", dir=output_path.parent
    )
    os.close(descriptor)
    temporary_path = Path(temporary_name)
    try:
        with zipfile.ZipFile(source_path, "r") as source:
            infos = source.infolist()
            blobs = {info.filename: source.read(info.filename) for info in infos}
        original_xml = blobs["word/document.xml"]
        namespaces = _collect_namespaces(original_xml)
        root = ET.fromstring(original_xml)
        before_properties = _property_snapshot(root)
        replacements = _replace_values(root, values)
        financial_headers = _update_financial_headers(root, periods, amount_unit)
        financing_rows = _fill_financing_table(
            root, tables.get("financing_rounds", []), manage_financing
        )
        customer_sections = _fill_customer_table(
            root,
            tables.get("yearly_customers", {}),
            periods,
            amount_unit,
            manage_customers,
        )
        _expand_control_characters(root)
        after_properties = _property_snapshot(root)
        if before_properties != after_properties:
            raise ValueError("DOCX 格式属性节点发生意外变化")
        blobs["word/document.xml"] = _serialize_document(root, namespaces)
        with zipfile.ZipFile(temporary_path, "w") as target:
            for info in infos:
                target.writestr(info, blobs[info.filename])
        inspection = _validate_output(temporary_path, allow_residual)
        os.replace(temporary_path, output_path)
        return {
            "output_path": output_path,
            "replacements": replacements,
            "financial_headers": financial_headers,
            "financing_rows": financing_rows,
            "customer_sections": customer_sections,
            "residual_tokens": inspection["tokens"],
        }
    finally:
        if temporary_path.exists():
            temporary_path.unlink()
