import argparse
import json
import sys

from template_contract import (
    describe_token,
    inspect_docx,
    load_catalog,
    render_docx_text,
    resolve_template,
    template_path,
    validate_template_contract,
)


def print_menu(catalog):
    print("========== 文书起草 ==========")
    print("当前可用模板：")
    for index, (key, item) in enumerate(catalog["templates"].items(), start=1):
        print(f"{index} / {key} - {item['template_name']}")


def build_field_records(template, inspection):
    """Build the ordered field contract from the inspected DOCX."""
    fields = []
    occurrences = inspection["occurrences"]
    for token in inspection["tokens"]:
        definition = describe_token(token, template) or {}
        locations = [item["location"] for item in occurrences if item["token"] == token]
        location = definition.get("location") or locations[0]
        if len(locations) > 1:
            location = f"{location}（DOCX中出现{len(locations)}次）"
        fields.append(
            {
                "token": token,
                "location": location,
                "description": definition.get("description", "[缺少字段说明]"),
                "value_kind": definition.get("value_kind", "unknown"),
            }
        )
    return fields


def print_fields(template, inspection):
    print(f"\n===== 当前模板：{template['template_name']} =====")
    print("字段顺序与占位符均直接读取真实 DOCX。")
    print("| 序号 | DOCX位置 | 标准占位符 | 字段说明 | 类型 |")
    print("| ---- | -------- | ---------- | -------- | ---- |")

    for index, field in enumerate(
        build_field_records(template, inspection),
        start=1,
    ):
        print(
            f"| {index} | {field['location']} | `{field['token']}` | "
            f"{field['description']} | {field['value_kind']} |"
        )


def print_format_rules(catalog):
    print("\n===== 全局格式规范 =====")
    for index, rule in enumerate(catalog["format_config"], start=1):
        print(f"{index}. {rule}")


def print_full_text(template, inspection):
    print(f"\n===== {template['template_name']} DOCX原文 =====")
    print(render_docx_text(inspection))


def load_selected(template_key):
    catalog = load_catalog()
    template = resolve_template(catalog, template_key)
    inspection = inspect_docx(template_path(template))
    result = validate_template_contract(catalog, template, inspection)
    if not result["valid"]:
        details = "；".join(result["errors"])
        raise ValueError(f"模板一致性校验失败：{details}")
    return catalog, template, inspection


def build_json_contract(catalog, template, inspection):
    """Return a machine-readable contract derived from the live DOCX."""
    return {
        "template": template["key"],
        "template_name": template["template_name"],
        "fields": build_field_records(template, inspection),
        "format_rules": list(catalog.get("format_config", [])),
    }


def interactive_main():
    catalog = load_catalog()
    print_menu(catalog)
    selected = input("请输入模板编号（直接回车默认 project）：").strip() or "project"
    catalog, template, inspection = load_selected(selected)
    print_fields(template, inspection)
    print_format_rules(catalog)
    export_option = input("是否输出真实 DOCX 原文？1=是，2=否：").strip()
    if export_option == "1":
        print_full_text(template, inspection)
    print("\n处理完成。")


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--template", help="1/project/project_filing_template")
    parser.add_argument("--export-full", action="store_true")
    parser.add_argument("--show-menu", action="store_true")
    parser.add_argument(
        "--json",
        action="store_true",
        help="输出从真实 DOCX 派生的机器可读字段契约",
    )
    args = parser.parse_args()

    if args.json and not args.template:
        parser.error("--json 必须与 --template 一起使用")
    if args.json and (args.export_full or args.show_menu):
        parser.error("--json 不得与 --export-full 或 --show-menu 同时使用")

    if not args.template:
        interactive_main()
        return

    catalog, template, inspection = load_selected(args.template)
    if args.json:
        print(
            json.dumps(
                build_json_contract(catalog, template, inspection),
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    if args.show_menu:
        print_menu(catalog)
    print_fields(template, inspection)
    print_format_rules(catalog)
    if args.export_full:
        print_full_text(template, inspection)


if __name__ == "__main__":
    main()
