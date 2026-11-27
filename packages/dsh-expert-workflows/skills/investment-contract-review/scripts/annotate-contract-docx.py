#!/usr/bin/env python3
"""Add sentence- or phrase-level Word comments to a DOCX from a strict manifest."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from collections import OrderedDict
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import quoteattr


W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
COMMENTS_REL = f"{R_NS}/comments"
COMMENTS_TYPE = (
    "application/vnd.openxmlformats-officedocument."
    "wordprocessingml.comments+xml"
)
COMMENTS_PART = "word/comments.xml"
DOCUMENT_PART = "word/document.xml"
DOCUMENT_RELS_PART = "word/_rels/document.xml.rels"
CONTENT_TYPES_PART = "[Content_Types].xml"

W = f"{{{W_NS}}}"
REL = f"{{{PKG_REL_NS}}}"
CT = f"{{{CT_NS}}}"

ROOT_NAMESPACES: dict[ET.Element, list[tuple[str, str]]] = {}

SEVERITIES = {"高风险", "中风险", "低风险", "需人工复核"}
ID_PATTERN = re.compile(r"R-[0-9]{3,}")


class AnnotationError(ValueError):
    """Raised when the manifest or DOCX cannot be annotated safely."""


class WorkflowError(AnnotationError):
    """Raised after a terminal file failure has been converted to a JSON action."""

    def __init__(self, payload: dict[str, object]):
        self.payload = payload
        super().__init__(str(payload.get("reason", "批注生成失败")))


@dataclass(frozen=True)
class Annotation:
    risk_id: str
    severity: str
    clause: str
    source_line: int
    target_occurrence: int
    target: str
    comment: str


@dataclass(frozen=True)
class LocatedAnnotation:
    annotation: Annotation
    paragraph: ET.Element
    start: int
    end: int


@dataclass(frozen=True)
class CharacterPosition:
    node: ET.Element
    offset: int
    run: ET.Element


@dataclass(frozen=True)
class ReadFileLine:
    number: int
    paragraph: ET.Element
    segment: int
    text: str


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="向 DOCX 原文添加 Word 批注")
    parser.add_argument("input", type=Path, help="源 DOCX")
    parser.add_argument("--manifest", type=Path, help="批注清单")
    parser.add_argument(
        "--batch-id",
        help="审查批次 ID（YYYYMMDD-HHMMSS）；据此在源文件目录生成规范文件名",
    )
    parser.add_argument("--author", default="AI合同审查", help="批注作者")
    parser.add_argument(
        "--preflight",
        action="store_true",
        help="预检清单中的定位和批注范围，不写 DOCX；每份源文件最多执行两次",
    )
    parser.add_argument(
        "--cleanup-temporary",
        action="store_true",
        help="删除该源文件在当前批次目录中登记的清单和预检状态",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="只校验 input 是否包含真实 Word 批注，不写文件",
    )
    parser.add_argument(
        "--source",
        type=Path,
        help="与批注版对比正文的源 DOCX（仅配合 --verify-only）",
    )
    parser.add_argument(
        "--delete-manifest",
        action="store_true",
        help="成功后删除临时批注清单",
    )
    return parser.parse_args()


def normalize_text(value: str) -> str:
    normalized, _ = normalize_with_mapping(value)
    return normalized


def normalize_with_mapping(value: str) -> tuple[str, list[int]]:
    characters: list[str] = []
    mapping: list[int] = []
    quote_map = str.maketrans({"“": '"', "”": '"', "‘": "'", "’": "'"})
    for source_index, source_character in enumerate(value):
        for character in unicodedata.normalize("NFKC", source_character).translate(quote_map):
            if character.isspace() or character == "\u3000":
                continue
            characters.append(character)
            mapping.append(source_index)
    return "".join(characters), mapping


def find_occurrences(haystack: str, needle: str) -> list[int]:
    starts: list[int] = []
    cursor = 0
    while needle and cursor <= len(haystack) - len(needle):
        found = haystack.find(needle, cursor)
        if found < 0:
            break
        starts.append(found)
        cursor = found + 1
    return starts


def read_manifest_report(
    path: Path,
) -> tuple[list[Annotation], dict[str, str], int]:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise AnnotationError(f"无法读取批注清单：{exc}") from exc

    blocks = re.findall(
        r"(?ms)^@@ANNOTATION\s*$\n(.*?)^@@END\s*$",
        text,
    )
    residue = re.sub(
        r"(?ms)^@@ANNOTATION\s*$\n.*?^@@END\s*$",
        "",
        text,
    )
    annotations: list[Annotation] = []
    rejected: dict[str, str] = {}
    seen_ids: set[str] = set()

    def reject(key: str, message: str) -> None:
        if key in rejected:
            rejected[key] = f"{rejected[key]}；{message}"
        else:
            rejected[key] = message

    if residue.strip():
        reject("MANIFEST", "批注清单含有区块外文本或不完整区块")
    if not blocks:
        reject("MANIFEST", "批注清单中没有 @@ANNOTATION 区块")

    for index, block in enumerate(blocks, start=1):
        id_hint_match = re.search(r"(?m)^ID:[ \t]*(.*?)\s*$", block)
        id_hint = id_hint_match.group(1).strip() if id_hint_match else ""
        rejection_key = (
            id_hint
            if ID_PATTERN.fullmatch(id_hint) and id_hint not in rejected
            else f"BLOCK-{index:03d}"
        )
        match = re.fullmatch(
            r"(?ms)"
            r"ID:[ \t]*(.*?)\s*\n"
            r"SEVERITY:[ \t]*(.*?)\s*\n"
            r"CLAUSE:[ \t]*(.*?)\s*\n"
            r"SOURCE_LINE:[ \t]*([0-9]+)\s*\n"
            r"TARGET_OCCURRENCE:[ \t]*([0-9]+)\s*\n"
            r"@@TARGET\s*\n(.*?)\n"
            r"@@COMMENT\s*\n(.*)",
            block.strip(),
        )
        if not match:
            reject(rejection_key, f"第{index}个批注区块不符合固定字段顺序")
            continue

        (
            risk_id,
            severity,
            clause,
            source_line_raw,
            target_occurrence_raw,
            target,
            comment,
        ) = (item.strip() for item in match.groups())
        errors: list[str] = []
        if not ID_PATTERN.fullmatch(risk_id):
            errors.append(f"ID 无效：{risk_id}")
        elif risk_id in seen_ids:
            errors.append(f"风险编号重复：{risk_id}")
        else:
            seen_ids.add(risk_id)
            expected_id = f"R-{index:03d}"
            if risk_id != expected_id:
                errors.append(f"ID 应按区块顺序连续编号为 {expected_id}")
        if severity not in SEVERITIES:
            errors.append(f"风险等级无效：{severity}")
        if not clause:
            errors.append("缺少条款号")

        source_line = int(source_line_raw)
        if source_line < 1:
            errors.append("SOURCE_LINE 必须从1开始")
        target_occurrence = int(target_occurrence_raw)
        if target_occurrence < 1:
            errors.append("TARGET_OCCURRENCE 必须从1开始")
        target_length = len(normalize_text(target))
        if target_length < 4 or target_length > 120:
            errors.append(f"TARGET 规范化后应为4至120字，当前{target_length}字")
        if len(comment) > 800:
            errors.append(f"批注正文超过800字符，当前{len(comment)}字符")
        for label in ("问题：", "依据：", "建议："):
            count = comment.count(label)
            if count == 0:
                errors.append(f"批注正文缺少“{label}”")
            elif count > 1:
                errors.append(f"批注正文中的“{label}”重复出现")
        comment_match = re.fullmatch(
            r"(?s)问题：\s*(.*?)\s*\n依据：\s*(.*?)\s*\n建议：\s*(.*?)\s*",
            comment,
        )
        if comment_match is None:
            errors.append("批注正文必须按问题、依据、建议的固定顺序各写一段")
        elif any(not item.strip() for item in comment_match.groups()):
            errors.append("问题、依据和建议均不得为空")

        rejection_key = (
            risk_id
            if ID_PATTERN.fullmatch(risk_id) and risk_id not in rejected
            else f"BLOCK-{index:03d}"
        )
        if errors:
            reject(rejection_key, "；".join(dict.fromkeys(errors)))
            continue
        annotations.append(
            Annotation(
                risk_id=risk_id,
                severity=severity,
                clause=clause,
                source_line=source_line,
                target_occurrence=target_occurrence,
                target=target,
                comment=comment,
            )
        )
    if len(blocks) > 15:
        reject("MANIFEST", f"每份合同最多允许15个批注区块，当前{len(blocks)}个")
        annotations = []
    return annotations, rejected, len(blocks)


def parse_xml(data: bytes, part_name: str) -> ET.Element:
    namespaces: list[tuple[str, str]] = []
    try:
        for _, namespace in ET.iterparse(io.BytesIO(data), events=("start-ns",)):
            if namespace not in namespaces:
                namespaces.append(namespace)
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise AnnotationError(f"{part_name} XML 无法解析：{exc}") from exc
    for prefix, uri in namespaces:
        try:
            ET.register_namespace(prefix, uri)
        except ValueError:
            continue
    ROOT_NAMESPACES[root] = namespaces
    return root


def serialize_xml(root: ET.Element) -> bytes:
    body = ET.tostring(root, encoding="UTF-8", xml_declaration=False)
    tag_end = body.find(b">")
    if tag_end < 0:
        raise AnnotationError("XML 根元素无法序列化")
    root_tag = body[:tag_end]
    missing: list[bytes] = []
    for prefix, uri in ROOT_NAMESPACES.get(root, []):
        attribute = "xmlns" if not prefix else f"xmlns:{prefix}"
        token = f" {attribute}=".encode("utf-8")
        if token not in root_tag:
            missing.append(f" {attribute}={quoteattr(uri)}".encode("utf-8"))
    if missing:
        body = body[:tag_end] + b"".join(missing) + body[tag_end:]
    return b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + body


def visible_inline_nodes(
    element: ET.Element,
    current_run: ET.Element | None = None,
    deleted: bool = False,
):
    if element.tag == f"{W}r":
        current_run = element
    for child in list(element):
        child_deleted = deleted or child.tag == f"{W}del"
        child_run = child if child.tag == f"{W}r" else current_run
        if (
            not child_deleted
            and child.tag in {f"{W}t", f"{W}tab", f"{W}br", f"{W}cr"}
        ):
            yield child, child_run
        yield from visible_inline_nodes(child, child_run, child_deleted)


def parent_map(root: ET.Element) -> dict[ET.Element, ET.Element]:
    return {child: parent for parent in root.iter() for child in list(parent)}


def paragraph_text(paragraph: ET.Element) -> str:
    pieces: list[str] = []
    for node, run in visible_inline_nodes(paragraph):
        # w:pPr/w:tabs/w:tab is formatting metadata, not visible document text.
        # Keep paragraph_text aligned with paragraph_character_positions, which
        # intentionally includes only inline nodes that belong to a text run.
        if run is None:
            continue
        if node.tag == f"{W}t":
            pieces.append(node.text or "")
        elif node.tag == f"{W}tab":
            pieces.append("\t")
        else:
            pieces.append("\n")
    return "".join(pieces)


def paragraph_character_positions(paragraph: ET.Element) -> list[CharacterPosition]:
    positions: list[CharacterPosition] = []
    for node, run in visible_inline_nodes(paragraph):
        if run is None:
            continue
        if node.tag == f"{W}t":
            for offset, _ in enumerate(node.text or ""):
                positions.append(CharacterPosition(node=node, offset=offset, run=run))
        else:
            positions.append(CharacterPosition(node=node, offset=0, run=run))
    return positions


def read_file_lines(document_root: ET.Element) -> list[ReadFileLine]:
    """Reproduce Hermes read_file's DOCX line numbering for document.xml."""
    records: list[ReadFileLine] = []
    for paragraph in document_root.iter(f"{W}p"):
        pieces: list[str] = []
        for node in paragraph.iter():
            if node.tag == f"{W}t":
                pieces.append(node.text or "")
            elif node.tag == f"{W}tab":
                pieces.append("\t")
            elif node.tag in {f"{W}br", f"{W}cr"}:
                pieces.append("\n")
        for segment, text in enumerate("".join(pieces).split("\n")):
            records.append(
                ReadFileLine(
                    number=len(records) + 1,
                    paragraph=paragraph,
                    segment=segment,
                    text=text,
                )
            )

    while records and not records[-1].text:
        records.pop()
    return records


