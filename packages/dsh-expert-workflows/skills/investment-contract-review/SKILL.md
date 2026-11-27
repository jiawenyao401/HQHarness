---
name: investment-contract-review
description: 用户上传一份或多份关联投资交易 DOCX 合同，并提出“帮我审一下投资合同”“审核这些投资相关的合同”“对投资合同审核”“在投资合同原文批注”“投资合同生成批注版”等要求时使用。适用于增资协议、股东协议、股权转让协议、章程、补充协议、投资协议、合伙或基金文件的单文件及跨文件联合审查；通过 RAGFlow 法律知识库核对法律条款，识别合同内部及跨文件风险，并在相关原句或最小必要短语上添加 Word 批注，生成投资合同批注版 DOCX。
---

# 投资合同原文批注审查 V4

## 执行约定

执行任务前完整读取本技能正文，按本技能的流程和按需加载规则读取所需资料，再处理用户材料。技能或必读资料读取失败时，停止相关任务并向用户说明原因，不凭记忆替代规则或继续执行。


批注只运行 `scripts/annotate-contract-docx.py`。不要先读全部 reference。条款风险仍由模型判断。

## 强制边界

只审核用户本轮上传的 DOCX 附件，不搜索其他目录，不询问文件名、方法或输出格式。多个附件默认属于同一交易文件包并联合审查。未指定立场时站在投资方；只有文件或用户信息能够证明受监管身份时，才启用对应监管规则。

不得覆盖、重命名或改写原文件。每份源合同最多生成一个批注副本；除大型多文件模式的内部 `FILE_LEDGER`、每份合同最多两版临时批注清单以及内置脚本自动维护的隐藏预检状态外，不得生成 Markdown、PDF、提取文本、台账、矩阵、JSON、日志或其他产物。输出 DOCX 只允许在原文范围上增加 Word 原生批注，不得在正文末尾、签署页后、附录、表格或新章节中追加“审核意见”“审查报告”“风险提示”等文本，也不得修改、删除或替换正文。

当前 Agent 不得临时编写或运行 Python、JavaScript、Shell、`script.py`、解压或转换程序。只允许：

1. 通过 DSH 进程工具执行内置 `scripts/read_contract.py` 读取附件；
2. 按顺序逐文件建立台账并检查跨文件一致性；
3. 执行内置 `scripts/retrieve-legal-clauses.sh`；
4. 每次审查读取系统时间并固定工作区与审查批次 ID；
5. 大型多文件模式的子任务用DSH 文件写入工具将完整 `FILE_LEDGER` 写入主 Agent 指定的唯一结果路径；
6. 用DSH 文件写入工具在本轮审查批次目录写入每份合同最多两个不可覆写的临时批注清单 `.txt`；
7. 执行内置 `scripts/annotate-contract-docx.py` 写入 Word 原生批注。

成功生成 DOCX 后，批注脚本必须自动删除两版清单和隐藏预检状态。内置批注脚本只依赖 Python 标准库。使用部署提供的 `python3`；不得检查或安装 `lxml`、`python-docx` 等依赖，不得执行 `pip` 或新建虚拟环境。不得自行修改或读取内置脚本源码，也不得使用 `execute_code`、`python-docx`、通用 OCR 或其他文档技能代替本流程。

终端命令实行白名单：只允许执行本技能明确给出的只读 `read_contract.py`、读取系统时间的命令、以 `bash scripts/retrieve-legal-clauses.sh ...` 形式调用法律检索脚本，以及以 `python3 scripts/annotate-contract-docx.py ...` 形式执行预检、生成、验收和清理。`.sh` 文件必须由 `bash` 执行，绝对不得交给 `python3`。除上述命令外，不得执行 `sed`、`cat`、`head`、`tail`、`grep`、`rg`、`find`、`ls`、`shasum`、`unzip`、`cp`、`mv`、`rm` 或其他探查、修改、测试、清理命令；不得通过终端查看脚本源码、TXT 内容、DOCX 内部结构或隐藏状态。

