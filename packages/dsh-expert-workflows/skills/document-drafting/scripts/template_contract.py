from __future__ import annotations

import json
import re
import zipfile
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET


W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = f"{{{W_NS}}}"
TOKEN_RE = re.compile(r"\{\{[^{}]+\}\}")
YEAR_TOKEN_RE = re.compile(r"^\{\{(?P<year>\d{4}) (?P<item>[^{}]+)\}\}$")
CUSTOMER_YEAR_RE = re.compile(r"(?P<year>\d{4})年销售金额")
AMOUNT_RE = re.compile(
    r"(?P<prefix>人民币|RMB|CNY|¥|￥)?\s*"
    r"(?P<number>[+-]?(?:\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.\d+)?)\s*"
    r"(?P<unit>亿元|万元|亿|万|元)?"
)
UNIT_FACTORS = {
    "元": Decimal("1"),
    "万": Decimal("10000"),
    "万元": Decimal("10000"),
    "亿": Decimal("100000000"),
    "亿元": Decimal("100000000"),
}


def skill_dir() -> Path:
    return Path(__file__).resolve().parents[1]


def load_catalog(root: Path | None = None) -> dict[str, Any]:
    base = root or skill_dir()
    with (base / "references" / "template_catalog.json").open(
        "r", encoding="utf-8"
    ) as handle:
        return json.load(handle)


def resolve_template(catalog: dict[str, Any], template_key: str) -> dict[str, Any]:
    mapping = {
        "1": "project",
        "project": "project",
        "project_filing_template": "project",
    }
    key = mapping.get(template_key, template_key)
    if key not in catalog.get("templates", {}):
        raise ValueError("模板选择无效，请输入 1、project 或 project_filing_template")
    return {"key": key, **catalog["templates"][key]}


def template_path(template: dict[str, Any], root: Path | None = None) -> Path:
    base = root or skill_dir()
    asset = template.get("asset")
    if not asset:
        raise ValueError("模板目录缺少 asset 配置")
    return base / asset


def _paragraph_text(element: ET.Element) -> str:
    parts: list[str] = []
    for node in element.iter():
        if node.tag == W + "t":
            parts.append(node.text or "")
        elif node.tag in {W + "br", W + "cr"}:
            parts.append("\n")
        elif node.tag == W + "tab":
            parts.append("\t")
    return "".join(parts)


def inspect_docx(path: Path) -> dict[str, Any]:
    if not path.exists():
        raise FileNotFoundError(f"Template asset not found: {path}")
    with zipfile.ZipFile(path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))

    body = root.find(W + "body")
    if body is None:
        raise ValueError(f"DOCX 缺少 word/document.xml 正文：{path}")
    occurrences: list[dict[str, str]] = []
    blocks: list[dict[str, Any]] = []
    table_headers: list[list[str]] = []
    paragraph_index = 0
    table_index = 0

    for child in list(body):
        if child.tag == W + "p":
            text = _paragraph_text(child)
            blocks.append({"type": "paragraph", "text": text})
            for token in TOKEN_RE.findall(text):
                occurrences.append(
                    {"token": token, "location": f"正文段落 {paragraph_index + 1}"}
                )
            paragraph_index += 1
            continue

        if child.tag != W + "tbl":
            continue

        rows: list[list[str]] = []
        for row_index, row in enumerate(child.findall(W + "tr")):
            cells: list[str] = []
            for cell_index, cell in enumerate(row.findall(W + "tc")):
                text = _paragraph_text(cell)
                cells.append(text)
                for token in TOKEN_RE.findall(text):
                    occurrences.append(
                        {
                            "token": token,
                            "location": (
                                f"表格 {table_index + 1} / "
                                f"第 {row_index + 1} 行第 {cell_index + 1} 列"
                            ),
                        }
                    )
            rows.append(cells)
        blocks.append({"type": "table", "rows": rows})
        table_headers.extend(row for row in rows if any(row))
        table_index += 1

    tokens: list[str] = []
    seen: set[str] = set()
    for occurrence in occurrences:
        token = occurrence["token"]
        if token not in seen:
            seen.add(token)
            tokens.append(token)

    financial_years: list[int] = []
    financial_items: list[str] = []
    for token in tokens:
        match = YEAR_TOKEN_RE.match(token)
        if not match:
            continue
        year = int(match.group("year"))
        item = match.group("item")
        if year not in financial_years:
            financial_years.append(year)
        if item not in financial_items:
            financial_items.append(item)
    financial_years.sort()

    customer_years: list[int] = []
    for row in table_headers:
        for cell in row:
            match = CUSTOMER_YEAR_RE.search(cell)
            if match:
                year = int(match.group("year"))
                if year not in customer_years:
                    customer_years.append(year)

    return {
        "tokens": tokens,
        "occurrences": occurrences,
        "blocks": blocks,
        "financial_years": financial_years,
        "financial_items": financial_items,
        "customer_years": customer_years,
        "table_count": table_index,
        "paragraph_count": paragraph_index,
    }