def visible_segment(
    paragraph: ET.Element,
    segment: int,
) -> tuple[str, int] | None:
    value = paragraph_text(paragraph)
    segments = value.split("\n")
    if segment >= len(segments):
        return None
    start = sum(len(item) + 1 for item in segments[:segment])
    return segments[segment], start


def candidate_source_lines(
    records: list[ReadFileLine],
    target: str,
) -> list[int]:
    candidates: list[int] = []
    for record in records:
        visible = visible_segment(record.paragraph, record.segment)
        if visible is None:
            continue
        segment_text, _ = visible
        if find_occurrences(normalize_text(segment_text), target):
            candidates.append(record.number)
    return candidates


def validate_range_boundaries(
    paragraph: ET.Element,
    start: int,
    end: int,
    risk_id: str,
) -> None:
    positions = paragraph_character_positions(paragraph)
    parents = parent_map(paragraph)
    if start < 0 or end <= start or end > len(positions):
        raise AnnotationError(f"{risk_id}: TARGET 的字符范围无效")
    for label, position in (("起点", positions[start]), ("终点", positions[end - 1])):
        if (
            position.node.tag != f"{W}t"
            or parents.get(position.node) is not position.run
            or parents.get(position.run) is not paragraph
        ):
            raise AnnotationError(
                f"{risk_id}: TARGET {label}位于超链接、域代码或嵌套结构中，"
                "请改选同句内普通文本作为 TARGET"
            )