DSH 文件写入工具 只能创建大型多文件模式的指定 `FILE_LEDGER` 和临时 `.txt` 批注清单，绝对不得用它创建或改写 DOCX。Agent 主动创建的全部临时和中间文件都必须位于 `<工作区>/.dsh-expert-results/<审查批次ID>/`，不得写入 `/tmp`、桌面、下载目录、当前工作目录或随机 `subagent-summary` 路径。第一次预检失败时，只能根据错误编号定向补读并新建第二版清单，不得 patch 或覆盖第一版；第二次预检后不得再修改清单。不得安装依赖、切换 Python、创建第二个处理脚本、调用 `execute_code` 或改用其他工具。脚本不可执行或规定流程仍失败时必须如实报告；严禁以 `python-docx`、通用文档工具或正文末尾追加意见作为降级方案。

执行任何内置脚本前，先把命令工作目录设置为当前 `SKILL.md` 所在的技能根目录。本文中的 `scripts/...` 均相对该目录解析；不得硬编码技能的安装绝对路径，也不得假设技能安装在某个用户目录。

## 运行批次与临时目录

以当前会话获准工作区为 `<工作区>`，读取系统时间作为 `<审查批次ID>`。全部中间文件写入 `<工作区>/.dsh-expert-results/<审查批次ID>/`；最终批注版写入源文件所在目录（需该目录可写），否则报告权限缺口。

## 附件路径与读取

逐字符复制本轮附件上下文提供的绝对路径，不得根据显示名重新拼接、补空格、删字符、改目录或搜索同名文件。建立文件台账时保留原始绝对路径。

使用 DSH 进程工具执行 `python3 scripts/read_contract.py --input "附件绝对路径" --offset 1 --limit 500` 读取 DOCX。输出包含全文绝对行号、总行数和 next_offset，必须连续读取到全文结束；TXT/MD 的 DSH 行号不能用于 Word 批注。该只读脚本与批注引擎共用同一行号算法。读取出错时核对原始附件路径，正确路径仍失败则报告失败。

## 多文件模式

DSH 中按附件顺序逐份完整读取，记录各文件 FILE_LEDGER，再做跨文件一致性矩阵。不要调用 Hermes 的 delegate_task、live_transcripts 或猜测子任务摘要目录。大文件按上述分页读，记录已读范围；上下文不足时保存已核实台账，明确尚未完成的文件。

## 联合审查与法律检索

按实际交易事实选择交易结构、出资交割、公司治理、特殊权利、股权流转、陈述保证与赔偿、基金合伙、国资监管、境外投资和争议执行等模块。重点核对主体、定义、金额、估值、持股比例、付款、交割、治理门槛、回购、清算优先、反稀释、转让、赔偿、解除和文件效力顺序。

完成跨文件矩阵后读取 [references/ragflow-api.md](references/ragflow-api.md)。合并相同法律问题，普通交易最多形成6个核心问题，一次传给：

```bash
bash scripts/retrieve-legal-clauses.sh '法律问题1' '法律问题2' ...
```

只对证据为空、明显无关或缺少法条正文的问题补充调用一次。首次调用连接失败时只允许由内置脚本完成其既定重试；仍失败则标记“知识库不可用”，合同一致性和商业风险可以继续审查，但全部法律结论改为“需人工复核”，不得改用其他 API、反复探测服务或依据模型记忆补写法条。RAGFlow 只提供法律证据，当前 Agent统一完成：

```text
合同事实 → 法律适用条件 → 法条证据 → 是否符合 → 风险等级 → 修改建议
```

确定性法律结论必须匹配主体、组织类型、交易方向、行为、有效时间和全部构成要件。知识库证据不足时标记“需人工复核”，不得依据模型记忆补写条款。不得推断国有身份、控制关系、基金性质、审批状态或交易背景。

## 批注选择与定位

每份文件原则上最多添加15条具有实际影响的批注。合并同一条款、同一事实和同一法律问题，不为纯措辞偏好、已被其他文件明确补充的安排或没有实际影响的重复问题添加批注。

每条批注必须具有：

- 唯一风险编号；
- 风险等级：高风险、中风险、低风险或需人工复核；
- 文件名和条款号；
- 实际包含问题原句的精确 `read_contract.py` 全文绝对行号；
- 从该行逐字复制的4至120字问题原句或最小必要短语；
- 问题原句或短语在该行中的出现序号，唯一时为1；
- 问题、法律或合同依据、修改建议；
- 使用知识库时保留完整 document ID、chunk ID 和实际分数。

