import argparse
import json

from template_contract import (
    inspect_docx,
    load_catalog,
    resolve_template,
    template_path,
    validate_template_contract,
)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="校验真实 DOCX、字段目录和字段说明是否一致"
    )
    parser.add_argument("--template", default="project")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出校验结果")
    args = parser.parse_args()

    catalog = load_catalog()
    template = resolve_template(catalog, args.template)
    path = template_path(template)
    inspection = inspect_docx(path)
    result = validate_template_contract(catalog, template, inspection)

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        status = "通过" if result["valid"] else "失败"
        print(f"[{status}] {template['template_name']}")
        print(f"DOCX：{path}")
        print(f"唯一占位符：{result['token_count']}")
        print(f"字段说明规则：{result['definition_count']}")
        print(f"财务年度槽位：{result['financial_years']}")
        print(f"客户年度槽位：{result['customer_years']}")
        for warning in result["warnings"]:
            print(f"[警告] {warning}")
        for error in result["errors"]:
            print(f"[错误] {error}")

    return 0 if result["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
