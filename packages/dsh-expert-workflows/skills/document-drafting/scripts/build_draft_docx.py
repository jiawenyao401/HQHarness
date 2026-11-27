from __future__ import annotations

import argparse
import json
import re
import sys
from copy import deepcopy
from pathlib import Path

from completion_check import print_completion_report, validate_completion
from ooxml_writer import render_docx
from template_contract import (
    describe_token,
    inspect_docx,
    load_catalog,
    normalize_amount,
    normalize_amount_expression,
    normalize_date,
    normalize_integer,
    normalize_percentage,
    resolve_periods,
    resolve_template,
    template_path,
    validate_project_consistency,
    validate_template_contract,
)


COMPANY_TOKEN = "{{***公司}}"
RISK_TOKEN = "{{行业、政策、竞争、现金流、客户集中等各类风险明细}}"
STRATEGY_TOKEN = "{{对应每条风险配套落地应对措施}}"
RISK_STRATEGY_COMPOSITE_TOKEN = f"{RISK_TOKEN}；{STRATEGY_TOKEN}"
OUTPUT_SUFFIX = "项目立项材料征集"
INVALID_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|\s]+')
FINANCIAL_BLANK_MODES = {
    "reports_available_blank",
    "reports_attached",
    "pending_blank",
    "unknown_blank",
    "blank",
}
NUMBERED_ITEM_RE = re.compile(
    r"(?:^|[\r\n]+|[；;]\s*)(?P<number>\d+)\s*[、.．]\s*[•·]?\s*"
)


def sanitize_filename(name):
    cleaned = INVALID_FILENAME_CHARS.sub("", str(name)).strip()
    return cleaned or "未命名公司"


def resolve_company_name(payload):
    values = payload.get("values") or {}
    meta = payload.get("meta") or {}
    candidates = [
        payload.get("company_name"),
        meta.get("company_name"),
        meta.get("project_name"),
        values.get(COMPANY_TOKEN),
    ]
    for item in candidates:
        if item is None:
            continue
        name = str(item).strip()
        if name:
            return name
    raise ValueError(
        "缺少公司名称：请在 JSON 中提供 company_name，"
        f"或 values['{COMPANY_TOKEN}']"
    )


def inject_company_name(values, company_name):
    merged = dict(values or {})
    merged[COMPANY_TOKEN] = company_name
    if "XXX公司" not in merged:
        merged["XXX公司"] = company_name
    return merged


def parse_numbered_items(value):
    text = "" if value is None else str(value).strip()
    if not text:
        return []
    matches = list(NUMBERED_ITEM_RE.finditer(text))
    if matches:
        items = []
        for index, match in enumerate(matches):
            end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
            item = text[match.end() : end].strip().strip("；;")
            if item:
                items.append(item)
        return items
    return [
        re.sub(r"^[•·\-—]\s*", "", line.strip()).strip("；;")
        for line in text.splitlines()
        if line.strip()
    ]


def pair_risk_strategy_values(values):
    merged_values = dict(values or {})
    risks = parse_numbered_items(merged_values.get(RISK_TOKEN))
    strategies = parse_numbered_items(merged_values.get(STRATEGY_TOKEN))
    if not risks and not strategies:
        return merged_values
    if len(risks) != len(strategies):
        raise ValueError(
            "市场风险与应对策略数量不一致："
            f"风险 {len(risks)} 条，应对策略 {len(strategies)} 条"
        )
    paired = "\n".join(
        f"{index}、{risk}\n应对策略：{strategy}"
        for index, (risk, strategy) in enumerate(zip(risks, strategies), start=1)
    )
    merged_values[RISK_TOKEN] = paired
    merged_values[STRATEGY_TOKEN] = ""
    return {RISK_STRATEGY_COMPOSITE_TOKEN: paired, **merged_values}


def default_output_filename(company_name):
    return f"{sanitize_filename(company_name)}{OUTPUT_SUFFIX}.docx"


def resolve_output_path(raw_output, company_name):
    auto_name = default_output_filename(company_name)
    if raw_output is None or str(raw_output).strip() in {"", "auto"}:
        return Path(auto_name)
    raw_output_path = Path(raw_output)
    if raw_output_path.exists() and raw_output_path.is_dir():
        return raw_output_path / auto_name
    if raw_output_path.is_absolute():
        if raw_output_path.suffix.lower() != ".docx":
            return raw_output_path / auto_name
        return raw_output_path
    if raw_output_path.parent == Path("."):
        generic_names = {
            "项目立项书.docx",
            "项目立项材料.docx",
            "项目立项材料征集.docx",
            "output.docx",
            "auto.docx",
        }
        name = raw_output_path.name
        if name in generic_names or name.startswith("XXX"):
            return Path(auto_name)
        return raw_output_path
    if raw_output_path.suffix.lower() != ".docx":
        return raw_output_path / auto_name
    return raw_output_path


