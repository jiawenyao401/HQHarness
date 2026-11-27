from __future__ import annotations

from difflib import SequenceMatcher
from typing import Any

from template_contract import describe_token, resolve_periods


LOCATION_TO_SECTION = {
    "融资历史表": "financing_rounds",
    "三、财务状况分析": "financials",
    "三、主要客户表": "yearly_customers",
}
SECTION_NAMES = {
    "financials": "财务资料",
    "financing_rounds": "融资历史",
    "yearly_customers": "主要客户",
}
ALLOWED_SECTION_STATUS = {
    "financing_rounds": {"none", "pending", "not_available", "not_applicable"},
    "yearly_customers": {"pending", "not_available", "not_applicable"},
}
FINANCIAL_BLANK_MODES = {
    "reports_available_blank",
    "reports_attached",
    "pending_blank",
    "unknown_blank",
    "blank",
}


def _nonblank(value: Any) -> bool:
    return value is not None and bool(str(value).strip())


def _is_dynamic_financial_token(
    token: Any,
    inspection: dict[str, Any],
    allowed_years: set[str],
) -> bool:
    if not isinstance(token, str) or not token.startswith("{{") or not token.endswith(
        "}}"
    ):
        return False
    body = token[2:-2]
    return (
        len(body) > 5
        and body[:4].isdigit()
        and body[:4] in allowed_years
        and body[4] == " "
        and body[5:] in set(inspection["financial_items"])
    )


def _unknown_value_messages(
    values: dict[str, Any],
    inspection: dict[str, Any],
    company_token: str,
    allowed_financial_years: set[str],
) -> tuple[list[str], list[str]]:
    all_tokens = set(inspection["tokens"])
    unknown = sorted(
        str(token)
        for token in values
        if token not in all_tokens
        and not _is_dynamic_financial_token(
            token,
            inspection,
            allowed_financial_years,
        )
    )
    messages = []
    candidates = [
        token for token in inspection["tokens"] if token != company_token
    ]
    for token in unknown:
        source = "".join(character for character in token if character.isalnum())
        source_characters = set(source)
        scored = []
        for candidate in candidates:
            target = "".join(
                character for character in candidate if character.isalnum()
            )
            overlap = (
                len(source_characters & set(target)) / len(source_characters)
                if source_characters
                else 0.0
            )
            sequence = SequenceMatcher(None, source, target).ratio()
            scored.append((overlap * 0.7 + sequence * 0.3, candidate))
        score, suggestion = max(scored, default=(0.0, ""))
        if score >= 0.35:
            messages.append(f"{token}（建议使用 {suggestion}）")
        else:
            messages.append(token)
    return unknown, messages


def classify_template_tokens(template, inspection):
    groups = {
        "ordinary": set(),
        "financials": set(),
        "financing_rounds": set(),
        "yearly_customers": set(),
    }
    errors = []
    for token in inspection["tokens"]:
        definition = describe_token(token, template)
        if not definition:
            errors.append(f"占位符缺少唯一字段定义：{token}")
            continue
        section = LOCATION_TO_SECTION.get(definition.get("location"), "ordinary")
        groups[section].add(token)
    return groups, errors


def _raw_financials(payload):
    tables = payload.get("tables") or {}
    return payload.get("financials") or tables.get("financials") or {}


def _has_financial_value_tokens(payload, inspection):
    values = payload.get("values") or {}
    items = set(inspection["financial_items"])
    allowed_years = {
        str(year) for year in resolve_periods(payload, inspection)["financial_years"]
    }
    for token, value in values.items():
        if not _nonblank(value) or not token.startswith("{{") or not token.endswith("}}"):
            continue
        body = token[2:-2]
        if (
            len(body) > 5
            and body[:4].isdigit()
            and body[:4] in allowed_years
            and body[4] == " "
            and body[5:] in items
        ):
            return True
    return False


def _structured_details(payload, inspection, section):
    periods = resolve_periods(payload, inspection)
    tables = payload.get("tables") or {}
    if section == "financials":
        data = _raw_financials(payload)
        expected = {str(year) for year in periods["financial_years"]}
        actual = {str(year) for year in data}
        missing_years = sorted(expected - actual)
        missing_cells = 0
        for year in expected & actual:
            row = data.get(year) or data.get(int(year)) or {}
            missing_cells += sum(
                not _nonblank(row.get(item)) for item in inspection["financial_items"]
            )
        return {
            "missing_years": missing_years,
            "missing_cells_in_present_years": missing_cells,
        }
    if section == "yearly_customers":
        data = tables.get("yearly_customers") or {}
        expected = {str(year) for year in periods["customer_years"]}
        actual = {str(year) for year in data}
        missing_years = sorted(expected - actual)
        incomplete_years = []
        for year in expected & actual:
            config = data.get(year) or data.get(int(year)) or {}
            if not _nonblank(config.get("top10_total")) or not _nonblank(
                config.get("annual_total")
            ):
                incomplete_years.append(year)
        return {
            "missing_years": missing_years,
            "incomplete_years": sorted(incomplete_years),
        }
    return {"row_count": len(tables.get("financing_rounds") or [])}