def render_docx_text(inspection: dict[str, Any]) -> str:
    output: list[str] = []
    for block in inspection["blocks"]:
        if block["type"] == "paragraph":
            output.append(block["text"])
            continue
        rows = block["rows"]
        if not rows:
            continue
        width = max(len(row) for row in rows)
        padded = [row + [""] * (width - len(row)) for row in rows]
        output.append("| " + " | ".join(padded[0]) + " |")
        output.append("| " + " | ".join(["---"] * width) + " |")
        for row in padded[1:]:
            output.append("| " + " | ".join(row) + " |")
    return "\n".join(output)


def _definition_matches(token: str, definition: dict[str, Any]) -> bool:
    if "match" in definition:
        return token == definition["match"]
    if "pattern" in definition:
        return re.fullmatch(definition["pattern"], token) is not None
    return False


def matching_definitions(token: str, template: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        definition
        for definition in template.get("field_definitions", [])
        if _definition_matches(token, definition)
    ]


def describe_token(token: str, template: dict[str, Any]) -> dict[str, Any] | None:
    matches = matching_definitions(token, template)
    return matches[0] if len(matches) == 1 else None


def validate_template_contract(
    catalog: dict[str, Any], template: dict[str, Any], inspection: dict[str, Any]
) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []

    if "field_list" in template or "full_text" in template:
        errors.append("目录仍包含 field_list/full_text；模板结构必须只从 DOCX 读取")

    tokens = inspection["tokens"]
    for token in tokens:
        matches = matching_definitions(token, template)
        if not matches:
            errors.append(f"DOCX 占位符缺少字段说明：{token}")
        elif len(matches) > 1:
            errors.append(f"DOCX 占位符匹配到多个字段说明：{token}")

    for index, definition in enumerate(template.get("field_definitions", []), start=1):
        matched = [token for token in tokens if _definition_matches(token, definition)]
        if not matched:
            label = definition.get("match") or definition.get("pattern")
            errors.append(f"字段说明未匹配真实 DOCX：#{index} {label}")

    company_token = template.get("company_token")
    if company_token not in tokens:
        errors.append(f"DOCX 缺少公司名称占位符：{company_token}")

    financial_years = inspection["financial_years"]
    customer_years = inspection["customer_years"]
    if not financial_years:
        warnings.append("DOCX 未发现年度财务占位符")
    if not customer_years:
        warnings.append("DOCX 未发现年度客户表头")

    return {
        "template": template["key"],
        "token_count": len(tokens),
        "definition_count": len(template.get("field_definitions", [])),
        "financial_years": financial_years,
        "customer_years": customer_years,
        "errors": errors,
        "warnings": warnings,
        "valid": not errors,
    }


def _parse_as_of_date(value: Any) -> date:
    if value in (None, ""):
        return date.today()
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return datetime.strptime(str(value).strip(), "%Y-%m-%d").date()


def _resolve_year_list(
    explicit: Any, source_years: list[int], as_of: date, descending: bool
) -> list[int]:
    count = len(source_years)
    if count == 0:
        return []
    if explicit:
        years = [int(year) for year in explicit]
        if len(years) != count:
            raise ValueError(f"年度数量必须为 {count}，当前收到 {len(years)}")
        if len(set(years)) != len(years):
            raise ValueError("年度配置不能包含重复年份")
        return sorted(years, reverse=descending)
    last_completed = as_of.year - 1
    years = list(range(last_completed - count + 1, last_completed + 1))
    return sorted(years, reverse=descending)


def resolve_periods(payload: dict[str, Any], inspection: dict[str, Any]) -> dict[str, Any]:
    periods = payload.get("periods") or {}
    as_of = _parse_as_of_date(periods.get("as_of_date") or payload.get("as_of_date"))
    financial_years = _resolve_year_list(
        periods.get("financial_years"),
        inspection["financial_years"],
        as_of,
        descending=False,
    )
    customer_years = _resolve_year_list(
        periods.get("customer_years"),
        inspection["customer_years"],
        as_of,
        descending=True,
    )
    return {
        "as_of_date": as_of.isoformat(),
        "financial_years": financial_years,
        "customer_years": customer_years,
        "financial_slot_map": dict(zip(inspection["financial_years"], financial_years)),
        "customer_slot_map": dict(zip(inspection["customer_years"], customer_years)),
    }