def normalize_scalar_values(values, template, normalization):
    merged = dict(values or {})
    amount_unit = normalization["amount_unit"]
    amount_decimals = int(normalization.get("amount_decimals", 2))
    percentage_decimals = int(normalization.get("percentage_decimals", 2))
    date_separator = normalization.get("date_separator", "-")
    for token, value in list(merged.items()):
        definition = describe_token(token, template)
        if not definition:
            continue
        kind = definition.get("value_kind")
        if kind == "percentage":
            merged[token] = normalize_percentage(value, percentage_decimals)
        elif kind == "amount":
            merged[token] = normalize_amount(value, amount_unit, amount_decimals)
        elif kind == "amount_expression":
            merged[token] = normalize_amount_expression(
                value, amount_unit, amount_decimals
            )
        elif kind == "date":
            merged[token] = normalize_date(value, date_separator)
        elif kind == "integer":
            merged[token] = normalize_integer(value)
    return merged


def _raw_financials(payload):
    tables = payload.get("tables") or {}
    return payload.get("financials") or tables.get("financials") or {}


def _has_financial_values(payload, values, inspection, periods):
    if _raw_financials(payload):
        return True
    for source_year, target_year in periods["financial_slot_map"].items():
        for item in inspection["financial_items"]:
            for year in (target_year, source_year):
                value = values.get(f"{{{{{year} {item}}}}}")
                if value is not None and str(value).strip():
                    return True
    return False


def resolve_financial_mode(payload, values, inspection, periods):
    mode = str(payload.get("financial_mode", "auto")).strip() or "auto"
    if mode == "auto":
        return (
            "table_values"
            if _has_financial_values(payload, values, inspection, periods)
            else "unknown_blank"
        )
    if mode in FINANCIAL_BLANK_MODES or mode == "table_values":
        return mode
    raise ValueError(
        "financial_mode 无效：请使用 auto、table_values、"
        "reports_available_blank、pending_blank 或 unknown_blank"
    )


def prepare_financial_values(
    payload,
    values,
    inspection,
    periods,
    normalization,
    preserve_unresolved=False,
):
    merged = dict(values)
    financials = _raw_financials(payload)
    canonical = {}
    mode = resolve_financial_mode(payload, merged, inspection, periods)
    unit = normalization["amount_unit"]
    decimals = int(normalization.get("amount_decimals", 2))
    for source_year, target_year in periods["financial_slot_map"].items():
        target_data = financials.get(str(target_year)) or financials.get(
            target_year, {}
        )
        canonical[str(target_year)] = {}
        for item in inspection["financial_items"]:
            source_token = f"{{{{{source_year} {item}}}}}"
            target_token = f"{{{{{target_year} {item}}}}}"
            if preserve_unresolved:
                merged.pop(source_token, None)
                canonical[str(target_year)][item] = ""
                continue
            if mode in FINANCIAL_BLANK_MODES:
                raw_value = ""
            elif item in target_data:
                raw_value = target_data[item]
            elif target_token in merged:
                raw_value = merged[target_token]
            else:
                raw_value = merged.get(source_token, "")
            normalized = normalize_amount(raw_value, unit, decimals)
            merged[source_token] = normalized
            canonical[str(target_year)][item] = normalized
    return merged, canonical, mode


def normalize_tables(payload, normalization):
    tables = deepcopy(payload.get("tables") or {})
    amount_unit = normalization["amount_unit"]
    amount_decimals = int(normalization.get("amount_decimals", 2))
    date_separator = normalization.get("date_separator", "-")
    for row in tables.get("financing_rounds", []):
        row["time"] = normalize_date(row.get("time", ""), date_separator)
        row["valuation"] = normalize_amount_expression(
            row.get("valuation", ""), amount_unit, amount_decimals
        )
    for config in tables.get("yearly_customers", {}).values():
        for customer in config.get("customers", []):
            customer["amount"] = normalize_amount(
                customer.get("amount", ""), amount_unit, amount_decimals
            )
        config["top10_total"] = normalize_amount(
            config.get("top10_total", ""), amount_unit, amount_decimals
        )
        config["annual_total"] = normalize_amount(
            config.get("annual_total", ""), amount_unit, amount_decimals
        )
    return tables


def print_consistency_checks(checks):
    if not checks:
        print("[一致性校验] 可交叉核对的数据不足，未执行数值关系校验")
        return
    passed = sum(item["status"] == "pass" for item in checks)
    failed = sum(item["status"] == "fail" for item in checks)
    print(f"[一致性校验] 通过 {passed} 项，异常 {failed} 项")
    for item in checks:
        label = "通过" if item["status"] == "pass" else "异常"
        print(f"[{label}] {item['message']}")


