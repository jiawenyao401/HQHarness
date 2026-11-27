---
name: project-assessment
description: 基于立项说明书、内部项目 BP、项目简报、访谈纪要等材料，对拟投资项目开展证据驱动的项目研判；通过平台授权的企查查 `qcc` MCP 核验项目主体及核心人员的工商、股权、司法、执行、失信、行政处罚、经营异常、历史沿革和关联风险，再验证业务描述、产品技术、客户与商业化、行业空间和竞争格局，输出红线结论、证据缺口、待核实问题及推进建议。用于"项目研判、项目核验、立项研判、投前研判、业务真实性核查、竞品分析、行业竞争力分析、是否继续推进"等请求；
---

# 项目研判

## 执行约定

执行任务前完整读取本技能正文，按本技能的流程和按需加载规则读取所需资料，再处理用户材料。技能或必读资料读取失败时，停止相关任务并向用户说明原因，不凭记忆替代规则或继续执行。

在 DSH 中，先调用原生 `skill` 工具加载 `project-assessment`，再做检索与报告生成；不要寻找旧 Hermes 的 `skill_view`、`vision_analyze` 或自拼模型名。PDF 优先一次提取全文；只将关键图表页渲染为图片，用原生 `read_image` 在当前已声明支持图片的模型路由读取。读图失败时保留原始错误并将该项记为未核验，不循环重试整本 PDF，不推断未读到的图表数字。网页出现会员登录或工具报错，均不是有效工商核验。

报告 JSON 使用 `verification` 逐项声明 `registration`（工商主体）、`ownership`（股权穿透）、`judicial`（司法风险）、`bp_visual`（BP图表）。每项包含 `status`，取值为 `verified`、`unverified`、`failed`、`not_provided` 或 `not_applicable`；已核验项提供真实索引中的 `evidence_ids`，其余提供 `reason`。即使某项不适用也需说明范围，不能等同已核验。渲染器拒绝把报错/登录页证据用于已核验项；存在未核验事项时拒绝“核验已完成”“证据链充分”等无范围限定的成功表述，并在首页自动列出核验边界。证据一致性检查不能替代模型对业务事实的审查。原生加载、脚本渲染和 `.docx` 文件检查均成功后才能交付；失败时明确说明未完成。


工商查询优先走平台授权的 `qcc` MCP，先读取 [企查查 MCP 调用规则](references/qcc-mcp-rules.md)。本技能在沙箱内执行，查询完成后用原生 DSH 文件写入工具 原样保存可见的完整工具返回，用系统工具计算实际文件哈希与保存时间，再用原生 DSH 文件写入工具 写入已有快照契约要求的索引，明确记为已保存查询快照；已有受信 `_assessment_evidence` 时可直接核验并使用，不能假定存在插件回调或 `project_assessment_evidence` 工具。不得编造原始结果、来源会话或调用标识，不新增查询补证。报告用 `scripts/render_report.py` 渲染。不要先读全部 reference。证据判断、红线和结论仍由模型完成。

把项目材料中的陈述视为"待验证主张"，通过外部数据和多来源证据形成可追溯的研判结论。默认执行"主体合规门槛 + 业务与行业竞争力"两阶段分析。

---

## 按需加载规则（控制 token）

本 SKILL 总文件量较大，**禁止一次性预加载所有 references**。按当前任务按需读取：

| 当前任务 | 必读 references |
| --- | --- |
| 任何企查查查询 | `references/qcc-mcp-rules.md`；子规范仅提供业务流程 |
| 主体核验 / 实控人 / 股权穿透 | `references/qcc/strip-profile-qcc/SKILL.md` 或 `ic-memo-qcc/SKILL.md` |
| 主体合规一票否决 | `references/qcc/compliance-screening-qcc/SKILL.md` |
| 历史沿革 / 工商变更 / 档位识别 | `references/qcc/history-evolution-qcc/SKILL.md` |
| 投委会备忘录 / 评级 | `references/qcc/ic-memo-qcc/SKILL.md` |
| 出 `.docx` 报告 | `references/report-template.md` + `references/report-typography.md` |
| 行业为 AI | `references/industry-ai.md` |
| 业务真实性 / 红线分级 / 证据规则 | 按需读 `business-assessment.md` / `compliance-gates.md` / `evidence-policy.md` / `claim-verification.md` / `industry-competition.md` / `research-depth.md` |