def parse_amount(value: Any, target_unit: str = "万元") -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    target_factor = UNIT_FACTORS.get(target_unit)
    if target_factor is None:
        raise ValueError(f"不支持的金额单位：{target_unit}")
    if isinstance(value, (int, float, Decimal)):
        return Decimal(str(value))
    text = str(value).strip()
    if not text or text in {"-", "—", "/", "无", "不适用"}:
        return None
    match = AMOUNT_RE.fullmatch(text)
    if not match:
        return None
    number = Decimal(match.group("number").replace(",", "").replace("，", ""))
    source_unit = match.group("unit") or target_unit
    return number * UNIT_FACTORS[source_unit] / target_factor


def _format_decimal(value: Decimal, decimals: int) -> str:
    quantum = Decimal("1") if decimals <= 0 else Decimal("1").scaleb(-decimals)
    rounded = value.quantize(quantum, rounding=ROUND_HALF_UP)
    text = format(rounded, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text


def normalize_amount(
    value: Any, target_unit: str = "万元", decimals: int = 2, include_unit: bool = False
) -> Any:
    parsed = parse_amount(value, target_unit)
    if parsed is None:
        return "" if value is None else value
    text = _format_decimal(parsed, decimals)
    return f"{text}{target_unit}" if include_unit else text


def normalize_amount_expression(
    value: Any, target_unit: str = "万元", decimals: int = 2
) -> Any:
    if value is None or isinstance(value, (int, float, Decimal)):
        return normalize_amount(value, target_unit, decimals, include_unit=True)
    text = str(value)

    def replace(match: re.Match[str]) -> str:
        if not match.group("unit"):
            return match.group(0)
        parsed = parse_amount(match.group(0), target_unit)
        if parsed is None:
            return match.group(0)
        return f"{_format_decimal(parsed, decimals)}{target_unit}"

    return AMOUNT_RE.sub(replace, text)


def parse_percentage_points(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, Decimal)):
        number = Decimal(str(value))
        return number * 100 if abs(number) <= 1 else number
    text = str(value).strip().replace("％", "%")
    if not text:
        return None
    try:
        if text.endswith("%"):
            return Decimal(text[:-1].strip())
        number = Decimal(text)
        return number * 100 if abs(number) <= 1 else number
    except InvalidOperation:
        return None


def normalize_percentage(value: Any, decimals: int = 2) -> Any:
    points = parse_percentage_points(value)
    if points is None:
        return "" if value is None else value
    return f"{_format_decimal(points, decimals)}%"


def parse_integer(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, (float, Decimal)) and Decimal(str(value)) % 1 == 0:
        return int(value)
    text = str(value).strip().replace(",", "").replace("，", "")
    match = re.fullmatch(r"([+-]?\d+)\s*(?:人|名)?", text)
    return int(match.group(1)) if match else None


def normalize_integer(value: Any) -> Any:
    parsed = parse_integer(value)
    if parsed is None:
        return "" if value is None else value
    return str(parsed)


def normalize_date(value: Any, separator: str = "-") -> Any:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.strftime(f"%Y{separator}%m{separator}%d")
    if isinstance(value, date):
        return value.strftime(f"%Y{separator}%m{separator}%d")
    text = str(value).strip()
    patterns = (
        r"(?P<year>\d{4})年(?P<month>\d{1,2})月"
        r"(?:(?P<day>\d{1,2})日)?(?P<suffix>.*)",
        r"(?P<year>\d{4})[./-](?P<month>\d{1,2})"
        r"(?:[./-](?P<day>\d{1,2}))?(?P<suffix>.*)",
        r"(?P<year>\d{4})(?P<suffix>.*)",
    )
    match = None
    for pattern in patterns:
        match = re.fullmatch(pattern, text)
        if match:
            break
    if not match:
        return value
    groups = match.groupdict()
    year = int(groups["year"])
    month = groups.get("month")
    day = groups.get("day")
    suffix = groups.get("suffix") or ""
    try:
        if day:
            normalized = date(year, int(month), int(day)).strftime(
                f"%Y{separator}%m{separator}%d"
            )
        elif month:
            date(year, int(month), 1)
            normalized = f"{year:04d}{separator}{int(month):02d}"
        else:
            normalized = f"{year:04d}"
    except ValueError:
        return value
    return normalized + suffix


def _amounts_close(
    left: Decimal, right: Decimal, config: dict[str, Any]
) -> bool:
    absolute = Decimal(str(config.get("amount_absolute_tolerance", 1)))
    relative = Decimal(str(config.get("amount_relative_tolerance", 0.005)))
    tolerance = max(absolute, max(abs(left), abs(right)) * relative)
    return abs(left - right) <= tolerance


