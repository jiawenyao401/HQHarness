"""Offline integration contract. Uses only Python 3.9+ and the bundled fixtures."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "scripts/archive.py"
FIX = ROOT / "tests/fixtures"
PAYLOAD = {"中文 目录/说明.txt": "离线解压测试\n".encode(), "empty.txt": b"", "data.bin": bytes(range(256)) * 33}


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def noise(length, seed):
    mask = (1 << 64) - 1
    x = (seed * 0x9E3779B97F4A7C15 & mask) | 1
    result = bytearray()
    for _ in range(length):
        x ^= x << 13 & mask
        x ^= x >> 7
        x ^= x << 17 & mask
        result.append(x & 255)
    return bytes(result)


class OfflineContract(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="offline archive 中文 ")
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        self.zip = self.work / "资料 包.zip"
        with zipfile.ZipFile(self.zip, "w", zipfile.ZIP_DEFLATED) as z:
            for name, data in PAYLOAD.items():
                z.writestr(name, data)

    def run_cli(self, *args, code=0, env=None):
        child_env = dict(os.environ)
        child_env.pop("HATCHZIP_PASSWORD", None)
        if env:
            child_env.update(env)
        p = subprocess.run([sys.executable, "-I", "-S", str(CLI), *map(str, args)],
                           capture_output=True, text=True, env=child_env, timeout=90)
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        try:
            result = json.loads(p.stdout)
        except ValueError:
            self.fail("Not JSON: " + p.stdout + p.stderr)
        self.assertEqual(result["ok"], code == 0, result)
        return result

    def assert_payload(self, dest, payload=PAYLOAD):
        for name, data in payload.items():
            self.assertEqual((dest / name).read_bytes(), data, name)

    def extract_preserved(self, archive, dest=None, **kwargs):
        before = {p: digest(p) for p in archive.parent.iterdir() if p.is_file()}
        dest = dest or archive.parent / "out"
        result = self.run_cli("extract", archive, "--output", dest, **kwargs)
        self.assertEqual(result["output"], str(dest.resolve()))
        for p, h in before.items():
            self.assertTrue(p.exists(), str(p))
            self.assertEqual(digest(p), h, str(p))
        self.assertFalse(any(".hatchzip" in p.name for p in archive.parent.iterdir()))
        return dest

    def test_doctor_and_no_external_packages(self):
        r = self.run_cli("doctor")
        self.assertEqual(r["engine"], "hatchzip 0.1.9")
        self.assertTrue(r["integrity_verified"])

    def test_network_is_denied_when_required(self):
        if os.environ.get("OFFLINE_REQUIRED") != "1":
            self.skipTest("Set OFFLINE_REQUIRED=1 inside network-denied sandbox")
        with self.assertRaises(PermissionError):
            with socket.socket() as sock:
                sock.connect(("1.1.1.1", 443))

    def test_zip_unicode_empty_and_bytes(self):
        self.assert_payload(self.extract_preserved(self.zip))

    def test_default_output(self):
        r = self.run_cli("extract", self.zip)
        self.assert_payload(Path(r["output"]))
        self.assertEqual(Path(r["output"]).name, "资料 包.extracted")

    def test_list_check_test_are_read_only(self):
        before = {p.name: digest(p) for p in self.work.iterdir()}
        for action in ("list", "check", "test"):
            with self.subTest(action=action):
                self.run_cli(action, self.zip)
                self.assertEqual(before, {p.name: digest(p) for p in self.work.iterdir()})

    def test_rar4_rar5_solid_passwords_and_volumes(self):
        cases = ["rar4", "rar5", "rar4-solid", "rar5-solid", "rar4-pw", "rar5-pw", "rar5-hp", "rar4-hp-set", "rar5-hp-set"]
        expected = {"game/d.pak": noise(6000, 9), "game/config/settings.ini": b"volume=7\n" * 2000,
                    "game/empty.txt": b"", "game/naïve résumé/日本語.txt": b"unicode names survive\n"}
        expected.update({"game/many/file%02d.txt" % i: ("file number %d\n" % i).encode() for i in range(10)})
        for name in cases:
            with self.subTest(format=name):
                folder = self.work / name
                shutil.copytree(FIX / "upstream/rar" / name, folder)
                archive = folder / ("set.part1.rar" if (folder / "set.part1.rar").exists() else "set.rar")
                if name in ("rar4", "rar5"):
                    # Start from a non-first volume as an actual user may do.
                    archive = folder / ("set.r00" if name == "rar4" else "set.part2.rar")
                dest = self.extract_preserved(archive, env={"HATCHZIP_PASSWORD": "secret"})
                self.assert_payload(dest, expected)
                if name in ("rar4", "rar5"):
                    for i, (n, size) in enumerate((("a.pak", 30000), ("b.pak", 20000), ("c.pak", 36000), ("e.pak", 6000))):
                        self.assertEqual((dest / "game" / n).read_bytes(), noise(size, i + 1))

    def test_7z_codecs_and_solid(self):
        cases = ["solid-lzma2", "non-solid", "copy", "codec-lzma", "codec-deflate", "codec-bzip2", "codec-ppmd", "codec-zstd", "codec-bcj"]
        x = 12345
        rand = bytearray()
        for _ in range(3000):
            x = (x * 1103515245 + 12345) & 0x7fffffff
            rand.append((x >> 16) & 255)
        codec_expected = {"game/text.txt": "".join("line %d: the quick brown fox jumps over the lazy dog\n" % i for i in range(400)).encode(),
                          "game/noise.bin": bytes(rand), "game/tool.exe": b"MZ" + bytes(range(256)) * 20}
        for name in cases:
            with self.subTest(codec=name):
                folder = self.work / name
                folder.mkdir()
                archive = folder / (name + ".7z")
                shutil.copy(FIX / "sevenz" / archive.name, archive)
                dest = self.extract_preserved(archive)
                content = {str(p.relative_to(dest)): digest(p) for p in dest.rglob("*") if p.is_file() and not p.is_symlink()}
                self.assertTrue(content)
                if name.startswith("codec-"):
                    self.assert_payload(dest, codec_expected)
                else:
                    # Golden hashes were independently decoded with macOS libarchive.
                    expected = json.loads((FIX / "expected-7z.json").read_text())[archive.name]
                    self.assertEqual(content, expected)

    def test_7z_encryption_and_password_file(self):
        pw = self.work / "password.txt"
        pw.write_text("secret\n")
        for name in ("encrypted-header", "encrypted-data"):
            with self.subTest(crypto=name):
                folder = self.work / name
                folder.mkdir()
                archive = folder / (name + ".7z")
                shutil.copy(FIX / "sevenz" / archive.name, archive)
                self.run_cli("test", archive, "--password-file", pw)
                self.extract_preserved(archive, env={"HATCHZIP_PASSWORD": "secret"})

    def test_zipcrypto(self):
        archive = self.work / "encrypted.zip"
        shutil.copy(FIX / "zipcrypto.zip", archive)
        dest = self.extract_preserved(archive, env={"HATCHZIP_PASSWORD": "test-secret"})
        self.assertEqual((dest / "secret.txt").read_bytes(), b"locked data\n")

    def test_tar_gzip_xz(self):
        for suffix, mode in ((".tar", "w"), (".tar.gz", "w:gz"), (".tar.xz", "w:xz")):
            with self.subTest(format=suffix):
                folder = self.work / suffix[1:]
                folder.mkdir()
                archive = folder / ("fixture" + suffix)
                with tarfile.open(archive, mode) as t:
                    for name, data in PAYLOAD.items():
                        entry = tarfile.TarInfo(name)
                        entry.size = len(data)
                        t.addfile(entry, io.BytesIO(data))
                self.assert_payload(self.extract_preserved(archive))

    def test_split_7z_and_zip(self):
        for source in (FIX / "sevenz/solid-lzma2.7z", self.zip):
            with self.subTest(format=source.suffix):
                folder = self.work / ("split" + source.suffix)
                folder.mkdir()
                data = source.read_bytes()
                step = max(1, len(data) // 3)
                for i, offset in enumerate(range(0, len(data), step), 1):
                    (folder / ("set" + source.suffix + ".%03d" % i)).write_bytes(data[offset:offset+step])
                archive = folder / ("set" + source.suffix + ".002")
                dest = self.extract_preserved(archive)
                self.assertTrue(any(dest.rglob("*.txt")))

    def test_existing_and_symlink_destination_refused(self):
        for name, kind in (("existing", "dir"), ("linked", "link")):
            with self.subTest(kind=kind):
                dest = self.work / name
                if kind == "dir":
                    dest.mkdir()
                    (dest / "keep.txt").write_text("unchanged")
                else:
                    dest.symlink_to(self.work / "absent", target_is_directory=True)
                r = self.run_cli("extract", self.zip, "-o", dest, code=1)
                self.assertEqual(r["error"], "destination_exists")
        self.assertEqual((self.work / "existing/keep.txt").read_text(), "unchanged")

    def test_wrong_or_missing_password_no_destination(self):
        archive = FIX / "sevenz/encrypted-header.7z"
        for env in ({}, {"HATCHZIP_PASSWORD": "wrong-secret"}):
            with self.subTest(env=bool(env)):
                dest = self.work / "out"
                self.run_cli("extract", archive, "-o", dest, env=env, code=5)
                self.assertFalse(dest.exists())

    def test_missing_rar_volume(self):
        folder = self.work / "broken"
        shutil.copytree(FIX / "upstream/rar/rar5", folder)
        (folder / "set.part2.rar").unlink()
        before = {p: digest(p) for p in folder.iterdir()}
        r = self.run_cli("extract", folder / "set.part1.rar", "-o", folder / "out", code=1)
        self.assertFalse((folder / "out").exists())
        for p, h in before.items():
            self.assertEqual(digest(p), h)

    def test_traversal_and_absolute_zip_paths(self):
        for name in ("../escape.txt", "folder/../../escape.txt", "..\\escape.txt"):
            with self.subTest(path=name):
                archive = self.work / "unsafe.zip"
                with zipfile.ZipFile(archive, "w") as z:
                    z.writestr(name, b"must not escape")
                self.run_cli("extract", archive, "-o", self.work / "out", code=1)
                self.assertFalse((self.work / "escape.txt").exists())
                self.assertFalse((self.work / "absolute-escape.txt").exists())

    def test_absolute_zip_path_is_normalized_inside_destination(self):
        outside = self.work / "absolute-escape.txt"
        for i, name in enumerate((str(outside), "C:/escape.txt")):
            with self.subTest(name=name):
                archive = self.work / ("absolute%d.zip" % i)
                with zipfile.ZipFile(archive, "w") as z:
                    z.writestr(name, b"inside only")
                dest = self.extract_preserved(archive, self.work / ("out%d" % i))
                self.assertFalse(outside.exists())
                files = [p for p in dest.rglob("*") if p.is_file()]
                self.assertEqual(len(files), 1)
                self.assertEqual(files[0].read_bytes(), b"inside only")

    def test_runtime_integrity_and_zip_permission_repair(self):
        copied = self.work / "copied skill"
        shutil.copytree(ROOT, copied)
        import platform
        architecture = "arm64" if platform.machine() in ("arm64", "aarch64") else "x86_64"
        metadata = json.loads((copied / "references/provenance.json").read_text())
        binary = copied / metadata["platforms"][platform.system() + "-" + architecture]
        binary.chmod(0o600)
        args = [sys.executable, "-I", "-S", str(copied / "scripts/archive.py"), "doctor"]
        repaired = subprocess.run(args, capture_output=True, text=True)
        self.assertEqual(repaired.returncode, 0, repaired.stdout + repaired.stderr)
        self.assertTrue(os.access(binary, os.X_OK))
        with binary.open("ab") as f:
            f.write(b"tampered")
        modified = subprocess.run(args, capture_output=True, text=True)
        self.assertEqual(modified.returncode, 1)
        self.assertEqual(json.loads(modified.stdout)["error"], "integrity_failed")

    def test_crc_failure_is_never_success_and_original_is_kept(self):
        archive = self.work / "crc.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_STORED) as z:
            z.writestr("data.txt", b"0123456789")
        data = bytearray(archive.read_bytes())
        data[30 + len("data.txt")] ^= 1
        archive.write_bytes(data)
        before = digest(archive)
        dest = self.work / "crc-out"
        result = self.run_cli("extract", archive, "-o", dest, code=4)
        self.assertEqual(digest(archive), before)
        self.assertEqual(result["partial_output"], str(dest.resolve()))

    def test_timeout_is_non_success(self):
        dest = self.work / "timeout-out"
        self.run_cli("extract", self.zip, "-o", dest, "--timeout", "0.000001", code=124)
        self.assertFalse(dest.exists())

    def test_invalid_timeout_is_json_not_traceback(self):
        for value in ("inf", "-inf", "nan", "0", "-1", "1e300"):
            with self.subTest(value=value):
                r = self.run_cli("list", self.zip, "--timeout=" + value, code=2)
                self.assertEqual(r["error"], "invalid_timeout")

    def test_unsupported_platform_is_explicit(self):
        script = "import importlib.util; s=importlib.util.spec_from_file_location('adapter', %r); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.platform.system=lambda:'UnsupportedOS'; m.sys.argv=['archive.py','doctor']; m.main()" % str(CLI)
        run = subprocess.run([sys.executable, "-I", "-S", "-c", script], capture_output=True, text=True)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("UnsupportedOS", run.stderr)

    def test_tar_symlink_escape_writes_nothing_outside(self):
        archive = self.work / "links.tar"
        outside = self.work / "outside"
        outside.mkdir()
        with tarfile.open(archive, "w") as t:
            link = tarfile.TarInfo("link")
            link.type = tarfile.SYMTYPE
            link.linkname = str(outside)
            t.addfile(link)
            file = tarfile.TarInfo("link/escape.txt")
            file.size = 6
            t.addfile(file, io.BytesIO(b"unsafe"))
        self.run_cli("extract", archive, "-o", self.work / "out", code=1)
        self.assertFalse((outside / "escape.txt").exists())

    def test_corrupt_and_truncated(self):
        archive = self.work / "bad.zip"
        archive.write_bytes(self.zip.read_bytes()[:30])
        result = self.run_cli("extract", archive, "-o", self.work / "out", code=1)
        self.assertFalse((self.work / "out").exists())

    def test_not_found_and_unsupported(self):
        self.run_cli("list", self.work / "missing.rar", code=1)
        bad = self.work / "plain.txt"
        bad.write_text("not an archive")
        self.run_cli("test", bad, code=1)

    def test_cli_does_not_accept_destructive_flags(self):
        for option in ("--replace", "--yes", "--delete-archive"):
            with self.subTest(option=option):
                p = subprocess.run([sys.executable, str(CLI), "extract", str(self.zip), option], capture_output=True, text=True)
                self.assertEqual(p.returncode, 2)
        self.assertTrue(self.zip.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