def load_payload(input_source):
    source_label = "标准输入" if input_source == "-" else str(input_source)
    if input_source == "-":
        raw = sys.stdin.buffer.read()
    else:
        raw = Path(input_source).read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError(
            f"输入 JSON 不是有效 UTF-8（{source_label}，字节位置 {exc.start}）"
        ) from exc
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        context_start = max(0, exc.pos - 30)
        context_end = min(len(text), exc.pos + 30)
        context = (
            text[context_start:context_end]
            .replace("\r", "\\r")
            .replace("\n", "\\n")
        )
        raise ValueError(
            f"输入 JSON 无效（{source_label}）：第 {exc.lineno} 行，"
            f"第 {exc.colno} 列；附近：{context!r}。"
            "请使用 json.dumps(payload, ensure_ascii=False) 序列化，禁止手写 JSON"
        ) from exc
    if not isinstance(payload, dict):
        raise ValueError(f"输入 JSON 顶层必须是对象（{source_label}）")
    return payload


def build_document(
    payload,
    output="auto",
    template_docx=None,
    strict=False,
    require_complete_fields=False,
    output_format="path",
):
    if output_format not in {"path", "hermes"}:
        raise ValueError("output_format 无效：请使用 path 或 hermes")

    catalog = load_catalog()
    template = resolve_template(catalog, payload.get("template", "project"))
    source_path = Path(template_docx) if template_docx else template_path(template)
    inspection = inspect_docx(source_path)
    contract_result = validate_template_contract(catalog, template, inspection)
    if not contract_result["valid"]:
        raise ValueError(
            "模板一致性校验失败：" + "；".join(contract_result["errors"])
        )

    company_name = resolve_company_name(payload)
    completion = validate_completion(
        payload,
        template,
        inspection,
        require_complete=require_complete_fields,
    )
    print_completion_report(completion)
    if completion["errors"]:
        raise ValueError("字段完整性校验失败：" + "；".join(completion["errors"]))

    periods = resolve_periods(payload, inspection)
    normalization = catalog["normalization"]
    values = inject_company_name(payload.get("values", {}), company_name)
    values = pair_risk_strategy_values(values)
    for token in completion["handled_blank_tokens"]:
        values[token] = ""
    values = normalize_scalar_values(values, template, normalization)

    financial_handled = completion["sections"]["financials"]["handled"]
    values, financials, financial_mode = prepare_financial_values(
        payload,
        values,
        inspection,
        periods,
        normalization,
        preserve_unresolved=not financial_handled,
    )
    tables = normalize_tables(payload, normalization)
    checks = validate_project_consistency(
        values,
        tables.get("yearly_customers", {}),
        financials,
        catalog["validation"],
        normalization["amount_unit"],
    )
    print_consistency_checks(checks)
    failed_checks = [item for item in checks if item["status"] == "fail"]
    if strict and failed_checks:
        raise ValueError(f"数值一致性校验发现 {len(failed_checks)} 项异常")

    financing = completion["sections"]["financing_rounds"]
    customers = completion["sections"]["yearly_customers"]
    output_path = resolve_output_path(output, company_name)
    render_result = render_docx(
        source_path,
        output_path,
        values,
        periods,
        tables,
        normalization["amount_unit"],
        manage_financing=financing["handled"],
        manage_customers=customers["handled"],
        allow_residual=not require_complete_fields,
    )
    print(f"[年度配置] 财务年度：{periods['financial_years']}")
    print(f"[年度配置] 客户年度：{periods['customer_years']}")
    print(f"[财务模式] {financial_mode}")
    if render_result["residual_tokens"]:
        print(
            f"[草稿提示] 输出仍有 {len(render_result['residual_tokens'])} "
            "个唯一占位符待处理"
        )
    absolute_output_path = output_path.resolve()
    if output_format == "hermes":
        print(f"MEDIA:{absolute_output_path}")
    else:
        print(absolute_output_path)
    return {
        "output_path": output_path,
        "completion": completion,
        "consistency_checks": checks,
        "render": render_result,
        "financial_mode": financial_mode,
        "periods": periods,
    }


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--input",
        required=True,
        help="输入 JSON 文件；传 - 时从 UTF-8 标准输入读取，不创建临时 JSON",
    )
    parser.add_argument(
        "--output",
        default="auto",
        help="可选输出文件名或路径；默认仅按公司名称生成文件名，不预设目录",
    )
    parser.add_argument(
        "--output-format",
        choices=("path", "hermes"),
        default="path",
        help="最终输出格式；hermes 模式输出完整 MEDIA 指令",
    )
    parser.add_argument("--template-docx")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="数值一致性校验出现异常时不生成文档",
    )
    parser.add_argument(
        "--require-complete-fields",
        action="store_true",
        help="正式成稿模式：所有普通字段和结构化章节必须明确处理",
    )
    args = parser.parse_args()
    try:
        payload = load_payload(args.input)
    except ValueError as exc:
        parser.error(str(exc))
    build_document(
        payload,
        output=args.output,
        template_docx=args.template_docx,
        strict=args.strict,
        require_complete_fields=args.require_complete_fields,
        output_format=args.output_format,
    )


if __name__ == "__main__":
    main()