def locate_annotations(
    document_root: ET.Element,
    annotations: list[Annotation],
) -> OrderedDict[ET.Element, list[LocatedAnnotation]]:
    records = read_file_lines(document_root)
    grouped: OrderedDict[ET.Element, list[LocatedAnnotation]] = OrderedDict()
    errors: list[str] = []

    for annotation in annotations:
        if annotation.source_line > len(records):
            errors.append(
                f"{annotation.risk_id}: source-line-out-of-range（SOURCE_LINE="
                f"{annotation.source_line}，全文共{len(records)}行）"
            )
            continue
        record = records[annotation.source_line - 1]
        visible = visible_segment(record.paragraph, record.segment)
        target = normalize_text(annotation.target)
        if visible is None:
            errors.append(
                f"{annotation.risk_id}: source-line-not-visible（SOURCE_LINE="
                f"{annotation.source_line} 对应修订标记中的非可见内容，请改选当前正文）"
            )
            continue
        segment_text, segment_start = visible
        normalized_segment, mapping = normalize_with_mapping(segment_text)
        target_matches = find_occurrences(normalized_segment, target)
        if not target_matches:
            candidates = candidate_source_lines(records, target)
            candidate_text = ",".join(str(item) for item in candidates[:8]) or "无"
            errors.append(
                f"{annotation.risk_id}: target-not-at-source-line（SOURCE_LINE="
                f"{annotation.source_line} 未找到 TARGET；候选行={candidate_text}）"
            )
            continue
        if annotation.target_occurrence > len(target_matches):
            errors.append(
                f"{annotation.risk_id}: target-occurrence-out-of-range（TARGET 在"
                f"SOURCE_LINE={annotation.source_line} 中出现{len(target_matches)}次，"
                f"TARGET_OCCURRENCE={annotation.target_occurrence} 无对应位置）"
            )
            continue
        normalized_start = target_matches[annotation.target_occurrence - 1]
        normalized_end = normalized_start + len(target)
        start = segment_start + mapping[normalized_start]
        end = segment_start + mapping[normalized_end - 1] + 1
        try:
            validate_range_boundaries(record.paragraph, start, end, annotation.risk_id)
        except AnnotationError as exc:
            errors.append(str(exc))
            continue
        grouped.setdefault(record.paragraph, []).append(
            LocatedAnnotation(
                annotation=annotation,
                paragraph=record.paragraph,
                start=start,
                end=end,
            )
        )

    if errors:
        raise AnnotationError("批注定位失败：\n" + "\n".join(errors))
    return grouped


def ensure_comments_root(parts: dict[str, bytes]) -> ET.Element:
    if COMMENTS_PART in parts:
        return parse_xml(parts[COMMENTS_PART], COMMENTS_PART)
    root = ET.Element(f"{W}comments")
    ROOT_NAMESPACES[root] = [("w", W_NS)]
    ET.register_namespace("w", W_NS)
    return root