跨文件冲突应在所有直接受影响文件的相关条款处分别添加批注，并在批注中写明另一文件名和条款号。只有 `SOURCE_LINE` 与 `TARGET` 能够共同锁定当前文件原文的结论才可写入批注；定位失败时优先采用预检返回的唯一候选行，没有唯一候选时才按记录行号定向补读，不得猜测位置。

批注必须精确选中有问题的一句话或最小必要短语，不得默认选中整段。`SOURCE_LINE` 只负责锁定 `read_contract.py` 对应的 Word 段落和段内行；`TARGET` 负责确定 Word 中实际高亮范围。目标文本不得跨行或跨段；在该行重复时优先扩大目标使其唯一，无法扩大时填写实际 `TARGET_OCCURRENCE`。缺失条款没有可直接选中的原文时，选择与该缺失事项最相关的现有句子或标题作为目标，并在批注正文中明确说明“本批注针对缺失安排”。同一段落中不同且不重叠的目标分别生成批注；相同或相互重叠的目标合并，避免重复气泡。

## 逐文件状态机与失败熔断

跨文件矩阵和法律检索完成后，为每份源文件单独维护下列状态；状态只允许从左向右前进，不得回退、跳过或重新开始：

```text
PENDING → MANIFEST_V1_WRITTEN → PREFLIGHT_1
PREFLIGHT_1 ready → GENERATING
PREFLIGHT_1 repair_required → MANIFEST_V2_WRITTEN → PREFLIGHT_2
PREFLIGHT_2 can_generate=true → GENERATING
GENERATING success → VERIFYING → COMPLETED
任一熔断条件 → FAILED
```

第一轮预检只有 `ready` 才能直接进入 `GENERATING`；只有 `repair_required` 且 `retry_allowed=true` 才能进入 `MANIFEST_V2_WRITTEN`。第二轮预检后不得再创建、覆盖、patch 或删除任何清单，不得回到第一版，也不得执行第三次预检。生成命令一旦执行，无论成功或失败，都不得再次生成同一源文件。

出现下列任一情形时，当前文件立即进入 `FAILED`：

- 第二轮预检返回 `exhausted`；
- 任一轮返回 `can_generate=false` 且 `retry_allowed=false`；
- 生成命令返回非零状态、拒绝重复生成或提示已经 `generation_attempted`；
- 验收结果缺少任一成功条件；
- 规定的清单、源文件或输出路径不可用。

进入 `FAILED` 后，先读取脚本 JSON。返回 `action=continue_next_file` 时立即处理下一份附件；返回中无论 `temporary_cleaned` 为 true 或 false，都表示脚本已经尝试过自动清理，不得再次执行清理。只有失败发生在脚本尚未进入预检或生成流程、结果中完全没有 `temporary_cleaned` 字段时，才允许执行一次本技能规定的 `--cleanup-temporary` 命令。不得读取或搜索脚本源码、删除或伪造隐藏状态、改写 v1/v2、创建测试清单、拆分批注二分试验、再次预检、再次生成、调用 `execute_code` 或换用其他 DOCX 工具。清理失败不得重试或改用 `rm`；只记录错误并继续下一文件。一个文件失败不得阻止尚未处理的其他文件。

## 生成 Word 批注版

生成前读取 [references/annotation-manifest.md](references/annotation-manifest.md)。每份合同先用DSH 文件写入工具创建不可覆写的第一版清单：

```text
<工作区>/.dsh-expert-results/<审查批次ID>/investment-contract-review-<序号>-v1.txt
```

写入前必须在当前上下文中逐项完成该规范顶部的“强制写入前自检”。任何一项不通过时先在内存中修正，不得先写入残缺清单并把预检当作格式检查器。一次性写入完整 v1 后不得再次打开、覆盖或 patch；只有预检明确允许修正时，才一次性写入完整 v2。

确认命令工作目录是当前技能根目录，然后先执行预检。预检会真实模拟 Word 批注范围但不写 DOCX，并在同一批次目录自动维护隐藏状态；同一源文件最多预检两次：

