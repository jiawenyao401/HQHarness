#!/usr/bin/env python3
"""Offline, source-preserving HatchZip adapter. Python 3.9+, standard library only."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


class ArchiveError(Exception):
    def __init__(self, error, message, code=1, **details):
        self.result = dict(ok=False, error=error, message=message, **details)
        self.code = code


def fail(error, message, code=1, **details):
    raise ArchiveError(error, message, code, **details)


def bundled_engine():
    metadata = json.loads((ROOT / "references/provenance.json").read_text())
    arch = {"arm64": "arm64", "aarch64": "arm64", "AMD64": "x86_64"}.get(platform.machine(), platform.machine())
    key = platform.system() + "-" + arch
    relative = metadata["platforms"].get(key)
    if not relative:
        fail("unsupported_platform", "此包支持 macOS Apple Silicon / Intel、Linux x86_64；当前平台: " + key)
    binary = ROOT / relative
    if not binary.is_file():
        fail("runtime_missing", "随包解压引擎缺失，请重新解压完整技能包。")
    expected = metadata["runtime_sha256"][relative]
    actual = hashlib.sha256(binary.read_bytes()).hexdigest()
    if actual != expected:
        fail("integrity_failed", "随包引擎 SHA-256 不匹配，请使用完整原始技能包。")
    if not os.access(binary, os.X_OK):
        # Some ZIP installers discard executable mode. Only fix this verified bundled binary.
        binary.chmod(binary.stat().st_mode | 0o100)
    return binary, key


def default_output(archive):
    name = re.sub(r"\.\d{3,}$", "", archive.name)
    name = re.sub(r"\.part\d+\.rar$", "", name, flags=re.I)
    name = re.sub(r"\.(?:tar\.gz|tar\.xz|tgz|txz|tar|zip|7z|rar|r\d{2,})$", "", name, flags=re.I)
    return archive.parent / ((name or "archive") + ".extracted")


def run_engine(binary, action, archive, password, timeout, output=None):
    command = [str(binary), action, str(archive)]
    if action in ("extract", "check"):
        command.append("--keep-archive")
        if output is not None:
            command += ["--output", str(output)]
    if action == "extract":
        command.append("--verify-first")
    env = dict(os.environ)
    # Never inherit upstream debugging/fault-injection variables or prompt interactively.
    for key in list(env):
        if key.startswith("HATCHZIP_"):
            del env[key]
    if password is not None:
        env["HATCHZIP_PASSWORD"] = password
    env.update(NO_COLOR="1", TERM="dumb")
    try:
        run = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True,
                             encoding="utf-8", errors="replace", env=env, timeout=timeout)
    except subprocess.TimeoutExpired:
        fail("timeout", "操作超时；已停止引擎。若已有部分输出，请保留现场，勿自动重试。", 124,
             output=str(output) if output is not None else None)
    def scrub(text):
        return text.replace(password, "[REDACTED]") if password else text
    if run.returncode:
        code = run.returncode if run.returncode in (1, 2, 3, 4, 5, 130) else 1
        fail({3: "insufficient_space", 4: "damaged_archive", 5: "password_required_or_wrong", 130: "interrupted"}.get(code, "engine_failed"),
             scrub(run.stderr.strip() or run.stdout.strip()), code, engine_output=scrub(run.stdout),
             output=str(output) if output is not None else None)
    return scrub(run.stdout.strip())


def parse_args():
    parser = argparse.ArgumentParser(description="离线查看、校验、解压 RAR / 7z / ZIP / TAR，始终保留原压缩包。")
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("doctor", help="检查平台、引擎和完整性")
    for action in ("list", "check", "test", "extract"):
        p = sub.add_parser(action)
        p.add_argument("archive", help="压缩包路径，分卷可指定任一卷；所有卷须位于同一目录")
        p.add_argument("--password-file", help="UTF-8 密码文件；也可设置 HATCHZIP_PASSWORD 环境变量")
        p.add_argument("--timeout", type=float, default=600, help="每个引擎步骤的秒数上限（大于0，最多86400，默认600）")
        if action in ("check", "extract"):
            p.add_argument("-o", "--output", help="新的目标目录；extract 拒绝任何已存在路径")
    return parser.parse_args()


def main():
    args = parse_args()
    binary, target = bundled_engine()
    if args.action == "doctor":
        run = subprocess.run([str(binary), "--version"], capture_output=True, text=True, check=True, timeout=10)
        return dict(ok=True, engine=run.stdout.strip(), platform=target, integrity_verified=True,
                    python=platform.python_version(), third_party_python_packages=0)
    if not math.isfinite(args.timeout) or not 0 < args.timeout <= 86400:
        fail("invalid_timeout", "--timeout 必须是大于0且不超过86400的有限秒数。", 2)
    archive = Path(args.archive).expanduser().resolve()
    if not archive.is_file():
        fail("archive_not_found", "找不到压缩文件: " + str(archive))
    password = os.environ.get("HATCHZIP_PASSWORD")
    if args.password_file:
        secret_file = Path(args.password_file).expanduser()
        if secret_file.stat().st_size > 65536:
            fail("password_file_too_large", "密码文件超过64 KiB。")
        password = secret_file.read_text(encoding="utf-8").rstrip("\r\n")
    output = None
    reserved = False
    if args.action in ("check", "extract"):
        raw = Path(os.path.abspath(os.path.expanduser(args.output))) if args.output else default_output(archive)
        if args.action == "extract" and os.path.lexists(raw):
            fail("destination_exists", "目标路径已存在，请选择新的文件夹；不会覆盖。", output=str(raw))
        if not raw.parent.is_dir():
            fail("destination_parent_missing", "目标的上级目录不存在: " + str(raw.parent))
        output = raw.parent.resolve() / raw.name
        # A kept archive's journal must never be mistaken for a new extraction.
        stem = re.sub(r"(?:\.part\d+\.rar|\.r\d+|\.\d{3,})$", "", archive.name, flags=re.I)
        journals = [p for p in archive.parent.iterdir() if p.name.startswith(stem) and ".hatchzip" in p.name]
        if journals:
            fail("existing_progress", "发现已有解压进度，请保留现场并先核对原任务，勿自动重试。",
                 progress_files=[str(p) for p in journals])
    try:
        if args.action == "extract":
            # Validate names, volume completeness, password and available space before creating output.
            run_engine(binary, "check", archive, password, args.timeout, output)
            try:
                output.mkdir(mode=0o700, exist_ok=False)
            except FileExistsError:
                fail("destination_exists", "目标路径已存在，请选择新的文件夹；不会覆盖。", output=str(output))
            reserved = True
        text = run_engine(binary, args.action, archive, password, args.timeout, output)
    except ArchiveError as e:
        e.result.update(action=args.action, archive=str(archive), archive_mode="keep")
        if reserved:
            e.result.update(partial_output=str(output), message=e.result["message"] + "\n已保留目标目录与进度文件，请勿将部分输出当作完成。")
        raise
    result = dict(ok=True, action=args.action, archive=str(archive), archive_mode="keep", engine_output=text)
    if output is not None:
        result["output"] = str(output)
    if args.action == "extract":
        files, size, links = 0, 0, 0
        for directory, dirs, names in os.walk(output, followlinks=False):
            for name in dirs + names:
                path = Path(directory) / name
                if path.is_symlink():
                    links += 1
                elif path.is_file():
                    files += 1
                    size += path.stat().st_size
        result.update(files=files, bytes=size, links=links)
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except ArchiveError as exc:
        print(json.dumps(exc.result, ensure_ascii=False))
        sys.exit(exc.code)
    except KeyboardInterrupt:
        print(json.dumps(dict(ok=False, error="interrupted", message="操作已中断；请保留部分输出和进度文件，勿自动重试。"), ensure_ascii=False))
        sys.exit(130)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        print(json.dumps(dict(ok=False, error="runtime_error", message=str(exc)), ensure_ascii=False))
        sys.exit(1)