def validate_completion(
    payload,
    template,
    inspection,
    require_complete=False,
):
    groups, classification_errors = classify_template_tokens(template, inspection)
    all_tokens = set(inspection["tokens"])
    values = dict(payload.get("values") or {})
    if _nonblank(payload.get("company_name")):
        values[template["company_token"]] = payload["company_name"]

    blank_fields = set(payload.get("blank_fields") or [])
    blank_reasons = payload.get("blank_reasons") or {}
    section_status = payload.get("section_status") or {}
    allowed_financial_years = {
        str(year)
        for year in resolve_periods(payload, inspection)["financial_years"]
    }
    unknown_value_tokens, unknown_value_messages = _unknown_value_messages(
        values,
        inspection,
        template["company_token"],
        allowed_financial_years,
    )
    provided = {
        token
        for token, value in values.items()
        if token in all_tokens and _nonblank(value)
    }
    empty_values = {
        token
        for token, value in values.items()
        if token in all_tokens and not _nonblank(value)
    }
    unknown_blanks = sorted(blank_fields - all_tokens)
    structured_tokens = (
        groups["financials"]
        | groups["financing_rounds"]
        | groups["yearly_customers"]
    )
    structured_blanks = sorted(blank_fields & structured_tokens)
    conflicts = sorted(provided & blank_fields)
    missing_blank_reasons = sorted(
        token
        for token in blank_fields & all_tokens
        if not _nonblank(blank_reasons.get(token))
    )
    ordinary_unresolved = sorted(groups["ordinary"] - provided - blank_fields)

    errors = list(classification_errors)
    warnings = []
    if unknown_value_tokens:
        errors.append(
            "values 包含未知字段："
            + "、".join(unknown_value_messages)
            + "。请先运行 template_fill_tool.py --template project --json "
            "获取精确占位符"
        )
    if unknown_blanks:
        errors.append("允许留空清单包含未知占位符：" + "、".join(unknown_blanks))
    if structured_blanks:
        errors.append(
            "结构化表格字段不得逐项写入 blank_fields，请使用章节状态："
            + "、".join(structured_blanks)
        )
    if conflicts:
        errors.append("字段同时存在填写值和留空声明：" + "、".join(conflicts))
    if missing_blank_reasons:
        message = "明确留空字段缺少 blank_reasons：" + "、".join(
            missing_blank_reasons
        )
        if require_complete:
            errors.append(message)
        else:
            warnings.append(message)
    if ordinary_unresolved:
        message = f"仍有 {len(ordinary_unresolved)} 个普通字段未处理"
        if require_complete:
            errors.append(message)
        else:
            warnings.append(message)

    tables = payload.get("tables") or {}
    financial_mode = str(payload.get("financial_mode", "auto")).strip() or "auto"
    financial_data = bool(_raw_financials(payload)) or _has_financial_value_tokens(
        payload, inspection
    )
    financial_status = (
        financial_mode if financial_mode in FINANCIAL_BLANK_MODES else None
    )
    section_results = {}
    section_results["financials"] = {
        "handled": financial_data or financial_status is not None,
        "has_data": financial_data,
        "status": financial_status,
        "details": _structured_details(payload, inspection, "financials"),
    }

    for section in ("financing_rounds", "yearly_customers"):
        data = tables.get(section)
        has_data = bool(data)
        status = section_status.get(section)
        valid_status = status in ALLOWED_SECTION_STATUS[section]
        if status is not None and not valid_status:
            errors.append(f"{SECTION_NAMES[section]}章节状态无效：{status}")
        section_results[section] = {
            "handled": has_data or valid_status,
            "has_data": has_data,
            "status": status,
            "details": _structured_details(payload, inspection, section),
        }

    for section, result in section_results.items():
        if not result["handled"]:
            message = f"{SECTION_NAMES[section]}既无数据，也没有明确章节状态"
            if require_complete:
                errors.append(message)
            else:
                warnings.append(message)
        if result["has_data"] and section in {"financials", "yearly_customers"}:
            details = result["details"]
            if details.get("missing_years") or details.get(
                "missing_cells_in_present_years"
            ) or details.get("incomplete_years"):
                warnings.append(f"{SECTION_NAMES[section]}存在部分缺失：{details}")

    handled_blank_tokens = set(blank_fields & groups["ordinary"])
    for section in ("financing_rounds", "yearly_customers"):
        result = section_results[section]
        if result["status"] in ALLOWED_SECTION_STATUS[section] and not result[
            "has_data"
        ]:
            handled_blank_tokens.update(groups[section])

    return {
        "valid": not errors,
        "mode": "formal" if require_complete else "draft",
        "errors": errors,
        "warnings": warnings,
        "ordinary_unresolved": ordinary_unresolved,
        "unknown_value_tokens": unknown_value_tokens,
        "handled_blank_tokens": sorted(handled_blank_tokens),
        "groups": {key: sorted(value) for key, value in groups.items()},
        "sections": section_results,
        "counts": {
            "all_unique_tokens": len(all_tokens),
            "ordinary": len(groups["ordinary"]),
            "ordinary_provided": len(provided & groups["ordinary"]),
            "ordinary_explicit_blank": len(blank_fields & groups["ordinary"]),
            "ordinary_unresolved": len(ordinary_unresolved),
            "empty_value_entries": len(empty_values),
            "unknown_value_entries": len(unknown_value_tokens),
            "financial": len(groups["financials"]),
            "financing": len(groups["financing_rounds"]),
            "customers": len(groups["yearly_customers"]),
        },
    }


def print_completion_report(report):
    counts = report["counts"]
    print(
        "[字段完整性] "
        f"已填写 {counts['ordinary_provided']}，"
        f"明确留空 {counts['ordinary_explicit_blank']}，"
        f"未处理 {counts['ordinary_unresolved']}"
    )
    for section, result in report["sections"].items():
        if result["has_data"]:
            state = "已有数据"
        elif result["status"]:
            state = f"状态={result['status']}"
        else:
            state = "未处理"
        print(f"[字段完整性] {SECTION_NAMES[section]}：{state}")
    for warning in report["warnings"]:
        print(f"[字段完整性警告] {warning}")