---

## qcc 工具调用铁律（强制 · 不可绕过）

所有企查查查询优先通过平台授权的 `qcc` MCP 执行，严格遵守 [qcc-mcp-rules.md](references/qcc-mcp-rules.md)：先发现实际工具及参数，确认唯一主体，再按需查询；风险先扫后钻，失败不等于无风险，付费请求不自动重试。禁止要求用户提供上游密钥或绕过平台计费。

`references/qcc/` 子规范中的 CLI 命令只表达业务核验步骤；MCP 模式不得执行这些命令，其工具映射必须以当前 MCP 目录为准。仅在用户明确指定独立 CLI 兼容模式时按 [qcc-cli-rules.md](references/qcc-cli-rules.md) 执行。没有授权的 MCP 时列出未核验事项，不静默切换数据入口。

---

## 报告排版铁律（强制 · 不可绕过）

最终交付 `.docx` 按 [references/report-typography.md](references/report-typography.md) 生成（页面设置 / 字体规范 / 混排 run 拆分 / 引号规范化 / python-docx 模板 / `fmt_all(doc)` 统一格式化），大纲按 [references/report-template.md](references/report-template.md) 章节填充。`.docx` 输出后再以对话消息单独发送《企业目前未提供的材料清单》（纯文本 + ✅/❌，不嵌入报告）。