def validate_project_consistency(
    values: dict[str, Any],
    yearly_customers: dict[str, Any],
    financials: dict[str, Any],
    validation_config: dict[str, Any],
    amount_unit: str,
) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []

    total_staff = parse_integer(values.get("{{企业员工总人数}}"))
    research_staff = parse_integer(values.get("{{研发人员数量}}"))
    stated_ratio = parse_percentage_points(values.get("{{研发人员占总员工比例}}"))
    if total_staff is not None and research_staff is not None and total_staff > 0:
        calculated = Decimal(research_staff) / Decimal(total_staff) * 100
        if stated_ratio is not None:
            tolerance = Decimal(
                str(validation_config.get("percentage_point_tolerance", 0.5))
            )
            passed = abs(calculated - stated_ratio) <= tolerance
            checks.append(
                {
                    "code": "research_staff_ratio",
                    "status": "pass" if passed else "fail",
                    "message": (
                        f"研发人员占比：填报 {_format_decimal(stated_ratio, 2)}%，"
                        f"按人数计算 {_format_decimal(calculated, 2)}%"
                    ),
                }
            )

    for raw_year, config in yearly_customers.items():
        year = str(raw_year)
        amounts = [
            parse_amount(customer.get("amount"), amount_unit)
            for customer in config.get("customers", [])
            if customer.get("amount") not in (None, "")
        ]
        listed_sum = sum((item for item in amounts if item is not None), Decimal("0"))
        all_numeric = bool(amounts) and all(item is not None for item in amounts)
        stated_top10 = parse_amount(config.get("top10_total"), amount_unit)
        annual_total = parse_amount(config.get("annual_total"), amount_unit)

        if all_numeric and stated_top10 is not None:
            passed = _amounts_close(listed_sum, stated_top10, validation_config)
            checks.append(
                {
                    "code": "customer_top10_sum",
                    "year": year,
                    "status": "pass" if passed else "fail",
                    "message": (
                        f"{year}年前十大客户合计：明细求和"
                        f" {_format_decimal(listed_sum, 2)}{amount_unit}，"
                        f"填报 {_format_decimal(stated_top10, 2)}{amount_unit}"
                    ),
                }
            )

        effective_top10 = stated_top10 if stated_top10 is not None else (
            listed_sum if all_numeric else None
        )
        if effective_top10 is not None and annual_total is not None:
            passed = effective_top10 <= annual_total or _amounts_close(
                effective_top10, annual_total, validation_config
            )
            checks.append(
                {
                    "code": "customer_total_not_above_revenue",
                    "year": year,
                    "status": "pass" if passed else "fail",
                    "message": (
                        f"{year}年前十大客户合计"
                        f" {_format_decimal(effective_top10, 2)}{amount_unit}，"
                        f"年度收入 {_format_decimal(annual_total, 2)}{amount_unit}"
                    ),
                }
            )

        financial_revenue = parse_amount(
            (financials.get(year) or {}).get("主营收入"), amount_unit
        )
        if annual_total is not None and financial_revenue is not None:
            passed = _amounts_close(annual_total, financial_revenue, validation_config)
            checks.append(
                {
                    "code": "annual_revenue_cross_check",
                    "year": year,
                    "status": "pass" if passed else "fail",
                    "message": (
                        f"{year}年客户表年度收入"
                        f" {_format_decimal(annual_total, 2)}{amount_unit}，"
                        f"财务表主营收入 {_format_decimal(financial_revenue, 2)}{amount_unit}"
                    ),
                }
            )

    for raw_year, data in financials.items():
        year = str(raw_year)
        current_assets = parse_amount(data.get("流动资产金额"), amount_unit)
        noncurrent_assets = parse_amount(data.get("非流动资产金额"), amount_unit)
        current_liabilities = parse_amount(data.get("流动负债金额"), amount_unit)
        noncurrent_liabilities = parse_amount(data.get("非流动负债金额"), amount_unit)
        equity = parse_amount(data.get("股东权益金额"), amount_unit)
        if None not in {
            current_assets,
            noncurrent_assets,
            current_liabilities,
            noncurrent_liabilities,
            equity,
        }:
            assets = current_assets + noncurrent_assets
            liabilities_equity = current_liabilities + noncurrent_liabilities + equity
            passed = _amounts_close(assets, liabilities_equity, validation_config)
            checks.append(
                {
                    "code": "balance_sheet_equation",
                    "year": year,
                    "status": "pass" if passed else "fail",
                    "message": (
                        f"{year}年资产合计 {_format_decimal(assets, 2)}{amount_unit}，"
                        f"负债及权益合计 {_format_decimal(liabilities_equity, 2)}{amount_unit}"
                    ),
                }
            )

    return checks