```bash
python3 scripts/annotate-contract-docx.py \
  '<源文件绝对路径>' \
  --manifest '<第一版清单绝对路径>' \
  --preflight \
  --author 'AI合同审查'
```

严格按预检 JSON 处理：

- `status=ready` 且 `action=generate`：立即用第一版清单生成，不再补读或修改；
- `status=repair_required` 且 `retry_allowed=true`：只修正 `rejected` 中的风险编号；`target-not-at-source-line` 存在唯一候选行时直接改为该行，无唯一候选时才按既有行号定向补读，全部补读不超过2000个中文字符。保留所有已通过区块，修正失败区块后用 DSH 文件写入工具 新建 `...-v2.txt`，不得 patch、覆盖或删除 v1；再对 v2 执行一次相同的 `--preflight`；
- 第二次返回 `status=ready`：用 v2 生成；
- 第二次返回 `status=ready_with_skips`：不得再修改清单，直接用 v2 生成；脚本只写入 `valid_ids`，并在结果的 `skipped_annotations` 中如实列出仍失败编号；
- `status=exhausted` 或 `can_generate=false` 且 `retry_allowed=false`：脚本自动清理临时清单和状态，并返回 `action=continue_next_file`；立即处理下一文件，不得再次清理、生成或第三次预检。

输出文件放在源文件所在目录，命名为：

```text
<去掉.docx后的源文件名>-批注版-YYYYMMDD-HHMMSS.docx
```

只有最后一次预检返回 `can_generate=true` 时，才使用同一份未经改动的最后版清单生成。把本轮初始化取得的审查批次 ID 原样传入 `--batch-id`；脚本自行在源文件目录生成规范文件名，不得传递或自行选择输出路径。脚本会校验清单哈希和预检状态，拒绝未预检、预检后又修改、第三次预检或重复生成：

```bash
python3 scripts/annotate-contract-docx.py \
  '<源文件绝对路径>' \
  --manifest '<最后一版清单绝对路径>' \
  --batch-id '<审查批次ID>' \
  --author 'AI合同审查' \
  --delete-manifest
```

脚本只使用 Python 标准库。它复现原生 `read_contract.py` 的 DOCX 行号顺序，先按 `SOURCE_LINE` 锁定 Word 段落和段内行，再按 `TARGET` 与 `TARGET_OCCURRENCE` 精确切分 Word 文本 run，只选中问题原句或短语；不进行模糊匹配或跨行猜测。同一段落中不同目标分别生成真实 Word 批注，相同或重叠目标合并。生成成功后，`--delete-manifest` 自动删除 v1、v2 和隐藏状态。

生成命令返回成功后，必须再执行一次只读验收：

```bash
python3 scripts/annotate-contract-docx.py \
  '<输出DOCX绝对路径>' \
  --verify-only \
  --source '<源文件绝对路径>'
```

只有验收输出同时包含 `"is_true_word_comments": true`、`"comments":` 大于0且 `"body_text_unchanged": true`，才可把文件交付给用户。这表示 DOCX 内存在 `word/comments.xml`、正文中存在成对的 `commentRangeStart/commentRangeEnd/commentReference`，并且源文件与批注版正文可见文本完全一致。缺少任一条件都视为失败，删除错误输出，不得声称已生成批注版。

生成过程失败时，脚本自动删除错误输出和临时文件，以非零状态返回包含 `status=failed`、`action=continue_next_file`、`temporary_cleaned` 和 `reason` 的 JSON；严格执行其动作，不得诊断脚本或重试。独立验收失败的输出不得交付；只报告残留路径，不得使用 `rm` 或其他命令自行删除。任务完成或达到终止条件后立即回复用户，不得启动技能复盘、`skill_manage`、memory 写入或其他后台维护工作。

## 最终回复

最终只列出生成成功的 DOCX 绝对路径、每份文件的批注数量、被脚本跳过的风险编号和不超过5条核心风险摘要；单份文件失败时给出脚本最后错误。不得创建或提供 Markdown 报告，不得展示临时清单、知识库原始响应或 API Key。声明批注结果不替代执业律师正式法律意见。