def next_comment_id(
    document_root: ET.Element,
    comments_root: ET.Element,
) -> int:
    ids: list[int] = []
    for root in (document_root, comments_root):
        for element in root.iter():
            value = element.get(f"{W}id")
            if value is None:
                continue
            try:
                ids.append(int(value))
            except (TypeError, ValueError):
                continue
    return max(ids, default=-1) + 1


def format_comment(annotations: list[Annotation]) -> str:
    blocks = []
    for annotation in annotations:
        heading = f"【{annotation.severity}｜{annotation.risk_id}｜{annotation.clause}】"
        blocks.append(f"{heading}\n{annotation.comment}")
    return "\n\n".join(blocks)


def append_comment(
    comments_root: ET.Element,
    comment_id: int,
    author: str,
    body: str,
) -> None:
    comment = ET.SubElement(
        comments_root,
        f"{W}comment",
        {
            f"{W}id": str(comment_id),
            f"{W}author": author,
            f"{W}date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        },
    )
    for line in body.splitlines() or [""]:
        paragraph = ET.SubElement(comment, f"{W}p")
        run = ET.SubElement(paragraph, f"{W}r")
        text = ET.SubElement(run, f"{W}t")
        if line.startswith(" ") or line.endswith(" "):
            text.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
        text.text = line


def clone_text_node(node: ET.Element, value: str) -> ET.Element:
    clone = deepcopy(node)
    clone.text = value
    space_attribute = "{http://www.w3.org/XML/1998/namespace}space"
    if value.startswith(" ") or value.endswith(" "):
        clone.set(space_attribute, "preserve")
    return clone


def split_run_at_text_offset(
    parent: ET.Element,
    run: ET.Element,
    text_node: ET.Element,
    offset: int,
) -> tuple[ET.Element | None, ET.Element | None]:
    if text_node not in list(run):
        raise AnnotationError("TARGET 边界不在普通文本 run 中")
    value = text_node.text or ""
    if offset < 0 or offset > len(value):
        raise AnnotationError("TARGET 的 run 切分位置无效")
    if run not in list(parent):
        raise AnnotationError("TARGET 所在 run 不是段落的直接子节点")

    left = ET.Element(run.tag, attrib=dict(run.attrib))
    right = ET.Element(run.tag, attrib=dict(run.attrib))
    target_seen = False
    for child in run:
        if child.tag == f"{W}rPr":
            left.append(deepcopy(child))
            right.append(deepcopy(child))
            continue
        if child is text_node:
            target_seen = True
            if value[:offset]:
                left.append(clone_text_node(child, value[:offset]))
            if value[offset:]:
                right.append(clone_text_node(child, value[offset:]))
        elif target_seen:
            right.append(deepcopy(child))
        else:
            left.append(deepcopy(child))
    if not target_seen:
        raise AnnotationError("未找到 TARGET 边界文本节点")

    def has_content(candidate: ET.Element) -> bool:
        return any(child.tag != f"{W}rPr" for child in candidate)

    left_run = left if has_content(left) else None
    right_run = right if has_content(right) else None
    insert_at = list(parent).index(run)
    parent.remove(run)
    if left_run is not None:
        parent.insert(insert_at, left_run)
        insert_at += 1
    if right_run is not None:
        parent.insert(insert_at, right_run)
    return left_run, right_run


def comment_reference_run(comment_id: int) -> ET.Element:
    reference_run = ET.Element(f"{W}r")
    run_properties = ET.SubElement(reference_run, f"{W}rPr")
    run_style = ET.SubElement(run_properties, f"{W}rStyle")
    run_style.set(f"{W}val", "CommentReference")
    reference = ET.SubElement(reference_run, f"{W}commentReference")
    reference.set(f"{W}id", str(comment_id))
    return reference_run


def anchor_comment_range(
    paragraph: ET.Element,
    comment_id: int,
    start: int,
    end: int,
) -> None:
    positions = paragraph_character_positions(paragraph)
    if end > len(positions):
        raise AnnotationError("TARGET 范围在写入前发生变化")

    end_position = positions[end - 1]
    end_text = end_position.node.text or ""
    if end_position.offset + 1 < len(end_text):
        split_run_at_text_offset(
            paragraph,
            end_position.run,
            end_position.node,
            end_position.offset + 1,
        )

    positions = paragraph_character_positions(paragraph)
    start_position = positions[start]
    if start_position.offset > 0:
        _, selected_start = split_run_at_text_offset(
            paragraph,
            start_position.run,
            start_position.node,
            start_position.offset,
        )
        if selected_start is None:
            raise AnnotationError("无法切分 TARGET 起点")

    positions = paragraph_character_positions(paragraph)
    start_run = positions[start].run
    end_run = positions[end - 1].run
    if start_run not in list(paragraph) or end_run not in list(paragraph):
        raise AnnotationError("TARGET 范围无法作为 Word 批注锚定")

    range_start = ET.Element(f"{W}commentRangeStart")
    range_start.set(f"{W}id", str(comment_id))
    range_end = ET.Element(f"{W}commentRangeEnd")
    range_end.set(f"{W}id", str(comment_id))

    paragraph.insert(list(paragraph).index(start_run), range_start)
    end_index = list(paragraph).index(end_run)
    paragraph.insert(end_index + 1, range_end)
    paragraph.insert(end_index + 2, comment_reference_run(comment_id))


def group_comment_ranges(
    located: list[LocatedAnnotation],
) -> list[tuple[int, int, list[Annotation]]]:
    ranges: list[tuple[int, int, list[Annotation]]] = []
    for item in sorted(located, key=lambda value: (value.start, value.end)):
        if ranges and item.start < ranges[-1][1]:
            previous_start, previous_end, previous_annotations = ranges[-1]
            ranges[-1] = (
                previous_start,
                max(previous_end, item.end),
                previous_annotations + [item.annotation],
            )
        elif ranges and item.start == ranges[-1][0] and item.end == ranges[-1][1]:
            ranges[-1][2].append(item.annotation)
        else:
            ranges.append((item.start, item.end, [item.annotation]))
    return ranges


def ensure_comments_relationship(parts: dict[str, bytes]) -> None:
    if DOCUMENT_RELS_PART in parts:
        root = parse_xml(parts[DOCUMENT_RELS_PART], DOCUMENT_RELS_PART)
    else:
        root = ET.Element(f"{REL}Relationships")
        ROOT_NAMESPACES[root] = [("", PKG_REL_NS)]
        ET.register_namespace("", PKG_REL_NS)

    relationships = root.findall(f"{REL}Relationship")
    for relationship in relationships:
        if relationship.get("Type") == COMMENTS_REL:
            relationship.set("Target", "comments.xml")
            parts[DOCUMENT_RELS_PART] = serialize_xml(root)
            return

    used_ids = {relationship.get("Id", "") for relationship in relationships}
    counter = 1
    while f"rId{counter}" in used_ids:
        counter += 1
    ET.SubElement(
        root,
        f"{REL}Relationship",
        {"Id": f"rId{counter}", "Type": COMMENTS_REL, "Target": "comments.xml"},
    )
    parts[DOCUMENT_RELS_PART] = serialize_xml(root)


def ensure_comments_content_type(parts: dict[str, bytes]) -> None:
    root = parse_xml(parts[CONTENT_TYPES_PART], CONTENT_TYPES_PART)
    for override in root.findall(f"{CT}Override"):
        if override.get("PartName") == "/word/comments.xml":
            override.set("ContentType", COMMENTS_TYPE)
            parts[CONTENT_TYPES_PART] = serialize_xml(root)
            return
    ET.SubElement(
        root,
        f"{CT}Override",
        {"PartName": "/word/comments.xml", "ContentType": COMMENTS_TYPE},
    )
    parts[CONTENT_TYPES_PART] = serialize_xml(root)


def load_docx(path: Path) -> tuple[list[zipfile.ZipInfo], dict[str, bytes]]:
    if not path.is_file():
        raise AnnotationError(f"源文件不存在：{path}")
    if path.suffix.lower() != ".docx":
        raise AnnotationError("源文件必须是 .docx")
    try:
        with zipfile.ZipFile(path, "r") as archive:
            if archive.testzip() is not None:
                raise AnnotationError("源 DOCX 压缩包校验失败")
            infos = archive.infolist()
            parts = {info.filename: archive.read(info.filename) for info in infos}
    except zipfile.BadZipFile as exc:
        raise AnnotationError("源文件不是有效的 DOCX 压缩包") from exc

    for required in (DOCUMENT_PART, CONTENT_TYPES_PART):
        if required not in parts:
            raise AnnotationError(f"源 DOCX 缺少必要部件：{required}")
    return infos, parts


def range_text(
    paragraph: ET.Element,
    range_start: ET.Element,
    range_end: ET.Element,
) -> str:
    pieces: list[str] = []
    children = list(paragraph)
    try:
        start_index = children.index(range_start)
        end_index = children.index(range_end)
    except ValueError as exc:
        raise AnnotationError("输出 DOCX 的批注范围锚点不在同一段落") from exc
    if end_index <= start_index:
        raise AnnotationError("输出 DOCX 的批注范围未闭合")
    for child in children[start_index + 1 : end_index]:
        pieces.append(paragraph_text(child))
    return "".join(pieces)


def attribute_values(root: ET.Element, tag: str, attribute: str) -> list[str]:
    return [
        value
        for element in root.iter(tag)
        if (value := element.get(attribute)) is not None
    ]


def inspect_true_comments(
    path: Path,
    source_path: Path | None = None,
) -> dict[str, object]:
    with zipfile.ZipFile(path, "r") as archive:
        bad_part = archive.testzip()
        if bad_part is not None:
            raise AnnotationError(f"输出 DOCX 压缩包损坏：{bad_part}")
        names = set(archive.namelist())
        for required in (
            COMMENTS_PART,
            DOCUMENT_PART,
            DOCUMENT_RELS_PART,
            CONTENT_TYPES_PART,
        ):
            if required not in names:
                raise AnnotationError(f"输出 DOCX 缺少部件：{required}")
        document_root = parse_xml(archive.read(DOCUMENT_PART), DOCUMENT_PART)
        comments_root = parse_xml(archive.read(COMMENTS_PART), COMMENTS_PART)
        rels_root = parse_xml(archive.read(DOCUMENT_RELS_PART), DOCUMENT_RELS_PART)
        content_types_root = parse_xml(
            archive.read(CONTENT_TYPES_PART),
            CONTENT_TYPES_PART,
        )

    comment_id_values = attribute_values(
        comments_root,
        f"{W}comment",
        f"{W}id",
    )
    start_id_values = attribute_values(
        document_root,
        f"{W}commentRangeStart",
        f"{W}id",
    )
    end_id_values = attribute_values(
        document_root,
        f"{W}commentRangeEnd",
        f"{W}id",
    )
    reference_id_values = attribute_values(
        document_root,
        f"{W}commentReference",
        f"{W}id",
    )
    comment_ids = set(comment_id_values)
    start_ids = set(start_id_values)
    end_ids = set(end_id_values)
    reference_ids = set(reference_id_values)
    if not comment_ids:
        raise AnnotationError("输出 DOCX 不含任何真实 Word 批注")
    if not (comment_ids == start_ids == end_ids == reference_ids):
        raise AnnotationError("输出 DOCX 的批注正文、范围或引用 ID 不一致")
    for comment_id in comment_ids:
        if not (
            comment_id_values.count(comment_id)
            == start_id_values.count(comment_id)
            == end_id_values.count(comment_id)
            == reference_id_values.count(comment_id)
            == 1
        ):
            raise AnnotationError(f"批注 {comment_id} 的正文、范围或引用数量不是1")
    if not any(
        relationship.get("Type") == COMMENTS_REL
        for relationship in rels_root.findall(f"{REL}Relationship")
    ):
        raise AnnotationError("输出 DOCX 缺少 comments 关系")
    if not any(
        override.get("PartName") == "/word/comments.xml"
        and override.get("ContentType") == COMMENTS_TYPE
        for override in content_types_root.findall(f"{CT}Override")
    ):
        raise AnnotationError("输出 DOCX 缺少 comments 内容类型")

    body_text_unchanged: bool | None = None
    if source_path is not None:
        _, source_parts = load_docx(source_path)
        source_root = parse_xml(source_parts[DOCUMENT_PART], DOCUMENT_PART)
        body_text_unchanged = paragraph_text(source_root) == paragraph_text(document_root)
        if not body_text_unchanged:
            raise AnnotationError("批注版正文与源文件不一致，疑似追加或改写了正文")

    return {
        "is_true_word_comments": True,
        "comments": len(comment_ids),
        "body_text_unchanged": body_text_unchanged,
    }


def verify_output(
    path: Path,
    expected_targets: dict[int, str],
    source_path: Path,
) -> None:
    inspect_true_comments(path, source_path)
    with zipfile.ZipFile(path, "r") as archive:
        document_root = parse_xml(archive.read(DOCUMENT_PART), DOCUMENT_PART)
        comments_root = parse_xml(archive.read(COMMENTS_PART), COMMENTS_PART)

    verify_expected_ranges(document_root, comments_root, expected_targets)


def verify_expected_ranges(
    document_root: ET.Element,
    comments_root: ET.Element,
    expected_targets: dict[int, str],
) -> None:

    comment_ids = set(attribute_values(comments_root, f"{W}comment", f"{W}id"))
    start_ids = set(
        attribute_values(document_root, f"{W}commentRangeStart", f"{W}id")
    )
    end_ids = set(
        attribute_values(document_root, f"{W}commentRangeEnd", f"{W}id")
    )
    reference_ids = set(
        attribute_values(document_root, f"{W}commentReference", f"{W}id")
    )
    expected = {str(comment_id) for comment_id in expected_targets}
    if not expected.issubset(comment_ids & start_ids & end_ids & reference_ids):
        raise AnnotationError("输出 DOCX 的批注正文、范围或引用 ID 不完整")
    for comment_id, target in expected_targets.items():
        starts = [
            element
            for element in document_root.iter(f"{W}commentRangeStart")
            if element.get(f"{W}id") == str(comment_id)
        ]
        ends = [
            element
            for element in document_root.iter(f"{W}commentRangeEnd")
            if element.get(f"{W}id") == str(comment_id)
        ]
        parents = parent_map(document_root)
        if (
            len(starts) != 1
            or len(ends) != 1
            or parents.get(starts[0]) is not parents.get(ends[0])
        ):
            raise AnnotationError(f"批注 {comment_id} 的范围锚点无效")
        paragraph = parents[starts[0]]
        actual = normalize_text(range_text(paragraph, starts[0], ends[0]))
        if actual != normalize_text(target):
            raise AnnotationError(
                f"批注 {comment_id} 的实际选中文本与 TARGET 不一致：{actual!r}"
            )


def prepare_annotated_parts(
    source_parts: dict[str, bytes],
    annotations: list[Annotation],
    author: str,
) -> tuple[dict[str, bytes], list[int], dict[int, str]]:
    if not annotations:
        raise AnnotationError("没有可安全写入的批注")

    parts = dict(source_parts)
    document_root = parse_xml(parts[DOCUMENT_PART], DOCUMENT_PART)
    comments_root = ensure_comments_root(parts)
    grouped = locate_annotations(document_root, annotations)

    comment_id = next_comment_id(document_root, comments_root)
    new_ids: list[int] = []
    expected_targets: dict[int, str] = {}
    for paragraph, paragraph_annotations in grouped.items():
        ranges = group_comment_ranges(paragraph_annotations)
        for start, end, range_annotations in reversed(ranges):
            append_comment(
                comments_root,
                comment_id,
                author,
                format_comment(range_annotations),
            )
            target = paragraph_text(paragraph)[start:end]
            anchor_comment_range(paragraph, comment_id, start, end)
            expected_targets[comment_id] = target
            new_ids.append(comment_id)
            comment_id += 1

    parts[DOCUMENT_PART] = serialize_xml(document_root)
    parts[COMMENTS_PART] = serialize_xml(comments_root)
    ensure_comments_relationship(parts)
    ensure_comments_content_type(parts)

    staged_document = parse_xml(parts[DOCUMENT_PART], DOCUMENT_PART)
    staged_comments = parse_xml(parts[COMMENTS_PART], COMMENTS_PART)
    verify_expected_ranges(staged_document, staged_comments, expected_targets)
    return parts, new_ids, expected_targets


def preflight_annotations(
    parts: dict[str, bytes],
    annotations: list[Annotation],
    author: str,
) -> tuple[list[Annotation], dict[str, str]]:
    individually_valid: list[Annotation] = []
    rejected: dict[str, str] = {}

    for annotation in annotations:
        try:
            prepare_annotated_parts(parts, [annotation], author)
        except AnnotationError as exc:
            rejected[annotation.risk_id] = str(exc)
        else:
            individually_valid.append(annotation)

    accepted: list[Annotation] = []
    for annotation in individually_valid:
        try:
            prepare_annotated_parts(parts, accepted + [annotation], author)
        except AnnotationError as exc:
            rejected[annotation.risk_id] = f"与其他批注组合校验失败：{exc}"
        else:
            accepted.append(annotation)
    return accepted, rejected


def manifest_digest(path: Path) -> str:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError as exc:
        raise AnnotationError(f"无法读取批注清单：{exc}") from exc


def state_path_for(input_path: Path, manifest_path: Path) -> Path:
    source_key = hashlib.sha256(str(input_path).encode("utf-8")).hexdigest()[:16]
    return manifest_path.parent / f".annotation-state-{source_key}.json"


def load_state(state_path: Path, input_path: Path) -> dict[str, object]:
    if not state_path.exists():
        return {
            "version": 1,
            "input": str(input_path),
            "attempts": [],
            "generation_attempted": False,
        }
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AnnotationError(f"预检状态文件无效：{exc}") from exc
    if state.get("version") != 1 or state.get("input") != str(input_path):
        raise AnnotationError("预检状态与当前源文件不一致")
    if not isinstance(state.get("attempts"), list):
        raise AnnotationError("预检状态缺少 attempts")
    return state


def save_state(state_path: Path, state: dict[str, object]) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(
        prefix=f".{state_path.name}.", suffix=".tmp", dir=state_path.parent
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(state, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        os.replace(temporary, state_path)
    finally:
        temporary.unlink(missing_ok=True)


def cleanup_temporary(state_path: Path, input_path: Path) -> list[str]:
    if not state_path.exists():
        return []
    state = load_state(state_path, input_path)
    removed: list[str] = []
    for attempt in state["attempts"]:
        if not isinstance(attempt, dict):
            continue
        raw_path = attempt.get("manifest")
        if not isinstance(raw_path, str):
            continue
        candidate = Path(raw_path).expanduser().resolve()
        if candidate.parent != state_path.parent or candidate.suffix.lower() != ".txt":
            raise AnnotationError("预检状态包含批次目录外的清单路径，拒绝清理")
        try:
            candidate.unlink(missing_ok=True)
        except OSError as exc:
            raise AnnotationError(f"无法删除临时清单：{candidate}: {exc}") from exc
        removed.append(str(candidate))
    try:
        state_path.unlink(missing_ok=True)
    except OSError as exc:
        raise AnnotationError(f"无法删除预检状态：{exc}") from exc
    return removed


def cleanup_after_terminal_failure(
    state_path: Path,
    input_path: Path,
) -> tuple[bool, list[str], str | None]:
    try:
        removed = cleanup_temporary(state_path, input_path)
    except AnnotationError as exc:
        return False, [], str(exc)
    return True, removed, None


def run_preflight(
    input_path: Path,
    manifest_path: Path,
    author: str,
) -> dict[str, object]:
    state_path = state_path_for(input_path, manifest_path)
    state = load_state(state_path, input_path)
    attempts = state["attempts"]
    if len(attempts) >= 2:
        raise AnnotationError("该源文件已完成两次预检，禁止继续修改或重新预检")
    if state.get("generation_attempted"):
        raise AnnotationError("该源文件已经进入生成阶段，禁止重新预检")

    digest = manifest_digest(manifest_path)
    _, parts = load_docx(input_path)
    annotations, rejected, annotation_count = read_manifest_report(manifest_path)
    accepted, location_rejected = preflight_annotations(parts, annotations, author)
    rejected.update(location_rejected)

    attempt_number = len(attempts) + 1
    valid_ids = [annotation.risk_id for annotation in accepted]
    if not rejected:
        status = "ready"
        can_generate = True
        retry_allowed = False
    elif attempt_number == 1:
        status = "repair_required"
        can_generate = False
        retry_allowed = True
    elif valid_ids:
        status = "ready_with_skips"
        can_generate = True
        retry_allowed = False
    else:
        status = "exhausted"
        can_generate = False
        retry_allowed = False

    attempts.append(
        {
            "number": attempt_number,
            "manifest": str(manifest_path),
            "sha256": digest,
            "annotation_count": annotation_count,
            "valid_ids": valid_ids,
            "rejected": rejected,
            "status": status,
            "can_generate": can_generate,
        }
    )
    state["status"] = status
    save_state(state_path, state)
    result: dict[str, object] = {
        "mode": "preflight",
        "attempt": attempt_number,
        "status": status,
        "can_generate": can_generate,
        "retry_allowed": retry_allowed,
        "valid_ids": valid_ids,
        "rejected": rejected,
    }
    if status == "ready":
        result["action"] = "generate"
    elif status == "repair_required":
        result["action"] = "write_manifest_v2"
    elif status == "ready_with_skips":
        result["action"] = "generate"
    else:
        cleaned, removed, cleanup_error = cleanup_after_terminal_failure(
            state_path,
            input_path,
        )
        result.update(
            {
                "action": "continue_next_file",
                "temporary_cleaned": cleaned,
                "removed": removed,
            }
        )
        if cleanup_error is not None:
            result["cleanup_error"] = cleanup_error
    return result


def generated_output_path(input_path: Path, batch_id: str | None) -> Path:
    if batch_id is None:
        raise AnnotationError("生成批注版必须提供 --batch-id")
    if not re.fullmatch(r"[0-9]{8}-[0-9]{6}", batch_id):
        raise AnnotationError("--batch-id 必须使用 YYYYMMDD-HHMMSS 格式")
    return input_path.with_name(f"{input_path.stem}-批注版-{batch_id}.docx")


def write_docx(
    infos: list[zipfile.ZipInfo],
    parts: dict[str, bytes],
    output: Path,
) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(
        prefix=f".{output.name}.",
        suffix=".tmp",
        dir=output.parent,
    )
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        original_names = {info.filename for info in infos}
        with zipfile.ZipFile(temporary, "w") as archive:
            for info in infos:
                archive.writestr(info, parts[info.filename])
            for name in sorted(set(parts) - original_names):
                archive.writestr(name, parts[name], compress_type=zipfile.ZIP_DEFLATED)
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)


def run() -> dict[str, object]:
    args = parse_args()
    input_path = args.input.expanduser().resolve()

    selected_modes = sum(
        bool(mode) for mode in (args.verify_only, args.preflight, args.cleanup_temporary)
    )
    if selected_modes > 1:
        raise AnnotationError(
            "--verify-only、--preflight 与 --cleanup-temporary 只能选择一个"
        )

    if args.verify_only:
        if (
            args.manifest is not None
            or args.batch_id is not None
            or args.delete_manifest
        ):
            raise AnnotationError(
                "--verify-only 不得与 --manifest、--batch-id 或 --delete-manifest 同时使用"
            )
        source_path = args.source.expanduser().resolve() if args.source else None
        return inspect_true_comments(input_path, source_path)

    if args.source is not None:
        raise AnnotationError("--source 只能配合 --verify-only 使用")
    if args.manifest is None:
        raise AnnotationError("预检、清理或生成批注版必须提供 --manifest")

    manifest_path = args.manifest.expanduser().resolve()
    if not args.author.strip():
        raise AnnotationError("批注作者不能为空")

    if args.cleanup_temporary:
        if args.batch_id is not None or args.delete_manifest:
            raise AnnotationError(
                "--cleanup-temporary 不得与 --batch-id 或 --delete-manifest 同时使用"
            )
        state_path = state_path_for(input_path, manifest_path)
        removed = cleanup_temporary(state_path, input_path)
        return {"mode": "cleanup", "removed": removed}

    if args.preflight:
        if args.batch_id is not None or args.delete_manifest:
            raise AnnotationError(
                "--preflight 不得与 --batch-id 或 --delete-manifest 同时使用"
            )
        return run_preflight(input_path, manifest_path, args.author.strip())

    output_path = generated_output_path(input_path, args.batch_id)

    if input_path == output_path:
        raise AnnotationError("输出路径不得覆盖源文件")
    if output_path.exists():
        raise AnnotationError(f"输出文件已存在，拒绝覆盖：{output_path}")

    state_path = state_path_for(input_path, manifest_path)
    state = load_state(state_path, input_path)
    attempts = state["attempts"]
    if not attempts:
        raise AnnotationError("尚未预检该批注清单，禁止直接生成 DOCX")
    if state.get("generation_attempted"):
        raise AnnotationError("该源文件已经执行过生成，禁止重复生成")
    latest = attempts[-1]
    if not isinstance(latest, dict) or not latest.get("can_generate"):
        if len(attempts) < 2:
            raise AnnotationError("首次预检未通过，必须修正失败项并完成第二次预检")
        raise AnnotationError("两次预检后没有可安全生成的批注")
    if latest.get("manifest") != str(manifest_path):
        raise AnnotationError("生成时必须使用最后一次预检的批注清单")
    if latest.get("sha256") != manifest_digest(manifest_path):
        raise AnnotationError("批注清单在预检后被修改，禁止生成；不得执行第三次预检")

    annotations, _, _ = read_manifest_report(manifest_path)
    valid_ids = set(latest.get("valid_ids", []))
    annotations = [
        annotation for annotation in annotations if annotation.risk_id in valid_ids
    ]
    if not annotations:
        raise AnnotationError("最后一次预检没有留下可安全写入的批注")

    state["generation_attempted"] = True
    state["status"] = "generation_started"
    save_state(state_path, state)

    try:
        infos, parts = load_docx(input_path)
        parts, new_ids, expected_targets = prepare_annotated_parts(
            parts, annotations, args.author.strip()
        )
        write_docx(infos, parts, output_path)
        verify_output(output_path, expected_targets, input_path)
    except (AnnotationError, OSError, zipfile.BadZipFile) as exc:
        output_path.unlink(missing_ok=True)
        cleaned, removed, cleanup_error = cleanup_after_terminal_failure(
            state_path,
            input_path,
        )
        payload: dict[str, object] = {
            "status": "failed",
            "action": "continue_next_file",
            "temporary_cleaned": cleaned,
            "removed": removed,
            "reason": str(exc),
        }
        if cleanup_error is not None:
            payload["cleanup_error"] = cleanup_error
        raise WorkflowError(payload) from exc

    if args.delete_manifest:
        try:
            cleanup_temporary(state_path, input_path)
        except AnnotationError as exc:
            output_path.unlink(missing_ok=True)
            raise WorkflowError(
                {
                    "status": "failed",
                    "action": "continue_next_file",
                    "temporary_cleaned": False,
                    "removed": [],
                    "reason": f"输出已回滚：无法清理临时文件：{exc}",
                    "cleanup_error": str(exc),
                }
            ) from exc

    return {
        "status": "completed",
        "action": "deliver",
        "output": str(output_path),
        "input_annotations": latest.get("annotation_count", len(annotations)),
        "accepted_annotations": len(annotations),
        "skipped_annotations": latest.get("rejected", {}),
        "comments_added": len(new_ids),
        "grouped_annotations": len(annotations) - len(new_ids),
        "comment_ids": new_ids,
    }


def main() -> int:
    try:
        result = run()
    except WorkflowError as exc:
        print(json.dumps(exc.payload, ensure_ascii=False), file=sys.stderr)
        return 1
    except (AnnotationError, OSError, zipfile.BadZipFile) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
