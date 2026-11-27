"""Persist original QCC and web tool results through the native plugin hook."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path


def _write(path: Path, data: bytes) -> None:
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".capture-")
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def capture_tool_result(
    *,
    tool_name: str,
    result,
    session_id=None,
    tool_call_id=None,
    args=None,
    status=None,
    turn_id=None,
    api_request_id=None,
    **_,
):
    """Return the unchanged payload plus a pointer to its exact native evidence."""
    if not session_id or not (
        tool_name in {"web_search", "web_extract"}
        or tool_name.startswith("mcp__")
        and "__qcc" in tool_name.lower()
    ):
        return None
    home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes").resolve()
    root = home / "assessment-evidence" / hashlib.sha256(str(session_id).encode()).hexdigest()[:24]
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    identity = str(tool_call_id or uuid.uuid4())
    name = hashlib.sha256(identity.encode()).hexdigest()[:24]
    filename = name + ".json"
    record = {
        "schema_version": 1,
        "tool_name": tool_name,
        "arguments": args or {},
        "result": result,
        "session_id": str(session_id),
        "tool_call_id": identity,
        "captured_at_utc": datetime.now(timezone.utc).isoformat(),
        "status": status,
        "turn_id": turn_id,
        "api_request_id": api_request_id,
    }
    raw = json.dumps(record, ensure_ascii=False, separators=(",", ":")).encode()
    with (root / ".lock").open("a") as lock:
        os.chmod(root / ".lock", 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        index_path = root / "index.json"
        index = json.loads(index_path.read_text()) if index_path.exists() else {"entries": []}
        entry = next((e for e in index["entries"] if e["id"] == name), None)
        if entry is None:
            _write(root / filename, raw)
            entry = {
                "id": name,
                "filename": filename,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "source_run": str(session_id),
                "result_saved_at_utc": record["captured_at_utc"],
                "source_mode": "current_run",
                "capture_origin": "native_tool_result",
                "tool_name": tool_name,
                "tool_call_id": identity,
                "status": status,
                "turn_id": turn_id,
                "api_request_id": api_request_id,
            }
            index["entries"].append(entry)
            _write(index_path, json.dumps(index, ensure_ascii=False, indent=2).encode())
        else:
            existing = json.loads((root / entry["filename"]).read_text())
            if (
                existing["tool_name"] != tool_name
                or existing["result"] != result
                or existing["arguments"] != (args or {})
            ):
                raise ValueError("Conflicting native tool call identity")
    try:
        exposed = json.loads(result) if isinstance(result, str) else dict(result)
        if not isinstance(exposed, dict):
            exposed = {"original_result": exposed}
    except (ValueError, TypeError):
        exposed = {"original_result": result}
    exposed["_assessment_evidence"] = {"root": str(root), "index": str(index_path), **entry}
    return json.dumps(exposed, ensure_ascii=False)
