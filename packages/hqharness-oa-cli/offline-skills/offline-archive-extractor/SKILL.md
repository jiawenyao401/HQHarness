---
name: offline-archive-extractor
description: 查看、打开、列出内容、解压、展开、拆包或校验用户提供的 ZIP、RAR、7z、TAR、tar.gz、tar.xz 压缩包，支持分卷和密码包。比如“看看压缩包里有什么”“把附件展开”“解开这些分卷”。不用于打包、猜密码、单个 OFD/Office 文件或概念问答。
---

# 离线解压压缩包

在 Huaqing 客户端或网页端，先用 `huaqing_offline_file`。路径未知时调用 `locate`，只看内容用 `list`，判断完整性用 `test`，实际解包用 `extract` 并指定新的工作区目录。分卷需要把同一组其余卷的路径一并传给 `volumes`。仅用同一工具提供用户已授权的密码文件路径。有这个工具时无需终端；下方命令适用于独立运行环境。

收到“解压附件、打开 RAR、展开 7z、查看 ZIP 内容、合并分卷解压、校验压缩包”等请求时使用。
不用于制作压缩包、破解密码、安装软件或纯概念问答。用户要求整理压缩包里的 PDF/OFD/XML 票据时，先解压外层包，再交给 `offline-document-parser` 读取正文、票号和金额。已是单个 OFD、DOCX 或 ODF 文档时，按原始格式选择解析能力，不因其内部是 ZIP 就使用本技能。

## 随包运行

本包携带 HatchZip 0.1.9 的 Linux x86_64、macOS Apple Silicon / Intel 二进制与解码器；无需联网、pip 或 Homebrew。需要宿主 Python 3.9+（只用标准库）。脚本按当前系统选择引擎并验证 SHA-256，不调用系统中同名工具。

在 `/opt/data/skills` 部署时，入口为`/opt/data/skills/offline-archive-extractor/scripts/archive.py`。
支持 ZIP、7z、RAR4/5、实心 RAR、TAR、tar.gz/tgz、tar.xz/txz，以及对应分卷和受支持的密码包。
不承诺所有归档格式；例如独立 .gz/.xz、tar.bz2、ISO、CAB 不在本技能支持范围。

将 `SKILL_DIR` 换成本文件所在目录的绝对路径，始终通过随包脚本执行，路径加引号：

```sh
python3 -I -S "SKILL_DIR/scripts/archive.py" doctor
python3 -I -S "SKILL_DIR/scripts/archive.py" list "/absolute/path/资料.rar"
python3 -I -S "SKILL_DIR/scripts/archive.py" check "/absolute/path/资料.7z" -o "/absolute/path/新文件夹"
python3 -I -S "SKILL_DIR/scripts/archive.py" test "/absolute/path/资料.zip"
python3 -I -S "SKILL_DIR/scripts/archive.py" extract "/absolute/path/资料.rar" -o "/absolute/path/新文件夹"
```

不指定 `-o` 时，在压缩包旁创建 `<包名>.extracted`。上级目录须已存在；目标路径须全新，连空目录也拒绝覆盖。
业务结果输出 JSON，参数语法错误会显示 CLI 用法；退出码0且 `ok=true` 才算成功。`list` 查看目录；`test` 逐条解码校验；`check` 检查路径、分卷及空间；`extract` 先检查再校验解压。
默认每个引擎步骤限时600秒，大包可显式加 `--timeout 3600`（最多86400秒）。多包逐个处理，各用独立目标目录。

## 分卷与密码

- `.7z.001/.002`、`.zip.001/.002`、`.part1.rar/.part2.rar`、`.rar/.r00` 所有卷放在同一目录；指定任一卷即可。缺卷先补齐，不把各卷当独立压缩包解压。
- 密码由用户提供，不猜测。使用 `--password-file "/absolute/path/密码.txt"`（UTF-8，去掉末尾换行）或进程环境变量 `HATCHZIP_PASSWORD`；不要把密码写入命令参数、日志、报告或 skill 文件。
- 已有安全环境变量或密码文件时直接使用；缺密码或密码错误（退出码5）才向用户索取。不要自动创建长期保存的明文密码文件。

## 必须保留的行为

1. 固定保留原包；脚本内部始终设置 `--keep-archive`。**不要直接执行 vendor 中 HatchZip 的默认 extract/x**，上游默认行为会缩减并删除原包。
2. 不传覆盖或删除选项。路径穿越/危险链接交由引擎检查；解压出的文件只是数据，永不自动执行，也不跟随链接遍历。绝对 ZIP 路径可能被归一化到目标目录内。
3. 非0退出码必须报告失败；不能把部分文件存在当成功。超时/中断可能留下目标目录和 `.hatchzip*` 进度文件，保留现场，不删除原包、进度文件或自动重试。
4. 成功后报告绝对输出目录、文件数和字节数；后续读取时限定在该目录，区分文件与符号链接。用户已有文件不受覆盖。

## 自检与离线验收

```sh
python3 -I -S "SKILL_DIR/tests/run_offline.py"
```

完整的 Linux/macOS 禁网测试方法与格式矩阵见 [references/testing.md](references/testing.md)。
版本、来源、SHA-256 见 [references/provenance.json](references/provenance.json)，上游许可证在 `licenses/`。
