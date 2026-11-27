# qcc CLI 公共铁律（项目研判 公共引用文件）

> **MCP 模式优先遵守 [qcc-mcp-rules.md](qcc-mcp-rules.md)。本文件的 CLI 初始化、命令及参数传递仅适用于用户明确指定的 CLI 兼容模式；MCP 模式不得执行 CLI、读取上游密钥或绕过平台。通用证据与业务纪律继续适用。**

> 本文件承载 project-assessment 全部子 SKILL 共享的 qcc CLI 强制规则。
> 子 SKILL（strip-profile-qcc / compliance-screening-qcc / history-evolution-qcc / ic-memo-qcc）必须按需引用本文件，**不得重写或复制**本文件内的规则段。
> 引用方式：`按 references/qcc-cli-rules.md 强制执行`。

---

## 1. 股比 / 持股 / 表决权原值纪律（全报告强制）

- 企业数据中的直接持股、总持股（含间接）、间接持股、最终受益股份、表决权等比例，必须逐字引用本次接口返回的原始字符串并保留全部小数位；接口返回 `X.XXXX%` 时，禁止改写为 `X.XX%`、禁止补零改写或四舍五入。
- 同一指标在执行摘要、一句话结论、KPI、正文、表格、图注、风险矩阵和最终结论中重复出现时，每一次必须复用同一原始字符串；禁止因"展示简洁"改变精度。
- 禁止用直接持股与总持股相减推算间接持股，禁止逐层相乘、加总或倒算；接口未单独返回间接持股时，只写"总持股（含间接）"，不得把总持股误标为间接持股。
- 法定阈值、评分权重和区间（如 UBO 识别阈值）按规则原文展示，不属于企业股比返回值，不强制补成四位小数。

---

## 2. CLI 工具发现（跨终端兼容）

`qcc` 不通过 MCP Resources 注入工具与规范；以下规则保证 AI 在不同终端环境下都能定位到当前可用命令。

0. **首次执行任何 `qcc` 相关 cli 命令前，必须先初始化授权**：
   - 先读取环境变量 `QCC_API_KEY`（必须存在；不存在则提示用户配置后再次触发，不得伪造或跳过）；
   - 再执行 `qcc init --authorization "Bearer ${QCC_API_KEY}"` 完成 CLI 授权；
   - 该步骤在**每个新会话开头**、且**在任何 `qcc list-tools` / `qcc <server> <tool>` 调用之前**完成；初始化失败则中止后续全部 `qcc` 调用并向用户报错。
1. 首次执行本 SKILL 时，**先执行 `qcc list-tools`** 确认可用 server（company / risk / ipr / history / executive / operation），必要时按 server 过滤：`qcc list-tools company`。
2. 对即将调用的工具，**先执行 `qcc <server> <tool> --help`** 核验当前可见的参数名、是否必填与默认值；不同 server 工具的参数命名可能与本 SKILL 历史示范不一致，以 `--help` 返回为准。
3. **主参数（企业名称 / 统一社会信用代码）用位置参数**：每个工具的 `--searchKey` 都对应一个默认位置参数 `[defaultValue]`，推荐写作 `qcc <server> <tool> "企业名称或统一社会信用代码"`，等价于 `--searchKey "..."`；示例：`qcc company get_company_by_query "{企业简称}"`。
4. 数组 / 多值参数按 `qcc` 的约定传递：示例 `qcc risk get_court_notice "{企业简称}" --role "原告" --role "被告"`；`year` 等过滤参数取全量时一律留空。
5. 同一会话内对同一工具的 `--help` 已成功读取后不重复读取；新会话重新执行 `qcc init --authorization "Bearer ${QCC_API_KEY}"` → `qcc list-tools` → 目标工具的 `--help`。
6. CLI 命令代码、参数名、返回 JSON 字段名不得写入客户报告（`qcc init --authorization "Bearer ..."` 同样视作内部命令，不出现在报告中）。

---

## 3. 风险维度扫描 · 先扫后钻（统一规范）

凡涉及"一次性排查 ≥ 2 个企业风险维度"（司法风险 / 失信 / 被执行 / 限高 / 经营异常 / 行政处罚 / 破产 / 担保 / 税务 等 risk 维度），**一律按"先扫后钻"执行**，禁止逐个原子风险工具散弹枪式调用（慢 / 贵 / 多为无效调用）：

