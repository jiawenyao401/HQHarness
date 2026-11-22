#!/usr/bin/env python3
"""Read OFD invoice batches with one verified XML dependency setup."""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

script = Path(__file__).resolve().with_name("parse.py")
spec = importlib.util.spec_from_file_location("huaqing_ofd_parser", script)
parser = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parser)

if not 1 <= len(sys.argv[1:]) <= 10:
    raise SystemExit("Expected one to ten OFD paths.")

try:
    parser.dependencies({"defusedxml"})
except parser.ParseError as exc:
    print(json.dumps({"ok": False, "error": {"code": exc.code, "message": str(exc)}}))
    raise SystemExit(2)

files = []
for argument in sys.argv[1:]:
    path = Path(argument)
    try:
        if path.stat().st_size > 32 * 1024 * 1024:
            raise parser.ParseError("LIMIT_EXCEEDED", "OFD input exceeds 32 MiB.")
        data = path.read_bytes()
        value = parser.parse_ofd(data, parser.Budget(200000), 128 * 1024 * 1024)
        files.append({"ok": True, **value, "input_sha256": hashlib.sha256(data).hexdigest()})
    except (parser.ParseError, OSError, ValueError, KeyError, RecursionError, parser.zipfile.BadZipFile) as exc:
        files.append({"ok": False, "error": {"code": getattr(exc, "code", "PARSE_ERROR"), "message": str(exc)}})
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
print(json.dumps({"ok": all(file["ok"] for file in files), "files": files}, ensure_ascii=False, separators=(",", ":")))
