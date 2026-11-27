# DSH 专家业务 Skill

`packages/dsh-expert-workflows` 提供接待报销、出差申请、项目研判、投资合同审核、文书起草。它与 `dsh-expert-skills` 的卡片 UI 独立，通过官方 filesystem provider 注册；未修改或覆盖现有差旅报销和往返居住地报销 Skill。

三个投资类 Skill 的脚本、引用与模板从 `xasp/skill/investment` 迁入；`provenance.json` 记录迁移输入。DSH 包内资源是此后维护入口，构建不再依赖旁边的 xasp 仓库。保留 Word 模板、原生批注、完整报告章节和证据哈希校验。

## 运行入口

- 出差申请使用内置 huaqing-cli dev.70 的 `oa.workflow.travel.application.draft`；参数通过 `huaqing_oa` 的 `schema` 读取。
- 接待报销通过容器内的 `huaqing-reception`（华清 CLI dev.73）直接调用 `oa.expense.reception.draft`。CLI 从当前 OA profile 核验申请人和可发起的表单，保存费用行后按单号回读。
- 项目研判使用科学园完整 QCC MCP；CLI 的两种 QCC 查询不能替代风险、股权、人员、经营等目录。
- 项目研判先用原生 `skill` 加载；PDF 使用 Poppler 一次提取全文，关键图表页转图后交给当前图片模型的 `read_image`。报告的 `verification` 按工商、股权、司法、BP图表记录核验状态与证据；渲染器拒绝报错/登录页充当有效证据，也拒绝在存在缺口时声称整体证据链充分，并在首页显示核验边界。此检查不替代业务事实审查。
- 合同审核使用 `read_contract.py` 与批注引擎共用的全文行号；不依赖 Hermes 的 DOCX reader、委派工具或缓存目录。法律检索仍使用指定 RAGFlow 知识库，缺少证据时保留人工复核结论。
- 文书起草直接使用随包 Word 模板，在当前获准工作区输出文件路径。

## 部署配置

插件使用部署方提供的限定服务范围的凭据文件，不读取上游 QCC Key、不接受模型输入的凭据。连接未配置时仍注册五项 Skill；配置了连接但认证失败时不把失败当作成功启动。

| 环境变量 | 作用 |
| --- | --- |
| `HQHARNESS_QCC_MCP_URL` | 获准的科学园 QCC Streamable HTTP 入口 |
| `HQHARNESS_EXPERT_OA_MCP_URL` | 获准 OA MCP 入口；TEST 与正式地址须由部署明确选择 |
| `HQHARNESS_EXPERT_MCP_KEY_FILE` | 当前实例获准的 MCP 凭据文件；通过 Authorization 与 x-litellm-api-key 交给官方 MCP client |
| `HQHARNESS_LEGAL_RELAY_ENABLED=1` | 为当前实例启用只读法律检索中转，并将其地址和限定客户端凭据的文件路径注册给 DSH shell |
| `RAGFLOW_URL` | 法律检索服务地址；启用中转时填写中转内部地址 |
| `RAGFLOW_API_KEY_FILE` | 使用中转时挂载该实例的只读客户端凭据；RAGFlow 上游密钥单独挂在中转服务 |

CLI 的 profile、应用凭据文件、加密凭据后端与主密钥由既有 `huaqing_oa` 部署管理，不能以模型提示词切换操作人。Web Dockerfile 安装 Python DOCX、Matplotlib、Graphviz、中文字体、curl 和 jq。桌面目标也必须提供这些脚本的相应依赖；本次仅交付 Linux Web 开发部署，未验收桌面安装包。

## 验证

```sh
node_modules/.bin/vitest run test/expert-workflows.test.mjs
python3 test/expert-workflow-artifacts.py
```

前者覆盖五项注册、个人凭据传递和缺凭据失败；后者在 Linux 验证模板、精确批注与源文件不变、完整报告图片与证据篡改拒绝。实际 Harness 启动后还须通过认证的 `skills/list` 及模型的 `skill` 加载工具 验证可发现与可加载，并检查 MCP 目录、真实只读业务响应及页面行为。目录测试不等于全部上游业务接口已通过，合成材料测试不等于真实 OA 草稿验收。
