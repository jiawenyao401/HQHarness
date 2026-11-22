# 离线验证

Linux x86_64 / macOS 均可在技能目录执行：

```sh
python3 -I -S tests/run_offline.py
```

Linux 通过 Python 标准库 ctypes 对当前测试进程树应用 seccomp，拒绝 socket/connect/sendto/sendmsg；不修改主机或运行中的其他进程。macOS 使用下述 sandbox-exec。网络断言必须实际收到 PermissionError。

测试仅需 Python 3.9+ 和随包引擎、样本；默认额外预留2 GB空闲空间，测试目录应位于空间充足的磁盘。下方是 macOS 命令：

```sh
/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  /usr/bin/env OFFLINE_REQUIRED=1 \
  /usr/bin/python3 -I -S -m unittest discover -s tests -p test_offline.py -v
```

`-I -S` 禁用用户站点包与 site 加载；网络限制由子进程继承。测试中实际连接 1.1.1.1:443，必须收到 PermissionError，因此不是只设置“离线”环境变量。

测试覆盖 ZIP（中文名、空文件、二进制、ZipCrypto）、7z（LZMA/LZMA2、Deflate、BZip2、PPMd、Zstd、BCJ、加密文件名/数据）、RAR4/5（分卷、实心、密码、加密文件名）、TAR/tar.gz/tar.xz，以及 ZIP/7z 分卷。

失败路径覆盖缺卷、密码错误、损坏包、路径穿越、链接逃逸、目标已存在、不可用平台/引擎完整性等。实际自动测试用例以 `tests/test_offline.py` 为准；平台与完整性需要对复制后的技能运行，勿破坏已安装包。

RAR 样本来自 HatchZip 官方测试，密码为 `secret`；expected 内容依据官方 `crates/cli/tests/rar.rs` 与 `common/mod.rs` 独立生成并逐字节比较。
7z 编码器样本依据官方 `crates/cli/tests/codecs.rs` 生成 expected 内容；其他 7z 的 expected-7z.json 由 macOS bsdtar 独立解码生成，运行测试时逐文件核对 SHA-256。ZipCrypto 样本已随包携带。测试无需 bsdtar、zip、pip 或下载样本。

只测试宿主机器对应的引擎。包中另一架构的二进制不会因被打包或校验哈希而被视为已完成实际运行测试。
