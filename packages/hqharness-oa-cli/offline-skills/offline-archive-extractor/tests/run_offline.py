"""Run the bundled integration suite with network denied only for this process tree."""
import ctypes
import errno
import os
from pathlib import Path
import platform
import subprocess
import sys

root = Path(__file__).resolve().parent
if platform.system() == "Darwin":
    command = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)",
               "/usr/bin/env", "OFFLINE_REQUIRED=1", sys.executable, "-I", "-S", str(root / "test_offline.py")]
    sys.exit(subprocess.call(command))
if platform.system() != "Linux" or platform.machine() != "x86_64":
    raise SystemExit("Offline test network filter supports macOS or Linux x86_64.")


class Filter(ctypes.Structure):
    _fields_ = [("code", ctypes.c_ushort), ("jt", ctypes.c_ubyte), ("jf", ctypes.c_ubyte), ("k", ctypes.c_uint)]


class Program(ctypes.Structure):
    _fields_ = [("length", ctypes.c_ushort), ("filters", ctypes.POINTER(Filter))]


# Native x86_64 seccomp: deny socket/connect/sendto/sendmsg. Inherited by child execs.
# This has no effect on the running chat, gateway or any other process.
instructions = [Filter(0x20, 0, 0, 0)]  # BPF_LD W ABS: seccomp_data.nr
for syscall in (41, 42, 44, 46):
    instructions += [Filter(0x15, 0, 1, syscall), Filter(0x06, 0, 0, 0x00050000 | errno.EPERM)]
instructions += [Filter(0x06, 0, 0, 0x7fff0000)]  # SECCOMP_RET_ALLOW
array = (Filter * len(instructions))(*instructions)
program = Program(len(array), array)
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(38, 1, 0, 0, 0) != 0 or libc.prctl(22, 2, ctypes.byref(program), 0, 0) != 0:
    raise OSError(ctypes.get_errno(), "Could not apply offline test seccomp filter")
os.environ["OFFLINE_REQUIRED"] = "1"
os.execv(sys.executable, [sys.executable, "-I", "-S", str(root / "test_offline.py")])
