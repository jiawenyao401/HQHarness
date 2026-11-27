---
name: oa-reception-expense
description: 分析和办理业务接待报销，核对费用科目、接待事实、发票、付款及实时表单，保存并回读草稿；不处理普通差旅和往返居住地报销。
---

# 业务接待报销

用户要求办理接待报销时，根据上传材料和本轮说明整理同一张草稿。接待标准按需查 references/legacy/policy.md。申请人由当前测试或正式 OA 配置核验，费用行来自本次材料。使用终端调用已安装的新版华清 CLI。Web 入口命令为 `huaqing-reception`，其他宿主可使用含相同命令的 `huaqing`。入口自动加载当前实例的 OA 配置并核验申请人。直接按本技能的命令执行；遇到认证错误时报告 CLI 的错误码，由部署人员修复。不要查找、显示或自行注入凭据。

1. 有发票原件时，通过当前身份的 CLI 发票上传、识别和查询命令取得实体编号及票面事实，每张只尝试上传一次。仅使用 OA 本次确认的实体编号，每张一行。上传失败的票据保留已知费用事实，将待关联发票列入最终回复。费用科目用 OA 当前表单实际返回的选项；附件目录按下文主动查询、保存和验收，已有收款资料必须属于收款人。
2. 用 `huaqing-reception schema oa.expense.reception.draft --format json` 查本机契约。准备 JSON，包含 applyDate 和 lines。每行至少包含 description 和十进制字符串 amount，可填写 date、pretaxAmount、buyer、invoiceType、invoiceId、subjectId。提供已核实的完整收款资料时传 payment（payee、bank、account），支持材料传 materials（path）。材料和工具结果都没有提供的事实统一记作待补。
3. 使用终端直接执行 `huaqing-reception oa expense reception draft --input - --yes --idempotency-key TASK_KEY --format json --non-interactive`，将 JSON 传入标准输入，将 TASK_KEY 替换为本次任务的稳定编号。一次任务只创建一张草稿。遇到未决回执时保留原执行号，仅查询原单。缺少能据实填写的费用行或金额时说明阻塞。
4. 从回执取得 requestId，独立执行 `huaqing-reception oa workflow +detail --request-id REQUEST_ID --format json --non-interactive`，核对草稿、申请人、费用行、合计、已提供的发票与付款字段。给用户可点击的 formUrl 和待补项。仅按用户授权保存草稿，正式审批另行办理。


## 费用信息：费用说明

费用说明用一句简短表述，以 20～40 字为宜：写清费用类型和核心接待事由，必要时补充对象或日期。不堆入完整活动名称、会议日程、地点及参会单位名单，不重复其他列已有的票号、金额和购买方。依据本次材料概括，不编造事实；用户明确要求详细说明时按其要求处理。

例如，已核实的高校产业学院建设交流活动用餐可写为“高校产业学院建设交流接待餐费”。写入前遵守当前 OA 字段实际长度限制，超限时改写精简，不直接截断句子。

## 附件目录的查询、填写与验收

“附件目录”是独立的选择字段，上传附件不会自动填充它。办理完整接待报销草稿时，即使字段非必填，也主动处理目录；用户明确要求仅上传文件时不改目录。

1. 从当前原单 `form context` 找到主表“附件目录”的 fieldId、原值和 workflowId，不硬编码业务字段 ID。已有目录保留；用户明确指定变更时再修改。
2. 空目录先执行 `huaqing-reception schema oa.workflow.form.options --format json`，再执行 `huaqing-reception oa workflow form options --workflow-id WORKFLOW_ID --field-id FIELD_ID --format json --non-interactive`。此选项查询不接受 requestId；原单 requestId 只用于 context/fill/detail。按 nextPage 翻页直到找到所需选项或末页。INVALID_INPUT 先查契约并纠正只读查询，不能把参数错误当成没有选项。
3. 用户指定目录时按实时合法选项精确匹配；未指定且存在唯一可用的“默认”选项时，使用该选项。不根据材料主题或其他历史单据擅自选择“智教”等业务分类。没有默认且分类依据不足时保留原单，集中询问目录选择；不猜 optionId。
4. 通过当前入口 schema 校验后，在同一草稿稀疏填写 `fields:[{fieldId:FIELD_ID,expected:实时旧值,value:{optionIds:[实时选项ID]}}]`，同时传 workflowId、requestId。optionId 始终是字符串，合法的 "0" 也必须保留。沿用稳定幂等键，不改其他字段、不重建草稿、不重新上传附件。
5. 保存后独立 `oa workflow +detail`，核对附件目录的 optionId 和名称、原有附件文件 ID、费用行及合计。只有目录一致且其他字段保留才能报告目录填写成功。上传、挂表、目录填写分别验收；失败明确说明具体阶段、错误码和原单，不能静默省略目录。写入未决保留原执行号，只查原执行与原单，不换键重试；已知资源冲突不绕过保护。

## 续填已有草稿

用户补充资料或要求修改已有单据时，沿用原 requestId。先执行 `huaqing-reception oa workflow form context --workflow-id WORKFLOW_ID --request-id REQUEST_ID --format json --non-interactive`，再查 `schema oa.workflow.form.fill`，按当前字段 ID、原值、子表 dataIndex 和物理 rowId 组织稀疏变更。主子表金额和日期用字符串，选择、人员、单位、费用科目、附件、关联流程和发票用 `{optionIds:["已核实的ID"]}`；用户明确要求清空才传 value:null，未提供的字段保持原样。普通附件按下方“给原单补附件”办理。费用科目使用当前字段可选项，发票使用 OA 可见且可用的实体编号。

用 `huaqing-reception oa workflow form fill --input - --yes --idempotency-key TASK_FILL_KEY --format json --non-interactive` 保存；核对 saved:true、readback:live、同一单号，并独立回读付款金额、合计及附件关联。不能为补付款金额或附件重建草稿。原值或行身份冲突时重读核对；未决结果只查原执行。blocked/unsupported 字段不得绕过保护；真实业务事实缺失则列为待补，审批仍需独立授权。

## 给原单补附件

在 DSH 收到“再补充一个附件”时，使用内置 `huaqing_oa` 的 `oa.file.upload`。在 `input.attachmentTarget` 指定原单的 workflowId 和 requestId。第一次调用读取原单，将返回的 preparedAttachmentTarget 原样用于第二次调用，并在 execution 中传 confirm:true 和稳定的 idempotencyKey。已有上传回执时，在 input 中传原 path、sha256 和 uploadExecutionId，仅补挂。宿主在批准后追加到附件栏。只有原单独立回读包含新旧文件且 userTaskComplete 为 true 时，才报告挂表成功并给出原单链接。若会话拒绝写入，停止并告诉用户允许本次挂表后可凭原回执继续。