1. **第 1 步 · 分诊（先扫）**：先调 `qcc risk get_company_risk_scan "企业名称或USCC"` 一次返回企业**自身** 35 项风险维度的命中计数（脱水版：有 / 无 + 条数，不含明细）。
2. **第 2 步 · 下钻（后钻）**：仅对 `count > 0` 的维度，调对应原子风险工具取明细（具体工具见子 SKILL 工作流 / 术语对照表）。
3. **`count = 0` 的维度**：直接判定"无记录"，不再调用该维度原子工具。
4. **明确单一维度问句**（仅查某一项，如"有没有失信"）→ 直接调对应原子工具，无需先扫。
5. scan 只分诊、不出明细；要明细必须下钻原子工具。风险结论只陈述"命中维度 + 计数 / 明细"客观事实，**不替客户判定"能不能合作 / 可不可开户"**。
6. 先扫后钻发生在**实体锚定确定唯一主体之后**；简称 / 品牌名仍须先 `qcc company get_company_by_query "企业简称"` 锁定主体，再 scan。
7. 可引用的聚合风险扫描工具：`qcc risk get_company_risk_scan`（企业自身）、`qcc risk get_executive_risk_scan`（董监高个人）、`qcc risk get_company_related_risk_scan`（企业关联）、`qcc risk get_executive_related_risk_scan`（人关联）；关联扫描遵守**单层预警 · 禁自动下钻**。
8. **定性必须有下钻证据**：对任一风险维度给出**定性判断**前，必须已下钻该维度的明细工具、拿到支撑数据；未下钻则**只陈述 scan 计数并标注"（未取明细）"**，禁止凭 scan 计数或印象给定性。
9. **关联风险先扫 · 防散弹枪**：凡涉及"关联企业 / 关联方 / 实控人名下企业"风险排查，**先调** `qcc risk get_company_related_risk_scan` / `qcc risk get_executive_related_risk_scan` 一次拿关联方风险面 → 仅对"有风险关联方"单点下钻；**禁止**先列对外投资 / 控制企业再逐个散弹枪 `get_company_risk_scan`。
10. **year 留空拿全量 · 禁逐年循环**：立案 / 裁判文书 / 开庭公告 / 法院公告等带 `year` 过滤参数的诉讼类工具，**取全量时 `year` 一律留空**；严禁为"覆盖多年"而逐年循环调用同一工具。需要按年做趋势分桶时，基于"留空一次拿回的全量列表"在报告侧自行分桶。

---

## 4. 风险术语 ↔ 命令公共索引（按需查阅）

> 子 SKILL 只保留本工作流真正用到的命令；其余命令按本索引按需调用。

| 业务简写 | 规范全名 | 命令 |
| --- | --- | --- |
| 失信 | 失信被执行人 | `qcc risk get_dishonest_info "{企业简称}"` |
| 被执行 | 被执行人 / 判决债务人 | `qcc risk get_judgment_debtor_info "{企业简称}"` |
| 限高 | 限制高消费 | `qcc risk get_high_consumption_restriction "{企业简称}"` |
| 限出境 / 限境 | 限制出境 | `qcc risk get_exit_restriction "{企业简称}"` |
| 终本 | 终结本次执行案件 | `qcc risk get_terminated_cases "{企业简称}"` |
| 破产 / 重整 | 破产重整 | `qcc risk get_bankruptcy_reorganization "{企业简称}"` |
| 经营异常 | 经营异常 | `qcc risk get_business_exception "{企业简称}"` |
| 严重违法 | 严重违法失信 | `qcc risk get_serious_violation "{企业简称}"` |
| 行政处罚 / 重大处罚 | 行政处罚 | `qcc risk get_administrative_penalty "{企业简称}"` |
| 股权冻结 | 股权冻结 | `qcc risk get_equity_freeze "{企业简称}"` |
| 股权出质 | 股权出质 | `qcc risk get_equity_pledge_info "{企业简称}"` |
| 欠税 | 欠税公告 | `qcc risk get_tax_arrears_notice "{企业简称}"` |
| 税务异常 / 税务违法 | 税务异常 / 税收违法 | `qcc risk get_tax_abnormal "{企业简称}"` / `qcc risk get_tax_violation "{企业简称}"` |
| 受益所有人 / UBO | 受益所有人 | `qcc company get_beneficial_owners "{企业简称}"` |
| 实控人 / 实际控制人 | 实际控制人 | `qcc company get_actual_controller "{企业简称}"` |
| 主要人员 / 董监高 | 主要人员 | `qcc company get_key_personnel "{企业简称}"` |
| 抽查检查 / 双随机 | 双随机抽查 | `qcc operation get_random_check "{企业简称}"` |
| 吊销 | （登记状态字段判断）| 调 `qcc company get_company_registration_info "{企业简称}"` 取"登记状态" |
| 资不抵债 | （资产负债率字段判断）| 调 `qcc company get_financial_data "{企业简称}"` 判断负债率 > 100% |

---

## 5. 报告输出纪律（内部规则 · 严禁出现在最终报告中）

1. **一律业务语言**：报告正文、备注、数据来源说明中不得出现 CLI 命令代码名（`qcc <server> <tool>`）、server 名（`qcc company` 等）、参数名 / schema / manifest / 字段名等技术词；数据来源统一用业务表述（如"企查查工商登记数据 / 企查查风险信息数据 / 企查查财务数据"）。
2. **禁止内部用语**：SKILL / SKILL.md / V1.0 / V2.0 / 增强版 / 新能力 / 维度编号 / 评级引擎规则等开发概念不得出现在报告中；「Decision Pack」一律写「决策摘要」。
3. **禁止执行过程独白**：不输出"我将按照…/第一步获取…/已锁定主体/接下来…"等过程描述，直接输出报告正文。
4. **禁止运行时状态泄漏**：积分余额、配额、调用受限、超时重试、在线体验版本、CLI 调用次数等不得写入报告；某维度数据未获取时统一写"本次未核验 / 未发现公开记录"。
5. **数据零推算、零缩位**：只引用工具返回的原始数字；禁止自行加总、相减、相乘、加权、估算或四舍五入（含"推算 / 估算值"字样）。
6. 本节及全部内部执行规则只约束 AI 行为，严禁以任何形式抄入报告。