用户明确授权仅使用已有真实查询快照、禁止新增接口调用时，使用 [report-template.md 的快照 JSON 交付契约](references/report-template.md#快照-json-交付契约)。无需初始化或再次调用 qcc；每项标明来源轮次和保存时间，人员保持未实时核验。模型负责真实证据分析并用原生 DSH 文件写入工具 一次写入完整业务 JSON，调用 [`scripts/render_report.py`](scripts/render_report.py) 生成报告。禁止分段覆盖同一 Python 脚本、用预写结论替代业务分析，或把快照当成本轮实时成功。

---

## 股权穿透树状图展示规范（强制 · 不可绕过）

股权穿透章节（股东结构、实际控制人、对外投资、董监高历史持股平台等）**不得**继续以纯表格 / 纯文字段落呈现，**必须以图片形式（PNG）渲染后插入 `.docx`**。条款：

1. **必须调用脚本渲染图片并插入 `.docx`**：使用仓库内可执行脚本 [`scripts/render_equity_tree.py`](scripts/render_equity_tree.py)，提供三类 API：
   - 数据结构：`EquityNode(name, nature, ratio, note, children, _evidence_id)`；
   - 渲染 PNG：`render_equity_tree_png(root, out_png, title, prefer="graphviz")`（首选 graphviz，自动 fallback matplotlib）；
   - 插入 docx：`insert_tree_image(doc, png_path, caption, width_cm=14.5)`。

   调用骨架（具体实现见脚本）：

   ```python
   import sys
   sys.path.insert(0, "<skill_dir>/scripts")
   from render_equity_tree import (
       EquityNode, render_equity_tree_png, insert_tree_image,
   )
   from docx import Document

   # 按 qcc 返回的股东 / 实控人 / 持股平台数据构造 EquityNode 树
   root = EquityNode(name="张三", nature="controller")
   target = EquityNode(name="目标公司有限公司", ratio="47.6955%", nature="target")
   root.add_child(target)
   target.add_child(EquityNode(name="A 持股平台", ratio="20.0000%", nature="platform"))

   # 渲染 PNG
   png = render_equity_tree_png(
       root,
       out_png="<报告名>_assets/equity_tree_3.0-a.png",
       title="实控人 → 目标公司股权穿透主干图",
   )

   # 插入到 .docx（默认四周型环绕，保证图片完整显示；如需嵌入型传 wrap="inline"）
   doc = Document()
   insert_tree_image(doc, png, "实控人 → 目标公司股权穿透主干图", wrap="square")
   doc.save("项目研判报告_<项目简称>_<YYYYMMDD>.docx")
   ```

   **禁止**用 Unicode 框线字符（`├─`、`└─`、`│`、`─`）在 Word 段落里手绘；**禁止**只输出 markdown 表格代替图片。
2. **必须层级缩进画树**：按"实控人 / 目标公司 / 直接股东 / 间接股东 / 持股平台 / 嵌套层"自上而下展开；不得只列平铺括号 `(间接)` 标签。
3. **每节点显示要素**：`股东名称 + 持股比例（原值） + 节点性质（实际控制人 / 目标公司 / 直接持股 / 间接持股 / 持股平台）`。
4. **中间层持股平台必须可见并标注控制关系**——树状图必须显式画出「实控人 → 持股平台 A → 目标公司」这条链；穿透链中如有多个持股平台，必须分多分支画出。
5. **环状持股与重复持股折叠**：同一主体在树状图中重复出现时，只保留首次出现，后续出现合并到首次出现的位置并标注「（已在第 N 层展示）」，不得无限递归。
6. **未取到的间接层**（接口未返回明确控制路径）必须在该分支节点写「⚠ 接口未给间接层 · 仅取到直接持股 {原值%}」，并保留「总持股 {原值%}（含直接 + 间接）」一行说明，**严禁自行相乘各层百分比反推路径**（见 [ic-memo-qcc](references/qcc/ic-memo-qcc/SKILL.md) "穿透零重构铁律"）。
7. **截断深度**：标准研判不超过 5 层（含目标公司本身），深度研判不超过 8 层；超过部分折叠为「… 共 X 层嵌套」并指向同一章节图编号；折叠节点在图片中以浅灰文字「（折叠 N 层）」标注。
8. **图片样式要求**：PNG 默认 DPI ≥ 200，宽度自适应 A4 页面正文区（约 14.5 cm）；节点用圆角矩形，按 `nature` 区分配色（实控人 / 目标公司 / 持股平台 / 直接 / 间接）；连线箭头方向自上而下（实控人 → 目标公司）；中文字体优先 `Microsoft YaHei` 或 `SimHei`，保证中文不出现方框。
9. **`.docx` 落地形态**：每幅树状图以独立图片段（`add_picture()` + 居中对齐）落地，图片下方必须紧跟一行图注（宋体小三号，居中）；**图片段与图注段必须 `first_line_indent = 0`、`space_before = space_after = 0`**，避免继承正文缩进而与图错位排版（这是"图片被文字覆盖"现象的根因）；树状图与紧随的明细表（按层级展开时使用的引用表）成对出现，二者缺一不可。**图注不再前置章节编号**（如不再写作 "图 3.0-a ……"，改为直接写 "实控人 → 目标公司股权穿透主干图"）。
   - **图片环绕方式默认"四周型（square）"**——`insert_tree_image()` 默认 `wrap="square"`：图片作为浮动对象与下方图注合并到同一段（图片在上、图注紧随其下），相对页面 `margin` 居中、`relativeFrom="paragraph"` 锚定到当前段，可保证图片按原宽度完整显示，**不再出现嵌入型被压缩的截断**；如确需嵌入型（每张图独立成段），显式传 `wrap="inline"`。
10. **同时给两份视图**：报告正文中给"完整树状图（含全部层级）"，页面宽展示不下时拆为"主干图 + 子树图"两幅，分别落为两张图片段落。
11. **适用范围**：本规范覆盖所有出现"股权结构 / 实际控制人 / 实控人路径 / 受益所有人 / 持股平台 / 对外投资 / 历史股东"等章节，无论调用 [strip-profile-qcc](references/qcc/strip-profile-qcc/SKILL.md) 还是 [ic-memo-qcc](references/qcc/ic-memo-qcc/SKILL.md) 输出的报告均适用。

下属子 SKILL 的骨架模板已按本规范同步修订，不再使用旧 Unicode 框线结构。

### 自检（强制）

每次生成报告前，必须执行 `scripts/render_equity_tree.py self-check --out-dir <临时目录>`。使用部署提供的 `python3`。自检失败时先保留错误并核对解释器与依赖，不得自动执行 apt、brew、pip 或创建临时虚拟环境。自检通过后方可生成股权穿透图。

---

## 输入

优先读取用户提供的立项说明书、项目 BP、项目简报、访谈纪要、财务资料和内部投资工作指引。缺少材料时，先根据项目名称、企业主体和用户描述建立最小研判范围。

开始前确认或推断：

- 项目主体、核心关联主体与核心人员；
- 本轮研判所处阶段：立项前 / 立项后 / 尽调前 / 投决前；
- 用户最关心的决策：继续推进 / 补充材料 / 暂缓 / 排除；
- 可使用的数据源和截止日期。

读取 [research-depth.md](references/research-depth.md) 自动选择快速 / 标准 / 深度研判，并在输出开头说明所选深度和原因。

---

## 工作流

### 1. 解析材料并建立核验清单

提取主体、团队、产品、技术、客户、收入、市场、竞品、融资和合规等关键主张。为每项主张记录材料原文、验证目标、建议数据源和当前证据状态。

### 2. 锚定主体

先按 [qcc-mcp-rules.md](references/qcc-mcp-rules.md) 发现当前实例已获授权的企查查 MCP 工具和参数。简称、品牌名先查询候选并确认唯一主体，再获取工商、股权、实控人及核心人员信息。按 [qcc-integration.md](references/qcc-integration.md) 吸收业务字段与证据；`references/qcc/` 子规范作为内部作业手册，不作为独立标准 Skill 触发。未授权、无可用工具或业务失败时记录“未核验”，不得虚构结果。

### 3. 执行主体合规门槛检查

核查企业及核心人员的司法诉讼、被执行、失信、限高、行政处罚、经营异常、严重违法、股权冻结和重大关联风险。按"一票否决 / 条件性红线 / 一般关注"三级处理；始终读取 [compliance-gates.md](references/compliance-gates.md) 并按 [qcc-integration.md](references/qcc-integration.md) 路由吸收 `compliance-screening-qcc` 关键结果；未取得用户内部投资工作指引时不虚构红线，仅给预分类并标"待政策核对"。

### 4. 验证业务真实性

对 BP 核心主张交叉验证：产品 / 技术真实性 · 客户 / 订单 / 招投标 / 合作伙伴独立证据 · 团队履历一致性 · 收入 / 增长 / 市场份额数字口径冲突。读 [claim-verification.md](references/claim-verification.md) 建主张台账，按 [business-assessment.md](references/business-assessment.md) 输出红黄绿状态，**不计算综合分数**。

### 5. 研究行业与竞争格局

界定细分赛道 / 目标客户 / 替代方案，建立直接 + 间接 + 潜在竞品清单，比较产品定位 / 核心能力 / 商业模式 / 客户证据 / 融资阶段 / 团队 / 技术壁垒 / 市场信号。行业分析至少覆盖：市场驱动 / 需求真实性 / 产业链位置 / 竞争密度 / 进入壁垒 / 政策影响 / 可比交易；避免仅引用 BP 自报市场规模。执行细则见 [industry-competition.md](references/industry-competition.md)。AI 项目额外执行 [industry-ai.md](references/industry-ai.md)。

### 6. 综合研判

分别形成主体合规结论与业务竞争力结论，再给整体推进建议。**不得计算综合总分或用业务优势抵消红线**。`references/qcc/` 里的 A/B/C/D、综合得分和「建议排除」只作为证据标签，不能代替本段的继续推进、补充核验、暂缓或排除。红线只来自用户提供的投资指引。证据不足输出"无法确认"和补充材料清单，而不是强行下结论。

按以下规则给建议：确认命中一票否决 → 排除；存在未解决条件性红线 → 暂缓或附条件推进；无红线但关键主张缺证 → 补充核验；无红线且关键主张充分验证 → 继续推进。

---

## 数据路由

- 主体 / 人员 / 股权 / 历史沿革 / 风险：平台授权的 `qcc` MCP + 保留查询口径 / 日期 / 证据编号；
- 业务 / 产品 / 客户 / 行业：用户材料 + `qcc` 可返回的知产 / 招投标 / 资质 / 经营 + 公开风险信息 + 公司官网 / 监管披露 / 政府与行业协会 / 上市公司公告 / 权威研究 / 公开新闻交叉验证；
- 内部事实：仅以用户提供的材料为准，区分"项目方陈述"与"已验证事实"；
- 内部投资红线：仅依据用户提供的制度或明确口径执行。

---

## 证据规则

始终执行 [evidence-policy.md](references/evidence-policy.md)。

---

## 默认输出

生成报告前执行 [企查查证据语义复核](references/qcc-mcp-rules.md#出报告前的证据语义复核)，逐条核对角色、分母、样本、资质状态和网页身份。

使用 [report-template.md](references/report-template.md)，固定输出一页结论 + 完整证据报告。**不得只给结论而省略证据附录**。

交付形态：

- **.docx 文件（主交付物）**：按 [references/report-typography.md](references/report-typography.md) 生成，公文排版 + 混排字体 + 30.3 磅行距 + 中文弯引号；交付前用 `fmt_all(doc)` 统一格式化。
- **未提供材料清单（对话消息，不入报告）**：报告 `.docx` 输出后单独发送，纯文本 + ✅/❌ 标记。

---

## 与其他技能的边界

- 仅需根据 BP 做快速筛选和六维评分时，使用 `deal-screening`。
- 进一步推进时，把本技能输出的证据缺口 / 访谈问题 / 专项风险作为后续尽调工作底稿。
---

## 参考文件路由

- qcc 命令公共铁律（股比原值 / CLI 发现 / 先扫后钻 / 风险术语索引 / 报告输出纪律）：[qcc-cli-rules.md](references/qcc-cli-rules.md)
- 主体及人员风险 / 红线分级：[compliance-gates.md](references/compliance-gates.md)
- BP 或立项材料主张拆解：[claim-verification.md](references/claim-verification.md)
- 业务真实性与经营能力：[business-assessment.md](references/business-assessment.md)
- 行业研究 / 市场测算 / 竞品地图：[industry-competition.md](references/industry-competition.md)
- 来源评级 / 冲突处理 / 证据编号：[evidence-policy.md](references/evidence-policy.md)
- qcc 能力路由 / 辅助规范读取 / 报告字段映射：[qcc-integration.md](references/qcc-integration.md)
- 最终报告结构：[report-template.md](references/report-template.md)
- 报告排版规范：[report-typography.md](references/report-typography.md)
- 研判深度选择：[research-depth.md](references/research-depth.md)
- 人工智能行业项目：[industry-ai.md](references/industry-ai.md)
- qcc 子 SKILL（按需触发 · 非独立 Skill）：[qcc/strip-profile-qcc/SKILL.md](references/qcc/strip-profile-qcc/SKILL.md) · [qcc/compliance-screening-qcc/SKILL.md](references/qcc/compliance-screening-qcc/SKILL.md) · [qcc/history-evolution-qcc/SKILL.md](references/qcc/history-evolution-qcc/SKILL.md) · [qcc/ic-memo-qcc/SKILL.md](references/qcc/ic-memo-qcc/SKILL.md)
