"""Read DOCX with exactly the annotation engine's absolute source line numbers."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys
import zipfile
import xml.etree.ElementTree as ET


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True)
    parser.add_argument('--offset', type=int, default=1)
    parser.add_argument('--limit', type=int, default=500)
    args = parser.parse_args()
    if args.offset < 1 or not 1 <= args.limit <= 500:
        parser.error('offset >= 1 and 1 <= limit <= 500 required')
    path = Path(args.input)
    if not path.is_absolute():
        parser.error('input must be an absolute attachment path')
    spec = importlib.util.spec_from_file_location('contract_annotation', Path(__file__).with_name('annotate-contract-docx.py'))
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    with zipfile.ZipFile(path) as document:
        root = ET.fromstring(document.read('word/document.xml'))
    records = module.read_file_lines(root)
    page = records[args.offset - 1:args.offset - 1 + args.limit]
    following = args.offset + len(page)
    print(json.dumps({'path': str(path), 'total_lines': len(records),
                     'lines': [{'line': item.number, 'text': item.text} for item in page],
                     'next_offset': following if following <= len(records) else None}, ensure_ascii=False))


if __name__ == '__main__':
    main()
